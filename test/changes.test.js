import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShelf, tooOld, apply } from '../lib/index.js'
import { fileStore } from '../lib/store.js'
import { fake, fakeSettings, fakeCredentials, fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen'

// Lemonade's API key
test('a key dsh knows is sent on every call, and the picker entry names it', async () => {
  const { L, settings, keys, shelf } = make({ key: 'sesame', downloaded: [Q] }, {}, { env: { LEMONADE_API_KEY: 'sesame' } })
  await shelf.act('add', 'qwen4-35b')
  assert.ok(L.auth.length > 3 && L.auth.every((a) => a === 'Bearer sesame'))
  assert.equal(settings.providers['local-qwen4-35b'].apiKeyEnv, 'LEMONADE_API_KEY')
  assert.deepEqual(keys, {}) // nothing stored under the real name: a stored value would hide a key set later
})
test('without a key no header is sent and the entry names the placeholder', async () => {
  const { L, settings, keys, shelf } = make({ downloaded: [Q] })
  await shelf.act('add', 'qwen4-35b')
  assert.ok(L.auth.every((a) => a === null))
  assert.equal(settings.providers['local-qwen4-35b'].apiKeyEnv, 'LOCAL_SHELF_LEMONADE_KEY'); assert.equal(keys.LOCAL_SHELF_LEMONADE_KEY, 'local')
})
test('Lemonade asking for a key is told apart from Lemonade not running', async () => {
  const { shelf } = make({ key: 'sesame' })
  const s = await shelf.state()
  assert.equal(s.server.ok, false); assert.equal(s.server.needsKey, true); assert.equal(s.models.length, 2)
  await assert.rejects(shelf.act('install', 'qwen4-35b'), /API key/)
  const down = make({ up: false }); const d = await down.shelf.state()
  assert.equal(d.server.ok, false); assert.equal(d.server.needsKey, false)
  await assert.rejects(down.shelf.act('install', 'qwen4-35b'), /not running/)
})
test('an entry is moved to the real key once dsh has one, and back, keeping the user\'s edits', async () => {
  const credentials = fakeCredentials()
  const { L, settings, shelf } = make({ downloaded: [Q] }, {}, { credentials })
  await shelf.act('add', 'qwen4-35b'); settings.providers['local-qwen4-35b'].displayName = 'Mine'
  credentials.env.LEMONADE_API_KEY = 'sesame'; await shelf.state()
  assert.equal(settings.providers['local-qwen4-35b'].apiKeyEnv, 'LEMONADE_API_KEY'); assert.equal(settings.providers['local-qwen4-35b'].displayName, 'Mine')
  delete credentials.env.LEMONADE_API_KEY; await shelf.state()
  assert.equal(settings.providers['local-qwen4-35b'].apiKeyEnv, 'LOCAL_SHELF_LEMONADE_KEY')
  assert.equal(L.calls.length, 0)
})
test('other people\'s providers are never rewritten', async () => {
  const { settings, shelf } = make({ downloaded: [Q] }, { mine: { apiKeyEnv: 'X', models: [] } }, { env: { LEMONADE_API_KEY: 'k' } })
  await shelf.act('add', 'qwen4-35b'); await shelf.state()
  assert.deepEqual(settings.providers.mine, { apiKeyEnv: 'X', models: [] })
})

// Lemonade's version
test('tooOld reads Lemonade version strings', () => {
  for (const [v, old] of [['2026.47.0', true], ['2026.47.1~1.abc', false], ['2026.52.0~1941.a65974dd', false], ['2027.1.0', false], ['2026.9.3', true], ['10.6.0', true], ['t', false], [undefined, false]]) assert.equal(tooOld(v), old, String(v))
})
test('an old Lemonade is shown and Install is refused before any call', async () => {
  const { L, shelf } = make({ version: '2026.45.3' })
  assert.equal((await shelf.state()).server.tooOld, true)
  await assert.rejects(shelf.act('install', 'qwen4-35b'), /2026\.47\.1/); assert.equal(L.calls.length, 0)
})

// engine states
test('an engine with an update waiting counts as installed', async () => {
  const { L, shelf } = make({ backend: 'update_available' })
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(L.calls.map(([p]) => p), ['/v1/pull']); shelf.dispose()
})
test('an engine that must be updated is installed first', async () => {
  const { L, shelf } = make({ backend: 'update_required' })
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(L.calls.map(([p]) => p), ['/v1/install']); shelf.dispose()
})
test('an engine that needs a manual step refuses the install and carries Lemonade\'s words', async () => {
  const { L, shelf } = make({ backend: 'action_required', message: 'Podman or Docker is missing', action: '1. sudo apt install podman' })
  const s = await shelf.state()
  assert.equal(s.engine.message, 'Podman or Docker is missing'); assert.equal(s.engine.action, '1. sudo apt install podman'); assert.match(model(s, 'qwen4-35b').problem, /manual step/)
  await assert.rejects(shelf.act('install', 'qwen4-35b'), /manual step/); assert.equal(L.calls.length, 0)
})

// remembered installs
test('each step of an install is written down and the note is cleared at the end', async () => {
  const { L, store, shelf } = make({ backend: 'installable' })
  await shelf.act('install', 'qwen4-35b'); assert.deepEqual(store.saved, { 'qwen4-35b': 'engine' })
  L.finish('backend:halogen:rocm'); await shelf.advance(); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' })
  L.finish('model:' + Q); await shelf.advance(); assert.deepEqual(store.saved, {}); shelf.dispose()
})
test('cancel and a failed download clear the note', async () => {
  const a = make(); await a.shelf.act('install', 'qwen4-35b'); await a.shelf.act('cancel', 'qwen4-35b'); assert.deepEqual(a.store.saved, {})
  const b = make(); await b.shelf.act('install', 'qwen4-35b'); b.L.finish('model:' + Q, 'error'); await b.shelf.advance(); assert.deepEqual(b.store.saved, {}); a.shelf.dispose(); b.shelf.dispose()
})
test('after a restart in the engine step the install goes on to the picker with no click', async () => {
  const L = fake({ backend: 'installable' }), settings = fakeSettings(), credentials = fakeCredentials(), store = fakeStore()
  const first = createShelf({ settings, credentials, base: 'http://l', fetch: L.fetch, store })
  await first.act('install', 'qwen4-35b'); first.dispose()
  const second = createShelf({ settings, credentials, base: 'http://l', fetch: L.fetch, store })
  assert.equal(model(await second.state(), 'qwen4-35b').waitingForEngine, true)
  L.finish('backend:halogen:rocm'); await second.advance(); assert.ok(L.calls.some(([p]) => p === '/v1/pull'))
  L.finish('model:' + Q); await second.advance()
  assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, {}); second.dispose()
})
test('after a restart during the download the model still reaches the picker', async () => {
  const L = fake(), settings = fakeSettings(), store = fakeStore({ 'qwen4-35b': 'model' })
  L.jobs.push({ id: 'model:' + Q, status: 'downloading', running: true, cumulative_bytes_downloaded: 1e9, total_download_size: 40e9 })
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.equal(settings.providers['local-qwen4-35b'], undefined)
  L.finish('model:' + Q); await shelf.advance(); assert.ok(settings.providers['local-qwen4-35b']); shelf.dispose()
})
test('a download that ended while dsh was closed is added at the next start', async () => {
  const L = fake({ downloaded: [Q] }), settings = fakeSettings(), store = fakeStore({ 'qwen4-35b': 'model' })
  const shelf = createShelf({ settings, credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.ok(settings.providers['local-qwen4-35b']); assert.deepEqual(store.saved, {}); assert.equal(L.calls.length, 0); shelf.dispose()
})
test('when Lemonade lost its job list the download is asked for again and resumes', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' })
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.deepEqual(L.calls.map(([p]) => p), ['/v1/pull']); assert.deepEqual(store.saved, { 'qwen4-35b': 'model' }); shelf.dispose()
})
test('when Lemonade lost the engine job the engine is asked for again', async () => {
  const L = fake({ backend: 'installable' }), store = fakeStore({ 'qwen4-35b': 'engine' })
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.deepEqual(L.calls.map(([p]) => p), ['/v1/install']); assert.deepEqual(store.saved, { 'qwen4-35b': 'engine' }); shelf.dispose()
})
test('a paused download stays remembered and stays paused', async () => {
  const L = fake(), store = fakeStore({ 'qwen4-35b': 'model' })
  L.jobs.push({ id: 'model:' + Q, status: 'paused', running: false })
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.equal(L.calls.length, 0); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' }); shelf.dispose()
})
test('notes for unknown models or steps are dropped', async () => {
  const L = fake(), store = fakeStore({ gone: 'model', 'qwen4-35b': 'sideways', constructor: 'model' })
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch: L.fetch, store })
  await shelf.advance(); assert.equal(L.calls.length, 0); shelf.dispose()
})
test('the file store survives a missing folder and a broken file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shelf-')), file = join(dir, 'state', 'x', 'installs.json')
  const s = fileStore(file); assert.deepEqual(s.load(), {})
  s.save({ a: 'model' }); assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: 'model' }); assert.deepEqual(fileStore(file).load(), { a: 'model' })
  writeFileSync(file, '{ not json'); assert.deepEqual(fileStore(file).load(), {})
  writeFileSync(file, '[1]'); assert.deepEqual(fileStore(file).load(), {})
  s.save({}); assert.ok(existsSync(file))
})

