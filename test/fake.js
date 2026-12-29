import assert from 'node:assert/strict'
import { createShelf } from '../lib/index.js'

/** A small Lemonade: the endpoints the plugin uses, with jobs the test moves by hand. */
export function fake({ backend = 'installed', downloaded = [], gpu = 110, freeGB = 500, up = true, version = 't', key = null, message = '', action = '', llama = 'installed', path = null } = {}) {
  const L = { backend, downloaded: new Set(downloaded), jobs: [], calls: [], auth: [], up, loaded: [], hold: null, deleteError: null, deleteStatus: 409, busy: false, parked: 0, pullError: null, pullStatus: 503, realPause: false, installAnswer: null, slowCancel: 0, cancelling: 0, polls: 0, llama, sizes: {}, users: {}, hub: {}, hubCalls: [], variants: {}, levels: {}, files: {}, optionsError: null }
  const ids = ['Qwen3.8-Flash-Next-Halogen', 'Qwen4-35B-A3B-Halogen']
  L.fetch = async (url, init) => {
    if (url.startsWith('https://huggingface.co')) { L.hubCalls.push(url.slice(22)); const a = L.hub[url.slice(22)]; return a === undefined ? new Response('{}', { status: 404 }) : new Response(Buffer.isBuffer(a) ? a : JSON.stringify(a)) }
    if (!L.up) throw new TypeError('fetch failed')
    const p = new URL(url).pathname, body = init.body && JSON.parse(init.body)
    if (body) L.calls.push([p, body])
    const ok = (d, status = 200) => new Response(JSON.stringify(d), { status })
    L.auth.push(init.headers?.authorization ?? null)
    // Lemonade 2026.52.0, seen live: while it waits to unload a model under a running reply, health and the model list give no answer; the job list and system-info do.
    if (L.busy && (p === '/v1/health' || p === '/v1/models')) {
      L.parked++ // the request stays inside Lemonade until the reply has ended, whether or not the caller still waits
      await new Promise((ok, no) => { const t = setInterval(() => { if (!L.busy) { clearInterval(t); ok() } }, 5); t.unref?.(); init.signal?.addEventListener('abort', () => { clearInterval(t); no(Object.assign(new Error('timed out'), { name: 'TimeoutError' })) }) })
    }
    if (key && init.headers?.authorization !== `Bearer ${key}`) return ok({ error: 'Invalid or missing API key' }, 401)
    if (p === '/v1/health') return ok({ version, all_models_loaded: L.loaded.map((model_name) => ({ model_name, ...(L.status ? { status: L.status } : {}), ...(L.levels[model_name] ? { reasoning_effort_levels: L.levels[model_name] } : {}), ...(L.users['user.' + model_name] ? { recipe_options: { ctx_size: L.loadedSize ?? L.sizes['user.' + model_name] } } : {}) })) })
    if (p === '/v1/system-info') return ok({ 'Physical Memory': '121.21 GB', model_storage: { free_bytes: freeGB * 1e9, ...(path ? { path } : {}) }, devices: { amd_gpu: [{ available: true, name: 'gfx1151', virtual_mem_gb: gpu, vram_gb: 2 }] }, recipes: { halogen: { backends: { rocm: { state: L.backend, version: '1@x', message, action } } }, llamacpp: { default_backend: 'vulkan', backends: { vulkan: { state: L.llama, version: 'b13171', message: '', action: '' } } } } })
    // Lemonade hides the models until the engine is installed
    if (p === '/v1/models') return ok({ data: (['installed', 'update_available'].includes(L.backend) ? ids.map((id) => ({ id, size: 40, downloaded: L.downloaded.has(id), checkpoints: { main: `peonist-ai/${id.toLowerCase()}:weights.hgn` } })) : []).concat(Object.entries(L.users).map(([id, d]) => ({ id: id.slice(5), user_registered: true, checkpoints: d.checkpoints, downloaded: L.downloaded.has(id), ...(L.downloaded.has(id) ? L.more : {}) }))) })
    // As measured on 2026.52.0: a `user.` name with its definition registers, the lists name it without the `user.`, the size of a model that is gone cannot be set.
    if (p === '/v1/pull/variants') { const v = L.variants[new URL(url).searchParams.get('checkpoint')]; return v ? (v.error ? ok(v, 400) : ok(v)) : ok({ error: 'not found on Hugging Face' }, 404) }
    const at = /^\/v1\/models\/([^/]+)\/(options|files)$/.exec(p), named = at && decodeURIComponent(at[1])
    if (at?.[2] === 'files') return ok({ files: (L.files[named] ?? []).map((name) => ({ name })) })
    if (at) { if (L.optionsError) return ok({ error: L.optionsError }, 500); if (!L.users[named]) return ok({ error: { message: 'not found' } }, 404); if (body.ctx_size === null) delete L.sizes[named]; else L.sizes[named] = body.ctx_size; return ok({}) }
    if (p === '/v1/pull' && body.checkpoints) { if (!body.model_name.startsWith('user.')) return ok({ error: 'must use user.*' }, 400); L.users[body.model_name] = body }
    if (p === '/v1/downloads') { L.polls++; for (const j of L.jobs) if (j.stopping && --L.cancelling <= 0) { j.running = false; j.stopping = false } return ok(L.jobs.map(({ stopping, ...j }) => j)) }
    if (p === '/v1/pull' && L.pullError?.[body.model_name]) return ok({ error: L.pullError[body.model_name] }, L.pullStatus)
    if (p === '/v1/pull' && L.jobs.some((j) => j.id === 'model:' + body.model_name && j.running)) return ok({})
    if (p === '/v1/pull') { L.jobs = L.jobs.filter((j) => j.id !== 'model:' + body.model_name); L.jobs.push({ id: 'model:' + body.model_name, status: 'downloading', running: true, cumulative_bytes_downloaded: 1e9, total_download_size: 40e9 }); return ok({}) }
    if (p === '/v1/install') { if (L.installAnswer) return ok(L.installAnswer); const id = `backend:${body.recipe}:${body.backend}`; L.jobs = L.jobs.filter((j) => j.id !== id); L.jobs.push({ id, status: 'downloading', running: true }); return ok({}) }
    if (p === '/v1/downloads/control') {
      const j = L.jobs.find((x) => x.id === body.id)
      if (body.action === 'remove') L.jobs = L.jobs.filter((x) => x !== j)
      else if (!j) return ok({ error: 'Download not found' }, 404) // as Lemonade answers for a job it no longer knows
      else if (body.action === 'cancel' && L.slowCancel-- > 0) { j.status = 'cancelled'; j.stopping = true } // Lemonade: cancelled at once, running until the worker has stopped
      else if (body.action === 'pause' && L.realPause) j.status = 'paused' // Lemonade: paused at once, running until the worker has stopped
      else { j.running = false; j.status = body.action === 'pause' ? 'paused' : 'cancelled' }
      return ok({})
    }
    if (p === '/v1/delete') { if (L.hold) await L.hold; if (L.deleteError) return ok({ error: L.deleteError }, L.deleteStatus); L.downloaded.delete(body.model_name); delete L.users[body.model_name]; return ok({}) }
    if (p === '/v1/unload') { L.loaded = []; return ok({}) }
    return ok({ error: 'no route' }, 404)
  }
  L.finish = (id, status = 'completed') => { const j = L.jobs.find((x) => x.id === id); j.running = false; j.status = status; if (status === 'completed' && id.startsWith('model:')) L.downloaded.add(id.slice(6)); if (id.startsWith('backend') && status === 'completed') L[id.includes('llamacpp') ? 'llama' : 'backend'] = 'installed' }
  return L
}
export function fakeSettings(providers = {}) {
  return {
    providers,
    describe: () => [{ ns: 'llm-pi-ai', value: { providers } }],
    writes: 0, broken: null, sticky: [],
    mutate: async function (ns, ops) {
      assert.equal(ns, 'llm-pi-ai'); this.writes++
      if (this.broken) throw new Error(this.broken)
      for (const o of ops) {
        assert.equal(o.path[0], 'providers')
        if (o.op === 'unset') { if (!this.sticky.includes(o.path[1])) delete providers[o.path[1]] } // dsh keeps a value that another settings file also sets
        else if (o.path.length === 2) providers[o.path[1]] = o.value
        else providers[o.path[1]][o.path[2]] = o.value
      }
    },
  }
}
/** Credentials with a store and an environment; a stored value wins, as in dsh. */
export function fakeCredentials(env = {}) {
  const keys = {}
  return { keys, env, set: async (k, v) => { keys[k] = v }, resolve: async (k) => (k in keys ? { value: keys[k], source: 'store' } : k in env ? { value: env[k], source: 'env' } : undefined) }
}
export function fakeStore(saved = {}) {
  const S = { saved, load: () => S.saved, save: (o) => { S.saved = o } }
  return S
}
export const make = (o, p, extra = {}) => {
  const L = fake(o), settings = fakeSettings(p), credentials = extra.credentials ?? fakeCredentials(extra.env), store = extra.store ?? fakeStore(), book = extra.book ?? fakeStore(), lists = extra.lists ?? fakeStore(), logs = []
  return { L, settings, keys: credentials.keys, credentials, store, book, lists, logs, shelf: createShelf({ settings, credentials, base: extra.base ?? 'http://l', fetch: (u, i) => L.fetch(u, i), store, shelf: book, lists, ...(extra.scan ? { scan: extra.scan } : {}), log: (m) => logs.push(m), ...(extra.tick ? { tick: extra.tick } : {}), ...(extra.patience ? { patience: extra.patience } : {}), ...(extra.limit ? { limit: extra.limit } : {}), grace: extra.grace ?? 40, wait: extra.wait ?? 120 }) }
}
export const model = (s, key) => s.models.find((m) => m.key === key)
/** Hugging Face and Lemonade as they answer for one repo of GGUF files. */
export function publish(L, repo, { template = 'tools enable_thinking', max = 262144, versions = { Q4_K_M: 1.28e9, 'UD-Q4_K_XL': 1.34e9, Q8_0: 2.01e9 }, vision = null, labels = ['chat'], gated = false, header = true, ...more } = {}) {
  const base = repo.split('/')[1].replace(/-GGUF$/, ''), file = (v) => `${base}-${v}.gguf`, names = Object.keys(versions)
  L.hub[`/api/models/${repo}?blobs=true`] = { id: repo, gated, siblings: [...names.map((v) => ({ rfilename: file(v), size: versions[v] })), ...(vision ? [{ rfilename: 'mmproj-BF16.gguf', size: vision }] : [])], gguf: { context_length: max, chat_template: template } }
  if (header) L.hub[`/${repo}/resolve/main/${file(names[0])}`] = gguf('qwen35', { block_count: 24, embedding_length: 2048, 'attention.head_count': 8, 'attention.head_count_kv': 2, 'attention.key_length': 256, 'attention.value_length': 256, full_attention_interval: 4 })
  L.variants[repo] = { recipe: 'llamacpp', repo_kind: 'gguf', suggested_labels: labels, mmproj_files: vision ? ['mmproj-BF16.gguf'] : [], variants: names.map((name) => ({ name, primary_file: file(name), files: [file(name)], size_bytes: versions[name] })), ...more }
}
/** The start of a GGUF file with these fields. */
export function gguf(kind, fields) {
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }, u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
  const text = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)])
  const value = (v) => typeof v === 'string' ? [u32(8), text(v)] : Array.isArray(v) ? [u32(9), u32(typeof v[0] === 'boolean' ? 7 : 4), u64(v.length), ...v.map((x) => (typeof x === 'boolean' ? Buffer.from([+x]) : u32(x)))] : [u32(4), u32(v)]
  const all = [['general.architecture', kind], ...Object.entries(fields).map(([k, v]) => [`${kind}.${k}`, v])]
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(all.length), ...all.flatMap(([k, v]) => [text(k), ...value(v)])])
}
