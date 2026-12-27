// Cases from the first review round (2026-12-26): overlapping work, stops in the middle, paused jobs, refused steps.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShelf, apply } from '../lib/index.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen', F = 'Qwen3.8-Flash-Next-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pulls = (L) => L.calls.filter(([p]) => p === '/v1/pull').map(([, b]) => b.model_name)
const paths = (L) => L.calls.map(([p]) => p)
const running = (id) => ({ id, status: 'downloading', running: true, cumulative_bytes_downloaded: 1e9, total_download_size: 40e9 })
const shelfOn = (L, o = {}) => createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => L.fetch(u, i), ...o })

// one piece of work at a time
test('a cancel that arrives while a check is pulling the model wins', async () => {
  const { L, store, shelf } = make({ backend: 'installable' })
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm')
  const f = L.fetch; let hold; const inPull = new Promise((entered) => { L.fetch = async (url, init) => { if (url.endsWith('/v1/pull')) { entered(); await new Promise((r) => { hold = r }) } return f(url, init) } })
  const run = shelf.advance(); await inPull
  const cancel = shelf.act('cancel', 'qwen4-35b'); await sleep(5); hold(); await run; const s = await cancel
  assert.equal(model(s, 'qwen4-35b').step, null); assert.deepEqual(store.saved, {}); assert.ok(!L.jobs.some((j) => j.running))
  await shelf.advance(); assert.deepEqual(pulls(L), [Q]); shelf.dispose()
})
test('with two models waiting, cancelling one during a check leaves it cancelled', async () => {
  const { L, store, shelf } = make({ backend: 'installable' })
  await shelf.act('install', 'qwen4-35b'); await shelf.act('install', 'flash-next'); L.finish('backend:halogen:rocm')
  const f = L.fetch; let hold, held = false; const inPull = new Promise((entered) => { L.fetch = async (url, init) => { if (url.endsWith('/v1/pull') && !held) { held = true; entered(); await new Promise((r) => { hold = r }) } return f(url, init) } })
  const run = shelf.advance(); await inPull
  const cancel = shelf.act('cancel', 'flash-next'); await sleep(5); hold(); await run; await cancel
  assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); assert.ok(!L.jobs.some((j) => j.id === 'model:' + F && j.running))
  await shelf.advance(); assert.ok(!L.jobs.some((j) => j.id === 'model:' + F)); shelf.dispose()
})
test('after dispose a check that was under way does nothing more', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' }); L.jobs.push(running('model:' + Q))
  let slow = 60
  const old = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', store, tick: 20, fetch: async (url, init) => { if (url.endsWith('/v1/downloads') && !init.body) await sleep(slow); return L.fetch(url, init) } })
  old.resume(); await sleep(40); old.dispose(); await sleep(80); slow = 0 // the one call that was on its way comes back and nothing follows it
  const neu = shelfOn(L, { store }); await neu.act('cancel', 'qwen4-35b')
  const polls = L.polls, calls = L.calls.length; await sleep(300)
  assert.equal(L.polls, polls); assert.equal(L.calls.length, calls); assert.deepEqual(store.saved, {}); neu.dispose()
})

