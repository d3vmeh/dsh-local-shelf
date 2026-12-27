// Cases from the second review round (2026-12-26).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createShelf, backoff, apply } from '../lib/index.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen', F = 'Qwen3.8-Flash-Next-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pulls = (L) => L.calls.filter(([p]) => p === '/v1/pull').map(([, b]) => b.model_name)
const paths = (L) => L.calls.map(([p]) => p)
const running = (id, done = 1e9) => ({ id, status: 'downloading', running: true, cumulative_bytes_downloaded: done, total_download_size: 40e9 })
const shelfOn = (L, o = {}) => createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => L.fetch(u, i), ...o })
/** Lets the test answer some of Lemonade's paths itself. */
const answer = (L, fn) => { const f = L.fetch; L.fetch = async (url, init) => (await fn(new URL(url).pathname, init)) ?? f(url, init) }
const status = (n, error = 'starting up') => new Response(JSON.stringify({ error }), { status: n })

// paused stays paused
test('a paused download does not start again because an engine job runs', async () => {
  const { L, store, shelf } = make({ backend: 'update_required' })
  L.backend = 'installed'; await shelf.act('install', 'flash-next'); await shelf.act('pause', 'flash-next'); assert.deepEqual(store.saved, { 'flash-next': 'paused' })
  L.backend = 'update_required'; await shelf.act('install', 'qwen4-35b'); await shelf.state()
  assert.deepEqual(store.saved, { 'flash-next': 'paused', 'qwen4-35b': 'engine' })
  L.finish('backend:halogen:rocm'); await shelf.advance(); await shelf.state(); await shelf.advance()
  assert.deepEqual(pulls(L), [F, Q]); assert.deepEqual(store.saved, { 'flash-next': 'paused', 'qwen4-35b': 'model' }); shelf.dispose()
})
test('Lemonade calls a job paused at once and running until its worker stops: the note stays paused, and Resume waits for the stop', async () => {
  const { L, store, shelf } = make(); L.realPause = true
  await shelf.act('install', 'qwen4-35b'); const s = await shelf.act('pause', 'qwen4-35b')
  assert.equal(model(s, 'qwen4-35b').step, 'paused'); await shelf.state(); await shelf.advance(); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
  setTimeout(() => { L.jobs[0].running = false }, 300); const polls = L.polls
  await shelf.act('install', 'qwen4-35b')
  assert.ok(L.polls - polls >= 2); assert.equal(L.jobs[0].status, 'downloading'); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('a download that ended in spite of the pause is finished, and Add to picker clears its note', async () => {
  const a = make(); await a.shelf.act('install', 'qwen4-35b'); await a.shelf.act('pause', 'qwen4-35b'); a.L.jobs = []; a.L.downloaded.add(Q)
  await a.shelf.state(); assert.deepEqual(a.store.saved, { 'qwen4-35b': 'model' }); await a.shelf.advance()
  assert.ok(a.settings.providers['local-qwen4-35b']); assert.deepEqual(a.store.saved, {})
  const b = make({ downloaded: [Q] }, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); await b.shelf.act('add', 'qwen4-35b'); assert.deepEqual(b.store.saved, {})
  const c = make({ downloaded: [Q] }, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); await c.shelf.act('install', 'qwen4-35b'); assert.deepEqual(c.store.saved, {}); assert.deepEqual(paths(c.L), [])
})
test('Resume is not refused for disk space that the partial files already take', async () => {
  const { L, shelf } = make({ freeGB: 12 }, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) })
  assert.equal(model(await shelf.state(), 'qwen4-35b').problem, null)
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(pulls(L), [Q]); shelf.dispose()
  const fresh = make({ freeGB: 12 }); await assert.rejects(fresh.shelf.act('install', 'qwen4-35b'), /disk/)
})
test('with one model paused the other one goes on, and the paused one is left alone', async () => {
  const { L, settings, store, shelf } = make()
  await shelf.act('install', 'flash-next'); await shelf.act('pause', 'flash-next'); await shelf.act('install', 'qwen4-35b')
  L.jobs = L.jobs.filter((j) => j.id !== 'model:' + F); L.finish('model:' + Q); L.calls.length = 0
  await shelf.advance(); assert.deepEqual(paths(L), []); assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, { 'flash-next': 'paused' })
})

