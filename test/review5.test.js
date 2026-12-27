// Cases from the fifth review round (2026-12-26).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, chmodSync } from 'node:fs'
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
const readOnly = (saved = {}) => { const S = fakeStore(saved); S.tries = 0; S.save = () => { S.tries++; throw new Error('ENOSPC: no space left on device') }; return S }

// Cancel
test('once Lemonade has taken a Cancel, trouble during the wait never puts the download back', async () => {
  for (const fail of [() => { throw new TypeError('fetch failed') }, () => status(503)]) {
    const { L, store, shelf } = make({}, {}, { patience: 5 }); await shelf.act('install', 'qwen4-35b'); L.slowCancel = 1; L.cancelling = 1000; let cancelled = false
    answer(L, (p, i) => { if (p === '/v1/downloads/control') cancelled = true; else if (cancelled && p === '/v1/downloads' && !i.body) return fail(); return null })
    await assert.rejects(shelf.act('cancel', 'qwen4-35b')); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
    L.fetch = fake().fetch; L.jobs[0].running = false; cancelled = false; await shelf.advance(); assert.deepEqual(pulls(L), [Q]) // only the first pull
    shelf.dispose()
  }
})
test('a Cancel that could not finish leaves no note on a model that had none', async () => {
  const { L, store, shelf } = make({ downloaded: [Q] }, entry(), { patience: 2 }); L.jobs.push(running('model:' + Q)); L.slowCancel = 1; L.cancelling = 1000
  await assert.rejects(shelf.act('cancel', 'qwen4-35b'), /still stopping/); assert.deepEqual(store.saved, {})
})
test('Cancel deletes partial files only when Lemonade lists the model as not downloaded', async () => {
  const { L, shelf } = make({ backend: 'installable', downloaded: [Q] }, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }) // the engine is gone, so Lemonade hides its models
  const s = await shelf.act('cancel', 'qwen4-35b'); assert.ok(!paths(L).includes('/v1/delete')); assert.equal(L.downloaded.has(Q), true)
  assert.match(model(s, 'qwen4-35b').removeError, /does not list/)
})
test('Resume waits for a cancelled job whose worker is still running, as it does for a paused one', async () => {
  const { L, shelf } = make({}, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); L.jobs.push({ ...running('model:' + Q), status: 'cancelled' })
  setTimeout(() => { L.jobs[0].running = false }, 300); const t = Date.now()
  await shelf.act('install', 'qwen4-35b'); assert.ok(Date.now() - t >= 250); assert.equal(L.jobs.find((j) => j.id === 'model:' + Q).status, 'downloading'); shelf.dispose()
})

// a note file that cannot be written (a full disk)
test('on a disk that takes no more writes, Cancel and Remove still work, nothing is pulled again, and the log says it once', async () => {
  const a = make({}, {}, { store: readOnly({ 'qwen4-35b': 'model' }) }); a.L.jobs.push(running('model:' + Q))
  const s = await a.shelf.act('cancel', 'qwen4-35b'); assert.ok(paths(a.L).includes('/v1/delete')); assert.equal(model(s, 'qwen4-35b').step, null)
  a.L.calls.length = 0; const tries = a.store.tries; for (let i = 0; i < 5; i++) await a.shelf.advance()
  assert.deepEqual(pulls(a.L), []); assert.equal(a.store.tries, tries); assert.equal(a.logs.filter((l) => /could not write down/.test(l)).length, 1)
  const b = make({ downloaded: [Q] }, entry(), { store: readOnly() })
  await b.shelf.act('remove', 'qwen4-35b'); await b.shelf.settled(); assert.equal(b.L.downloaded.has(Q), false); assert.equal(b.settings.providers['local-qwen4-35b'], undefined)
  assert.equal(model(await b.shelf.state(), 'qwen4-35b').removing, false)
})
test('what could not be written is written with the next note that can be', async () => {
  const store = fakeStore({ 'qwen4-35b': 'model' }), save = store.save; let full = true; store.save = (o) => { if (full) throw new Error('ENOSPC'); save(o) }
  const { L, shelf } = make({}, {}, { store }); L.jobs.push(running('model:' + Q)); await shelf.act('cancel', 'qwen4-35b'); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  full = false; await shelf.act('install', 'flash-next'); assert.deepEqual(store.saved, { 'flash-next': 'model' }); shelf.dispose()
})
test('a failed write of the note file leaves no temporary file, and a good one replaces the file whole', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shelf-')), file = join(dir, 'installs.json'), s = fileStore(file)
  s.save({ a: 'model' }); assert.equal(readFileSync(file, 'utf8'), '{"a":"model"}\n'); assert.deepEqual(readdirSync(dir), ['installs.json'])
  const tight = fileStore(join(dir, 'installs.json', 'under-a-file.json')); assert.throws(() => tight.save({ b: 'model' })); assert.deepEqual(readdirSync(dir), ['installs.json'])
  if (process.getuid?.() !== 0) { chmodSync(dir, 0o555); assert.throws(() => s.save({ c: 'model' })); chmodSync(dir, 0o755); assert.deepEqual(readdirSync(dir), ['installs.json']); assert.deepEqual(s.load(), { a: 'model' }) }
})

