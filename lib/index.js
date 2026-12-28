/** dsh-local-shelf, server half: talks to Lemonade and writes the picker entry. The page never reaches Lemonade itself. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CATALOG } from './catalog.js'
import { fileStore } from './store.js'

export const name = 'dsh-local-shelf'
export const inject = ['settings', 'credentials', 'webServer']

const PREFIX = '/local-shelf'
const GB = 1e9
const KEY = 'LEMONADE_API_KEY' // the name Lemonade reads its own key from
// Lemonade without a key still needs one in dsh, which refuses a provider that has none. dsh's stored keys win over
// the environment, so the placeholder gets a name of its own and never hides a real key that is set later.
const NO_KEY = 'LOCAL_SHELF_LEMONADE_KEY'
const OLDEST = [2026, 47, 1] // the first Lemonade with every field read here
const ENGINE = 'backend:halogen:rocm'
const HEALTH = '/v1/health', LIST = '/v1/models?show_all=true'

/** A failure the page shows as is. */
class Refusal extends Error {}
/** Lemonade wants an API key that dsh does not have. */
class NeedsKey extends Refusal {}
/** Lemonade did not answer at all. */
class Down extends Refusal {}
/** Lemonade answered with a server error, which can pass (it is starting, or loading a model). */
class Busy extends Refusal {}
/** This instance was disposed of. */
class Closed extends Error {}

// What the note file holds per model: 'engine' while the engine is installed first, 'model' until the download has
// ended, 'paused' while the download is held, 'remove' until Lemonade has deleted the files.
const STEPS = ['engine', 'model', 'paused', 'remove']
const BUSY_TRIES = 5 // server errors in a row before an install is given up

/** True when Lemonade's version is known and older than OLDEST. */
export function tooOld(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  if (!m) return false
  for (let i = 0; i < 3; i++) if (+m[i + 1] !== OLDEST[i]) return +m[i + 1] < OLDEST[i]
  return false
}
const ready = (state) => state === 'installed' || state === 'update_available'
/** Milliseconds until the next check: doubles while checks fail, at most a minute. */
export const backoff = (failures, tick) => Math.min(60000, tick * 2 ** Math.min(failures, 6))

// stdout carries dsh's answer in headless mode and its protocol with --json, ACP and the SDK, so lines go to stderr.
// A write to a closed stderr pipe (a tee that died) comes back as an 'error' event, which ends dsh when nobody listens.
// Listen only while a line of ours is on its way, so dsh's own writes behave as they do without this plugin.
const swallow = () => {}
let writing = 0
const written = () => { if (--writing === 0) process.stderr.off('error', swallow) }
function print(line) {
  if (writing++ === 0) process.stderr.on('error', swallow)
  // Node reports a failed write to the callback first and emits the error on the next tick, before any setImmediate.
  let once = () => { once = () => {}; setImmediate(written) }
  try { process.stderr.write(`${line}\n`, () => once()) } catch { once = () => {}; written() }
}

/** Notes that last as long as the process, for when no file is given. */
function memory() {
  let data = {}
  return { load: () => data, save: (next) => { data = next } }
}