// Remove
test('Remove answers at once and finishes when Lemonade lets go of the model', async () => {
  const { L, settings, shelf } = make({ downloaded: [Q] })
  await shelf.act('add', 'qwen4-35b'); L.loaded = [Q]
  let release; L.hold = new Promise((r) => { release = r })
  const s = await shelf.act('remove', 'qwen4-35b')
  assert.equal(model(s, 'qwen4-35b').removing, true); assert.equal(model(s, 'qwen4-35b').inPicker, false); assert.equal(L.downloaded.has(Q), true)
  await assert.rejects(shelf.act('unload', 'qwen4-35b'), /being removed/)
  release(); await shelf.settled()
  const after = await shelf.state()
  assert.equal(model(after, 'qwen4-35b').removing, false); assert.equal(model(after, 'qwen4-35b').downloaded, false); assert.equal(settings.providers['local-qwen4-35b'], undefined)
})
test('a Remove that fails is shown on the card until the next action', async () => {
  const { L, settings, shelf } = make({ downloaded: [Q] })
  await shelf.act('add', 'qwen4-35b'); L.deleteError = 'disk is read-only'
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled()
  const s = await shelf.state()
  assert.match(model(s, 'qwen4-35b').removeError, /read-only/); assert.equal(model(s, 'qwen4-35b').removing, false); assert.equal(model(s, 'qwen4-35b').downloaded, true); assert.equal(settings.providers['local-qwen4-35b'], undefined)
  L.deleteError = null; await shelf.act('remove', 'qwen4-35b'); await shelf.settled()
  assert.equal(model(await shelf.state(), 'qwen4-35b').removeError, null)
})
test('the delete call has no time limit', async () => {
  const L = fake({ downloaded: [Q] }); const signals = []; const f = L.fetch
  const fetch = (url, init) => { if (url.endsWith('/v1/delete')) signals.push(init.signal); return f(url, init) }
  const shelf = createShelf({ settings: fakeSettings(), credentials: fakeCredentials(), base: 'http://l', fetch })
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.deepEqual(signals, [undefined])
})

