// Cases from the sixth review round (2026-12-27).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShelf } from '../lib/index.js'
import { fileStore } from '../lib/store.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pulls = (L) => L.calls.filter(([p]) => p === '/v1/pull').map(([, b]) => b.model_name)
const paths = (L) => L.calls.map(([p, b]) => p + (b.action ? ':' + b.action : ''))
const running = (id, done = 1e9) => ({ id, status: 'downloading', running: true, cumulative_bytes_downloaded: done, total_download_size: 40e9 })
const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })

// a note that could not be written is written as soon as it can be
test('a Cancel on a full disk is written down once its delete has made room, so nothing pulls again', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' }), save = store.save; L.jobs.push(running('model:' + Q))
  store.save = (o) => { if (!L.calls.some(([p]) => p === '/v1/delete')) throw new Error('ENOSPC: no space left on device'); save(o) }
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.act('cancel', 'qwen4-35b'); assert.deepEqual(store.saved, {})
  const next = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store }); L.calls.length = 0
  await next.advance(); assert.deepEqual(pulls(L), []); shelf.dispose(); next.dispose()
})
test('a note that could not be written is tried again by itself until the disk takes it', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' }), save = store.save; let full = true, tries = 0; L.jobs.push({ id: 'model:' + Q, status: 'error', running: false })
  store.save = (o) => { tries++; if (full) throw new Error('ENOSPC'); save(o) }
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store, tick: 2 })
  await shelf.advance(); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); await sleep(60); assert.ok(tries >= 2 && tries <= 6, `tries ${tries}`)
  full = false; await sleep(150); assert.deepEqual(store.saved, {}); const n = tries; await sleep(60); assert.equal(tries, n); shelf.dispose()
})
test('the retry of a note write stops with dispose', async () => {
  const store = fakeStore({ 'qwen4-35b': 'model' }); let tries = 0; store.save = () => { tries++; throw new Error('ENOSPC') }
  const { L, shelf } = make({}, {}, { store, tick: 2 }); L.jobs.push({ id: 'model:' + Q, status: 'error', running: false })
  await shelf.advance(); shelf.dispose(); const n = tries; await sleep(80); assert.equal(tries, n)
})
test('a write that fails at the last step leaves no temporary file behind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shelf-')), file = join(dir, 'installs.json'); mkdirSync(file) // the rename onto a folder fails, after the temporary file was written
  assert.throws(() => fileStore(file).save({ a: 'model' })); assert.deepEqual(readdirSync(dir), ['installs.json'])
})

// busy without filling Lemonade up
test('while Lemonade is busy, any number of page polls leave one health request and one list request waiting in it', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry()); L.loaded = [Q]; await shelf.state(); L.busy = true; L.parked = 0
  const t = Date.now(); for (let i = 0; i < 12; i++) assert.equal((await shelf.state()).server.busy, true)
  assert.equal(L.parked, 2); assert.ok(Date.now() - t < 12 * 40, `took ${Date.now() - t} ms`) // only the first poll waits the grace time
  L.loaded = []; L.busy = false; await sleep(30); const s = await shelf.state()
  assert.equal(s.server.busy, false); assert.equal(model(s, 'qwen4-35b').loaded, false); assert.equal(L.parked, 2)
})
test('one of the two staying silent is enough for busy, and a check or a Cancel meanwhile adds no waiting request', async () => {
  const { L, store, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); await shelf.state(); L.busy = true; L.parked = 0
  const f = L.fetch; L.fetch = (u, i) => (u.endsWith('/v1/health') ? f(u.replace('health', 'downloads'), i).then(() => new Response(JSON.stringify({ version: 't', all_models_loaded: [] }))) : f(u, i))
  assert.equal((await shelf.state()).server.busy, true); assert.equal(L.parked, 1) // health answers, the list does not
  await assert.rejects(shelf.advance(), /did not answer in time/); await assert.rejects(shelf.act('cancel', 'qwen4-35b'), /did not answer in time/)
  assert.equal(L.parked, 1); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('a dsh that starts while Lemonade is busy says that it knows nothing yet, and judges nothing', async () => {
  const { L, shelf } = make({ downloaded: [Q], freeGB: 20 }, entry()); L.busy = true
  const s = await shelf.state(); assert.equal(s.server.busy, true); assert.equal(s.server.known, false)
  const m = model(s, 'qwen4-35b'); assert.equal(m.problem, null); assert.equal(m.filesGone, false)
  L.busy = false; await sleep(30); const after = await shelf.state(); assert.equal(after.server.known, true); assert.equal(model(after, 'qwen4-35b').downloaded, true)
})
test('"files are gone" is not said from an old list while Lemonade is busy', async () => {
  const { L, shelf } = make({}, entry()); assert.equal(model(await shelf.state(), 'qwen4-35b').filesGone, true)
  L.busy = true; const s = await shelf.state(); assert.equal(s.server.known, true); assert.equal(model(s, 'qwen4-35b').filesGone, false)
})
test('a server error on the job list is neither "needs a key" nor "too old"', async () => {
  const { L, shelf } = make(); const f = L.fetch; L.fetch = (u, i) => (u.endsWith('/v1/downloads') ? new Response('{"error":"starting"}', { status: 503 }) : f(u, i))
  const s = await shelf.state(); assert.deepEqual([s.server.ok, s.server.needsKey, s.server.tooOld ?? false], [false, false, false])
})
test('a Lemonade from before the job list existed is called too old, not stopped', async () => {
  const { L, shelf } = make(); const f = L.fetch; L.fetch = (u, i) => (u.endsWith('/v1/downloads') ? new Response('{"error":"Not Found"}', { status: 404 }) : f(u, i))
  const s = await shelf.state(); assert.equal(s.server.ok, true); assert.equal(s.server.tooOld, true); assert.equal(s.server.version, null); assert.equal(s.models.length, 2)
  await assert.rejects(shelf.act('install', 'qwen4-35b'), /2026\.47\.1/); assert.deepEqual(paths(L), [])
})

// Free memory
test('a Free memory that Lemonade refuses because the model is already out of memory is no error', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry()); const f = L.fetch
  L.fetch = async (u, i) => (u.endsWith('/v1/unload') ? new Response(JSON.stringify({ error: 'Model not loaded' }), { status: 404 }) : f(u, i))
  await shelf.act('unload', 'qwen4-35b'); await shelf.settled(); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, null)
  L.loaded = [Q]; await shelf.act('unload', 'qwen4-35b'); await shelf.settled(); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, 'The memory could not be freed: Model not loaded')
})
test('the card gets whole sentences', async () => {
  const { L, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'model' }) }); L.pullError = { [Q]: 'No such model' }; L.pullStatus = 404
  await shelf.advance(); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, 'The install stopped: No such model')
})