// paused stays paused
test('a paused download is written down as paused and does not start again when Lemonade loses its job list', async () => {
  const { L, store, shelf } = make({}, {}, { tick: 10 })
  await shelf.act('install', 'qwen4-35b'); await shelf.act('pause', 'qwen4-35b')
  assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
  L.jobs = []; L.calls.length = 0; const polls = L.polls
  await shelf.advance(); await sleep(80)
  assert.deepEqual(pulls(L), []); assert.equal(L.polls, polls); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
  const s = await shelf.state(); assert.equal(model(s, 'qwen4-35b').step, 'paused')
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(pulls(L), [Q]); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('a download paused in Lemonade\'s own app is noticed, and so is its resume there', async () => {
  const { L, store, shelf } = make()
  await shelf.act('install', 'qwen4-35b'); L.jobs[0].running = false; L.jobs[0].status = 'paused'
  await shelf.advance(); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
  L.jobs[0].running = true; L.jobs[0].status = 'downloading'; await shelf.state()
  assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  L.finish('model:' + Q); await shelf.advance(); assert.deepEqual(store.saved, {}); shelf.dispose()
})
test('a paused engine download keeps the install waiting, is looked at seldom, and Resume starts the engine again', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }, {}, { tick: 10 })
  await shelf.act('install', 'qwen4-35b'); await shelf.act('install', 'flash-next'); L.jobs[0].running = false; L.jobs[0].status = 'paused'
  await shelf.advance(); assert.deepEqual(store.saved, { 'qwen4-35b': 'engine', 'flash-next': 'engine' }); assert.equal(model(await shelf.state(), 'qwen4-35b').step, 'engine')
  await sleep(60); const polls = L.polls; await sleep(450); assert.ok(L.polls - polls >= 2 && L.polls - polls <= 8, `polls ${L.polls - polls}`) // 200 ms apart, two models
  L.calls.length = 0; await shelf.act('install', 'qwen4-35b'); assert.deepEqual(paths(L), ['/v1/install']); assert.equal(L.jobs[0].running, true)
  L.finish('backend:halogen:rocm'); await sleep(100); assert.deepEqual(pulls(L).sort(), [F, Q].sort()); shelf.dispose() // both were waiting for the same engine
})
test('an engine job finished in Lemonade\'s own app while it was paused here is noticed without the page', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }, {}, { tick: 10 })
  await shelf.act('install', 'qwen4-35b'); L.jobs[0].running = false; L.jobs[0].status = 'paused'; await sleep(80)
  L.jobs[0].running = true; L.jobs[0].status = 'downloading'; L.finish('backend:halogen:rocm'); await sleep(450)
  assert.deepEqual(pulls(L), [Q]); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('pausing a download that was not started here leaves no note', async () => {
  const { L, store, shelf } = make(); L.jobs.push(running('model:' + Q))
  await shelf.act('pause', 'qwen4-35b'); assert.deepEqual(store.saved, {}); assert.equal(L.jobs[0].status, 'paused')
})

// a step Lemonade refuses
test('a step Lemonade refuses stops that install with the reason and does not hold up the other model', async () => {
  const { L, store, shelf, logs } = make({ backend: 'installable' })
  await shelf.act('install', 'qwen4-35b'); await shelf.act('install', 'flash-next'); L.finish('backend:halogen:rocm')
  L.pullError = { [Q]: 'Lemond is in offline mode' }; L.pullStatus = 409
  await shelf.advance()
  assert.deepEqual(store.saved, { 'flash-next': 'model' }); assert.ok(L.jobs.some((j) => j.id === 'model:' + F))
  const s = await shelf.state(); assert.match(model(s, 'qwen4-35b').stopped, /offline mode/); assert.equal(model(s, 'qwen4-35b').step, null); assert.equal(model(s, 'flash-next').stopped, null)
  assert.equal(logs.filter((l) => /offline mode/.test(l)).length, 1)
  L.pullError = null; await shelf.act('install', 'qwen4-35b'); assert.equal(model(await shelf.state(), 'qwen4-35b').stopped, null); shelf.dispose()
})
test('Lemonade not answering keeps the note and is tried again', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b')
  L.up = false; await assert.rejects(shelf.advance(), /not answering/); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  L.up = true; L.finish('model:' + Q); await shelf.advance(); assert.deepEqual(store.saved, {}); shelf.dispose()
})
test('a picker entry that cannot be written stops the install with the reason', async () => {
  const { L, settings, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.finish('model:' + Q)
  settings.broken = 'profile is read-only'; await shelf.advance()
  assert.deepEqual(store.saved, {}); const m = model(await shelf.state(), 'qwen4-35b'); assert.match(m.stopped, /read-only/); assert.equal(m.downloaded, true); assert.equal(m.inPicker, false)
})
test('an engine that asks for a manual step at install time refuses with that step', async () => {
  const { L, store, shelf } = make({ backend: 'installable' }); L.installAnswer = { action: 'sudo apt install podman' }
  await assert.rejects(shelf.act('install', 'qwen4-35b'), /sudo apt install podman/); assert.deepEqual(store.saved, {})
})
test('when the engine job is gone: update_required installs again, a manual step ends the install', async () => {
  const a = fake({ backend: 'update_required' }), sa = fakeStore({ 'qwen4-35b': 'engine' }); const one = shelfOn(a, { store: sa })
  await one.advance(); assert.deepEqual(paths(a), ['/v1/install']); assert.deepEqual(sa.saved, { 'qwen4-35b': 'engine' })
  const b = fake({ backend: 'action_required' }), sb = fakeStore({ 'qwen4-35b': 'engine' }); const two = shelfOn(b, { store: sb })
  await two.advance(); assert.deepEqual(paths(b), []); assert.deepEqual(sb.saved, {}); one.dispose(); two.dispose()
})
test('only the model itself being downloaded counts as downloaded', async () => {
  const L = fake({ downloaded: [F] }), store = fakeStore({ 'qwen4-35b': 'model' }), settings = fakeSettings()
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.deepEqual(pulls(L), [Q]); assert.equal(settings.providers['local-qwen4-35b'], undefined); shelf.dispose()
})
test('Install on a model that is already downloaded only adds it', async () => {
  const { L, settings, store, shelf } = make({ downloaded: [Q] })
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(paths(L), []); assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, {})
})

