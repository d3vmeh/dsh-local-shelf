import assert from 'node:assert/strict'
import { createShelf } from '../lib/index.js'

/** A small Lemonade: the endpoints the plugin uses, with jobs the test moves by hand. */
export function fake({ backend = 'installed', downloaded = [], gpu = 110, freeGB = 500, up = true, version = 't', key = null, message = '', action = '' } = {}) {
  const L = { backend, downloaded: new Set(downloaded), jobs: [], calls: [], auth: [], up, loaded: [], hold: null, deleteError: null, deleteStatus: 409, busy: false, parked: 0, pullError: null, pullStatus: 503, realPause: false, installAnswer: null, slowCancel: 0, cancelling: 0, polls: 0 }
  const ids = ['Qwen3.8-Flash-Next-Halogen', 'Qwen4-35B-A3B-Halogen']
  L.fetch = async (url, init) => {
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
    if (p === '/v1/health') return ok({ version, all_models_loaded: L.loaded.map((model_name) => ({ model_name })) })
    if (p === '/v1/system-info') return ok({ 'Physical Memory': '121.21 GB', model_storage: { free_bytes: freeGB * 1e9 }, devices: { amd_gpu: [{ available: true, name: 'gfx1151', virtual_mem_gb: gpu, vram_gb: 2 }] }, recipes: { halogen: { backends: { rocm: { state: L.backend, version: '1@x', message, action } } } } })
    // Lemonade hides the models until the engine is installed
    if (p === '/v1/models') return ok({ data: ['installed', 'update_available'].includes(L.backend) ? ids.map((id) => ({ id, size: 40, downloaded: L.downloaded.has(id) })) : [] })
    if (p === '/v1/downloads') { L.polls++; for (const j of L.jobs) if (j.stopping && --L.cancelling <= 0) { j.running = false; j.stopping = false } return ok(L.jobs.map(({ stopping, ...j }) => j)) }
    if (p === '/v1/pull' && L.pullError?.[body.model_name]) return ok({ error: L.pullError[body.model_name] }, L.pullStatus)
    if (p === '/v1/pull' && L.jobs.some((j) => j.id === 'model:' + body.model_name && j.running)) return ok({})
    if (p === '/v1/pull') { L.jobs = L.jobs.filter((j) => j.id !== 'model:' + body.model_name); L.jobs.push({ id: 'model:' + body.model_name, status: 'downloading', running: true, cumulative_bytes_downloaded: 1e9, total_download_size: 40e9 }); return ok({}) }
    if (p === '/v1/install') { if (L.installAnswer) return ok(L.installAnswer); L.jobs = L.jobs.filter((j) => j.id !== 'backend:halogen:rocm'); L.jobs.push({ id: 'backend:halogen:rocm', status: 'downloading', running: true }); return ok({}) }
    if (p === '/v1/downloads/control') {
      const j = L.jobs.find((x) => x.id === body.id)
      if (body.action === 'remove') L.jobs = L.jobs.filter((x) => x !== j)
      else if (!j) return ok({ error: 'Download not found' }, 404) // as Lemonade answers for a job it no longer knows
      else if (body.action === 'cancel' && L.slowCancel-- > 0) { j.status = 'cancelled'; j.stopping = true } // Lemonade: cancelled at once, running until the worker has stopped
      else if (body.action === 'pause' && L.realPause) j.status = 'paused' // Lemonade: paused at once, running until the worker has stopped
      else { j.running = false; j.status = body.action === 'pause' ? 'paused' : 'cancelled' }
      return ok({})
    }
    if (p === '/v1/delete') { if (L.hold) await L.hold; if (L.deleteError) return ok({ error: L.deleteError }, L.deleteStatus); L.downloaded.delete(body.model_name); return ok({}) }
    if (p === '/v1/unload') { L.loaded = []; return ok({}) }
    return ok({ error: 'no route' }, 404)
  }
  L.finish = (id, status = 'completed') => { const j = L.jobs.find((x) => x.id === id); j.running = false; j.status = status; if (status === 'completed' && id.startsWith('model:')) L.downloaded.add(id.slice(6)); if (id.startsWith('backend') && status === 'completed') L.backend = 'installed' }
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
  const L = fake(o), settings = fakeSettings(p), credentials = extra.credentials ?? fakeCredentials(extra.env), store = extra.store ?? fakeStore(), logs = []
  return { L, settings, keys: credentials.keys, credentials, store, logs, shelf: createShelf({ settings, credentials, base: extra.base ?? 'http://l', fetch: (u, i) => L.fetch(u, i), store, log: (m) => logs.push(m), ...(extra.tick ? { tick: extra.tick } : {}), ...(extra.patience ? { patience: extra.patience } : {}), grace: extra.grace ?? 40, wait: extra.wait ?? 120 }) }
}
export const model = (s, key) => s.models.find((m) => m.key === key)
