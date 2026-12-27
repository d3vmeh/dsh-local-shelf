// Cases from the seventh review round (2026-12-27).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createShelf, address } from '../lib/index.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pulls = (L) => L.calls.filter(([p]) => p === '/v1/pull').map(([, b]) => b.model_name)
const running = (id, done = 1e9) => ({ id, status: 'downloading', running: true, cumulative_bytes_downloaded: done, total_download_size: 40e9 })
const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })

test('a note the file did not take is tried once more when the plugin is closed', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model', 'flash-next': 'paused' }), save = store.save; let full = true; L.jobs.push({ id: 'model:' + Q, status: 'error', running: false })
  store.save = (o) => { if (full) throw new Error('ENOSPC'); save(o) }
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.equal(store.saved['qwen4-35b'], 'model'); full = false; shelf.dispose()
  assert.deepEqual(store.saved, { 'flash-next': 'paused' }) // the other model's note is written back as it was
  const next = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store }); L.jobs = []; await next.advance(); assert.deepEqual(pulls(L), [])
})
test('once the file has taken a note, the file is believed again', async () => {
  const store = fakeStore({ 'qwen4-35b': 'model' }), save = store.save; let full = true; store.save = (o) => { if (full) throw new Error('ENOSPC'); save(o) }
  const { L, shelf } = make({}, {}, { store }); L.jobs.push({ id: 'model:' + Q, status: 'error', running: false })
  await shelf.advance(); full = false; await shelf.act('unqueue', 'flash-next'); await shelf.act('install', 'flash-next'); assert.deepEqual(store.saved, { 'flash-next': 'model' })
  save({ 'flash-next': 'model', 'qwen4-35b': 'paused' }) // a second dsh wrote this
  assert.equal(model(await shelf.state(), 'qwen4-35b').step, 'paused'); shelf.dispose()
})
test('a Remove on a full disk is written down when its delete has made room', async () => {
  const L = fake({ downloaded: [Q] }), store = fakeStore(), save = store.save
  store.save = (o) => { if (L.downloaded.has(Q)) throw new Error('ENOSPC'); save(o) }
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.equal(L.downloaded.has(Q), false); assert.deepEqual(store.saved, {})
  assert.equal(model(await shelf.state(), 'qwen4-35b').removing, false)
})
test('a refused Free memory is no error when Lemonade cannot say right now whether the model is loaded, and none when Lemonade is gone', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry(), { wait: 30 }); L.loaded = [Q]; await shelf.state(); L.busy = true; await shelf.state(); await sleep(40) // a health request waits, older than any wait
  const f = L.fetch; L.fetch = async (u, i) => (u.endsWith('/v1/unload') ? new Response(JSON.stringify({ error: 'Model not loaded' }), { status: 404 }) : f(u, i))
  const awake = setInterval(() => {}, 1000) // as dsh's web server does: Node 22 does not wait for a request's time limit alone
  await shelf.act('unload', 'qwen4-35b').catch(() => {}); await shelf.settled(); L.busy = false; await sleep(30); clearInterval(awake)
  assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, null)
  const down = make({ downloaded: [Q] }, entry()); down.L.loaded = [Q]; const g = down.L.fetch; down.L.fetch = async (u, i) => { if (u.endsWith('/v1/unload')) throw new TypeError('fetch failed'); return g(u, i) }
  await down.shelf.act('unload', 'qwen4-35b'); await down.shelf.settled(); assert.equal(model(await down.shelf.state(), 'qwen4-35b').stopped, null)
})
test('a health request that never comes back is given up after a while and asked again', async () => {
  const L = fake({ downloaded: [Q] }); let hung = 0; const f = L.fetch
  const shelf = createShelf({ settings: fakeSettings(entry()), credentials: fakeCredentials(), base: 'http://l', grace: 20, stale: 80, fetch: (u, i) => { if (u.endsWith('/v1/health') && hung++ === 0) return new Promise(() => {}); return f(u, i) } })
  assert.equal((await shelf.state()).server.busy, true); assert.equal((await shelf.state()).server.busy, true); assert.equal(hung, 1)
  await sleep(100); const s = await shelf.state(); assert.equal(hung, 2); assert.equal(s.server.busy, false)
})
test('the address of Lemonade may be given with or without /v1 or /api/v1', () => {
  for (const [given, base] of [['http://127.0.0.1:13305', 'http://127.0.0.1:13305'], ['http://127.0.0.1:13305/', 'http://127.0.0.1:13305'], ['http://127.0.0.1:13305/v1', 'http://127.0.0.1:13305'], ['http://127.0.0.1:13305/api/v1/', 'http://127.0.0.1:13305'], ['http://box:9/lemonade/api/v1', 'http://box:9/lemonade'], [undefined, 'http://127.0.0.1:13305'], ['', 'http://127.0.0.1:13305']]) assert.equal(address(given), base, String(given))
})
test('a Lemonade called too old is not also called busy or known', async () => {
  const { L, shelf } = make(); const f = L.fetch; L.fetch = (u, i) => (u.endsWith('/v1/downloads') ? new Response('{"error":"Not Found"}', { status: 404 }) : f(u, i))
  const s = await shelf.state(); assert.deepEqual([s.server.busy, s.server.known, s.server.tooOld], [false, false, true])
})
test('after the retry has written a note, a change made by a second dsh is seen', async () => {
  const store = fakeStore({ 'qwen4-35b': 'model' }), save = store.save; let full = true; store.save = (o) => { if (full) throw new Error('ENOSPC'); save(o) }
  const { L, shelf } = make({}, {}, { store, tick: 2 }); L.jobs.push({ id: 'model:' + Q, status: 'error', running: false })
  await shelf.advance(); full = false; await sleep(120); assert.deepEqual(store.saved, {})
  save({ 'qwen4-35b': 'paused' }); assert.equal(model(await shelf.state(), 'qwen4-35b').step, 'paused'); shelf.dispose()
})