// Cancel
test('Cancel works when Lemonade no longer knows the job, and still deletes the partial files', async () => {
  const { L, store, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.jobs = []; L.calls.length = 0
  await shelf.act('cancel', 'qwen4-35b')
  assert.deepEqual(store.saved, {}); assert.ok(paths(L).includes('/v1/delete'))
})
test('Cancel tells Lemonade to cancel, waits until the job has stopped, then removes it', async () => {
  const { L, shelf } = make(); await shelf.act('install', 'qwen4-35b'); L.slowCancel = 1; L.cancelling = 3; L.calls.length = 0; const polls = L.polls
  await shelf.act('cancel', 'qwen4-35b')
  assert.deepEqual(L.calls.map(([p, b]) => p + (b.action ? ':' + b.action : '')), ['/v1/downloads/control:cancel', '/v1/downloads/control:remove', '/v1/delete'])
  assert.ok(L.polls - polls >= 3)
})

// Remove
test('Remove takes the model out of the picker before any file is deleted', async () => {
  const { L, settings, store, shelf } = make({ downloaded: [Q] }); await shelf.act('add', 'qwen4-35b'); store.save({ 'qwen4-35b': 'model' })
  let release; L.hold = new Promise((r) => { release = r })
  await shelf.act('remove', 'qwen4-35b')
  assert.equal(settings.providers['local-qwen4-35b'], undefined); assert.equal(L.downloaded.has(Q), true) // a stop of dsh here leaves files without an entry, which the page can show and repair
  release(); await shelf.settled(); assert.equal(L.downloaded.has(Q), false)
})
test('Remove clears a note, so a later check does not add the model again', async () => {
  const L = fake({ downloaded: [Q] }), settings = fakeSettings(), store = fakeStore({ 'qwen4-35b': 'model' })
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  L.deleteError = 'busy'; await shelf.act('remove', 'qwen4-35b'); await shelf.settled()
  assert.deepEqual(store.saved, {}); await shelf.advance(); assert.equal(settings.providers['local-qwen4-35b'], undefined)
})
test('when the picker entry cannot be taken out, nothing is deleted', async () => {
  const { L, settings, shelf } = make({ downloaded: [Q] }); await shelf.act('add', 'qwen4-35b'); settings.broken = 'profile is read-only'
  await assert.rejects(shelf.act('remove', 'qwen4-35b'), /read-only/); await shelf.settled()
  assert.ok(!paths(L).includes('/v1/delete')); assert.equal(model(await shelf.state(), 'qwen4-35b').removing, false)
})
test('a failed Remove is forgotten at the next action on that model', async () => {
  const { L, shelf } = make({ downloaded: [Q] }); L.deleteError = 'disk is read-only'
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.ok(model(await shelf.state(), 'qwen4-35b').removeError)
  const s = await shelf.act('add', 'qwen4-35b'); assert.equal(model(s, 'qwen4-35b').removeError, null)
})
test('an entry whose files are gone can be taken out of the picker without a call to Lemonade', async () => {
  const { L, settings, shelf } = make({}, { 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' }, mine: {} })
  const m = model(await shelf.state(), 'qwen4-35b'); assert.equal(m.inPicker, true); assert.equal(m.downloaded, false)
  await shelf.act('forget', 'qwen4-35b'); assert.deepEqual(Object.keys(settings.providers), ['mine']); assert.deepEqual(paths(L), [])
})
test('Free memory asks Lemonade to unload', async () => {
  const { L, shelf } = make({ downloaded: [Q] }); L.loaded = [Q]
  const s = await shelf.act('unload', 'qwen4-35b'); assert.deepEqual(paths(L), ['/v1/unload']); assert.equal(model(s, 'qwen4-35b').loaded, false)
})

// keys
test('entries are rewritten only when their key reference is wrong, and only when they point at this Lemonade', async () => {
  const { settings, shelf } = make({ downloaded: [Q] }, { 'local-flash-next': { baseURL: 'http://elsewhere/v1', apiKeyEnv: 'THEIRS' } })
  await shelf.act('add', 'qwen4-35b'); const writes = settings.writes
  for (let i = 0; i < 3; i++) await shelf.state()
  assert.equal(settings.writes, writes); assert.equal(settings.providers['local-flash-next'].apiKeyEnv, 'THEIRS')
})
test('a credential store that throws counts as no key', async () => {
  const credentials = { resolve: async () => { throw new Error('store is locked') }, set: async () => { throw new Error('store is locked') } }
  const { L, settings, shelf } = make({ downloaded: [Q] }, {}, { credentials })
  await shelf.act('add', 'qwen4-35b'); assert.equal(settings.providers['local-qwen4-35b'].apiKeyEnv, 'LOCAL_SHELF_LEMONADE_KEY'); assert.ok(L.auth.every((a) => a === null))
})

// the timer
test('an install goes on by itself, and stops polling when it has ended', async () => {
  const { L, settings, store, shelf } = make({ backend: 'installable' }, {}, { tick: 10 })
  await shelf.act('install', 'qwen4-35b'); await sleep(40); L.finish('backend:halogen:rocm'); await sleep(60); assert.deepEqual(pulls(L), [Q])
  L.finish('model:' + Q); await sleep(60); assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, {})
  const polls = L.polls; await sleep(80); assert.equal(L.polls, polls)
})
test('resume goes on with what a former run left, and dispose stops it', async () => {
  const L = fake(), settings = fakeSettings(), store = fakeStore({ 'qwen4-35b': 'model' }); L.jobs.push(running('model:' + Q))
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store, tick: 10 })
  await sleep(50); assert.equal(L.polls, 0)
  shelf.resume(); await sleep(60); assert.ok(L.polls > 1); L.finish('model:' + Q); await sleep(60); assert.ok(settings.providers['local-qwen4-35b'])
  const two = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store: fakeStore({ 'flash-next': 'model' }), tick: 10 })
  L.jobs.push(running('model:' + F)); two.resume(); await sleep(40); two.dispose(); const polls = L.polls; await sleep(80); assert.equal(L.polls, polls)
})
test('while Lemonade is down the checks slow down and the log says it once', async () => {
  const L = fake({ up: false }), logs = []; let tries = 0
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: (u, i) => { tries++; return L.fetch(u, i) }, store: fakeStore({ 'qwen4-35b': 'model' }), tick: 10, log: (m) => logs.push(m) })
  shelf.resume(); await sleep(400); shelf.dispose()
  assert.ok(tries >= 3 && tries <= 7, `tries ${tries}`); assert.deepEqual(logs, ['install check failed: Lemonade is not answering'])
})

