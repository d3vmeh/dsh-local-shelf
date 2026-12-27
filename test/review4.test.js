// Cases from the fourth review round (2026-12-26).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShelf } from '../lib/index.js'
import { fileStore } from '../lib/store.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen', F = 'Qwen3.8-Flash-Next-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pulls = (L) => L.calls.filter(([p]) => p === '/v1/pull').map(([, b]) => b.model_name)
const paths = (L) => L.calls.map(([p, b]) => p + (b.action ? ':' + b.action : ''))
const running = (id, done = 1e9) => ({ id, status: 'downloading', running: true, cumulative_bytes_downloaded: done, total_download_size: 40e9 })
const answer = (L, fn) => { const f = L.fetch; L.fetch = async (url, init) => (await fn(new URL(url).pathname, init)) ?? f(url, init) }
const status = (n, error = 'starting up') => new Response(JSON.stringify({ error }), { status: n })
const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })
const readOnly = (saved = {}) => { const S = fakeStore(saved); S.save = () => { throw new Error('EACCES: permission denied') }; return S }

// Remove
test('a delete Lemonade keeps failing with a server error is given up after five tries, and the card is free again', async () => {
  const { L, store, shelf, logs } = make({ downloaded: [Q] }, entry(), { tick: 1 }); L.deleteError = 'Permission denied'; L.deleteStatus = 500
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled()
  assert.equal(L.calls.filter(([p]) => p === '/v1/delete').length, 5); assert.deepEqual(store.saved, {})
  const m = model(await shelf.state(), 'qwen4-35b'); assert.match(m.removeError, /Permission denied/); assert.equal(m.removing, false); assert.equal(m.downloaded, true)
  assert.equal(logs.filter((l) => /Permission denied/.test(l)).length, 1)
  L.deleteError = null; await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.equal(L.downloaded.has(Q), false) // a second Remove in the same run works
})
test('a Remove left behind is picked up by a dsh that is already running, once its page asks', async () => {
  const L = fake({ downloaded: [Q] }), settings = fakeSettings(entry()), store = fakeStore({ 'qwen4-35b': 'remove' })
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  const s = await shelf.state(); assert.equal(model(s, 'qwen4-35b').removing, true); await shelf.settled(); await shelf.settled()
  assert.equal(settings.providers['local-qwen4-35b'], undefined); assert.equal(L.downloaded.has(Q), false); assert.deepEqual(store.saved, {})
})
test('a model with an update being pulled over it can have that pull stopped, and then be removed', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry()); L.jobs.push(running('model:' + Q))
  await assert.rejects(shelf.act('remove', 'qwen4-35b'), /under way/)
  await shelf.act('cancel', 'qwen4-35b'); assert.deepEqual(paths(L), ['/v1/downloads/control:cancel', '/v1/downloads/control:remove']); assert.equal(L.downloaded.has(Q), true)
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.equal(L.downloaded.has(Q), false)
})

// a note file that cannot be written
// (the test of a note file that cannot be written moved to review5.test.js: the behaviour changed there)
test('when the picker entry cannot be taken out, the Remove note is taken back', async () => {
  const { L, settings, store, shelf } = make({ downloaded: [Q] }, entry()); settings.sticky = ['local-qwen4-35b']; const notes = []; const save = store.save; store.save = (o) => { notes.push(JSON.stringify(o)); save(o) }
  await assert.rejects(shelf.act('remove', 'qwen4-35b'), /another settings file/); assert.deepEqual(notes, ['{"qwen4-35b":"remove"}', '{}']); assert.deepEqual(paths(L), [])
  assert.equal(model(await shelf.state(), 'qwen4-35b').removing, false); await shelf.settled(); assert.deepEqual(paths(L), [])
})
test('two processes writing the note file do not trip over each other\'s temporary file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shelf-')), file = join(dir, 'installs.json'), a = fileStore(file), b = fileStore(file)
  for (let i = 0; i < 50; i++) { a.save({ x: 'model' }); b.save({ y: 'model' }) }
  assert.deepEqual(readdirSync(dir), ['installs.json']); assert.deepEqual(a.load(), { y: 'model' })
})
test('only the four known steps are read from the note file', async () => {
  const { store, shelf } = make({}, {}, { store: fakeStore({ gone: 'model', 'qwen4-35b': 'sideways', 'flash-next': 'engine-paused', constructor: 'model' }) })
  const s = await shelf.state(); assert.equal(model(s, 'qwen4-35b').step, null); assert.equal(model(s, 'flash-next').step, null)
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})

