import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createShelf } from '../lib/index.js'
import { fake, fakeSettings, model } from './fake.js'

/** A shelf with the setting. `store` holds what an earlier run of dsh left under way. */
function set(alreadyHere, o = {}, notes = {}, providers = {}) {
  const L = fake(o), settings = fakeSettings(providers), logs = []
  const shelf = createShelf({ settings, credentials: { resolve: async () => null, set: async () => {} }, base: 'http://l', fetch: L.fetch, tick: 5, alreadyHere, log: (m) => logs.push(m), store: { load: () => notes, save: (n) => { notes = n } } })
  return { L, settings, shelf, logs }
}
const both = ['flash-next', 'qwen4-35b']

test('a listed model says so, also with too little room, another entry in the picker or no Lemonade', async () => {
  for (const [o, providers] of [[{}, {}], [{ freeGB: 30 }, {}], [{ gpu: 60 }, {}], [{ backend: 'unsupported' }, {}], [{ up: false }, {}], [{}, { 'local-qwen4-35b': { baseURL: 'http://other/v1', models: [] } }]]) {
    const { shelf } = set(both, o, {}, providers)
    for (const m of (await shelf.state()).models) assert.deepEqual([m.already, m.problem, m.elsewhere, m.filesGone, m.stopped], [true, null, null, false, null])
    shelf.dispose()
  }
})
test('nothing of it is installed, added or removed, and Lemonade is not asked to', async () => {
  const { L, settings, shelf } = set(both, { downloaded: ['Qwen4-35B-A3B-Halogen'] })
  for (const action of ['install', 'add', 'remove']) for (const key of both) await assert.rejects(shelf.act(action, key), /already in your model picker/)
  assert.deepEqual(settings.providers, {}); assert.equal(L.calls.some(([p]) => /pull|delete|install/.test(p)), false); shelf.dispose()
})
test('the other model and an empty setting work as before', async () => {
  for (const [value, key] of [[['flash-next'], 'qwen4-35b'], [[], 'flash-next'], [undefined, 'flash-next'], [null, 'flash-next']]) {
    const { L, shelf } = set(value)
    assert.equal(model(await shelf.state(), key).already, false); await shelf.act('install', key); assert.ok(L.calls.some(([p]) => p === '/v1/pull')); shelf.dispose()
  }
})
test('a download from before the setting is still shown and can be cancelled', async () => {
  const { shelf } = set(both, {}, { 'qwen4-35b': 'paused' })
  assert.equal(model(await shelf.state(), 'qwen4-35b').already, false)
  assert.equal(model(await shelf.act('cancel', 'qwen4-35b'), 'qwen4-35b').already, true); shelf.dispose()
})
test('a single name is taken too, and an unknown one is named in the log', async () => {
  const { shelf, logs } = set('qwen4-35b'); assert.equal(model(await shelf.state(), 'qwen4-35b').already, true); assert.deepEqual(logs, []); shelf.dispose()
  const other = set(['qwen4']); assert.equal(model(await other.shelf.state(), 'qwen4-35b').already, false); assert.match(other.logs[0], /"qwen4".*flash-next, qwen4-35b/); other.shelf.dispose()
})
const id = 'model:Qwen4-35B-A3B-Halogen', qwen = 'qwen4-35b'
const pulled = (status, running = false) => ({ id, status, running, error: 'network', cumulative_bytes_downloaded: 1e9, total_download_size: 40e9 })
const mine = () => ({ 'local-qwen4-35b': { baseURL: 'http://127.0.0.1:8730/qwen4/v1', apiKeyEnv: 'MINE', models: [{ id: 'Qwen4-35B-A3B-Halogen' }] } })
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