// routes
function fakeCtx() {
  const routes = {}, offs = []
  return { routes, offs, settings: fakeSettings(), credentials: fakeCredentials(), webServer: { register: (r) => { routes[r.path] = r; return () => { delete routes[r.path] } } }, effect: (fn) => { offs.push(fn()) } }
}
async function call(route, { method = 'GET', headers = {}, body, peer = {} } = {}) {
  const req = { method, headers, async *[Symbol.asyncIterator]() { if (body) yield body } }
  const res = { writeHead(s) { this.status = s }, end(t) { this.body = JSON.parse(t) } }
  await route.handler(req, res, peer); return res
}
test('the act route takes a small JSON POST and nothing else, and the plugin writes to stderr only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'shelf-home-')); mkdirSync(join(home, 'state', 'dsh-local-shelf'), { recursive: true }); writeFileSync(join(home, 'state', 'dsh-local-shelf', 'installs.json'), '{"qwen4-35b":"model"}')
  const env = process.env.DSH_HOME; process.env.DSH_HOME = home; process.env.LOCAL_SHELF_LEMONADE_URL = 'http://lemonade.test'
  const realFetch = globalThis.fetch, asked = []; globalThis.fetch = async (url) => { asked.push(String(url)); throw new TypeError('fetch failed') }
  const out = [], err = [], so = process.stdout.write, se = process.stderr.write
  process.stdout.write = function (c, ...a) { if (String(c).startsWith('local-shelf')) out.push(String(c)); return so.call(this, c, ...a) }
  process.stderr.write = function (c, ...a) { if (String(c).startsWith('local-shelf')) { err.push(String(c)); const cb = a.at(-1); if (typeof cb === 'function') cb(); return true } return se.call(this, c, ...a) }
  try {
    const ctx = fakeCtx(); apply(ctx, {}); const act = ctx.routes['/local-shelf/act'], json = { 'content-type': 'application/json' }, good = '{"action":"install","key":"qwen4-35b"}'
    for (const [o, re] of [
      [{ method: 'GET', headers: json }, /Invalid request/], [{ method: 'PUT', headers: json, body: good }, /Invalid request/],
      [{ method: 'POST', headers: { 'content-type': 'text/plain' }, body: good }, /Invalid request/], [{ method: 'POST', headers: {}, body: good }, /Invalid request/],
      [{ method: 'POST', headers: json, body: 'null' }, /Invalid request/], [{ method: 'POST', headers: json, body: '[]' }, /Invalid request/], [{ method: 'POST', headers: json, body: '{"action":1,"key":{}}' }, /Invalid request/],
      [{ method: 'POST', headers: json, body: '{"action":"install","key":"' + 'x'.repeat(5000) + '"}' }, /too large/],
      [{ method: 'POST', headers: json, body: '{"action":"constructor","key":"qwen4-35b"}' }, /Unknown action/], [{ method: 'POST', headers: json, body: '{"action":"install","key":"__proto__"}' }, /Unknown model/],
      [{ method: 'POST', headers: json, body: good }, /not running/],
    ]) { const r = await call(act, o); assert.equal(r.status, 409, JSON.stringify(o)); assert.match(r.body.error, re) }
    await sleep(1700) // the note from a former run is picked up at start
    assert.ok(asked.includes('http://lemonade.test/v1/downloads')); assert.deepEqual(out, []); assert.deepEqual(err, ['local-shelf: install check failed: Lemonade is not answering\n'])
    for (const off of ctx.offs) off()
  } finally { globalThis.fetch = realFetch; process.stdout.write = so; process.stderr.write = se; if (env === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = env; delete process.env.LOCAL_SHELF_LEMONADE_URL }
})
