// Cases from the third review round (2026-12-26).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createShelf } from '../lib/index.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen', F = 'Qwen3.8-Flash-Next-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pulls = (L) => L.calls.filter(([p]) => p === '/v1/pull').map(([, b]) => b.model_name)
const paths = (L) => L.calls.map(([p, b]) => p + (b.action ? ':' + b.action : ''))
const running = (id, done = 1e9) => ({ id, status: 'downloading', running: true, cumulative_bytes_downloaded: done, total_download_size: 40e9 })
const answer = (L, fn) => { const f = L.fetch; L.fetch = async (url, init) => (await fn(new URL(url).pathname, init)) ?? f(url, init) }
const status = (n, error = 'starting up') => new Response(JSON.stringify({ error }), { status: n })
const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })
const second = (first, o = {}) => createShelf({ settings: first.settings, credentials: first.credentials, base: 'http://l', fetch: (u, i) => first.L.fetch(u, i), store: first.store, ...o })

// the note file is the truth
test('a Cancel in one dsh is seen by a second dsh on the same home', async () => {
  const a = make(); await a.shelf.act('install', 'qwen4-35b'); const b = second(a)
  assert.equal(model(await b.state(), 'qwen4-35b').step, 'model')
  await a.shelf.act('cancel', 'qwen4-35b'); a.L.calls.length = 0
  await b.advance(); assert.deepEqual(pulls(a.L), []); assert.equal(model(await b.state(), 'qwen4-35b').step, null); assert.deepEqual(a.store.saved, {})
  await a.shelf.act('install', 'flash-next'); assert.equal(model(await b.state(), 'flash-next').step, 'model'); a.shelf.dispose(); b.dispose()
})
test('without a file the notes still last as long as the process', async () => {
  const L = fake({ backend: 'installable' }), shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch })
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); await shelf.advance(); assert.deepEqual(pulls(L), [Q]); shelf.dispose()
})

// Cancel
test('when the download ends while it is being cancelled, the finished model is kept', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.calls.length = 0; const sent = []
  answer(L, (p, i) => { if (!i.body) return null; const call = p + ':' + (JSON.parse(i.body).action ?? ''); sent.push(call); if (call === '/v1/downloads/control:cancel') { L.finish('model:' + Q); return status(200, undefined) } return null })
  const s = await shelf.act('cancel', 'qwen4-35b')
  assert.deepEqual(sent, ['/v1/downloads/control:cancel']); assert.equal(model(s, 'qwen4-35b').downloaded, true); assert.deepEqual(store.saved, {})
})
test('cancelling a pull over a model that is already complete stops the pull and keeps the model', async () => {
  for (const job of [running('model:' + Q), { id: 'model:' + Q, status: 'error', running: false }]) {
    const { L, shelf } = make({ downloaded: [Q] }, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); L.jobs.push(job)
    await shelf.act('cancel', 'qwen4-35b'); assert.deepEqual(paths(L), ['/v1/downloads/control:cancel', '/v1/downloads/control:remove']); assert.equal(L.downloaded.has(Q), true)
  }
})
test('Pause on a job that has just failed does not make a paused install', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.finish('model:' + Q, 'error')
  answer(L, (p) => (p === '/v1/downloads/control' ? status(200, undefined) : null)) // Lemonade says yes to it
  await shelf.act('pause', 'qwen4-35b'); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); await shelf.advance(); assert.deepEqual(store.saved, {})
})