// Cancel
test('a Cancel that arrives after the download has ended deletes nothing', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.finish('model:' + Q); L.calls.length = 0
  const s = await shelf.act('cancel', 'qwen4-35b')
  assert.deepEqual(paths(L), []); assert.equal(model(s, 'qwen4-35b').downloaded, true); assert.deepEqual(store.saved, {})
  const ready = make({ downloaded: [Q] }); await ready.shelf.act('add', 'qwen4-35b'); await ready.shelf.act('cancel', 'qwen4-35b')
  assert.deepEqual(paths(ready.L), []); assert.equal(ready.L.downloaded.has(Q), true); assert.ok(ready.settings.providers['local-qwen4-35b'])
})
test('a Cancel that Lemonade does not hear keeps the note, so the download is still followed', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.up = false
  await assert.rejects(shelf.act('cancel', 'qwen4-35b'), /not answering/); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  L.up = true; answer(L, (p) => (p === '/v1/downloads/control' ? status(503) : null))
  await assert.rejects(shelf.act('cancel', 'qwen4-35b'), /starting up/); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('work on one model does not wait for work on the other', async () => {
  const { L, shelf } = make({ downloaded: [F] }); await shelf.act('install', 'qwen4-35b')
  let release; answer(L, async (p) => { if (p === '/v1/unload') await new Promise((r) => { release = r }); return null })
  const unload = shelf.act('unload', 'flash-next'); await sleep(10)
  await shelf.act('cancel', 'qwen4-35b'); assert.ok(paths(L).includes('/v1/delete'))
  release(); await unload
})

// files that are gone
test('"its files are gone" is said only when Lemonade lists the model as not downloaded', async () => {
  const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })
  for (const [o, gone] of [[{}, true], [{ up: false }, false], [{ key: 'sesame' }, false], [{ backend: 'update_required' }, false], [{ backend: 'installable' }, false], [{ downloaded: [Q] }, false]]) {
    const { settings, shelf } = make(o, entry()); const m = model(await shelf.state(), 'qwen4-35b')
    assert.equal(m.filesGone, gone, JSON.stringify(o)); assert.equal(m.inPicker, true)
    if (!gone) { await assert.rejects(shelf.act('forget', 'qwen4-35b')); assert.ok(settings.providers['local-qwen4-35b']) }
  }
  const downloading = make({}, entry()); downloading.L.jobs.push(running('model:' + Q)); assert.equal(model(await downloading.shelf.state(), 'qwen4-35b').filesGone, false)
  const none = make(); await none.shelf.act('forget', 'qwen4-35b'); assert.equal(none.settings.writes, 0)
})

// Remove
test('when the picker entry is also set in another settings file, Remove says so and deletes nothing', async () => {
  const { L, settings, store, shelf } = make({ downloaded: [Q] }); await shelf.act('add', 'qwen4-35b'); settings.sticky = ['local-qwen4-35b']
  await assert.rejects(shelf.act('remove', 'qwen4-35b'), /another settings file/); await shelf.settled()
  assert.ok(!paths(L).includes('/v1/delete')); assert.deepEqual(store.saved, {}); assert.equal(model(await shelf.state(), 'qwen4-35b').removing, false)
  const gone = make({}, { 'local-qwen4-35b': { baseURL: 'http://l/v1' } }); gone.settings.sticky = ['local-qwen4-35b']
  await assert.rejects(gone.shelf.act('forget', 'qwen4-35b'), /another settings file/)
})
test('a Remove is written down and asked for again when dsh was stopped before Lemonade answered', async () => {
  const L = fake({ downloaded: [Q] }), settings = fakeSettings(), store = fakeStore()
  let release; L.hold = new Promise((r) => { release = r })
  const first = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await first.act('remove', 'qwen4-35b'); assert.deepEqual(store.saved, { 'qwen4-35b': 'remove' }); first.dispose()
  L.hold = null; L.fetch = ((f) => (u, i) => f(u, i))(fake({ downloaded: [Q] }).fetch) // the first delete never arrived: Lemonade still has the model
  const L2 = fake({ downloaded: [Q] }), second = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L2.fetch, store })
  const s = await second.state(); assert.equal(model(s, 'qwen4-35b').removing, true); assert.equal(model(s, 'qwen4-35b').step, null)
  await assert.rejects(second.act('add', 'qwen4-35b'), /being removed/)
  second.resume(); await second.settled()
  assert.deepEqual(paths(L2), ['/v1/delete']); assert.equal(L2.downloaded.has(Q), false); assert.deepEqual(store.saved, {}); release()
  await second.advance(); assert.equal(settings.providers['local-qwen4-35b'], undefined)
})
test('a second delete that fails because the first went through is not an error', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'remove' }); L.deleteError = 'Model not found'
  const shelf = shelfOn(L, { store }); shelf.resume(); await shelf.settled()
  assert.deepEqual(store.saved, {}); assert.equal(model(await shelf.state(), 'qwen4-35b').removeError, null)
})