// Cancel
test('Cancel waits until Lemonade has stopped the download before it takes the job off the list and deletes', async () => {
  const { L, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.slowCancel = 1; L.cancelling = 4; L.calls.length = 0; const order = []
  answer(L, (p, i) => { order.push(p === '/v1/downloads' ? (L.jobs[0]?.running ? 'list:running' : 'list:stopped') : i.body ? p + ':' + (JSON.parse(i.body).action ?? '') : p); return null })
  await shelf.act('cancel', 'qwen4-35b')
  const remove = order.indexOf('/v1/downloads/control:remove'), stopped = order.lastIndexOf('list:running')
  assert.ok(order.filter((x) => x === 'list:running').length >= 3); assert.ok(remove > stopped, order.join(' ')); assert.ok(order.indexOf('/v1/delete:') > remove)
})
test('when Lemonade is still stopping the download after the wait, nothing is deleted and Cancel can be pressed again', async () => {
  const { L, store, shelf } = make({}, {}, { patience: 3 }); await shelf.act('install', 'qwen4-35b'); L.slowCancel = 1; L.cancelling = 1000; L.calls.length = 0
  await assert.rejects(shelf.act('cancel', 'qwen4-35b'), /still stopping/); await shelf.advance()
  assert.deepEqual(paths(L), ['/v1/downloads/control:cancel']); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' }); assert.equal(model(await shelf.state(), 'qwen4-35b').step, 'paused')
  L.cancelling = 1; await shelf.act('cancel', 'qwen4-35b'); assert.ok(paths(L).includes('/v1/delete')); assert.deepEqual(store.saved, {})
})
test('partial files that could not be deleted after a Cancel are named on the card', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.deleteError = 'file is locked'
  const s = await shelf.act('cancel', 'qwen4-35b'); assert.match(model(s, 'qwen4-35b').removeError, /file is locked/); assert.deepEqual(store.saved, {})
})
test('a Cancel that Lemonade did not hear puts the note back', async () => {
  const { L, store, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); L.jobs.push({ id: 'model:' + Q, status: 'paused', running: false })
  answer(L, (p) => (p === '/v1/downloads/control' ? status(503) : null))
  await assert.rejects(shelf.act('cancel', 'qwen4-35b'), /starting up/); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
})
test('the Cancel of the engine step never touches a download: if the download has started meanwhile, it does nothing', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }); await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); await shelf.advance(); L.calls.length = 0
  const s = await shelf.act('unqueue', 'qwen4-35b'); assert.deepEqual(paths(L), []); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); assert.equal(model(s, 'qwen4-35b').step, 'model')
  const waiting = make({ backend: 'installable' }); await waiting.shelf.act('install', 'qwen4-35b'); waiting.L.calls.length = 0
  await waiting.shelf.act('unqueue', 'qwen4-35b'); assert.deepEqual(paths(waiting.L), []); assert.deepEqual(waiting.store.saved, {}); shelf.dispose(); waiting.shelf.dispose()
})

// the install steps
test('a second dsh that read the note before a Cancel does not pull after it', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' }); let release
  const b = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', store, fetch: async (u, i) => { if (u.endsWith('/v1/downloads')) await new Promise((r) => { release = r }); return L.fetch(u, i) } })
  const check = b.advance(); await sleep(10); store.save({}); release(); await sleep(10); release?.(); await check
  assert.deepEqual(pulls(L), []); assert.deepEqual(store.saved, {})
})
test('an old failed job of the model does not end an install that has just got its engine', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }); L.jobs.push({ id: 'model:' + Q, status: 'error', running: false, error: 'old trouble' })
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); await shelf.advance()
  assert.deepEqual(pulls(L), [Q]); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('two downloads are not started on a disk that has room for only one of them', async () => {
  const { L, shelf } = make({ freeGB: 60 }); await shelf.act('install', 'qwen4-35b'); L.jobs[0].cumulative_bytes_downloaded = 0
  await assert.rejects(shelf.act('install', 'flash-next'), /room for only one/); assert.deepEqual(pulls(L), [Q])
  const roomy = make({ freeGB: 100 }); await roomy.shelf.act('install', 'qwen4-35b'); await roomy.shelf.act('install', 'flash-next'); assert.deepEqual(pulls(roomy.L), [Q, F]); shelf.dispose(); roomy.shelf.dispose()
})

// the timer
test('after Resume of a paused engine the next check comes at once, not after the slow wait', async () => {
  const { L, shelf } = make({ backend: 'installable' }, {}, { tick: 10 })
  await shelf.act('install', 'qwen4-35b'); L.jobs[0].running = false; L.jobs[0].status = 'paused'; await sleep(60) // the slow wait of 200 ms has begun
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); await sleep(90); assert.deepEqual(pulls(L), [Q]); shelf.dispose()
})
test('the slow wait is only for when every install waits on a paused engine', async () => {
  const { L, shelf } = make({ backend: 'installable' }, {}, { tick: 10, store: fakeStore({ 'flash-next': 'model' }) }); L.jobs.push(running('model:' + F))
  await shelf.act('install', 'qwen4-35b'); const engine = L.jobs.find((j) => j.id.startsWith('backend')); engine.running = false; engine.status = 'paused'
  await sleep(60); const polls = L.polls; await sleep(150); assert.ok(L.polls - polls >= 8, `polls ${L.polls - polls}`); shelf.dispose()
})
test('dispose ends the timer: no check comes after it', async () => {
  const L = fake(); L.jobs.push(running('model:' + Q)); let asked = 0
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => { asked++; return L.fetch(u, i) }, store: fakeStore({ 'qwen4-35b': 'model' }), tick: 30 })
  shelf.resume(); shelf.dispose(); await sleep(80); assert.equal(asked, 0)
})

// the view
test('with Lemonade down the card still says what is under way', async () => {
  const { shelf } = make({ up: false }, {}, { store: fakeStore({ 'qwen4-35b': 'paused', 'flash-next': 'remove' }) }); const s = await shelf.state()
  assert.equal(model(s, 'qwen4-35b').step, 'paused'); assert.equal(model(s, 'flash-next').removing, true); assert.equal(model(s, 'flash-next').step, null); shelf.dispose()
})
