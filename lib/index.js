/** dsh-local-shelf, server half: talks to Lemonade and writes the picker entry. The page never reaches Lemonade itself. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { check, keyOf, levelsFor, maxTokensFor, thinkingOf, toModel, untouched } from './added.js'
import { CATALOG } from './catalog.js'
import { largeFiles, readable } from './disk.js'
import { Refusal, chooseVersions, createHub, family, memoryFor, modelFacts, partByName, readLink, usual } from './hub.js'
import { DAY, GROUPS, ROWS, bestOf, candidates, checkEntry } from './popular.js'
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
const HALOGEN = { recipe: 'halogen', backend: 'rocm' }
const ALONG = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'tokenizer.model'] // Lemonade fetches these with a model and does not list them
const HEALTH = '/v1/health', LIST = '/v1/models?show_all=true'
const ELSEWHERE = 'It is already in your model picker, set up outside this page'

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

export function createShelf({ settings, credentials, base, fetch = globalThis.fetch, catalog = CATALOG, alreadyHere = [], log = () => {}, store = memory(), shelf = memory(), lists = memory(), scan = largeFiles, see = readable, tick = 1500, patience = 120, grace = 3000, wait = 10000, stale = 300000, limit = 45000 }) {
  const hub = createHub(fetch)
  const building = new Map() // 'normal' or 'uncensored' -> the list that is being put together
  const tried = new Map() // added model key -> what `align` wrote last, as long as it has not stuck
  const blocked = new Set() // model keys whose folder holds files of another program, found by the last Remove
  const dropped = new Set() // added models taken off the list while the file could not be written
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
  const missing = new Set() // names in `alreadyHere` the picker does not have, each logged once
  const unsaved = new Map() // model key -> a note (or null for none) that the file did not take
  let timer, ticking = false, kicked = false, failures = 0, lull = false, said, closed = false, leveled = false, rewrite, rewrites = 0, listen, writes = Promise.resolve()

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

  /** The models the user added, read from their file every time like the notes. */
  function added(raw) {
    try { raw ??= shelf.load() } catch { raw = null }
    const out = []
    for (const [key, r] of Object.entries(raw ?? {})) { const good = !dropped.has(key) && check(key, r); if (good) out.push(toModel(key, good)) }
    return out
  }
  const every = () => [...catalog, ...added()]
  const tested = catalog.map((m) => m.key)
  // Each one is a name, or a name with the picker's entry for it: { 'qwen4-35b': 'provider/model' }.
  const named = [alreadyHere ?? []].flat().flatMap((k) => (k !== null && typeof k === 'object' ? Object.entries(k) : [[k]]))
  /** Tested models the user runs some other way: nothing of them is started, added to the picker or removed here. What is under way can only be cancelled. With each the entry it was named with, or null. */
  const own = new Map(tested.filter((k) => named.some(([name]) => name === k)).map((k) => [k, named.find(([name, at]) => name === k && at != null)?.[1] ?? null]))
  /** Models of the user's own providers, named "provider/model". They get a card and nothing else. */
  const others = [...new Set(named.filter(([k, at]) => at === undefined && typeof k === 'string' && k.includes('/') && ![...own.values()].includes(k)).map(([k]) => k))]
  for (const [k, at] of named) if (!tested.includes(k) && !(at === undefined && String(k).includes('/'))) log(`alreadyHere: there is no tested model "${k}". There are: ${tested.join(', ')}. A model of your own is named "provider/model"`)
  /** What the settings say now about "provider/model", or null when it is not in there. */
  function entryAt(at) {
    const key = String(at), cut = key.indexOf('/'), from = providers()[key.slice(0, cut)], x = from?.models?.find?.((m) => m?.id === key.slice(cut + 1))
    if (!x) { if (!missing.has(key)) { missing.add(key); log(`alreadyHere: there is no "${key}" among the providers in the llm-pi-ai settings`) } return null }
    missing.delete(key)
    return { name: x.name || x.id, vision: Boolean((x.input?.length ? x.input : from.defaultInput)?.includes?.('image')), contextWindow: x.contextWindow ?? from.defaultContextWindow ?? null }
  }
  /** Their cards. One that is not in the settings has none. */
  function outside() {
    return others.flatMap((key) => {
      const entry = entryAt(key)
      return !entry ? [] : [{ key, ...entry, outside: true, own: true, already: true, downloaded: false, loaded: false, inPicker: true, job: null, step: null, added: null, problem: null, elsewhere: null, filesGone: false, stopped: null, removeError: null, removing: false, freeing: false }]
    })
  }
  /** The cards in the order of the page: tested, the user's own, added. */
  const cards = (views) => [...views.slice(0, catalog.length), ...outside(), ...views.slice(catalog.length)]
  function setRecord(key, record) {
    if (closed) throw new Closed('stopped')
    const all = Object.fromEntries(added(shelf.load(true)).map((m) => [m.key, m.record]))
    if (record) all[key] = record; else delete all[key]
    shelf.save(all)
    dropped.clear()
  }
  /** Changes fields of a record as it stands in the file now. */
  const amend = (key, fields) => { const m = added().find((x) => x.key === key); if (m) setRecord(key, { ...m.record, ...fields }) }
  /** Takes an added model off the list. When the file cannot be written it is kept in mind and written later. */
  function dropRecord(m) {
    if (!m.record || closed) return
    try { setRecord(m.key) } catch (e) { dropped.add(m.key); tell(`could not write down the added models: ${e.message}`); again() }
  }

  // The note file is read every time, never kept: a second dsh on the same home (web and desktop, two terminals)
  // then sees a Cancel made in the first one.
  function notes() {
    let raw
    try { raw = store.load() } catch { raw = null }
    const known = new Set(every().map((m) => m.key))
    const all = new Map(Object.entries(raw ?? {}).filter(([key, at]) => known.has(key) && STEPS.includes(at)))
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
    if (closed || !(unsaved.size || dropped.size)) return
    try {
      if (dropped.size) setRecord(null)
      if (unsaved.size) store.save(Object.fromEntries(notes()))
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
  const idOf = (m) => m.id ?? m.lemonade // as Lemonade's lists name it
  const has = (list, m) => list.data?.some((r) => r.id === idOf(m) && r.downloaded === true) ?? false
  /** The engine a model runs on: Halogen for the tested ones, the llama.cpp build Lemonade picks on this computer for the others. */
  function engineOf(m, info) {
    const e = m.record ? { recipe: 'llamacpp', backend: info.recipes?.llamacpp?.default_backend } : HALOGEN
    const facts = (typeof e.backend === 'string' && info.recipes?.[e.recipe]?.backends?.[e.backend]) || {}
    return { ...e, job: `backend:${e.recipe}:${e.backend}`, state: facts.state ?? 'unsupported', facts }
  }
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
    const m = typeof key === 'string' && every().find((x) => x.key === key)
    if (!m) throw new Refusal('Unknown model')
    return m
  }
  /** Changes of the picker entries, one at a time: each reads the entry as the one before left it. */
  function entries(change) {
    const run = writes.then(async () => { const ops = change(providers()); if (closed) throw new Closed('stopped'); if (ops?.length) await settings.mutate('llm-pi-ai', ops) })
    writes = run.catch(() => {})
    return run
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
      const ours = every().filter((m) => Object.hasOwn(current, route(m)) && here(current[route(m)]))
      if (!ours.length) return
      const ref = await keyRef()
      const ops = ours.filter((m) => current[route(m)].apiKeyEnv !== ref).map((m) => ({ op: 'set', path: ['providers', route(m), 'apiKeyEnv'], value: ref }))
      if (ops.length && !closed) await settings.mutate('llm-pi-ai', ops)
    } catch (e) { tell(`could not update the key of the picker entries: ${e.message}`) }
    await align()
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

  function systemOf(info) {
    const gpu = info.devices?.amd_gpu?.find((g) => g.available)
    return {
      memoryGB: parseFloat(info['Physical Memory']) || 0,
      gpuMemoryGB: gpu ? Math.max(gpu.virtual_mem_gb || 0, gpu.vram_gb || 0) : 0,
      gpu: gpu?.name ?? null,
      freeGB: (info.model_storage?.free_bytes ?? 0) / GB,
      unseen: typeof info.model_storage?.path === 'string' && !see(info.model_storage.path), // then nobody can say whose files a Remove would take
    }
  }

  async function state() {
    await renew()
    let jobs
    try {
      jobs = await api('/v1/downloads', null, grace)
    } catch (e) {
      const all = notes(), models = cards(every().map((m) => view(m, { at: all.get(m.key) })))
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
    if (fresh) await learn(fresh)
    schedule()
    const all = notes(), shown = every()
    const system = systemOf(info)
    const about = (m) => {
      const e = engineOf(m, info)
      return { state: e.state, message: e.facts.message || null, action: e.facts.action || null, version: e.facts.version?.split('@')[0] ?? null, license: e.facts.project_url ?? null, job: progress(job(jobs, e.job)) }
    }
    const engine = about({}), llama = shown.some((m) => m.record) ? about({ record: true }) : null
    const current = providers()
    const rows = new Map((list.data ?? []).map((r) => [r.id, r]))
    const loaded = new Map((health.all_models_loaded ?? []).map((r) => [r.model_name, r]))
    return {
      server: { ok: true, busy, known: Boolean(listed ?? known.list), base, version: health.version ?? null, tooOld: tooOld(health.version), oldest: OLDEST.join('.') }, system, engine, llama,
      models: cards(shown.map((m) => view(m, { at: all.get(m.key), row: rows.get(idOf(m)), job: progress(job(jobs, 'model:' + m.lemonade)), loaded: loaded.get(idOf(m)), entry: current[route(m)], system, engine: m.record ? llama : engine, busy, beside: Boolean(m.record) && shown.some((x) => x.key !== m.key && x.record?.repo === m.record.repo && !has(list, x)) }))),
    }
  }

  function view(m, { at = null, row, job, loaded = null, entry = providers()[route(m)], system, engine, busy = false, beside = false }) {
    const picker = here(entry)
    const downloaded = row?.downloaded === true
    const downloadGB = m.record ? m.downloadGB : row?.size ?? m.downloadGB
    const left = downloadGB - (job?.done ?? 0) / GB
    // Without its engine Lemonade lists no models, also those on disk. One that was added here is most likely still there,
    // and Lemonade itself checks the room before it downloads.
    const likely = Boolean(picker && system && !busy && !row && !ready(engine.state))
    const problem = !system || downloaded || busy ? null // a busy Lemonade says nothing about this model, so nothing is judged
      : engine.state === 'unsupported' ? (m.record ? 'This computer cannot run it: Lemonade has no llama.cpp for it.' : 'This computer cannot run it: the engine needs an AMD Strix Halo chip and Linux.')
      : engine.state === 'action_required' ? 'The engine needs a manual step first.'
      : system.gpuMemoryGB && system.gpuMemoryGB < (m.needGB ?? m.memoryGB) ? `Needs ${m.memoryGB} GB of memory for the GPU; this computer allows ${Math.floor(system.gpuMemoryGB)} GB.`
      // A held download has files on disk that Lemonade may no longer report, so its room is not counted again.
      : at !== 'paused' && !likely && system.freeGB < left + 5 ? `Needs ${Math.ceil(left + 5)} GB of free disk space; ${Math.floor(system.freeGB)} GB is free.`
      : null
    // What an install of it left unfinished is shown, so that it can be cancelled. Nobody follows it, so what does not run counts as paused.
    const mine = own.has(m.key), runs = Boolean(job?.running)
    const part = mine && Boolean(runs || job?.status === 'paused' || at === 'remove' || (!downloaded && (at || (undeleted.has(m.key) && row && !blocked.has(m.key)) || (job && job.status !== 'completed'))))
    const already = mine && !part, said = already && own.get(m.key) !== null ? entryAt(own.get(m.key)) : null
    return {
      key: m.key, name: m.name, downloadGB, memoryGB: m.memoryGB, tokensPerSecond: m.tokensPerSecond, vision: said ? said.vision : m.vision, contextWindow: said?.contextWindow ?? m.contextWindow,
      // Only for models the user added. A model in memory keeps the size it was loaded with.
      added: m.record ? { repo: m.record.repo, tools: downloaded && Array.isArray(row.labels) ? row.labels.includes('tool-calling') : m.record.tools, returns: Boolean(row), hidden: Boolean(picker && beside && !downloaded && !at && !job && system && !busy), sizes: m.sizes.map((n) => ({ n, fits: n === m.contextWindow || !system || fits(m, n, system) })), reload: Boolean(loaded?.recipe_options?.ctx_size && loaded.recipe_options.ctx_size !== m.contextWindow) } : null,
      blocked: blocked.has(m.key),
      downloaded, loaded: Boolean(loaded), inPicker: picker, elsewhere: entry && !picker ? entry.baseURL ?? null : null, likely, problem, job: job?.status === 'completed' ? null : job, step: at === 'remove' || already ? null : part && !downloaded ? (runs ? 'model' : 'paused') : at, waitingForEngine: at === 'engine' && !mine,
      // Only when Lemonade lists the model and says it is not downloaded. While Lemonade is down or hides the models, nothing is known.
      filesGone: Boolean(picker && !at && system && !busy && ready(engine.state) && (row || m.record) && !downloaded && !job?.running && !beside),
      stopped: stopped.get(m.key) ?? null, freeing: freeing.has(m.key), removing: at === 'remove', removeError: undeleted.get(m.key) ?? null,
      own: mine, already, ...(mine ? { problem: null, elsewhere: null } : {}), ...(already ? { job: null } : {}),
    }
  }

  const fits = (m, context, system) => { const most = system.gpuMemoryGB || system.memoryGB; return !most || memoryFor(m.record.bytes, m.record.cost, context) <= most }
  const setSize = (m, context) => api(`/v1/models/${encodeURIComponent(m.lemonade)}/options`, { ctx_size: context })
  /** The last step of an install. An added model first gets its context size: Lemonade would work one out from the memory that is free at that moment, and dsh has to know it. */
  async function shelve(key) {
    let m = find(key) // the size can have been changed during the download
    if (m.record) {
      // Now that the file is here Lemonade has read it, which beats what the link's page said.
      const max = (await models()).data?.find((r) => r.id === idOf(m))?.max_context_window
      if (Number.isSafeInteger(max) && max > 0 && max !== m.record.max) { amend(key, { max, context: Math.min(m.record.context, max) }); m = find(key) }
      await setSize(m, m.record.context)
    }
    await addToPicker(m)
  }
  /** The words a model takes for its thinking levels are known once it has been loaded. */
  async function learn(health) {
    let news = false
    for (const m of added()) {
      if (m.record.thinking !== 'levels' || m.record.words) continue
      const row = health.all_models_loaded?.find((r) => r.model_name === m.id), said = row?.reasoning_effort_levels
      const words = (Array.isArray(said) ? said : []).filter((w) => typeof w === 'string' && /^[a-z0-9_-]{1,20}$/i.test(w) && !['none', 'off'].includes(w))
      if (!words.length && row?.status !== 'ready') continue // loaded and none named: it has only a switch, or does not think
      try { amend(m.key, { words }); news = true } catch (e) { tell(`could not write down the thinking levels of ${m.name}: ${e.message}`) }
    }
    if (news) await align()
  }
  /**
   * Brings the entries of added models in line with what is written down about them: the context size Lemonade runs them
   * with, and their thinking levels once those are known. The record is shared by all profiles of this dsh home and each
   * profile has its own entries, so this looks at the entry and not at who made the change. Levels the user changed stay.
   */
  async function align() {
    const list = added(), sent = []
    if (!list.length) return
    try {
      await entries((now) => list.flatMap((m) => {
        const entry = now[route(m)], mine = here(entry) && entry.models?.find((x) => x.id === m.lemonade)
        if (!mine) return []
        const efforts = m.record.thinking === 'levels' && untouched(entry, mine) ? levelsFor(m.record.words ?? []) : null
        // A smaller size the user typed on the Models page does no harm; a larger one than Lemonade runs would.
        const over = !(mine.contextWindow <= m.record.context)
        if (!efforts && !over) { tried.delete(m.key); return [] }
        const models = (over ? resized(entry, m, m.record.context) : entry.models).map((x) => (efforts && x.id === m.lemonade ? { ...x, reasoningEfforts: efforts } : x))
        // Another settings file can set the same value and win: then one try is enough.
        const text = JSON.stringify(models)
        const last = tried.get(m.key)
        if (last?.text === text && Date.now() < last.until) return []
        tried.set(m.key, { text, until: Infinity })
        sent.push(m.key)
        return [{ op: 'set', path: ['providers', route(m), 'models'], value: models }, ...(efforts ? [{ op: 'set', path: ['providers', route(m), 'reasoning'], value: 'medium' }] : [])]
      }))
    } catch (e) {
      for (const key of sent) if (tried.has(key)) tried.get(key).until = Date.now() + 40 * tick // refused: once more in a minute
      if (!closed) tell(`could not update the entries of the added models: ${e.message}`)
    }
  }
  /** Looks for those words while the page is closed: once a minute, only while a model still lacks them. */
  function attend() {
    if (closed || listen || !added().some((m) => m.record.thinking === 'levels' && !m.record.words)) return
    listen = setTimeout(async () => {
      try { await learn(await shared(HEALTH, grace)) } catch { /* Lemonade is down or busy: next time */ }
      listen = undefined
      attend()
    }, 40 * tick)
    listen.unref?.()
  }

  async function addToPicker(m) {
    const ref = await keyRef()
    const { model, ...profile } = m.provider
    await entries((now) => {
      const old = now[route(m)], set = (field, value) => ({ op: 'set', path: ['providers', route(m), field], value })
      // The entry is there, perhaps with the address Lemonade had before: what the user changed in it stays.
      if (old?.models?.some((x) => x.id === m.lemonade)) return [set('baseURL', `${base}/v1`), set('apiKeyEnv', ref), ...(m.record ? [set('models', resized(old, m, m.record.context))] : [])]
      // One path, so the other providers in the dictionary stay as they are.
      return [{ op: 'set', path: ['providers', route(m)], value: {
        displayName: `${m.name} (local)`, api: 'openai-completions', baseURL: `${base}/v1`, apiKeyEnv: ref, ...profile,
        models: [{ id: m.lemonade, name: `${m.name} · local`, contextWindow: m.contextWindow, ...model }],
      } }]
    })
  }
  /** The models of an entry with this context size for `m`. Its reply limit follows, unless the user set one. */
  const resized = (entry, m, context) => entry.models.map((x) => (x.id !== m.lemonade ? x : { ...x, contextWindow: context, ...(x.maxTokens === maxTokensFor(x.contextWindow) ? { maxTokens: maxTokensFor(context) } : {}) }))
  async function takeOut(m) {
    if (!inPicker(m) || (own.has(m.key) && !here(providers()[route(m)]))) return // the user's own entry stays
    if (closed) throw new Closed('stopped')
    await entries(() => [{ op: 'unset', path: ['providers', route(m)] }])
    // dsh answers an unset of a value that another settings file also sets by keeping that one, without an error.
    if (inPicker(m)) throw new Refusal('It is also set in another settings file, so it cannot be taken out of the model picker here. Take it out there first.')
  }

  const pull = (m) => api('/v1/pull', { model_name: m.lemonade, ...m.pull, stream: true, subscribe: false })
  async function installEngine(e) {
    const r = await api('/v1/install', { recipe: e.recipe, backend: e.backend, stream: true, subscribe: false }, 30000)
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
          const e = m.record ? engineOf(m, (await look())[0]) : HALOGEN
          const engine = job(jobs, `backend:${e.recipe}:${e.backend}`)
          if (held(engine)) return 'held' // Resume on the card starts it again; so does Lemonade's own app
          if (engine?.running) return
          if (engine && engine.status !== 'completed') return setNote(key) // the page shows the engine job's error
          const [info, list] = await look()
          if (!still()) return
          if (!engine) {
            const { state } = engineOf(m, info)
            if (state === 'installable' || state === 'update_required') return installEngine(e)
            if (!ready(state)) return setNote(key) // the page shows what Lemonade says about the engine
          }
          if (has(list, m)) { await shelve(key); return setNote(key) }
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
        await shelve(key)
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
  const following = () => [...notes()].filter(([key, at]) => (at === 'engine' || at === 'model') && !own.has(key)).map(([key]) => key)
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
      let gone = false
      let refused = 0 // Lemonade answers a delete it cannot do (a locked file, no permission) with a server error, each time
      for (let n = 0; !closed && note(m.key) === 'remove'; n++) {
        try {
          // Looked at again: this can be a Remove from before a restart.
          const no = await objection(m, true)
          if (no) { if (!no.wait) blocked.add(m.key); failed(new Refusal(no.why)); break }
          if (m.record) await setSize(m, null).catch(() => {}) // Lemonade keeps the size of a deleted model otherwise, and cannot be told once it is gone
          await api('/v1/delete', { model_name: m.lemonade }, 0)
          gone = true
          break
        } catch (e) {
          if (closed) return // the note stays, and the next start asks again
          refused = e instanceof Busy ? refused + 1 : 0
          if (refused >= BUSY_TRIES) { failed(e); break }
          // Another refusal can mean that an earlier try went through: then the model is gone and all is well.
          const there = later(e) || e instanceof Busy ? null : await models().then((list) => has(list, m), () => null)
          if (there === false) { gone = true; break }
          if (there) { failed(e); break }
          await sleep(backoff(n, 4 * tick))
        }
      }
      if (note(m.key) === 'remove') {
        if (gone) dropRecord(m) // before the note: a note without its record is ignored, a record without its note would be a card again
        setNote(m.key)
      }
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

  /**
   * Why Lemonade should not be asked to delete this model, or null. With a delete it removes the whole folder of the repo
   * when none of its other models uses it, and by default that folder is in the cache all Hugging Face tools share.
   * `whole`: a complete model is to go, not what is left of a download. The answer has `wait` when it is only a matter of
   * another download, and nobody else's files are in the way.
   */
  async function objection(m, whole = false) {
    const [info, list] = await Promise.all([api('/v1/system-info'), models()])
    const root = info.model_storage?.path, rows = list.data ?? []
    if (typeof root !== 'string') return null
    const repoOf = (checkpoint) => String(checkpoint).split(':')[0]
    const reposOf = (row) => new Set(Object.values(row.checkpoints ?? {}).map(repoOf))
    const plain = (name) => String(name).split('/').at(-1).replace(/-\d{5}-of-\d{5}(?=\.gguf$)/i, '') // the parts of one model
    const own = m.record ? { checkpoints: { main: `${m.record.repo}:${m.record.file}`, vision: `${m.record.repo}:${m.record.vision ?? ''}` } } : rows.find((r) => r.id === idOf(m)) ?? {}
    for (const repo of reposOf(own)) {
      const folder = `models--${repo.replace('/', '--')}`, where = join(root, folder)
      let found
      try { found = scan(root, folder) } catch { return { why: `The folder ${where} can't be read completely, so nobody can say whose files a delete would take.` } }
      if (!found?.length) continue // nothing there, or a Lemonade on another computer
      const names = new Set(ALONG), named = (row) => { for (const c of Object.values(row.checkpoints ?? {})) if (repoOf(c) === repo) names.add(plain(String(c).slice(repo.length + 1))) }
      named(own)
      for (const x of added()) if (x.record.repo === repo) { names.add(plain(x.record.file)); if (x.record.vision) names.add(plain(x.record.vision)) }
      let loading = false, ours = false
      for (const row of rows) {
        if (!reposOf(row).has(repo)) continue
        named(row)
        if (!row.downloaded) { if (row.id !== idOf(m)) { loading = true; ours ||= row.user_registered === true } continue }
        // An alias has a row and no file list of its own; its target has both.
        const files = await api(`/v1/models/${encodeURIComponent(row.id)}/files`).catch((e) => { if (later(e) || e instanceof Busy || e instanceof Closed) throw e; return {} })
        for (const f of files.files ?? []) names.add(plain(f.name))
      }
      // While a download beside it has not ended, Lemonade can take a complete model for one that is not there, and a delete
      // then drops it from the list and leaves its file.
      const half = found.filter((f) => f.pending && !f.foreign).map((f) => plain(f.name.replace(/\.partial$/, ''))), mine = m.record ? plain(m.record.file) : null
      const beside = half.some((name) => name !== '.download_manifest.json' && name !== mine && name !== m.record?.vision) || (ours && half.includes('.download_manifest.json'))
      const complete = whole || (mine && !half.includes(mine) && found.some((f) => !f.pending && plain(f.name) === mine))
      if (loading && beside && complete && !found.some((f) => f.foreign)) return { wait: true, why: 'Another version of this model is only half downloaded. Let that finish, or cancel it or take it off the list, and try again.' }
      const odd = [...new Set(found.filter((f) => f.foreign || !(f.pending || names.has(plain(f.name)))).map((f) => f.name))]
      if (!odd.length) continue
      return { why: `The folder of this model also holds files another program downloaded, and Lemonade would delete them too: ${odd.slice(0, 5).join(', ')}${odd.length > 5 ? ` and ${odd.length - 5} more` : ''}. The folder is ${where}. If you don't need them, delete them with the program they came from and try again.` }
    }
    return null
  }
  /** Takes what a stopped or failed download left off the disk, and an added model off the page. */
  async function discard(m) {
    const row = (await models()).data?.find((r) => r.id === idOf(m))
    if (row?.downloaded === false) {
      const no = await objection(m)
      if (no) { if (!no.wait) blocked.add(m.key); throw new Refusal(`Nothing was deleted. ${no.why}`) }
      if (m.record) await setSize(m, null).catch(() => {})
      await api('/v1/delete', { model_name: m.lemonade }, 60000)
    } else if (!row && !m.record) throw new Refusal('Lemonade does not list the model right now, so files of it that may be left were not deleted')
    if (!row?.downloaded) dropRecord(m)
  }

  /** The state an action decides on. A Lemonade that is down or busy cannot be decided on. */
  async function sure() {
    const s = await state()
    if (!s.server.ok) throw new Refusal(s.server.needsKey ? 'Lemonade asks for an API key' : 'Lemonade is not running')
    if (s.server.tooOld) throw new Refusal(`Update Lemonade to ${s.server.oldest} or later first`)
    if (s.server.busy) throw new Refusal('Lemonade is busy right now: it waits for a running reply to end. Try again in a moment.')
    return s
  }

  const isText = (s) => typeof s === 'string' && s.length > 0 && s.length <= 300
  /** What Lemonade can install of a repo, without the draft models it names. */
  async function variantsOf(repo) {
    const answer = await api('/v1/pull/variants?checkpoint=' + encodeURIComponent(repo), null, 30000)
    const labels = Array.isArray(answer.suggested_labels) ? answer.suggested_labels : []
    if (answer.recipe !== 'llamacpp' || answer.repo_kind !== 'gguf') throw new Refusal('This page adds only GGUF models that llama.cpp runs.')
    if (labels.includes('embeddings') || labels.includes('reranking')) throw new Refusal('This model does not chat, so dsh cannot use it.')
    const all = (Array.isArray(answer.variants) ? answer.variants : []).filter((v) => isText(v?.name) && isText(v.primary_file) && Number.isSafeInteger(v.size_bytes) && v.size_bytes > 0)
    const drafts = new Set((Array.isArray(answer.draft_files) ? answer.draft_files : []).map((f) => String(f).split('/').at(-1)))
    // Lemonade makes one version of each folder, whatever is in it, and would download all of it. Only the parts of one file belong together.
    const single = (v) => !Array.isArray(v.files) || new Set(v.files.map((f) => String(f).replace(/-\d{5}-of-\d{5}(?=\.gguf$)/i, ''))).size <= 1
    // Two versions of one name (a model and its draft): Lemonade would choose between them by itself, so neither is offered.
    const variants = all.filter((v) => single(v) && !drafts.has(v.primary_file.split('/').at(-1)) && all.filter((x) => x.name === v.name).length === 1).slice(0, 80)
    if (!variants.length) throw new Refusal('No version of this model can be installed.')
    return { answer, variants }
  }

  const roomOf = (info) => { const { gpuMemoryGB, memoryGB, freeGB } = systemOf(info); return { memoryGB: gpuMemoryGB || memoryGB, freeGB } }
  /** What the list keeps of a repo, or null when it is not worth a row. Reads as few headers as it can: the one of the version that would be recommended. Trouble on the way is thrown. */
  async function glance({ repo, downloads, plain }, room) {
    let answer, variants
    try { ({ answer, variants } = await variantsOf(repo)) } catch (e) { if (later(e) || e instanceof Busy || e instanceof Closed) throw e; return null } // Lemonade cannot run it
    const extra = answer.mmproj_files?.length ? GB : 0 // the vision file, whose size is not in this answer: 0.6 to 1.2 GB in those seen
    const facts = new Map()
    for (let i = 0; i < 4; i++) {
      const left = variants.filter((v) => facts.get(family(v.primary_file)) !== null)
      if (!left.length) return null
      const known = [...facts.values()].find((f) => f?.cost)
      const pick = chooseVersions(left.map((v) => ({ name: v.name, bytes: v.size_bytes + extra })), { cost: known?.cost, max: known?.max, ...room }).find((v) => v.recommended)
      const file = (left.find((v) => v.name === pick?.name) ?? usual(left) ?? left[0]).primary_file, kind = family(file)
      if (!facts.has(kind)) { facts.set(kind, modelFacts(await hub.head(repo, file), file)); continue }
      const sure = left.filter((v) => facts.has(family(v.primary_file))), f = facts.get(kind)
      return f.cost ? checkEntry({ repo, downloads, plain, max: f.max, cost: f.cost, versions: sure.map((v) => ({ name: v.name, bytes: v.size_bytes + extra })) }) : null
    }
    return null
  }
  /** Asks Hugging Face what is popular and Lemonade what of it runs, until there are enough rows. */
  async function build(kind, room, hidden) {
    const answers = await Promise.allSettled(GROUPS[kind].owners.map((owner) => hub.popular(owner)))
    const good = answers.filter((a) => a.status === 'fulfilled').map((a) => a.value)
    if (!good.length) throw answers[0].reason
    const waiting = candidates(good, kind).slice(0, 40), models = [], until = Date.now() + limit
    const enough = () => models.filter((e) => !hidden(e) && bestOf(e, room)).length >= ROWS
    const missing = answers.find((a) => a.status === 'rejected')?.reason
    let trouble = missing, silent = 0, stop
    /** The first repo of a model that works. One that gives trouble is passed over, and the list is then not kept. */
    async function add({ repos }) {
      for (const repo of repos.slice(0, 3)) {
        try { const e = await glance(repo, room); if (e) return models.push(e) } catch (e) {
          trouble ??= e
          if (e instanceof Closed || e instanceof NeedsKey || (e instanceof Down && ++silent > 1)) { stop = e; return }
        }
      }
    }
    const work = Promise.all(Array.from({ length: 4 }, async () => { while (waiting.length && !stop && !enough() && Date.now() < until) await add(waiting.shift()) }))
    // A repo that never answers does not hold up the page: after the limit the list is what there is by then.
    let timer
    const late = await Promise.race([work.then(() => false), new Promise((r) => { timer = setTimeout(() => r(true), limit) })])
    clearTimeout(timer)
    if (late || (waiting.length && !enough())) trouble ??= new Refusal('Hugging Face did not answer every question.')
    if (stop && !(stop instanceof Down && models.length)) throw stop // what was found before Lemonade fell silent is still worth showing
    if (!missing && enough()) trouble = undefined // ten rows: one repo that gives trouble each day is no reason to ask again each time
    if (trouble && !models.length) throw trouble instanceof Refusal ? trouble : new Refusal('Hugging Face is not answering. Try again in a moment.')
    const list = { at: Date.now(), models: [...models], partial: Boolean(trouble) }
    // One with gaps is put together again at the next look, not tomorrow.
    if (!trouble && !closed) try { lists.save({ ...lists.load(), [kind]: { at: list.at, models: list.models } }) } catch { /* a full disk: the same */ }
    return list
  }
  function kept(kind) {
    let list
    try { list = lists.load()?.[kind] } catch { return null }
    if (!list || !Number.isSafeInteger(list.at) || !Array.isArray(list.models)) return null
    const models = list.models.map(checkEntry).filter(Boolean)
    // A date in the future comes from a clock that was wrong: such a list is as good as an old one.
    return models.length ? { at: Math.min(list.at, Date.now()), old: list.at > Date.now() || Date.now() - list.at > DAY, models } : null
  }

  async function examine(link) {
    const asked = readLink(link)
    const about = await hub.describe(asked.repo), { repo } = about
    if (about.gated) throw new Refusal('This model needs a Hugging Face login, which this page does not support.')
    if (!about.hasGguf) {
      const others = await hub.similar(repo)
      if (!others.length) throw new Refusal('This model has no GGUF files, and no GGUF version of it was found. Lemonade runs only those.')
      return { shown: { repo, others } }
    }
    const [{ answer, variants }, info] = await Promise.all([variantsOf(repo), api('/v1/system-info')])
    const vision = (Array.isArray(answer.mmproj_files) ? answer.mmproj_files : []).find((f) => isText(f)) ?? null
    const extra = vision ? about.files.get(vision) ?? 0 : 0
    // One header for each kind of file in the repo: some hold draft models beside the real one. The kind of the version most
    // people want comes first, then the largest groups. A few at most, or Hugging Face asks to wait.
    const kinds = Map.groupBy(variants, (v) => family(v.primary_file))
    const first = family((usual(variants) ?? variants[0]).primary_file)
    const order = [...kinds].sort(([a, x], [b, y]) => (b === first) - (a === first) || y.length - x.length).slice(0, 6)
    const facts = new Map(await Promise.all(order.map(async ([kind, files]) => [kind, modelFacts(await hub.header(repo, files[0].primary_file), files[0].primary_file)])))
    // For a file whose header was not read: the largest estimate of the others, which are packings of the same model.
    const known = [...facts.values()].filter((f) => f?.cost).sort((a, b) => b.cost.perToken - a.cost.perToken)[0]
    const usable = variants.filter((v) => { const f = facts.get(family(v.primary_file)); return f !== null && (f?.cost || !partByName(v.primary_file)) })
    if (!usable.length) throw new Refusal('This model does not chat, so dsh cannot use it.')
    const list = every(), thinking = thinkingOf(about.template), tools = about.template ? /\btools\b/.test(about.template) : null
    const made = chooseVersions(usable.map((v) => { const f = facts.get(family(v.primary_file)); return { name: v.name, file: v.primary_file, bytes: v.size_bytes, cost: f?.cost ?? known?.cost ?? null, max: f?.max ?? about.maxContext ?? known?.max ?? null } }), { extra, ...roomOf(info) })
      .map((v) => {
        const key = keyOf(repo, v.name)
        const record = check(key, { repo, version: v.name, file: v.file, vision, bytes: v.bytes + extra, max: v.max, context: v.context, cost: v.cost, thinking, tools })
        return { ...v, key, record, there: list.some((m) => m.key === key) }
      }).filter((v) => v.record)
    const wanted = made.find((v) => v.name === asked.version || (asked.file && v.file.split('/').at(-1) === asked.file.split('/').at(-1)))
    return {
      made,
      shown: {
        repo, tools, vision: Boolean(vision), maxContext: Math.max(0, ...made.map((v) => v.max ?? 0)) || null, wanted: wanted?.name ?? null,
        versions: made.map(({ name, downloadGB, memoryGB, context, problem, recommended, there }) => ({ name, downloadGB, memoryGB, context, problem, recommended, there })),
      },
    }
  }

  /** After a Cancel in the engine step: an added model leaves the page, with what an earlier try may have left. */
  async function tidy(m) {
    if (!m.record) return
    try { await discard(m) } catch (e) { undeleted.set(m.key, e.message) }
  }

  const actions = {
    async install(m) {
      const s = await sure()
      const v = s.models.find((x) => x.key === m.key)
      if (v.problem) throw new Refusal(v.problem)
      if (v.downloaded) { await shelve(m.key); return setNote(m.key) }
      const before = note(m.key)
      // Two half downloads in one folder make Lemonade lose sight of the complete models there.
      if (m.record && s.models.some((x) => x.key !== m.key && x.added?.repo === m.record.repo && (x.step || x.job?.running || x.job?.status === 'paused'))) throw new Refusal('Another version of this model is being downloaded. Let that finish or cancel it first.')
      if (before !== 'paused') {
        // The room is checked per model; a second download must also fit beside the first.
        const room = (x) => (x.likely ? 0 : x.downloadGB - (x.job?.done ?? 0) / GB)
        const others = s.models.filter((x) => x.key !== m.key && !x.downloaded && ((x.step && !x.own) || x.job?.running)).reduce((sum, x) => sum + room(x), 0)
        if (others && s.system.freeGB < room(v) + others + 5) throw new Refusal(`The disk has room for only one of the two downloads at a time: ${Math.floor(s.system.freeGB)} GB is free.`)
      }
      const at = ready((m.record ? s.llama : s.engine).state) ? 'model' : 'engine'
      const e = m.record && at === 'engine' ? engineOf(m, await api('/v1/system-info')) : HALOGEN
      setNote(m.key, at)
      try {
        await wound(at === 'model' ? 'model:' + m.lemonade : `backend:${e.recipe}:${e.backend}`)
        if (at === 'model') await pull(m); else await installEngine(e)
      } catch (e) { setNote(m.key, before); throw e }
      failures = 0
      lull = false
      if (ticking) kicked = true // the check under way sets the next one itself
      else { clearTimeout(timer); timer = undefined } // a slow wait for a paused engine ends here
      schedule()
    },
    /** The Cancel of an install that only waits for the engine. When the download has started meanwhile, it does nothing: that Cancel asks first. */
    async unqueue(m) { if (note(m.key) === 'engine') { setNote(m.key); await tidy(m) } },
    async pause(m) {
      const id = 'model:' + m.lemonade
      await api('/v1/downloads/control', { id, action: 'pause' })
      // Lemonade also says yes to the pause of a job that has just failed or ended; only a held job makes a held install.
      if (note(m.key) === 'model' && held(job(await api('/v1/downloads'), id))) setNote(m.key, 'paused')
    },
    async cancel(m) {
      const before = note(m.key)
      if (before === 'engine' && !own.has(m.key)) { setNote(m.key); return tidy(m) } // the engine is left alone; only the model no longer follows it
      const id = 'model:' + m.lemonade
      const [jobs, list] = await Promise.all([api('/v1/downloads'), models()])
      let j = job(jobs, id)
      // The page can be a moment behind: when the download has ended by now, there is nothing to cancel and nothing is deleted.
      if ((!j || j.status === 'completed') && (has(list, m) || before === 'engine')) return setNote(m.key) // nothing of it was downloaded in the engine step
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
        await discard(m)
      } catch (e) {
        undeleted.set(m.key, e.message)
        tell(`the partial files of ${m.name} were not deleted: ${e.message}`)
      }
      flush() // the delete may just have made the room the note file needed
    },
    async add(m) {
      const v = (await sure()).models.find((x) => x.key === m.key)
      if (!v.downloaded) throw new Refusal('Download the model first')
      await shelve(m.key)
      setNote(m.key)
    },
    /** For an entry whose files are gone: a message to it would make Lemonade download the model again. */
    async forget(m) {
      const v = (await sure()).models.find((x) => x.key === m.key)
      if (!v.inPicker) return
      if (!v.filesGone && !blocked.has(m.key)) throw new Refusal('Its files are still there, or Lemonade cannot say right now')
      await takeOut(m)
    },
    /** Another context size, for Lemonade and for the picker entry together. */
    async context(m, size) {
      if (!m.record) throw new Refusal('The context size of this model is fixed')
      if (!m.sizes.includes(size)) throw new Refusal('This model cannot have that context size')
      const s = await sure()
      const v = s.models.find((x) => x.key === m.key)
      if (!fits(m, size, s.system)) throw new Refusal(`That needs about ${Math.ceil(memoryFor(m.record.bytes, m.record.cost, size))} GB of memory`)
      const old = m.record.context
      amend(m.key, { context: size })
      if (!v.downloaded) return // the end of the install sets it
      try {
        await setSize(m, size)
        await entries((now) => { const entry = now[route(m)]; return here(entry) && entry.models?.some((x) => x.id === m.lemonade) ? [{ op: 'set', path: ['providers', route(m), 'models'], value: resized(entry, m, size) }] : [] })
      } catch (e) {
        amend(m.key, { context: old })
        await setSize(m, old).catch(() => {})
        throw e instanceof Refusal ? e : new Refusal(`The context size could not be changed: ${e.message}`)
      }
    },
    /** Takes an added model that is not on disk off the page, with what a failed download left. */
    async drop(m) {
      if (!m.record) throw new Refusal('This model stays on the page')
      const v = (await sure()).models.find((x) => x.key === m.key)
      if (v.downloaded || v.step || v.job?.running || v.job?.status === 'paused') throw new Refusal('It is downloaded, or a download of it is under way')
      if (blocked.has(m.key)) { await takeOut(m); return dropRecord(m) } // the card has said why the files stay
      if (v.added.hidden) throw new Refusal('Another version of this model is only half downloaded, and Lemonade does not show this one until that has finished or been cancelled.')
      await takeOut(m)
      if (v.job) await api('/v1/downloads/control', { id: 'model:' + m.lemonade, action: 'remove' }).catch((e) => { if (later(e) || e instanceof Busy) throw e })
      try { await discard(m) } catch (e) { throw blocked.has(m.key) ? new Refusal(`${e.message} Take off the list again removes only the card.`) : e }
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
      const no = await objection(m, true)
      if (no) { if (!no.wait) blocked.add(m.key); throw new Refusal(`Nothing was deleted. ${no.why}`) }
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
    /** What a pasted link leads to: the versions of the model with one recommended, or the GGUF versions other people made of it. */
    async lookup(link) {
      const { shown } = await examine(link)
      return shown
    },
    /** The popular models that run on this computer. The list is kept for a day; what fits is judged each time. */
    async popular(kind) {
      if (!Object.hasOwn(GROUPS, kind)) throw new Refusal('Invalid request')
      const info = await api('/v1/system-info'), room = roomOf(info)
      // The two tested models run better on their own engine, where that runs.
      const own = kind === 'normal' && engineOf({}, info).state !== 'unsupported' ? new Set(catalog.map((m) => m.plain)) : new Set()
      const hidden = (e) => own.has(e.plain), old = kept(kind)
      let list = old, stale = null
      if (!old || old.old) {
        if (!building.has(kind)) building.set(kind, build(kind, room, hidden).finally(() => building.delete(kind)))
        try {
          list = await building.get(kind)
          if (list.partial && old) { list = old; stale = 'Hugging Face did not answer every question just now.' }
        } catch (e) { if (!old || !(e instanceof Refusal)) throw e; stale = e.message }
      }
      const there = new Set(added().map((m) => m.record.repo.toLowerCase()))
      const rows = list.models.filter((e) => !hidden(e)).map((e) => ({ e, best: bestOf(e, room) })).filter((x) => x.best).sort((a, b) => b.e.downloads - a.e.downloads).slice(0, ROWS)
      return { kind, at: list.at, stale, partial: Boolean(list.partial), models: rows.map(({ e, best }) => ({ repo: e.repo, downloads: e.downloads, memoryGB: best.memoryGB, there: there.has(e.repo.toLowerCase()) })) }
    },
    /** Puts one version from a link on the page and starts its install. Only the repo and the version come from the page; the rest is looked up again. */
    async take(repo, version) {
      const { made } = await examine(repo)
      const v = made?.find((x) => x.name === version)
      if (!v) throw new Refusal('That version is not there any more. Look it up again.')
      if (v.there) throw new Refusal('It is on the page already')
      if (v.problem) throw new Refusal(v.problem)
      await sure()
      setNote(v.key) // one left from an earlier time, when dsh was closed in the middle of a Remove
      setRecord(v.key, v.record)
      attend()
      try { return await this.act('install', v.key) } catch (e) {
        if (!note(v.key) && !later(e)) dropRecord(find(v.key)) // it never started. Without an answer nobody knows, and the card shows what comes of it
        throw e
      }
    },
    async act(action, key, value) {
      if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw new Refusal('Unknown action')
      const m = find(key)
      if (own.has(m.key) && ['install', 'add', 'remove'].includes(action)) throw new Refusal(ELSEWHERE)
      await serial(m.key, async () => {
        if (note(m.key) === 'remove') throw new Refusal('It is being removed')
        stopped.delete(m.key)
        undeleted.delete(m.key)
        tries.delete(m.key)
        if (action !== 'forget' && action !== 'drop') blocked.delete(m.key)
        await actions[action](m, value)
      })
      return state()
    },
    /** Goes on with what a former run of dsh left unfinished: installs, and deletes that were asked for. */
    resume() {
      renew()
      attend()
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
      clearTimeout(listen)
      timer = rewrite = listen = undefined
    },
  }
}

const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }

async function readJson(req) {
  let text = ''
  for await (const chunk of req) { text += chunk; if (text.length > 4096) throw new Refusal('Request too large') }
  try { return JSON.parse(text) } catch { throw new Refusal('Invalid request') }
}

/** The body of a request that does something. JSON cannot be sent from another site without a preflight, which dsh does not answer. */
function question(req) {
  if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Refusal('Invalid request')
  return readJson(req)
}

/** Lemonade's address without a trailing slash and without the `/v1` or `/api/v1` its own docs print after it. */
export const address = (given) => (given || 'http://127.0.0.1:13305').replace(/\/+$/, '').replace(/(\/api)?\/v\d+$/, '')

export function apply(ctx, config = {}) {
  const base = address(config?.lemonadeUrl ?? process.env.LOCAL_SHELF_LEMONADE_URL)
  const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'state', 'dsh-local-shelf')
  const shelf = createShelf({ settings: ctx.settings, credentials: ctx.credentials, base, alreadyHere: config?.alreadyHere, store: fileStore(join(dir, 'installs.json')), shelf: fileStore(join(dir, 'models.json')), lists: fileStore(join(dir, 'popular.json')), log: (m) => print(`local-shelf: ${m}`) })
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
          const body = await question(req)
          if (body?.action === 'take' && typeof body.repo === 'string' && typeof body.version === 'string') return shelf.take(body.repo, body.version)
          if (typeof body?.action !== 'string' || typeof body?.key !== 'string') throw new Refusal('Invalid request')
          return shelf.act(body.action, body.key, body.value)
        }),
      }),
      ctx.webServer.register({
        kind: 'exact', path: PREFIX + '/lookup',
        handler: guard(async (req) => {
          const body = await question(req)
          if (typeof body?.link !== 'string') throw new Refusal('Invalid request')
          return shelf.lookup(body.link)
        }),
      }),
      ctx.webServer.register({
        kind: 'exact', path: PREFIX + '/popular',
        handler: guard(async (req) => {
          const body = await question(req)
          if (typeof body?.kind !== 'string') throw new Refusal('Invalid request')
          return shelf.popular(body.kind)
        }),
      }),
    ]
    shelf.resume()
    return () => { for (const f of off) f(); shelf.dispose() }
  }, 'local-shelf: routes')
}