export function createShelf({ settings, credentials, base, fetch = globalThis.fetch, catalog = CATALOG, log = () => {}, store = memory(), tick = 1500, patience = 120, grace = 3000, wait = 10000, stale = 300000 }) {
  const stopped = new Map() // model key -> why its install stopped, shown on the card until the next action
  const undeleted = new Map() // model key -> why its files could not be deleted, shown the same way
  const tries = new Map() // model key -> server errors in a row
  const locks = new Map() // model key -> the end of the work under way on that model
  const erasing = new Set() // model keys whose files are being deleted by this instance
  const freeing = new Set() // model keys Lemonade was asked to take out of memory
  const known = { health: null, list: null } // Lemonade's last answers, shown while it is too busy to give new ones
  const flights = new Map() // path -> the one request for it that is on its way
  const finishing = new Set() // model keys whose Remove from a former run is being taken up
  const pending = new Set()
  const unsaved = new Map() // model key -> a note (or null for none) that the file did not take
  let timer, ticking = false, kicked = false, failures = 0, lull = false, said, closed = false, leveled = false, rewrite, rewrites = 0

  /** Work on one model runs one piece at a time, so a Cancel never lands in the middle of a check that is starting its download. */
  function serial(key, fn) {
    const run = (locks.get(key) ?? Promise.resolve()).then(fn)
    locks.set(key, run.catch(() => {}))
    return run
  }
  /** One line per problem, not one per poll. */
  const tell = (line) => { if (line !== said) log(said = line) }
  // Someone is always waiting for these, so they keep the process alive; only the two background timers (the install
  // check and the retry of a note write) are unref'd.
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms) })

  // The note file is read every time, never kept: a second dsh on the same home (web and desktop, two terminals)
  // then sees a Cancel made in the first one.
  function notes() {
    let raw
    try { raw = store.load() } catch { raw = null }
    const all = new Map(Object.entries(raw ?? {}).filter(([key, at]) => catalog.some((m) => m.key === key) && STEPS.includes(at)))
    for (const [key, at] of unsaved) if (at) all.set(key, at); else all.delete(key)
    return all
  }
  const note = (key) => notes().get(key)
  /** When the file cannot be written (a full disk), the change is kept here and written with the next one that can be,
   *  so that Cancel and Remove still work and free the room. */
  function setNote(key, at) {
    if (closed) return
    const all = notes()
    if (at) all.set(key, at); else all.delete(key)
    try {
      store.save(Object.fromEntries(all))
      unsaved.clear()
      rewrites = 0
    } catch (e) {
      unsaved.set(key, at ?? null)
      tell(`could not write down the installs under way: ${e.message}`)
      again()
    }
  }
  /** Writes what the file did not take. Without this a Cancel on a full disk would be forgotten at the next start. */
  function flush() {
    if (closed || !unsaved.size) return
    try {
      store.save(Object.fromEntries(notes()))
      unsaved.clear()
      rewrites = 0
    } catch { again() }
  }
  function again() {
    if (closed || rewrite) return
    rewrite = setTimeout(() => { rewrite = undefined; flush() }, backoff(rewrites++, 4 * tick))
    rewrite.unref?.()
  }
  const key = async () => { try { return (await credentials.resolve(KEY))?.value || null } catch { return null } }

  /** One call to Lemonade. `timeout` 0 sets no limit here; Node itself gives up after five minutes without an answer. */
  async function api(path, body, timeout = 10000) {
    if (closed) throw new Closed('stopped')
    const k = await key()
    let res
    try {
      res = await fetch(base + path, {
        ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}),
        headers: { ...(k ? { authorization: `Bearer ${k}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      })
    } catch (e) { throw new Down(e?.name === 'TimeoutError' ? 'Lemonade did not answer in time' : 'Lemonade is not answering') }
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) throw new NeedsKey('Lemonade asks for an API key')
    const said = typeof data.error === 'string' ? data.error : data.error?.message ?? `Lemonade answered ${res.status}`
    if (res.status >= 500) throw new Busy(said)
    if (!res.ok) throw new Refusal(said)
    return data
  }
  /** Lemonade can be asked again later: it is down, slow, or waiting for a key. */
  const later = (e) => e instanceof Down || e instanceof NeedsKey
  const route = (m) => `local-${m.key}`
  const job = (jobs, id) => jobs.find((j) => j.id === id)
  // Lemonade's job states are downloading, paused, cancelled, completed and error. A job it was told to pause or
  // cancel carries the new state at once and `running: true` until its worker has stopped.
  const held = (j) => j?.status === 'paused'
  const going = (j) => j?.status === 'downloading'
  const has = (list, m) => list.data?.some((r) => r.id === m.lemonade && r.downloaded === true) ?? false
  /**
   * Health and the model list. While Lemonade waits to unload a model under a running reply it answers neither, and a
   * request the caller gives up on still waits inside Lemonade and takes one of its worker threads until the reply has
   * ended. So there is never more than one request for each on its way: every caller waits for that one, at most `wait`
   * ms from when it was sent.
   */
  function shared(path, wait) {
    let flight = flights.get(path)
    // A request that has not come back in five minutes will not (Node gives up then by itself, another fetch plugin may not).
    if (flight && Date.now() - flight.since > stale) flight = undefined
    if (!flight) {
      const request = api(path, null, 0)
      flight = { request, since: Date.now() }
      flights.set(path, flight)
      request.then((answer) => { known[path === HEALTH ? 'health' : 'list'] = answer }, () => {}).finally(() => { if (flights.get(path) === flight) flights.delete(path) })
    }
    let timer
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Down('Lemonade did not answer in time')), Math.max(0, wait - (Date.now() - flight.since))) })
    return Promise.race([flight.request, late]).finally(() => clearTimeout(timer))
  }
  const models = () => shared(LIST, wait)
  const find = (key) => {
    const m = typeof key === 'string' && catalog.find((x) => x.key === key)
    if (!m) throw new Refusal('Unknown model')
    return m
  }
  const providers = () => settings.describe({ redactSecrets: true }).find((d) => d.ns === 'llm-pi-ai')?.value?.providers ?? {}
  const inPicker = (m) => Object.hasOwn(providers(), route(m))
  /** True when a picker entry points at this Lemonade, however its address is written. */
  const here = (entry) => { const plain = (url) => address(url).replace('//localhost', '//127.0.0.1'); return Boolean(entry?.baseURL) && plain(entry.baseURL) === plain(base) }

  /** The key reference a picker entry has to name right now; stores the placeholder when that is the one. */
  async function keyRef() {
    if (await key()) return KEY
    const there = await Promise.resolve().then(() => credentials.resolve(NO_KEY)).catch(() => null)
    if (!there && !closed) await Promise.resolve().then(() => credentials.set(NO_KEY, 'local')).catch(() => {})
    return NO_KEY
  }
  /** Points the entries written here at the key dsh has now, and adds the level 0.1.0 left out. Everything else in an entry stays as the user left it. */
  async function renew() {
    try {
      const current = providers()
      const ours = catalog.filter((m) => Object.hasOwn(current, route(m)) && here(current[route(m)]))
      if (!ours.length) return
      const ref = await keyRef()
      const ops = ours.filter((m) => current[route(m)].apiKeyEnv !== ref).map((m) => ({ op: 'set', path: ['providers', route(m), 'apiKeyEnv'], value: ref }))
      if (ops.length && !closed) await settings.mutate('llm-pi-ai', ops)
    } catch (e) { tell(`could not update the key of the picker entries: ${e.message}`) }
    await level()
  }
  /** 0.1.0 wrote the Qwen4 entry without a level, and dsh then turns thinking off. Looked at once per start, so that a level taken out by hand later stays out. */
  async function level() {
    const m = catalog.find((x) => x.key === 'qwen4-35b')
    if (leveled || closed || !m) return
    try {
      const entry = providers()[route(m)], value = m.provider.reasoning
      if (!here(entry)) return
      leveled = true
      if (entry.reasoning !== undefined) return
      // dsh refuses every message to a model that does not offer the level, so each model of the entry has to.
      if (!entry.models?.length || !entry.models.every((x) => x.reasoningEfforts?.[value])) return
      await settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', route(m), 'reasoning'], value }])
    } catch (e) { tell(`could not turn on thinking for ${m.name}: ${e.message}`) }
  }

  function progress(j) {
    if (!j) return null
    const total = j.total_download_size || j.bytes_total || 0
    const done = Math.min(total || Infinity, j.cumulative_bytes_downloaded || 0)
    return { status: j.status, running: j.running, done, total, error: j.error ?? null }
  }

  async function state() {
    await renew()
    let jobs
    try {
      jobs = await api('/v1/downloads', null, grace)
    } catch (e) {
      const all = notes(), models = catalog.map((m) => view(m, { at: all.get(m.key) }))
      // The job list is the one call every Lemonade this page works with has: one that says no to it is from before 10.6.
      if (e instanceof Refusal && !later(e) && !(e instanceof Busy)) return { server: { ok: true, busy: false, known: false, base, version: null, tooOld: true, oldest: OLDEST.join('.') }, models }
      return { server: { ok: false, base, needsKey: e instanceof NeedsKey }, models }
    }
    // While Lemonade waits to unload a model under a running reply, its health check and its model list give no answer
    // at all, for as long as the reply takes; the job list and system-info answer at once (seen on 2026.52.0). That is
    // "busy", and the cards then keep what was known.
    const quiet = (e) => { if (e instanceof Down) return null; throw e }
    const [fresh, listed, info] = await Promise.all([shared(HEALTH, grace).catch(quiet), shared(LIST, grace).catch(quiet), api('/v1/system-info')])
    const busy = !fresh || !listed
    const health = fresh ?? known.health ?? {}, list = listed ?? known.list ?? { data: [] }
    for (const [key, at] of notes()) {
      if (at === 'remove') finishRemove(find(key)) // left by a dsh that was closed in the middle
      if (at !== 'paused' || !listed) continue
      const m = find(key), j = job(jobs, 'model:' + m.lemonade)
      // A held download that runs again was resumed in Lemonade's own app; one that is complete ended in spite of the pause.
      if (going(j) || ((!j || j.status === 'completed') && has(list, m))) setNote(key, 'model')
    }
    schedule()
    const all = notes()
    const backend = info.recipes?.halogen?.backends?.rocm ?? {}
    const engineJob = progress(job(jobs, ENGINE))
    const gpu = info.devices?.amd_gpu?.find((g) => g.available)
    const system = {
      memoryGB: parseFloat(info['Physical Memory']) || 0,
      gpuMemoryGB: gpu ? Math.max(gpu.virtual_mem_gb || 0, gpu.vram_gb || 0) : 0,
      gpu: gpu?.name ?? null,
      freeGB: (info.model_storage?.free_bytes ?? 0) / GB,
    }
    const engine = {
      state: backend.state ?? 'unsupported', message: backend.message || null, action: backend.action || null,
      version: backend.version?.split('@')[0] ?? null, license: backend.project_url ?? null, job: engineJob,
    }
    const current = providers()
    const rows = new Map((list.data ?? []).map((r) => [r.id, r]))
    const loaded = new Set((health.all_models_loaded ?? []).map((r) => r.model_name))
    return {
      server: { ok: true, busy, known: Boolean(listed ?? known.list), base, version: health.version ?? null, tooOld: tooOld(health.version), oldest: OLDEST.join('.') }, system, engine,
      models: catalog.map((m) => view(m, { at: all.get(m.key), row: rows.get(m.lemonade), job: progress(job(jobs, 'model:' + m.lemonade)), loaded: loaded.has(m.lemonade), entry: current[route(m)], system, engine, busy })),
    }
  }

  function view(m, { at = null, row, job, loaded = false, entry = providers()[route(m)], system, engine, busy = false }) {
    const picker = here(entry)
    const downloaded = row?.downloaded === true
    const downloadGB = row?.size ?? m.downloadGB
    const left = downloadGB - (job?.done ?? 0) / GB
    // Without its engine Lemonade lists no models, also those on disk. One that was added here is most likely still there,
    // and Lemonade itself checks the room before it downloads.
    const likely = Boolean(picker && system && !busy && !row && !ready(engine.state))
    const problem = !system || downloaded || busy ? null // a busy Lemonade says nothing about this model, so nothing is judged
      : engine.state === 'unsupported' ? 'This computer cannot run it: the engine needs an AMD Strix Halo chip and Linux.'
      : engine.state === 'action_required' ? 'The engine needs a manual step first.'
      : system.gpuMemoryGB && system.gpuMemoryGB < m.memoryGB ? `Needs ${m.memoryGB} GB of memory for the GPU; this computer allows ${Math.floor(system.gpuMemoryGB)} GB.`
      // A held download has files on disk that Lemonade may no longer report, so its room is not counted again.
      : at !== 'paused' && !likely && system.freeGB < left + 5 ? `Needs ${Math.ceil(left + 5)} GB of free disk space; ${Math.floor(system.freeGB)} GB is free.`
      : null
    return {
      key: m.key, name: m.name, summary: m.summary, downloadGB, memoryGB: m.memoryGB, tokensPerSecond: m.tokensPerSecond, vision: m.vision, contextWindow: m.contextWindow,
      downloaded, loaded, inPicker: picker, elsewhere: entry && !picker ? entry.baseURL ?? null : null, likely, problem, job: job?.status === 'completed' ? null : job, step: at === 'remove' ? null : at, waitingForEngine: at === 'engine',
      // Only when Lemonade lists the model and says it is not downloaded. While Lemonade is down or hides the models, nothing is known.
      filesGone: Boolean(picker && !at && system && !busy && ready(engine.state) && row && !downloaded && !job?.running),
      stopped: stopped.get(m.key) ?? null, freeing: freeing.has(m.key), removing: at === 'remove', removeError: undeleted.get(m.key) ?? null,
    }
  }

  async function addToPicker(m) {
    const old = providers()[route(m)]
    if (old?.models?.some((x) => x.id === m.lemonade)) {
      // The entry is there, perhaps with the address Lemonade had before: what the user changed in it stays.
      const set = (field, value) => ({ op: 'set', path: ['providers', route(m), field], value })
      const ops = [set('baseURL', `${base}/v1`), set('apiKeyEnv', await keyRef())]
      if (closed) throw new Closed('stopped')
      return settings.mutate('llm-pi-ai', ops)
    }
    const { model, ...profile } = m.provider
    const value = {
      displayName: `${m.name} (local)`, api: 'openai-completions', baseURL: `${base}/v1`, apiKeyEnv: await keyRef(), ...profile,
      models: [{ id: m.lemonade, name: `${m.name} · local`, contextWindow: m.contextWindow, ...model }],
    }
    if (closed) throw new Closed('stopped')
    // One path, so the other providers in the dictionary stay as they are.
    await settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', route(m)], value }])
  }
  async function takeOut(m) {
    if (!inPicker(m)) return
    if (closed) throw new Closed('stopped')
    await settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', route(m)] }])
    // dsh answers an unset of a value that another settings file also sets by keeping that one, without an error.
    if (inPicker(m)) throw new Refusal('It is also set in another settings file, so it cannot be taken out of the model picker here. Take it out there first.')
  }

  const pull = (m) => api('/v1/pull', { model_name: m.lemonade, stream: true, subscribe: false })
  async function installEngine() {
    const r = await api('/v1/install', { recipe: 'halogen', backend: 'rocm', stream: true, subscribe: false }, 30000)
    if (r.action) throw new Refusal(`The engine needs a manual step first: ${r.action}`)
  }
  /** Lemonade ignores a new start of a job that is still winding down after a pause or a cancel, so wait until it has stopped. */
  async function wound(id) {
    for (let i = 0; i < 40; i++) {
      const j = job(await api('/v1/downloads'), id)
      if (!(j?.running && !going(j))) return
      await sleep(250)
    }
  }

  /**
   * One model's install, one step forward: the engine first, then the download, then the picker entry. Lemonade keeps its
   * job list in memory, so a job that is gone means Lemonade restarted (or the job was taken off its list): the step is
   * asked for again and Lemonade goes on from the files it has. Answers 'held' when it waits for an engine job that is paused.
   */
  async function one(key) {
    const at = note(key)
    if (closed || (at !== 'engine' && at !== 'model')) return
    const m = find(key)
    let facts
    const look = async () => (facts ??= await Promise.all([api('/v1/system-info'), models()]))
    try {
      const jobs = await api('/v1/downloads')
      const next = await (async () => {
        // The note can have changed while Lemonade was asked: a Cancel in a second dsh on the same home. Then nothing is started.
        const still = () => note(key) === at
        if (at === 'engine') {
          const engine = job(jobs, ENGINE)
          if (held(engine)) return 'held' // Resume on the card starts it again; so does Lemonade's own app
          if (engine?.running) return
          if (engine && engine.status !== 'completed') return setNote(key) // the page shows the engine job's error
          const [info, list] = await look()
          if (!still()) return
          if (!engine) {
            const state = info.recipes?.halogen?.backends?.rocm?.state
            if (state === 'installable' || state === 'update_required') return installEngine()
            if (!ready(state)) return setNote(key) // the page shows what Lemonade says about the engine
          }
          if (has(list, m)) { await addToPicker(m); return setNote(key) }
          // The note says `model` only once Lemonade has taken the pull, so that a job of the model from before
          // this install (a failed earlier try, still on the list) is never taken for this one.
          await pull(m)
          return setNote(key, 'model')
        }
        const j = job(jobs, 'model:' + m.lemonade)
        if (held(j)) return setNote(key, 'paused')
        if (j?.running) return
        if (j && j.status !== 'completed') return setNote(key) // failed: the page shows why. Cancelled (in Lemonade's own app): there is nothing more to do
        const here = Boolean(j) || has((await look())[1], m)
        if (!still()) return
        if (!here) return pull(m)
        await addToPicker(m)
        setNote(key)
      })()
      tries.delete(key)
      return next
    } catch (e) {
      if (closed) return
      if (later(e)) { tries.delete(key); throw e }
      const n = (tries.get(key) ?? 0) + 1
      if (e instanceof Busy && n < BUSY_TRIES) { tries.set(key, n); throw e }
      tries.delete(key)
      setNote(key)
      stopped.set(key, `The install stopped: ${e.message}`)
      tell(`the install of ${m.name} stopped: ${e.message}`)
    }
  }
  const following = () => [...notes()].filter(([, at]) => at === 'engine' || at === 'model').map(([key]) => key)
  /** Moves every install forward by one step. The two models do not wait for each other, and trouble with one does not hold up the other. */
  async function advance() {
    if (closed) return
    const keys = following()
    if (!keys.length) return
    let trouble
    const ends = await Promise.all(keys.map((key) => serial(key, () => one(key)).catch((e) => { trouble ??= e })))
    lull = !trouble && ends.every((end) => end === 'held')
    if (trouble) throw trouble
  }
  function schedule() {
    if (closed || timer || !following().length) return
    timer = setTimeout(async () => {
      ticking = true
      try {
        await advance()
        failures = 0
        if (said?.startsWith('install check failed')) said = undefined // the next outage is worth a line again
      } catch (e) { failures++; tell(`install check failed: ${e.message}`) }
      if (kicked) { kicked = false; lull = false; failures = 0 } // an Install came in meanwhile
      ticking = false
      timer = undefined
      schedule()
    }, lull ? 20 * tick : backoff(failures, tick)) // a paused engine job is looked at twice a minute
    timer.unref?.()
  }

  /**
   * Asks Lemonade to delete a model's files until it has answered. Lemonade lets a running reply end first, which can
   * take longer than the five minutes Node waits for an answer, and it may be stopped just now: both are asked again.
   */
  function erase(m) {
    if (erasing.has(m.key)) return
    erasing.add(m.key)
    const work = (async () => {
      const failed = (e) => { undeleted.set(m.key, e.message); tell(`the files of ${m.name} were not deleted: ${e.message}`) }
      let refused = 0 // Lemonade answers a delete it cannot do (a locked file, no permission) with a server error, each time
      for (let n = 0; !closed && note(m.key) === 'remove'; n++) {
        try { await api('/v1/delete', { model_name: m.lemonade }, 0); break } catch (e) {
          if (closed) return // the note stays, and the next start asks again
          refused = e instanceof Busy ? refused + 1 : 0
          if (refused >= BUSY_TRIES) { failed(e); break }
          // Another refusal can mean that an earlier try went through: then the model is gone and all is well.
          const there = later(e) || e instanceof Busy ? null : await models().then((list) => has(list, m), () => null)
          if (there === false) break
          if (there) { failed(e); break }
          await sleep(backoff(n, 4 * tick))
        }
      }
      if (note(m.key) === 'remove') setNote(m.key)
      flush()
    })()
    pending.add(work)
    work.finally(() => { erasing.delete(m.key); pending.delete(work) })
  }

  /** A Remove that a former run, or a dsh that was closed, left in the note file: the entry goes out again if it is back, then the files. */
  function finishRemove(m) {
    if (erasing.has(m.key) || finishing.has(m.key)) return
    finishing.add(m.key)
    // By the time its turn comes, the Remove that wrote the note may have failed and taken the note back.
    const work = serial(m.key, async () => { if (note(m.key) !== 'remove') return false; await takeOut(m); return true })
      .then((go) => { if (go) erase(m) }, (e) => { setNote(m.key); tell(`${m.name} was not removed: ${e.message}`) })
    pending.add(work)
    work.finally(() => { finishing.delete(m.key); pending.delete(work) })
  }

  /** The state an action decides on. A Lemonade that is down or busy cannot be decided on. */
  async function sure() {
    const s = await state()
    if (!s.server.ok) throw new Refusal(s.server.needsKey ? 'Lemonade asks for an API key' : 'Lemonade is not running')
    if (s.server.tooOld) throw new Refusal(`Update Lemonade to ${s.server.oldest} or later first`)
    if (s.server.busy) throw new Refusal('Lemonade is busy right now: it waits for a running reply to end. Try again in a moment.')
    return s
  }

  const actions = {
    async install(m) {
      const s = await sure()
      const v = s.models.find((x) => x.key === m.key)
      if (v.problem) throw new Refusal(v.problem)
      if (v.downloaded) { await addToPicker(m); return setNote(m.key) }
      const before = note(m.key)
      if (before !== 'paused') {
        // The room is checked per model; a second download must also fit beside the first.
        const room = (x) => (x.likely ? 0 : x.downloadGB - (x.job?.done ?? 0) / GB)
        const others = s.models.filter((x) => x.key !== m.key && !x.downloaded && (x.step || x.job?.running)).reduce((sum, x) => sum + room(x), 0)
        if (others && s.system.freeGB < room(v) + others + 5) throw new Refusal(`The disk has room for only one of the two downloads at a time: ${Math.floor(s.system.freeGB)} GB is free.`)
      }
      const at = ready(s.engine.state) ? 'model' : 'engine'
      setNote(m.key, at)
      try {
        await wound(at === 'model' ? 'model:' + m.lemonade : ENGINE)
        if (at === 'model') await pull(m); else await installEngine()
      } catch (e) { setNote(m.key, before); throw e }
      failures = 0
      lull = false
      if (ticking) kicked = true // the check under way sets the next one itself
      else { clearTimeout(timer); timer = undefined } // a slow wait for a paused engine ends here
      schedule()
    },
    /** The Cancel of an install that only waits for the engine. When the download has started meanwhile, it does nothing: that Cancel asks first. */
    async unqueue(m) { if (note(m.key) === 'engine') setNote(m.key) },
    async pause(m) {
      const id = 'model:' + m.lemonade
      await api('/v1/downloads/control', { id, action: 'pause' })
      // Lemonade also says yes to the pause of a job that has just failed or ended; only a held job makes a held install.
      if (note(m.key) === 'model' && held(job(await api('/v1/downloads'), id))) setNote(m.key, 'paused')
    },
    async cancel(m) {
      const before = note(m.key)
      if (before === 'engine') return setNote(m.key) // the engine is left alone; only the model no longer follows it
      const id = 'model:' + m.lemonade
      const [jobs, list] = await Promise.all([api('/v1/downloads'), models()])
      let j = job(jobs, id)
      // The page can be a moment behind: when the download has ended by now, there is nothing to cancel and nothing is deleted.
      if ((!j || j.status === 'completed') && has(list, m)) return setNote(m.key)
      setNote(m.key)
      // Lemonade answers "Download not found" for a job it no longer knows, after a restart for one. The files can still be there.
      const control = (action) => api('/v1/downloads/control', { id, action }).catch((e) => { if (later(e) || e instanceof Busy) throw e })
      if (j) {
        try { await control('cancel') } catch (e) { setNote(m.key, before); throw e } // Lemonade did not take it: the download is still followed
        // From here on Lemonade has cancelled. Whatever goes wrong now, the install is at most held, never followed again by itself.
        const hold = () => { if (before) setNote(m.key, 'paused') }
        try {
          for (let i = 0; i < patience && (j = job(await api('/v1/downloads'), id))?.running; i++) await sleep(250)
        } catch (e) { hold(); throw e }
        if (j?.running) {
          // Taking the job off the list or deleting under a worker that still writes would leave files nobody knows about.
          hold()
          throw new Refusal('Lemonade is still stopping the download. Press Cancel again in a moment.')
        }
        if (j?.status === 'completed') return // the end of the download came first, and Lemonade lets it win
      }
      try {
        await control('remove')
        // Partial files only, and only when Lemonade says so: a model it lists as complete (an update was being pulled
        // over it) stays, and so does one it does not list at all (it hides the models while the engine is not installed).
        const row = (await models()).data?.find((r) => r.id === m.lemonade)
        if (row?.downloaded === false) await api('/v1/delete', { model_name: m.lemonade }, 60000)
        else if (!row) throw new Refusal('Lemonade does not list the model right now, so files of it that may be left were not deleted')
      } catch (e) {
        undeleted.set(m.key, e.message)
        tell(`the partial files of ${m.name} were not deleted: ${e.message}`)
      }
      flush() // the delete may just have made the room the note file needed
    },
    async add(m) {
      const v = (await sure()).models.find((x) => x.key === m.key)
      if (!v.downloaded) throw new Refusal('Download the model first')
      await addToPicker(m)
      setNote(m.key)
    },
    /** For an entry whose files are gone: a message to it would make Lemonade download the model again. */
    async forget(m) {
      const v = (await sure()).models.find((x) => x.key === m.key)
      if (!v.inPicker) return
      if (!v.filesGone) throw new Refusal('Its files are still there, or Lemonade cannot say right now')
      await takeOut(m)
    },
    /** Lemonade lets a running reply end before it unloads, which can take minutes: asked in the background, shown on the card meanwhile. */
    async unload(m) {
      if (freeing.has(m.key)) return
      freeing.add(m.key)
      const work = api('/v1/unload', { model_name: m.lemonade }, 0).catch(async (e) => {
        // No answer is no verdict: Lemonade may still be waiting for the reply. The card shows whether the model is in memory.
        if (closed || later(e)) return
        // A refusal for a model that is out of memory by now is the answer to a second click, or to a request Node gave up on.
        // Asked anew, because a request already on its way may be about to run out of time. When Lemonade cannot say, nothing is claimed.
        const still = await api(HEALTH, null, wait).then((h) => (h.all_models_loaded ?? []).some((r) => r.model_name === m.lemonade), () => false)
        if (still && !closed) stopped.set(m.key, `The memory could not be freed: ${e.message}`)
      })
      pending.add(work)
      work.finally(() => { freeing.delete(m.key); pending.delete(work) })
    },
    /** The picker entry goes first, so that a stop in the middle never leaves an entry without files. */
    async remove(m) {
      const s = await sure()
      const v = s.models.find((x) => x.key === m.key)
      if (v.job?.running || v.job?.status === 'paused') throw new Refusal('A download of it is under way. Stop that first.')
      if (!v.downloaded) throw new Refusal('It is not downloaded')
      const before = note(m.key)
      setNote(m.key, 'remove')
      try { await takeOut(m) } catch (e) {
        setNote(m.key, before)
        throw e instanceof Refusal ? e : new Refusal(`It could not be taken out of the model picker: ${e.message}`)
      }
      erase(m)
    },
  }

  return {
    state,
    advance,
    async act(action, key) {
      if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw new Refusal('Unknown action')
      const m = find(key)
      await serial(m.key, async () => {
        if (note(m.key) === 'remove') throw new Refusal('It is being removed')
        stopped.delete(m.key)
        undeleted.delete(m.key)
        tries.delete(m.key)
        await actions[action](m)
      })
      return state()
    },
    /** Goes on with what a former run of dsh left unfinished: installs, and deletes that were asked for. */
    resume() {
      renew()
      for (const [key, at] of notes()) if (at === 'remove') finishRemove(find(key))
      schedule()
    },
    /** Ends when the work going on in the background has ended. */
    async settled() { await Promise.all(locks.values()); while (pending.size) await Promise.all(pending) },
    dispose() {
      flush() // one last try for a note the file did not take, or a Cancel would be forgotten
      closed = true
      clearTimeout(timer)
      clearTimeout(rewrite)
      timer = rewrite = undefined
    },
  }
}

const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }

async function readJson(req) {
  let text = ''
  for await (const chunk of req) { text += chunk; if (text.length > 4096) throw new Refusal('Request too large') }
  try { return JSON.parse(text) } catch { throw new Refusal('Invalid request') }
}

/** Lemonade's address without a trailing slash and without the `/v1` or `/api/v1` its own docs print after it. */
export const address = (given) => (given || 'http://127.0.0.1:13305').replace(/\/+$/, '').replace(/(\/api)?\/v\d+$/, '')

export function apply(ctx, config = {}) {
  const base = address(config?.lemonadeUrl ?? process.env.LOCAL_SHELF_LEMONADE_URL)
  const file = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'state', 'dsh-local-shelf', 'installs.json')
  const shelf = createShelf({ settings: ctx.settings, credentials: ctx.credentials, base, store: fileStore(file), log: (m) => print(`local-shelf: ${m}`) })
  const guard = (fn) => async (req, res, peer) => {
    // dsh 0.3 and later let a request in only with a login and pass it on as `peer`. dsh 0.2 has no login for
    // plugin routes: there anyone on this computer could start a download or delete a model, so nothing is served.
    if (!peer) return send(res, 403, { error: 'This page needs dsh 0.3 or later' })
    try { send(res, 200, await fn(req)) } catch (e) { send(res, e instanceof Refusal ? 409 : 502, { error: e.message }) }
  }
  ctx.effect(() => {
    const off = [
      ctx.webServer.register({ kind: 'exact', path: PREFIX + '/state', handler: guard(() => shelf.state()) }),
      ctx.webServer.register({
        kind: 'exact', path: PREFIX + '/act',
        handler: guard(async (req) => {
          // A JSON body cannot be sent from another site without a preflight, which dsh does not answer.
          if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Refusal('Invalid request')
          const body = await readJson(req)
          if (typeof body?.action !== 'string' || typeof body?.key !== 'string') throw new Refusal('Invalid request')
          return shelf.act(body.action, body.key)
        }),
      }),
    ]
    shelf.resume()
    return () => { for (const f of off) f(); shelf.dispose() }
  }, 'local-shelf: routes')
}