// Remove
test('Remove is refused while the model is downloading or held, and for a model that is not here', async () => {
  for (const [jobs, downloaded, re] of [[[running('model:' + Q)], [Q], /under way/], [[{ id: 'model:' + Q, status: 'paused', running: false }], [Q], /under way/], [[], [], /not downloaded/]]) {
    const { L, settings, store, shelf } = make({ downloaded }, entry(), { store: fakeStore({ 'qwen4-35b': 'model' }) }); L.jobs.push(...jobs)
    await assert.rejects(shelf.act('remove', 'qwen4-35b'), re); await shelf.settled()
    assert.deepEqual(paths(L), []); assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  }
  const down = make({ up: false, downloaded: [Q] }, entry()); await assert.rejects(down.shelf.act('remove', 'qwen4-35b'), /not running/); assert.ok(down.settings.providers['local-qwen4-35b'])
})
test('a delete that gets no answer, or a server error, is asked again until Lemonade has done it', async () => {
  for (const fail of [() => { throw new TypeError('fetch failed') }, () => status(503)]) {
    const { L, store, shelf } = make({ downloaded: [Q] }, {}, { tick: 2 }); let bad = 2
    answer(L, (p) => (p === '/v1/delete' && bad-- > 0 ? fail() : null))
    const s = await shelf.act('remove', 'qwen4-35b'); assert.equal(model(s, 'qwen4-35b').removing, true); assert.deepEqual(store.saved, { 'qwen4-35b': 'remove' })
    await shelf.settled(); assert.equal(L.downloaded.has(Q), false); assert.deepEqual(store.saved, {}); assert.equal(model(await shelf.state(), 'qwen4-35b').removeError, null)
  }
})
test('a delete Lemonade refuses is not taken for done when Lemonade cannot say whether the model is still there', async () => {
  const { L, store, shelf } = make({ downloaded: [Q] }, {}, { tick: 2 }); L.deleteError = 'in use'; let asked = 0, blind = 3
  answer(L, (p) => { if (p === '/v1/delete') asked++; if (p === '/v1/models' && asked && blind-- > 0) throw new TypeError('fetch failed'); return null })
  await shelf.act('remove', 'qwen4-35b').catch(() => {}); await shelf.settled() // the state after the action can hit a blind moment too
  assert.ok(asked >= 2); assert.equal(L.downloaded.has(Q), true); assert.match(model(await shelf.state(), 'qwen4-35b').removeError, /in use/); assert.deepEqual(store.saved, {})
})
test('a Remove left by a former run waits for Lemonade to come up, and takes an entry that is back out first', async () => {
  const L = fake({ up: false, downloaded: [Q] }), settings = fakeSettings(entry()), store = fakeStore({ 'qwen4-35b': 'remove' })
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store, tick: 2 })
  shelf.resume(); shelf.resume(); await sleep(60); assert.deepEqual(store.saved, { 'qwen4-35b': 'remove' }); assert.equal(settings.providers['local-qwen4-35b'], undefined)
  L.up = true; await shelf.settled(); assert.equal(L.downloaded.has(Q), false); assert.deepEqual(store.saved, {}); assert.deepEqual(paths(L), ['/v1/delete'])
})
test('a Remove left by a former run is given up when the entry cannot be taken out again', async () => {
  const L = fake({ downloaded: [Q] }), settings = fakeSettings(entry()), store = fakeStore({ 'qwen4-35b': 'remove' }), logs = []; settings.sticky = ['local-qwen4-35b']
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store, log: (m) => logs.push(m) })
  shelf.resume(); await sleep(20); await shelf.settled(); assert.deepEqual(paths(L), []); assert.deepEqual(store.saved, {}); assert.equal(logs.length, 1); assert.match(logs[0], /another settings file/)
})
test('dispose stops a delete that is being asked for again, and leaves its note for the next start', async () => {
  const L = fake({ up: false, downloaded: [Q] }), store = fakeStore({ 'qwen4-35b': 'remove' }); let tries = 0
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => { tries++; return L.fetch(u, i) }, store, tick: 2 })
  shelf.resume(); await sleep(40); shelf.dispose(); await sleep(30); const n = tries; L.up = true; await sleep(80)
  assert.equal(tries, n); assert.deepEqual(store.saved, { 'qwen4-35b': 'remove' }); assert.equal(L.downloaded.has(Q), true)
})

// the install steps
test('when the engine is ready and the model is already here, it is added and not pulled again', async () => {
  const { L, settings, store, shelf } = make({ backend: 'installable' }); await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); L.downloaded.add(Q)
  await shelf.advance(); assert.deepEqual(pulls(L), []); assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, {})
})
test('the two models are checked side by side: one waiting on Lemonade does not hold up the other', async () => {
  const { L, settings, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model', 'flash-next': 'model' }) }); L.jobs.push(running('model:' + Q)); L.downloaded.add(F)
  let release, held = false; answer(L, async (p) => { if (p === '/v1/downloads/control' && !held) { held = true; await new Promise((r) => { release = r }) } return null }) // the Cancel holds its model's turn, with the note still there
  const cancel = shelf.act('cancel', 'qwen4-35b'); await sleep(20)
  const check = shelf.advance(); await sleep(30); assert.ok(settings.providers['local-flash-next']); release(); await cancel; await check
})
test('server errors only count in a row: one that comes between outages, or before a good check, does not add up', async () => {
  const { L, store, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); L.jobs.push(running('model:' + Q)); let mode
  answer(L, (p) => { if (p !== '/v1/downloads' || !mode) return null; if (mode === 'down') throw new TypeError('fetch failed'); return status(503) })
  for (let i = 0; i < 6; i++) { mode = 'busy'; await assert.rejects(shelf.advance()); mode = 'down'; await assert.rejects(shelf.advance()) }
  assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  for (let i = 0; i < 3; i++) { mode = 'busy'; for (let k = 0; k < 4; k++) await assert.rejects(shelf.advance()); mode = null; await shelf.advance() }
  assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, null)
})

