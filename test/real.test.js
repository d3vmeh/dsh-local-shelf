// Cases from the run against the real Lemonade (2026-12-27): what it does while it waits to unload under a running reply.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeStore, make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const paths = (L) => L.calls.map(([p, b]) => p + (b.action ? ':' + b.action : ''))
const entry = () => ({ 'local-qwen4-35b': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY' } })

test('a Lemonade that answers its job list but not its health check is busy, not down, and the cards keep what was known', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry()); L.loaded = [Q]
  const before = await shelf.state(); assert.equal(before.server.busy, false); assert.equal(model(before, 'qwen4-35b').loaded, true)
  L.busy = true; const s = await shelf.state()
  assert.equal(s.server.ok, true); assert.equal(s.server.busy, true); assert.equal(s.server.version, 't'); assert.ok(s.system.memoryGB > 0)
  const m = model(s, 'qwen4-35b'); assert.equal(m.downloaded, true); assert.equal(m.loaded, true); assert.equal(m.inPicker, true); assert.equal(m.filesGone, false)
  L.busy = false; await sleep(30); assert.equal((await shelf.state()).server.busy, false) // the request that was waiting comes back a moment after the reply has ended
})
test('a busy Lemonade that this dsh has not seen yet shows nothing as gone and offers nothing to install', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry()); L.busy = true
  const s = await shelf.state(); assert.equal(s.server.ok, true); assert.equal(s.server.busy, true)
  assert.equal(model(s, 'qwen4-35b').filesGone, false); assert.equal(model(s, 'qwen4-35b').downloaded, false)
  for (const action of ['install', 'remove', 'add', 'forget']) await assert.rejects(shelf.act(action, 'qwen4-35b'), /busy/, action)
  assert.deepEqual(paths(L), []); assert.ok(shelf)
})
test('a held install is not turned back on from an old model list while Lemonade is busy', async () => {
  const { L, store, shelf } = make({ downloaded: [Q] }, {}, { store: fakeStore() }); await shelf.state(); store.save({ 'qwen4-35b': 'paused' }); L.busy = true
  await shelf.state(); assert.deepEqual(store.saved, { 'qwen4-35b': 'paused' })
})
test('a Lemonade that is really down is still down, and one that wants a key still wants a key', async () => {
  const down = make({ up: false }); assert.deepEqual((({ ok, needsKey }) => ({ ok, needsKey }))((await down.shelf.state()).server), { ok: false, needsKey: false })
  const key = make({ key: 'sesame' }); assert.deepEqual((({ ok, needsKey }) => ({ ok, needsKey }))((await key.shelf.state()).server), { ok: false, needsKey: true })
})
test('Free memory answers at once and says so on the card until Lemonade has let go', async () => {
  const { L, shelf } = make({ downloaded: [Q] }, entry()); L.loaded = [Q]; let release, asked = 0; const f = L.fetch
  L.fetch = async (u, i) => { if (u.endsWith('/v1/unload')) { asked++; assert.equal(i.signal, undefined); await new Promise((r) => { release = r }) } return f(u, i) }
  const s = await shelf.act('unload', 'qwen4-35b'); assert.equal(model(s, 'qwen4-35b').freeing, true); assert.equal(model(s, 'qwen4-35b').loaded, true)
  await shelf.act('unload', 'qwen4-35b'); assert.equal(asked, 1) // a second click does not ask twice
  release(); await shelf.settled(); const after = await shelf.state(); assert.equal(model(after, 'qwen4-35b').freeing, false); assert.equal(model(after, 'qwen4-35b').loaded, false)
})
test('a Free memory that Lemonade refuses is named on the card; one it never answers is not an error', async () => {
  const a = make({ downloaded: [Q] }, entry()); a.L.loaded = [Q]; const fa = a.L.fetch; a.L.fetch = async (u, i) => (u.endsWith('/v1/unload') ? new Response(JSON.stringify({ error: 'Model not loaded' }), { status: 404 }) : fa(u, i))
  await a.shelf.act('unload', 'qwen4-35b'); await a.shelf.settled(); const m = model(await a.shelf.state(), 'qwen4-35b'); assert.match(m.stopped, /Model not loaded/); assert.equal(m.freeing, false)
  const b = make({ downloaded: [Q] }, entry()); b.L.loaded = [Q]; const fb = b.L.fetch; b.L.fetch = async (u, i) => { if (u.endsWith('/v1/unload')) throw new TypeError('fetch failed'); return fb(u, i) }
  await b.shelf.act('unload', 'qwen4-35b'); await b.shelf.settled(); const n = model(await b.shelf.state(), 'qwen4-35b'); assert.equal(n.stopped, null); assert.equal(n.freeing, false); assert.deepEqual(b.logs, [])
})