// answers that can pass
test('a server error from Lemonade is tried again, and ends the install only when it stays', async () => {
  for (const path of ['/v1/models', '/v1/system-info', '/v1/pull']) {
    const { L, store, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) })
    let bad = 1; answer(L, (p) => (p === path && bad-- > 0 ? status(503) : null))
    await assert.rejects(shelf.advance(), /starting up/); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }, path)
    await shelf.advance(); assert.deepEqual(pulls(L), [Q]); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, null); shelf.dispose()
  }
  const { L, store, shelf, logs } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model', 'flash-next': 'model' }) })
  L.pullError = { [Q]: 'Lemond is in offline mode' }
  for (let i = 0; i < 4; i++) { await assert.rejects(shelf.advance(), /offline mode/); assert.equal(store.saved['qwen4-35b'], 'model') }
  await shelf.advance(); assert.deepEqual(store.saved, { 'flash-next': 'model' }); assert.match(model(await shelf.state(), 'qwen4-35b').stopped, /offline mode/)
  assert.deepEqual(pulls(L).filter((x) => x === F), [F]); assert.equal(logs.length, 1); shelf.dispose()
})
test('Lemonade going away, or asking for a key, in the middle of a step keeps the note', async () => {
  const a = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); answer(a.L, (p) => { if (p === '/v1/pull') throw new TypeError('fetch failed'); return null })
  await assert.rejects(a.shelf.advance(), /not answering/); assert.deepEqual(a.store.saved, { 'qwen4-35b': 'model' }); assert.equal(model(await a.shelf.state(), 'qwen4-35b').stopped, null)
  const b = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); answer(b.L, (p) => (p === '/v1/pull' ? status(401) : null))
  await assert.rejects(b.shelf.advance(), /API key/); assert.deepEqual(b.store.saved, { 'qwen4-35b': 'model' }); a.shelf.dispose(); b.shelf.dispose()
})
test('a failed engine install ends the wait and the model is not pulled', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }); await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm', 'error'); L.backend = 'installable'
  await shelf.advance(); assert.deepEqual(store.saved, {}); assert.deepEqual(pulls(L), [])
})

// dispose
test('after dispose a check that was under way neither calls Lemonade again nor writes the note file', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' }), calls = []
  let release; const f = L.fetch
  const old = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', store, fetch: async (url, init) => { calls.push(new URL(url).pathname); if (url.includes('/v1/models')) await new Promise((r) => { release = r }); return f(url, init) } })
  const run = old.advance(); await sleep(10); old.dispose()
  const neu = shelfOn(L, { store }); await neu.act('cancel', 'qwen4-35b'); assert.deepEqual(store.saved, {})
  release(); await run.catch(() => {}); await sleep(20)
  assert.deepEqual(calls.sort(), ['/v1/downloads', '/v1/models', '/v1/system-info']); assert.deepEqual(store.saved, {}); assert.deepEqual(pulls(L), []) // it stopped inside the step, before the pull
})

// the timer
test('the delay between checks doubles while they fail and stops at a minute', () => {
  assert.deepEqual([0, 1, 2, 5, 6, 7, 50].map((n) => backoff(n, 1500)), [1500, 3000, 6000, 48000, 60000, 60000, 60000])
})
test('after an outage the checks are quick again and a second outage is logged again', async () => {
  const L = fake({ up: false }), logs = []; L.jobs.push(running('model:' + Q))
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => L.fetch(u, i), store: fakeStore({ 'qwen4-35b': 'model' }), tick: 10, log: (m) => logs.push(m) })
  shelf.resume(); await sleep(200); L.up = true; await sleep(700); const polls = L.polls; await sleep(150); assert.ok(L.polls - polls >= 5, `polls ${L.polls - polls}`)
  L.up = false; await sleep(100); shelf.dispose(); assert.deepEqual(logs, ['install check failed: Lemonade is not answering', 'install check failed: Lemonade is not answering'])
})
test('a download resumed in Lemonade\'s own app is followed to the end once the page has seen it', async () => {
  const { L, settings, store, shelf } = make({}, {}, { tick: 10 }); await shelf.act('install', 'qwen4-35b'); await shelf.act('pause', 'qwen4-35b'); await sleep(40)
  L.jobs[0].running = true; L.jobs[0].status = 'downloading'; await shelf.state(); L.finish('model:' + Q); await sleep(80)
  assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, {})
})

