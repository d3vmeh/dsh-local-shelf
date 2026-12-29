/** Models the user added by a link: what is written down about each, and the same shape the tested models have. */
import { createHash } from 'node:crypto'
import { timeouts } from './catalog.js'
import { memoryFor, sizesFor } from './hub.js'

const PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
const text = (s) => typeof s === 'string' && /^[^\0\n\r:]{1,300}$/.test(s)
const WORD = /^[a-z0-9_-]{1,20}$/i
const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] // dsh's names, weakest first

/** The key of a card, its note and its picker entry: readable, and never the same for two versions. */
export const keyOf = (repo, version) =>
  `${repo.split('/')[1]}-${version}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') + '-' + createHash('sha1').update(`${repo}:${version}`).digest('hex').slice(0, 6)

const whole = (n) => Number.isSafeInteger(n) && n > 0
const amount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
/** A record as it was read from the file, or null when it is not one. The file ends up in provider settings, so nothing is taken on trust. */
export function check(key, r) {
  if (!r || typeof r !== 'object' || typeof r.repo !== 'string' || typeof r.version !== 'string') return null
  const { repo, version, file, vision, bytes, max, context, cost, thinking, words, tools } = r
  if (repo.split('/').length !== 2 || !repo.split('/').every((p) => PART.test(p)) || !text(version) || keyOf(repo, version) !== key) return null
  if (!text(file) || (vision != null && !text(vision)) || !whole(bytes) || !whole(context) || (max != null && !whole(max))) return null
  if (cost != null && !(amount(cost.perToken) && amount(cost.fixed))) return null
  if (!['none', 'switch', 'levels'].includes(thinking) || (words != null && !(Array.isArray(words) && words.every((w) => WORD.test(w))))) return null
  return { repo, version, file, vision: vision ?? null, bytes, max: max ?? null, context, cost: cost ? { perToken: cost.perToken, fixed: cost.fixed } : null, thinking, words: words ?? null, tools: typeof tools === 'boolean' ? tools : null }
}

/** Whether a model thinks, and how it is told, by its chat template. Without one nobody knows, and the careful words of a model with named levels suit every kind. */
export const thinkingOf = (template) => (!template ? 'levels' : /reasoning_effort/.test(template) ? 'levels' : /think/i.test(template) ? 'switch' : 'none')

/** dsh's levels with the words this model takes. The middle one is always there, sent as the nearest word when the model has none of that name (Qwen4 takes "high" and refuses "medium"). */
export function levelsFor(words) {
  const known = LEVELS.filter((l) => words.includes(l))
  const middle = ['medium', 'high', 'xhigh', 'low', 'minimal', 'max'].find((l) => known.includes(l))
  if (!middle) return null
  const levels = { off: 'none' }
  for (const l of LEVELS) if (l === 'medium') levels.medium = middle; else if (known.includes(l) && l !== middle) levels[l] = l
  return levels
}
/** What an entry says about thinking. Every template tried takes "none" and "low", and many refuse a word they do not know, so a model with words of its own starts with those two. */
export function thinkingEntry(r) {
  if (r.thinking === 'none') return { efforts: false }
  if (r.thinking === 'switch') return { efforts: { off: 'none', medium: 'medium' }, level: 'medium' }
  const learned = levelsFor(r.words ?? [])
  return learned ? { efforts: learned, level: 'medium' } : { efforts: { off: 'none', low: 'low' }, level: 'low' }
}
/** True for an entry that still has the two levels a model with words of its own starts with. */
export const untouched = (entry, model) => entry.reasoning === 'low' && entry.models.length === 1 && Object.keys(model.reasoningEfforts ?? {}).length === 2 && model.reasoningEfforts.off === 'none' && model.reasoningEfforts.low === 'low'
export const maxTokensFor = (context) => Math.min(32768, Math.floor(context / 4))

export function toModel(key, r) {
  const [owner, name] = r.repo.split('/'), plain = name.replace(/[-_.]GGUF$/i, '')
  const id = `${owner}--${name}--${r.version}`.replace(/[^A-Za-z0-9._-]+/g, '-') // Hugging Face allows no -- in a name, so two repos never share one
  const { efforts, level } = thinkingEntry(r)
  return {
    key, id, lemonade: `user.${id}`, record: r, // Lemonade lists it without the `user.`; a job carries the name exactly as the pull wrote it, so every call uses this one
    name: r.version.toLowerCase().startsWith(plain.toLowerCase()) ? r.version : `${plain} ${r.version}`,
    downloadGB: r.bytes / 1e9, memoryGB: Math.ceil(memoryFor(r.bytes, r.cost, r.context)), needGB: memoryFor(r.bytes, r.cost, r.context), vision: Boolean(r.vision), contextWindow: r.context, sizes: sizesFor(r.max),
    pull: { recipe: 'llamacpp', checkpoints: { main: `${r.repo}:${r.version}`, ...(r.vision ? { mmproj: `${r.repo}:${r.vision}` } : {}) }, labels: [...(r.vision ? ['vision'] : []), 'chat'] },
    provider: { ...timeouts, ...(level ? { reasoning: level } : {}), model: { maxTokens: maxTokensFor(r.context), input: r.vision ? ['text', 'image'] : ['text'], reasoningEfforts: efforts } },
  }
}
