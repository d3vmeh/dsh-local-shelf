import { test } from 'node:test'
import assert from 'node:assert/strict'
import { address, createShelf } from '../lib/index.js'

import { fake, fakeSettings, make, model } from './fake.js'

test('without Lemonade the page still lists the models', async () => {
  const { shelf } = make({ up: false })
  const s = await shelf.state()
  assert.equal(s.server.ok, false); assert.equal(s.models.length, 2)
  await assert.rejects(shelf.act('install', 'qwen4-35b'), /not running/)
})
test('a fresh computer: engine, then model, then picker, with no further clicks', async () => {
  const { L, settings, shelf } = make({ backend: 'installable' })
  assert.equal(model(await shelf.state(), 'qwen4-35b').problem, null)
  const s = await shelf.act('install', 'qwen4-35b')
  assert.equal(model(s, 'qwen4-35b').waitingForEngine, true)
  await shelf.advance(); assert.equal(L.calls.filter(([p]) => p === '/v1/pull').length, 0)
  L.finish('backend:halogen:rocm'); await shelf.advance()
  assert.equal(L.calls.at(-1)[0], '/v1/pull')
  await shelf.advance(); assert.deepEqual(settings.providers, {})
  L.finish('model:Qwen4-35B-A3B-Halogen'); await shelf.advance()
  assert.equal(settings.providers['local-qwen4-35b'].models[0].id, 'Qwen4-35B-A3B-Halogen')
  const m = model(await shelf.state(), 'qwen4-35b'); assert.equal(m.downloaded && m.inPicker && !m.waitingForEngine && m.job === null, true)
  shelf.dispose()
})
test('two models can wait for the engine at once', async () => {
  const { L, shelf } = make({ backend: 'installable' })
  await shelf.act('install', 'qwen4-35b'); await shelf.act('install', 'flash-next')
  L.finish('backend:halogen:rocm'); await shelf.advance()
  assert.equal(L.calls.filter(([p]) => p === '/v1/pull').length, 2); shelf.dispose()
})
test('a failed engine or model install never reaches the picker', async () => {
  for (const id of ['backend:halogen:rocm', 'model:Qwen4-35B-A3B-Halogen']) {
    const { L, settings, shelf } = make({ backend: id.startsWith('b') ? 'installable' : 'installed' })
    await shelf.act('install', 'qwen4-35b'); L.finish(id, 'error'); await shelf.advance()
    assert.deepEqual(settings.providers, {}); assert.equal(model(await shelf.state(), 'qwen4-35b').waitingForEngine, false); shelf.dispose()
  }
})
test('pause keeps the install wanted; continuing it ends in the picker', async () => {
  const { L, settings, shelf } = make()
  await shelf.act('install', 'qwen4-35b'); await shelf.act('pause', 'qwen4-35b'); await shelf.advance()
  assert.equal(model(await shelf.state(), 'qwen4-35b').job.status, 'paused')
  await shelf.act('install', 'qwen4-35b'); L.finish('model:Qwen4-35B-A3B-Halogen'); await shelf.advance()
  assert.ok(settings.providers['local-qwen4-35b']); shelf.dispose()
})
test('cancel removes the job and the partial files', async () => {
  const { L, shelf } = make()
  await shelf.act('install', 'qwen4-35b'); const s = await shelf.act('cancel', 'qwen4-35b')
  assert.equal(model(s, 'qwen4-35b').job, null); assert.ok(L.calls.some(([p]) => p === '/v1/delete')); shelf.dispose()
})
test('too little GPU memory or disk is refused with the reason, before any download', async () => {
  for (const [o, re] of [[{ gpu: 60 }, /memory/], [{ freeGB: 30 }, /disk/], [{ backend: 'unsupported' }, /Strix Halo/]]) {
    const { L, shelf } = make(o)
    await assert.rejects(shelf.act('install', 'flash-next'), re); assert.equal(L.calls.length, 0)
  }
})
test('remove deletes the files and only its own picker entry', async () => {
  const { settings, shelf } = make({ downloaded: ['Qwen4-35B-A3B-Halogen'] }, { mine: { models: [] } })
  await shelf.act('add', 'qwen4-35b'); assert.ok(settings.providers['local-qwen4-35b'])
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled(); assert.deepEqual(Object.keys(settings.providers), ['mine'])
})
test('unknown models and actions are refused', async () => {
  const { shelf } = make()
  await assert.rejects(shelf.act('install', 'nope'), /Unknown model/); await assert.rejects(shelf.act('constructor', 'qwen4-35b'), /Unknown action/)
  await assert.rejects(shelf.act('add', 'flash-next'), /Download/)
})
test('Flash-Next thinks by default', async () => {
  const { settings, shelf } = make({ downloaded: ['Qwen3.8-Flash-Next-Halogen'] })
  await shelf.act('add', 'flash-next'); assert.equal(settings.providers['local-flash-next'].reasoning, 'medium')
})
test('the picker entry names a stored key, because dsh refuses a provider without one', async () => {
  const { settings, keys, shelf } = make({ downloaded: ['Qwen4-35B-A3B-Halogen'] })
  await shelf.act('add', 'qwen4-35b'); assert.ok(keys[settings.providers['local-qwen4-35b'].apiKeyEnv])
})
test('a key already set in the environment is fine', async () => {
  const L = fake({ downloaded: ['Qwen4-35B-A3B-Halogen'] }), settings = fakeSettings()
  const shelf = createShelf({ settings, credentials: { resolve: async () => undefined, set: async () => { throw new Error('supplied by the environment') } }, base: 'http://l', fetch: L.fetch })
  await shelf.act('add', 'qwen4-35b'); assert.ok(settings.providers['local-qwen4-35b'])
})
test('an address with a path keeps it, with and without what Lemonade\'s docs print after it', async () => {
  for (const given of ['http://127.0.0.1:8730/lemonade', 'http://127.0.0.1:8730/lemonade/', 'http://127.0.0.1:8730/lemonade/v1', 'http://127.0.0.1:8730/lemonade/api/v1/']) assert.equal(address(given), 'http://127.0.0.1:8730/lemonade', given)
  const { L, shelf, settings } = make({ downloaded: ['Qwen4-35B-A3B-Halogen'] }, {}, { base: 'http://127.0.0.1:8730/lemonade' }), f = L.fetch, urls = []
  L.fetch = (u, i) => { urls.push(u); return f(u.replace('/lemonade/', '/'), i) }
  const s = await shelf.act('add', 'qwen4-35b')
  assert.ok(urls.length && urls.every((u) => u.startsWith('http://127.0.0.1:8730/lemonade/v1/')), urls.join(' ')); assert.equal(settings.providers['local-qwen4-35b'].baseURL, 'http://127.0.0.1:8730/lemonade/v1'); assert.equal(s.models.find((m) => m.key === 'qwen4-35b').inPicker, true)
})
