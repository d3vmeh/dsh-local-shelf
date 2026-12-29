/** The popular models of Hugging Face: which of an uploader's repos are worth a row, and what is kept of them for a day. */
import { chooseVersions, SIZES } from './hub.js'

export const GROUPS = {
  normal: { owners: ['unsloth', 'ggml-org', 'lmstudio-community'], marked: false },
  uncensored: { owners: ['huihui-ai', 'AtomicChat', 'OpenUncensored'], marked: true },
}
const CHANGED = /abliterated|uncensored|heretic/i
export const ROWS = 10
export const DAY = 86400000
// What a repo is for, as Hugging Face says it. Many have no word there; the ones that name something else are not chat models.
const CHATS = [undefined, null, 'text-generation', 'image-text-to-text', 'any-to-any', 'conversational']
const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

/** The model behind a repo name, without the words that only say how it was packed or changed. */
export function plainName(name) {
  let s = String(name).split('/').at(-1).toLowerCase().replace(/^huihui-/, '').replace(/[-_.](abliterated|uncensored|heretic)(?=[-_.]|$)/g, ''), was
  do { was = s; s = s.replace(/[-_.](gguf|int4|int8|fp8|bf16|fp16|f16|qat|mtp|unpacked|unquantized|q4_0|nvfp4|awq|it|instruct|preview)$/, '') } while (s !== was)
  return s
}
/** One entry per model, the most downloaded first, with the repos of it in the order they are tried. `lists` has the answer for each owner in the order of preference. */
export function candidates(lists, kind) {
  const { marked } = GROUPS[kind], seen = new Map()
  for (const list of lists) {
    const own = (Array.isArray(list) ? list : []).filter((m) => m && REPO.test(m.id ?? '') && !m.gated && CHATS.includes(m.pipeline_tag) && /\btools\b/.test(m.gguf?.chat_template ?? ''))
      .map((m) => ({ repo: m.id, downloads: Number.isSafeInteger(m.downloads) && m.downloads > 0 ? m.downloads : 0, tags: (Array.isArray(m.tags) ? m.tags : []).filter((t) => typeof t === 'string') }))
      .filter((m) => CHANGED.test(`${m.repo} ${m.tags.join(' ')}`) === marked)
      .sort((a, b) => b.downloads - a.downloads)
    for (const { repo, downloads, tags } of own) {
      const plain = plainName(tags.find((t) => t.startsWith('base_model:quantized:')) ?? repo)
      if (!seen.has(plain)) seen.set(plain, { plain, repos: [] })
      seen.get(plain).repos.push({ repo, downloads, plain })
    }
  }
  return [...seen.values()].sort((a, b) => b.repos[0].downloads - a.repos[0].downloads)
}

const amount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
/** An entry as it was read from the file, or null when it is not one. */
export function checkEntry(e) {
  if (!e || typeof e !== 'object' || typeof e.repo !== 'string' || !REPO.test(e.repo) || typeof e.plain !== 'string' || !amount(e.downloads) || !Array.isArray(e.versions)) return null
  if (e.max != null && !(Number.isSafeInteger(e.max) && e.max > 0)) return null
  if (e.cost != null && !(amount(e.cost.perToken) && amount(e.cost.fixed))) return null
  const versions = e.versions.filter((v) => typeof v?.name === 'string' && v.name.length <= 300 && Number.isSafeInteger(v.bytes) && v.bytes > 0).map(({ name, bytes }) => ({ name, bytes }))
  return versions.length ? { repo: e.repo, plain: e.plain, downloads: e.downloads, max: e.max ?? null, cost: e.cost ? { perToken: e.cost.perToken, fixed: e.cost.fixed } : null, versions } : null
}
/** The version that would be recommended on a computer with this much memory and disk, or null when none fits or the context is too short for dsh. */
export function bestOf(e, room) {
  const best = chooseVersions(e.versions, { cost: e.cost, max: e.max, ...room }).find((v) => v.recommended)
  return best && !(e.max && e.max < SIZES[0]) ? best : null
}