// the picker entry is written as one path, so other providers stay as they are
test('adding a model touches only its own entry', async () => {
  const { settings, shelf } = make({ downloaded: [Q] }, { mine: { models: [{ id: 'a' }] } })
  await shelf.act('add', 'qwen4-35b'); assert.deepEqual(settings.providers.mine, { models: [{ id: 'a' }] }); assert.equal(settings.providers['local-qwen4-35b'].models[0].id, Q)
})

// routes
function fakeCtx() {
  const routes = {}, offs = []
  return { routes, offs, settings: fakeSettings(), credentials: fakeCredentials(), webServer: { register: (r) => { routes[r.path] = r; return () => { delete routes[r.path] } } }, effect: (fn) => { offs.push(fn()) } }
}
async function call(route, { method = 'GET', headers = {}, body, peer } = {}) {
  const req = { method, headers, async *[Symbol.asyncIterator]() { if (body) yield body } }
  const res = { writeHead(s) { this.status = s }, end(t) { this.body = JSON.parse(t) } }
  await route.handler(req, res, peer); return res
}
test('a request without a login is refused: dsh 0.2 has none, dsh 0.3 and later always pass one', async () => {
  const env = process.env.DSH_HOME; process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'shelf-home-')); process.env.LOCAL_SHELF_LEMONADE_URL = 'http://127.0.0.1:9'
  const ctx = fakeCtx(); apply(ctx, {})
  assert.deepEqual(Object.keys(ctx.routes).sort(), ['/local-shelf/act', '/local-shelf/lookup', '/local-shelf/popular', '/local-shelf/state'])
  for (const r of Object.values(ctx.routes)) assert.equal(r.auth, undefined) // the default is "required"
  const no = await call(ctx.routes['/local-shelf/state']); assert.equal(no.status, 403); assert.match(no.body.error, /dsh 0\.3/)
  const post = await call(ctx.routes['/local-shelf/act'], { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"install","key":"qwen4-35b"}' }); assert.equal(post.status, 403)
  const yes = await call(ctx.routes['/local-shelf/state'], { peer: {} }); assert.equal(yes.status, 200); assert.equal(yes.body.server.ok, false)
  const form = await call(ctx.routes['/local-shelf/act'], { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}', peer: {} }); assert.equal(form.status, 409)
  for (const off of ctx.offs) off()
  assert.deepEqual(ctx.routes, {}); if (env === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = env; delete process.env.LOCAL_SHELF_LEMONADE_URL
})

test('the placeholder key is stored once, not at every poll of the page', async () => {
  const credentials = fakeCredentials(); let sets = 0; const set = credentials.set; credentials.set = async (k, v) => { sets++; return set(k, v) }
  const { shelf } = make({ downloaded: [Q] }, {}, { credentials })
  await shelf.act('add', 'qwen4-35b'); for (let i = 0; i < 5; i++) await shelf.state()
  assert.equal(sets, 1)
})
test('an install that waits for the engine can be cancelled, and stays cancelled after a restart', async () => {
  const { L, store, shelf } = make({ backend: 'installable' })
  await shelf.act('install', 'qwen4-35b'); const before = L.calls.length
  const s = await shelf.act('cancel', 'qwen4-35b')
  assert.equal(model(s, 'qwen4-35b').waitingForEngine, false); assert.deepEqual(store.saved, {}); assert.equal(L.calls.length, before) // the engine install itself is left alone
  L.finish('backend:halogen:rocm'); await shelf.advance(); assert.ok(!L.calls.some(([p]) => p === '/v1/pull')); shelf.dispose()
})