// paused
test('a held download stays held while Lemonade lists an older copy of the model as complete', async () => {
  const { L, store, shelf } = make({ downloaded: [Q] }, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); L.jobs.push({ id: 'model:' + Q, status: 'paused', running: false })
  await shelf.state(); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
})
test('Resume waits only for a job that is still winding down, also before the engine is started again', async () => {
  const quick = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); quick.L.jobs.push({ id: 'model:' + Q, status: 'paused', running: false })
  const t0 = Date.now(); await quick.shelf.act('install', 'qwen4-35b'); assert.ok(Date.now() - t0 < 200); quick.shelf.dispose()
  const { L, shelf } = make({ backend: 'installable' }); await shelf.act('install', 'qwen4-35b'); L.jobs[0].status = 'paused' // still running
  setTimeout(() => { L.jobs[0].running = false }, 300); const t1 = Date.now(); L.calls.length = 0
  await shelf.act('install', 'qwen4-35b'); assert.ok(Date.now() - t1 >= 250); assert.deepEqual(paths(L), ['/v1/install']); shelf.dispose()
})

// files that are gone: each condition on its own
test('"its files are gone" needs no note, an engine that is there, and the model on Lemonade\'s list', async () => {
  const noted = make({}, entry(), { store: fakeStore({ 'qwen4-35b': 'paused' }) }); assert.equal(model(await noted.shelf.state(), 'qwen4-35b').filesGone, false)
  const rows = { data: [{ id: Q, size: 40, downloaded: false }] }
  const engine = make({ backend: 'update_required' }, entry()); answer(engine.L, (p) => (p === '/v1/models' ? new Response(JSON.stringify(rows)) : null))
  assert.equal(model(await engine.shelf.state(), 'qwen4-35b').filesGone, false)
  const unlisted = make({}, entry()); answer(unlisted.L, (p) => (p === '/v1/models' ? new Response(JSON.stringify({ data: [] })) : null))
  assert.equal(model(await unlisted.shelf.state(), 'qwen4-35b').filesGone, false)
  assert.equal(model(await make({}, entry()).shelf.state(), 'qwen4-35b').filesGone, true); assert.equal(model(await make().shelf.state(), 'qwen4-35b').filesGone, false)
})

// dispose
test('after dispose nothing is written: not the note of a pull that was on its way, not a picker entry, not a key', async () => {
  const a = make(); let release; answer(a.L, async (p) => { if (p === '/v1/pull') await new Promise((r) => { release = r }); return null })
  const install = a.shelf.act('install', 'qwen4-35b').catch(() => {}); await sleep(20); const written = JSON.stringify(a.store.saved); a.shelf.dispose(); release(); await install
  assert.equal(written, '{"qwen4-35b":"model"}'); assert.equal(JSON.stringify(a.store.saved), written) // the note is written before the pull is sent, and stays as it is

  /** The credential store answers its nth call only when the test lets it. */
  const slowFrom = (credentials, n) => { const waiting = []; let calls = 0; const r = credentials.resolve; credentials.resolve = async (k) => { if (++calls === n) await new Promise((ok) => waiting.push(ok)); return r(k) }; return () => { for (const ok of waiting.splice(0)) ok() } }
  // a check that is about to write the picker entry: the key is looked up once for the call to Lemonade, then for the entry
  const b = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); b.L.jobs.push({ id: 'model:' + Q, status: 'completed', running: false }); b.L.downloaded.add(Q)
  const goB = slowFrom(b.credentials, 2); const run = b.shelf.advance().catch(() => {}); await sleep(20)
  b.shelf.dispose(); goB(); await run; await sleep(10); assert.equal(b.settings.writes, 0); assert.deepEqual(b.store.saved, { 'qwen4-35b': 'model' })
  // a state request that is about to put a picker entry on the real key
  const c = make({}, entry(), { env: { LEMONADE_API_KEY: 'k' } }); const goC = slowFrom(c.credentials, 1)
  const state = c.shelf.state().catch(() => {}); await sleep(20); c.shelf.dispose(); goC(); await sleep(10); goC(); await state; assert.equal(c.settings.writes, 0)
})