test('an install from before the setting starts nothing more, and its end leaves the entry of the user alone', async () => {
  for (const [at, job] of [['engine', null], ['model', null], ['model', pulled('downloading', true)], ['model', pulled('completed')]]) {
    const { L, settings, shelf } = set(both, { downloaded: job?.status === 'completed' ? ['Qwen4-35B-A3B-Halogen'] : [] }, { [qwen]: at }, mine())
    if (job) L.jobs.push(job)
    shelf.resume(); await shelf.state(); await pause(30)
    if (job?.running) { assert.equal(model(await shelf.state(), qwen).already, false); L.finish(id) }
    await pause(30); await shelf.advance()
    assert.equal(L.calls.some(([p]) => /pull|install/.test(p)), false, `${at} ${job?.status}`)
    assert.deepEqual([settings.providers, settings.writes], [mine(), 0]); if (job) { const m = model(await shelf.state(), qwen); assert.deepEqual([m.already, m.step], [true, null]) } shelf.dispose()
  }
})
test('an unfinished download keeps its card until it is cancelled', async () => {
  for (const [notes, job] of [[{ [qwen]: 'paused' }, pulled('paused')], [{}, pulled('paused')], [{ [qwen]: 'model' }, pulled('downloading', true)], [{}, pulled('downloading', true)], [{ [qwen]: 'model' }, null], [{ [qwen]: 'engine' }, null], [{ [qwen]: 'engine' }, pulled('downloading', true)], [{ [qwen]: 'engine' }, pulled('paused')], [{ [qwen]: 'model' }, pulled('error')], [{}, pulled('error')], [{}, pulled('cancelled')]]) {
    const { L, shelf } = set(both, {}, notes); if (job) L.jobs.push(job)
    const m = model(await shelf.state(), qwen); assert.deepEqual([m.already, m.own, m.step, m.waitingForEngine], [false, true, job?.running ? 'model' : 'paused', false], JSON.stringify([notes, job]))
    for (const action of ['install', 'add', 'remove']) await assert.rejects(shelf.act(action, qwen), /already in your model picker/)
    assert.equal(model(await shelf.act('cancel', qwen), qwen).already, true); assert.equal(L.jobs.length, 0); assert.equal(L.calls.some(([p]) => p === '/v1/delete'), Boolean(job || notes[qwen] !== 'engine')); shelf.dispose()
  }
})
test('an update of the files Lemonade has can be stopped, and nothing else', async () => {
  const { L, settings, shelf } = set(both, { downloaded: ['Qwen4-35B-A3B-Halogen'] }, {}, mine()); L.jobs.push(pulled('paused'))
  assert.equal(model(await shelf.state(), qwen).already, false)
  for (const action of ['install', 'add', 'remove']) await assert.rejects(shelf.act(action, qwen), /already in your model picker/)
  assert.deepEqual(settings.providers, mine()); assert.equal(model(await shelf.act('cancel', qwen), qwen).already, true)
  L.jobs.push(pulled('error')); assert.deepEqual([model(await shelf.state(), qwen).already, model(await shelf.state(), qwen).job], [true, null]); shelf.dispose()
})
test('files that could not be deleted are named, and Cancel tries again', async () => {
  const { L, shelf } = set(both, {}, { [qwen]: 'paused' }); L.jobs.push(pulled('paused')); L.deleteError = 'permission denied'
  const m = model(await shelf.act('cancel', qwen), qwen); assert.deepEqual([m.already, m.step], [false, 'paused']); assert.match(m.removeError, /permission denied/)
  L.deleteError = null; const after = model(await shelf.act('cancel', qwen), qwen); assert.deepEqual([after.already, after.removeError], [true, null]); shelf.dispose()
})
test('an entry of Lemonade whose files are gone is still reported and can be taken out', async () => {
  const { settings, shelf } = set(both, {}, {}, { 'local-qwen4-35b': { baseURL: 'http://l/v1', models: [{ id: 'Qwen4-35B-A3B-Halogen' }] } })
  const m = model(await shelf.state(), qwen); assert.deepEqual([m.already, m.filesGone], [true, true])
  await shelf.act('forget', qwen); assert.deepEqual(settings.providers, {}); shelf.dispose()
})
test('the setting arrives from the config of the plugin', async () => {
  const home = mkdtempSync(join(tmpdir(), 'shelf-')), before = process.env.DSH_HOME, routes = {}
  process.env.DSH_HOME = home
  let stop
  try {
    apply({ settings: fakeSettings(), credentials: { resolve: async () => null, set: async () => {} }, effect: (f) => { stop = f() }, webServer: { register: (r) => { routes[r.path] = r.handler; return () => {} } } }, { lemonadeUrl: 'http://127.0.0.1:1', alreadyHere: [qwen] })
    const body = await new Promise((done) => routes['/local-shelf/state']({}, { writeHead() {}, end: (text) => done(JSON.parse(text)) }, {}))
    assert.deepEqual(body.models.map((m) => m.already), [false, true])
  } finally { stop?.(); if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before; rmSync(home, { recursive: true }) }
})
test('a Remove from before the setting ends, and takes out only an entry of this Lemonade', async () => {
  for (const [entry, left] of [[mine(), mine()], [{ 'local-qwen4-35b': { baseURL: 'http://l/v1', models: [] } }, {}]]) {
    const { L, settings, shelf } = set(both, { downloaded: ['Qwen4-35B-A3B-Halogen'] }, { [qwen]: 'remove' }, entry)
    let end; L.hold = new Promise((r) => { end = r })
    const m = model(await shelf.state(), qwen); assert.deepEqual([m.already, m.removing], [false, true]); end(); await pause(30)
    assert.equal(model(await shelf.state(), qwen).already, true); assert.deepEqual(settings.providers, left); shelf.dispose()
  }
})
test('an install of a dsh without the setting on the same home is not touched', async () => {
  for (const at of ['engine', 'model']) {
    const { L, shelf } = set(both, { downloaded: at === 'model' ? ['Qwen4-35B-A3B-Halogen'] : [] }, {}), saved = { [qwen]: at }
    let touched = false
    shelf.dispose()
    const other = createShelf({ settings: fakeSettings(), credentials: { resolve: async () => null, set: async () => {} }, base: 'http://l', fetch: L.fetch, tick: 5, alreadyHere: both, store: { load: () => saved, save: () => { touched = true } } })
    other.resume(); await other.state(); await pause(30); assert.equal(touched, false); other.dispose()
  }
})
test('a Cancel that cannot delete anything does not keep the card', async () => {
  const { shelf, L } = set(both, { backend: 'installable' }, { [qwen]: 'engine' })
  assert.equal(model(await shelf.state(), qwen).step, 'paused')
  const m = model(await shelf.act('cancel', qwen), qwen); assert.deepEqual([m.already, m.removeError], [true, null]); assert.equal(L.calls.some(([p]) => p === '/v1/delete'), false); shelf.dispose()
  const gone = set(both, { backend: 'installable' }, { [qwen]: 'paused' }), left = model(await gone.shelf.act('cancel', qwen), qwen)
  assert.equal(left.already, true); assert.match(left.removeError, /does not list the model/); gone.shelf.dispose()
  // Large files of another program in the folder: the delete is refused each time.
  const L2 = fake({ path: '/models' }), notes = { [qwen]: 'paused' }; let saved = notes
  const foreign = createShelf({ settings: fakeSettings(), credentials: { resolve: async () => null, set: async () => {} }, base: 'http://l', fetch: L2.fetch, tick: 5, alreadyHere: both, scan: () => ['other.safetensors'], see: () => true, store: { load: () => saved, save: (n) => { saved = n } } })
  const kept = model(await foreign.act('cancel', qwen), qwen); assert.deepEqual([kept.already, kept.step], [true, null]); assert.match(kept.removeError, /files another program downloaded/); foreign.dispose()
})
test('what is left of it takes no room from the other model', async () => {
  const { L, shelf } = set([qwen], { freeGB: 60 }, { [qwen]: 'paused' }); L.jobs.push(pulled('paused'))
  await shelf.act('install', 'flash-next'); assert.ok(L.calls.some(([p]) => p === '/v1/pull')); shelf.dispose()
  const other = set([qwen], { freeGB: 60 }); other.L.jobs.push(pulled('downloading', true))
  await assert.rejects(other.shelf.act('install', 'flash-next'), /room for only one/); other.shelf.dispose()
})
