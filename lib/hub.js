/** What a pasted Hugging Face link stands for, and which of its versions this computer can run. Everything read here comes from strangers, so sizes are capped and types are checked. */

/** A failure the page shows as is. */
export class Refusal extends Error {}

const HUB = 'https://huggingface.co'
const GB = 1e9
const HEADER = 262144 // the numbers wanted stand before the word list, which is what makes a header large
const OWNERS = ['unsloth', 'ggml-org', 'lmstudio-community'] // shown first among the GGUF versions of a model
const NOT_MODELS = ['datasets', 'spaces', 'collections', 'papers', 'docs', 'blog', 'organizations', 'posts', 'learn', 'tasks']
const PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
export const SIZES = [65536, 131072, 262144]

/** `owner/name` and, when the link names one, a file or a version. Takes what people paste: full links, hf.co, no https, a file's page, `repo:Q8_0`. */
export function readLink(text) {
  let t = String(text ?? '').trim().replace(/^<|>$/g, '')
  if (!t) throw new Refusal('Paste a Hugging Face link, or type owner/name.')
  const site = /^(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\//i
  if (/^[a-z]+:\/\//i.test(t) && !site.test(t)) throw new Refusal('That is not a Hugging Face link.')
  t = t.replace(site, '')
  const shown = /[?&]show_file_info=([^&#]+)/.exec(t)?.[1]
  const parts = t.replace(/[?#].*$/, '').split('/').filter(Boolean)
  if (NOT_MODELS.includes(parts[0]?.toLowerCase())) throw new Refusal('That link does not lead to a model.')
  const [name, version] = (parts[1] ?? '').split(':')
  if (!PART.test(parts[0] ?? '') || !PART.test(name) || name.includes('..')) throw new Refusal('That does not look like a model. A link looks like huggingface.co/owner/name.')
  const plain = (s) => { try { return decodeURIComponent(s) } catch { return s } }
  const file = shown ? plain(shown) : ['blob', 'resolve'].includes(parts[2]) ? plain(parts.slice(4).join('/')) : null
  return { repo: `${parts[0]}/${name}`, file: file || null, version: version || null }
}

/** At most `max` bytes of an answer; the rest is not downloaded. */
async function take(res, max, cut) {
  const chunks = []
  let size = 0
  for await (const chunk of res.body ?? []) {
    chunks.push(chunk)
    size += chunk.length
    if (size >= max) { if (cut) break; throw new Refusal('The answer of Hugging Face is too large.') }
  }
  return Buffer.concat(chunks).subarray(0, max)
}

export function createHub(fetch) {
  async function ask(path, headers = {}) {
    try { return await fetch(HUB + path, { headers, signal: AbortSignal.timeout(20000) }) } catch { throw new Refusal('Hugging Face is not answering. Try again in a moment.') }
  }
  async function json(path) {
    const res = await ask(path)
    if ([401, 403, 404].includes(res.status)) throw new Refusal('Hugging Face has no such model, or it is private.')
    if (res.status === 429) throw new Refusal('Hugging Face asks to wait a moment. Try again in a minute.')
    if (!res.ok) throw new Refusal(`Hugging Face answered ${res.status}. Try again in a moment.`)
    try { return JSON.parse(await take(res, 8e6)) } catch (e) { throw e instanceof Refusal ? e : new Refusal('Hugging Face is not answering. Try again in a moment.') }
  }
  return {
    async describe(repo) {
      const d = await json(`/api/models/${repo}?blobs=true`)
      const files = new Map((Array.isArray(d.siblings) ? d.siblings : []).filter((f) => typeof f?.rfilename === 'string').map((f) => [f.rfilename, Number(f.size) || 0]))
      const template = typeof d.gguf?.chat_template === 'string' ? d.gguf.chat_template : ''
      const id = typeof d.id === 'string' && d.id.toLowerCase() === repo.toLowerCase() ? d.id : repo // as its owner writes it
      return { repo: id, gated: Boolean(d.gated), files, hasGguf: [...files.keys()].some((f) => /\.gguf$/i.test(f)), template, maxContext: count(d.gguf?.context_length) }
    },
    /** What an uploader offers, the most downloaded first. */
    popular: (owner) => json(`/api/models?author=${owner}&filter=gguf,conversational&sort=downloads&limit=20&expand[]=gguf&expand[]=downloads&expand[]=gated&expand[]=tags&expand[]=pipeline_tag`),
    /** The GGUF versions other people made of a model that has none itself. */
    async similar(repo) {
      const list = await json(`/api/models?filter=gguf,base_model:quantized:${repo}&sort=downloads&limit=50&expand[]=downloads&expand[]=gated`)
      const rank = (id) => { const i = OWNERS.indexOf(id.split('/')[0]); return i < 0 ? OWNERS.length : i }
      return (Array.isArray(list) ? list : []).filter((m) => typeof m?.id === 'string' && /^[^/]+\/[^/]+$/.test(m.id) && m.id.split('/').every((p) => PART.test(p)) && !m.gated)
        .map((m) => ({ repo: m.id, downloads: Number(m.downloads) || 0 }))
        .sort((a, b) => rank(a.repo) - rank(b.repo) || b.downloads - a.downloads).slice(0, 5)
    },
    /** The head of a GGUF file. Without it the memory is estimated on the high side, so a failure is no reason to stop. */
    async header(repo, file) { try { return await this.head(repo, file) } catch { return null } },
    /** The same, but trouble on the way is an error: only a file that is not there, or is something else, gives null. */
    async head(repo, file) {
      const res = await ask(`/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}`, { range: `bytes=0-${HEADER - 1}` })
      if (res.status === 429 || res.status >= 500) throw new Refusal('Hugging Face did not answer every question.')
      if (!res.ok) return null
      try { return readHeader(await take(res, HEADER, true)) } catch { throw new Refusal('Hugging Face did not answer every question.') }
    },
  }
}

const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null)

const WIDTH = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }
/** The fields at the start of a GGUF file, as many as the piece at hand holds. */
export function readHeader(b) {
  const fields = new Map()
  let at = 0
  const need = (n) => { if (!(n >= 0) || at + n > b.length) throw new RangeError('end') }
  const u32 = () => { need(4); at += 4; return b.readUInt32LE(at - 4) }
  const u64 = () => { need(8); at += 8; return Number(b.readBigUInt64LE(at - 8)) }
  const text = () => { const n = u64(); need(n); at += n; return b.toString('utf8', at - n, at) }
  const one = (type) => {
    const n = WIDTH[type]
    if (!n) throw new RangeError('type')
    need(n)
    at += n
    const i = at - n
    return type === 4 ? b.readUInt32LE(i) : type === 5 ? b.readInt32LE(i) : type === 6 ? b.readFloatLE(i) : type === 7 ? b[i] !== 0 : type === 10 || type === 11 ? Number(b.readBigUInt64LE(i)) : b[i]
  }
  try {
    if (b.toString('latin1', 0, 4) !== 'GGUF') return null
    at = 8
    fields.set('tensors', u64())
    for (let left = u64(); left > 0; left--) {
      const name = text(), type = u32()
      if (type === 8) { fields.set(name, text()); continue }
      if (type !== 9) { fields.set(name, one(type)); continue }
      const inner = u32(), length = u64()
      if (inner === 8) { for (let i = 0; i < length; i++) { const n = u64(); need(n); at += n } continue }
      need(length * WIDTH[inner])
      if (length <= 4096) fields.set(name, Array.from({ length }, () => one(inner))); else at += length * WIDTH[inner]
    }
  } catch (e) { if (!(e instanceof RangeError)) throw e }
  return fields
}

// llama.cpp knows these by heart when the file does not say which layers use the window.
const WHOLE = { gemma2: 2, gemma3: 6, gemma3n: 5, 'gpt-oss': 2, cohere2: 4 }
/** What a header says about the model: null for a file that cannot chat by itself (a draft model, an encoder, a piece of a model). */
export function modelFacts(fields, file = '') {
  if (!fields) return { cost: null, max: null }
  const kind = fields.get('general.architecture'), tensors = fields.get('tensors'), layers = fields.get(`${kind}.block_count`)
  if (typeof kind !== 'string') return null // a patch for another file
  // A whole model has ten or more tensors in each layer. The first part of a split one can have any number.
  if (tensors > 0 && layers > 0 && tensors < 3 * layers && !/-\d{5}-of-\d{5}\.gguf$/i.test(file)) return null
  if (/^(eagle|dflash|dspark|clip|mmproj|t5|bert|.*(bert|encoder|embedding)|wavtokenizer)/i.test(kind) || fields.get(`${kind}.attention.causal`) === false || (fields.get('general.type') ?? 'model') !== 'model') return null
  return { cost: contextCost(fields), max: count(fields.get(`${kind}.context_length`)) }
}
/** Files that differ only in how they are packed share this: one header speaks for all of them. */
export function family(file) {
  let name = file.split('/').at(-1).toLowerCase().replace(/\.gguf$/, '').replace(/-\d{5}-of-\d{5}$/, ''), was
  do { was = name; name = name.replace(/[-_.](ud|i1|imat|imatrix|mtp|i?q\d\w*|bf16|f16|f32|fp16|mxfp4|nvfp4)$/, '') } while (name !== was)
  return name
}
/** A file whose name says that it is only a part: for when its header could not be read. */
export const partByName = (file) => /(^|[-_.\/])(eagle\d*|dflash\d*|dspark|draft(er)?|mmproj|lora|adapter)([-_.]|$)/i.test(file)
export const usual = (list, name = (v) => v.name) => four.map((p) => list.find((v) => p.test(name(v)))).find(Boolean)

/** Bytes of memory the context takes: `perToken` for each token, `fixed` for layers that only look back a set number of tokens. */
export function contextCost(fields) {
  const kind = fields?.get('general.architecture')
  const num = (name) => { const v = fields.get(`${kind}.${name}`); return typeof v === 'number' && v > 0 ? v : null }
  const layers = fields && num('block_count')
  if (!layers || layers > 1000) return null
  const heads = num('attention.head_count'), wide = num('embedding_length')
  const each = heads && wide ? wide / heads : null
  const keys = num('attention.key_length') ?? each, values = num('attention.value_length') ?? each
  const pairs = fields.get(`${kind}.attention.head_count_kv`) ?? heads
  if (!keys || !values || !pairs) return null
  const window = num('attention.sliding_window'), slides = fields.get(`${kind}.attention.sliding_window_pattern`)
  const whole = Array.isArray(slides) && slides.length ? 0 : WHOLE[kind] ?? 0 // for a window without a list of layers: each how many-th layer looks at everything
  const every = num('full_attention_interval') ?? 1 // the layers in between keep a small state of a set size
  let perToken = 0, fixed = 0
  for (let i = 0; i < layers; i++) {
    const n = Array.isArray(pairs) ? pairs[i] ?? 0 : pairs
    if (window && (whole ? (i + 1) % whole !== 0 : Array.isArray(slides) && slides[i] === true)) fixed += window * n * 2 * ((num('attention.key_length_swa') ?? keys) + (num('attention.value_length_swa') ?? values))
    else perToken += n * 2 * (keys + values)
  }
  perToken /= every
  return Number.isFinite(perToken + fixed) && perToken + fixed > 0 ? { perToken, fixed } : null
}
const UNKNOWN = { perToken: 393216, fixed: 0 } // a little above a dense 70B model; better too much than a model that does not load
const REST = 1.2 * GB // what the engine takes beside the model and the context: 0.7 GB with the 2B model it was measured on

/** Memory in GB for a model of this many bytes with this context. */
export const memoryFor = (bytes, cost, context) => (bytes + (cost ?? UNKNOWN).fixed + (cost ?? UNKNOWN).perToken * context) / GB + REST / GB

/** The context sizes a model can be given. One that takes less than the smallest gets what it takes. */
export const sizesFor = (max) => { const fit = SIZES.filter((n) => !max || n <= max); return fit.length ? fit : [max] }

/** 128K when the model takes it and it fits, else 64K. */
export function pickContext(bytes, cost, max, memoryGB) {
  const sizes = sizesFor(max)
  return sizes.includes(131072) && (!memoryGB || memoryFor(bytes, cost, 131072) <= memoryGB) ? 131072 : sizes[0]
}

const four = [/(^|[-_.])UD-Q4_K_XL$/i, /(^|[-_.])Q4_K_M$/i, /(^|[-_.])Q4_K_XL$/i, /(^|[-_.])Q4_K_S$/i, /(^|[-_.])Q4_0$/i]
/** Every version with what it needs, one of them recommended: the usual 4-bit one when it fits, else the largest smaller one that does. */
export function chooseVersions(variants, { extra = 0, memoryGB, freeGB, ...rest }) {
  const all = variants.map((v) => {
    const { cost, max } = { ...rest, ...v }, bytes = v.bytes + extra, context = pickContext(bytes, cost, max, memoryGB)
    const need = memoryFor(bytes, cost, context), disk = bytes / GB + 5
    const problem = memoryGB && need > memoryGB ? `Needs about ${Math.ceil(need)} GB of memory; ${Math.floor(memoryGB)} GB can be used.`
      : freeGB !== undefined && disk > freeGB ? `Needs ${Math.ceil(disk)} GB of free disk space; ${Math.floor(freeGB)} GB is free.` : null
    return { ...v, downloadGB: bytes / GB, memoryGB: need, context, problem, recommended: false }
  })
  const common = usual(all)
  const fits = all.filter((v) => !v.problem)
  const best = !common ? fits[0] : !common.problem ? common : fits.filter((v) => v.bytes < common.bytes).sort((a, b) => b.bytes - a.bytes)[0]
  if (best) best.recommended = true
  return all
}