// keys
test('a picker entry with the wrong key is put right at start, and a failure to do so is one log line', async () => {
  const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })
  const a = make({}, entry(), { env: { LEMONADE_API_KEY: 'k' } }); a.shelf.resume(); await sleep(20); assert.equal(a.settings.providers['local-qwen4-35b'].apiKeyEnv, 'LEMONADE_API_KEY')
  const b = make({}, entry(), { env: { LEMONADE_API_KEY: 'k' } }); b.settings.broken = 'profile is read-only'
  for (let i = 0; i < 3; i++) assert.equal((await b.shelf.state()).server.ok, true)
  assert.deepEqual(b.logs, ['could not update the key of the picker entries: profile is read-only'])
})

// the view
test('disk room counts what is already downloaded, keeps 5 GB spare, and does not matter for a model that is here', async () => {
  const failed = (L) => L.jobs.push({ id: 'model:' + Q, status: 'error', running: false, cumulative_bytes_downloaded: 30e9, total_download_size: 40e9 })
  const a = make({ freeGB: 20 }); failed(a.L); assert.equal(model(await a.shelf.state(), 'qwen4-35b').problem, null)
  const b = make({ freeGB: 14 }); failed(b.L); assert.match(model(await b.shelf.state(), 'qwen4-35b').problem, /Needs 15 GB/)
  assert.match(model(await make({ freeGB: 42 }).shelf.state(), 'qwen4-35b').problem, /Needs 45 GB/); assert.equal(model(await make({ freeGB: 46 }).shelf.state(), 'qwen4-35b').problem, null)
  assert.equal(model(await make({ freeGB: 1, downloaded: [Q] }).shelf.state(), 'qwen4-35b').problem, null)
  const c = make(); c.L.jobs.push({ id: 'model:' + Q, status: 'downloading', running: true, cumulative_bytes_downloaded: 50e9, total_download_size: 40e9 })
  assert.equal(model(await c.shelf.state(), 'qwen4-35b').job.done, 40e9)
})
test('every call to Lemonade has a time limit, except the delete and the unload', async () => {
  const L = fake({ backend: 'installable', downloaded: [] }), limits = {}
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => { limits[new URL(u).pathname] = i.signal instanceof AbortSignal; return L.fetch(u, i) } })
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); await shelf.advance(); await shelf.act('pause', 'qwen4-35b'); await shelf.act('cancel', 'qwen4-35b'); L.downloaded.add(Q); await shelf.act('unload', 'qwen4-35b'); await shelf.act('remove', 'qwen4-35b'); await shelf.settled()
  // The delete and the unload wait for a running reply, however long it takes. Health and the model list are waited for with a limit of the plugin's own, because a request that is given up still waits inside Lemonade.
  const { '/v1/delete': last, '/v1/unload': free, '/v1/health': health, '/v1/models': list, ...rest } = limits
  assert.deepEqual(Object.keys(rest).sort(), ['/v1/downloads', '/v1/downloads/control', '/v1/install', '/v1/pull', '/v1/system-info']); assert.ok(Object.values(rest).every(Boolean)); assert.deepEqual([last, free, health, list], [false, false, false, false])
})

// routes
test('a failure that is not a refusal is answered as 502, and unloading the plugin stops its checks', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path')
  const home = mkdtempSync(join(tmpdir(), 'shelf-home-')); mkdirSync(join(home, 'state', 'dsh-local-shelf'), { recursive: true }); writeFileSync(join(home, 'state', 'dsh-local-shelf', 'installs.json'), '{"qwen4-35b":"model"}')
  const env = process.env.DSH_HOME; process.env.DSH_HOME = home; process.env.LOCAL_SHELF_LEMONADE_URL = 'http://lemonade.test'
  const realFetch = globalThis.fetch; let asked = 0; globalThis.fetch = async () => { asked++; return new Response('[]') }
  try {
    const routes = {}, offs = [], settings = fakeSettings(); settings.describe = () => { throw new Error('settings are not loaded') }
    apply({ settings, credentials: fakeCredentials(), webServer: { register: (r) => { routes[r.path] = r; return () => {} } }, effect: (fn) => { offs.push(fn()) } }, {})
    const res = { writeHead(s) { this.status = s }, end(t) { this.body = JSON.parse(t) } }
    await routes['/local-shelf/state'].handler({ method: 'GET', headers: {} }, res, {}); assert.equal(res.status, 502); assert.match(res.body.error, /not loaded/)
    for (const off of offs) off(); const before = asked; await sleep(1800); assert.equal(asked, before)
  } finally { globalThis.fetch = realFetch; if (env === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = env; delete process.env.LOCAL_SHELF_LEMONADE_URL }
})