// Remove
test('a page poll during a Remove that fails does not finish that Remove behind its back', async () => {
  const { L, settings, store, shelf } = make({ downloaded: [Q] }, entry()); let release; const mutate = settings.mutate.bind(settings)
  settings.mutate = async (ns, ops) => { if (ops[0].op === 'unset') { await new Promise((r) => { release = r }); throw new Error('settings are locked') } return mutate(ns, ops) }
  const remove = shelf.act('remove', 'qwen4-35b'); await sleep(10); await shelf.state(); release()
  await assert.rejects(remove, /settings are locked/); settings.mutate = mutate; await shelf.settled(); await sleep(10); await shelf.settled()
  assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(paths(L), []); assert.deepEqual(store.saved, {})
})
test('server errors on a delete count only in a row', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, {}, { tick: 1 }); let n = 0
  answer(L, (p) => { if (p !== '/v1/delete') return null; n++; if (n > 12) return null; if (n % 4 === 0) throw new TypeError('fetch failed'); return status(503) })
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.equal(n, 13); assert.equal(L.downloaded.has(Q), false); assert.equal(model(await shelf.state(), 'qwen4-35b').removeError, null)
})

// the install steps
test('a failed first pull after the engine is tried again, whatever older job of the model is listed', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }); L.jobs.push({ id: 'model:' + Q, status: 'error', running: false, error: 'old trouble' })
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); let bad = 1; answer(L, (p) => (p === '/v1/pull' && bad-- > 0 ? status(503) : null))
  await assert.rejects(shelf.advance()); assert.deepEqual(store.saved, { 'qwen4-35b': 'engine' })
  await shelf.advance(); assert.deepEqual(pulls(L), [Q]); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, null); shelf.dispose()
})
test('a second dsh does not undo a Cancel when the engine has just ended', async () => {
  const L = fake({ backend: 'installable' }), store = fakeStore({ 'qwen4-35b': 'engine' }); L.jobs.push({ id: 'backend:halogen:rocm', status: 'completed', running: false }); L.backend = 'installed'; let release
  const b = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', store, fetch: async (u, i) => { if (u.endsWith('/v1/downloads')) await new Promise((r) => { release = r }); return L.fetch(u, i) } })
  const check = b.advance(); await sleep(10); store.save({}); release(); await check; assert.deepEqual(store.saved, {}); assert.deepEqual(pulls(L), [])
})
test('the room for two downloads counts a paused one, and nothing that is complete or the model itself', async () => {
  const paused = make({ freeGB: 60 }, {}, { store: fakeStore({ 'qwen4-35b': 'paused' }) }); await assert.rejects(paused.shelf.act('install', 'flash-next'), /room for only one/)
  const done = make({ freeGB: 60, downloaded: [Q] }); await done.shelf.act('install', 'flash-next'); assert.deepEqual(pulls(done.L), [F]); done.shelf.dispose()
  const alone = make({ freeGB: 46 }); await alone.shelf.act('install', 'qwen4-35b'); await alone.shelf.act('install', 'qwen4-35b'); alone.shelf.dispose() // itself, again
  const tight = make({ freeGB: 84 }); await tight.shelf.act('install', 'qwen4-35b'); tight.L.jobs[0].cumulative_bytes_downloaded = 0; await assert.rejects(tight.shelf.act('install', 'flash-next'), /room/) // 40 + 40 + 5 spare, with the fake's 40 GB each
  const part = make({ freeGB: 60 }); await part.shelf.act('install', 'qwen4-35b'); part.L.jobs[0].cumulative_bytes_downloaded = 30e9; await part.shelf.act('install', 'flash-next'); assert.deepEqual(pulls(part.L), [Q, F]); tight.shelf.dispose(); part.shelf.dispose()
})

// the timer
test('an Install during a check does not leave two timers running', async () => {
  const { L, shelf } = make({}, {}, { tick: 20, store: fakeStore({ 'flash-next': 'model' }) }); L.jobs.push(running('model:' + F))
  answer(L, async (p, i) => { if (p === '/v1/downloads' && !i.body) await sleep(30); return null }) // a check takes longer than a tick
  shelf.resume(); await sleep(30); await shelf.act('install', 'qwen4-35b'); await sleep(100); const polls = L.polls; await sleep(500)
  const each = (L.polls - polls) / (500 / 50); assert.ok(each <= 2.6, `list calls per round: ${each}`); shelf.dispose() // two models, one round every 50 ms
})
