import { test } from 'node:test'
import assert from 'node:assert/strict'
import { make, model } from './fake.js'

const Q = 'Qwen4-35B-A3B-Halogen', R = 'local-qwen4-35b'
const entry = (baseURL = 'http://l/v1', more = {}) => ({ [R]: { displayName: 'mine', baseURL, apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY', reasoning: 'off', models: [{ id: Q, name: 'mine' }], ...more } })

test('engine gone, model probably still on disk: Install is not refused for room it does not need', async () => {
  const { L, settings, shelf } = make({ backend: 'installable', downloaded: [Q], freeGB: 20 }, entry())
  assert.equal(model(await shelf.state(), 'qwen4-35b').problem, null)
  await shelf.act('install', 'qwen4-35b')
  L.finish('backend:halogen:rocm'); await shelf.advance()
  assert.equal(L.calls.some(([p]) => p === '/v1/pull'), false)
  assert.equal(model(await shelf.state(), 'qwen4-35b').downloaded, true); assert.ok(settings.providers[R])
  shelf.dispose()
})

test('two such models do not count as two downloads', async () => {
  const both = { ...entry(), 'local-flash-next': { baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY', reasoning: 'medium', models: [] } }
  const { shelf } = make({ backend: 'installable', freeGB: 20 }, both)
  await shelf.act('install', 'qwen4-35b'); await shelf.act('install', 'flash-next')
  shelf.dispose()
})

test('the room is still checked for a model that was never added, one that Lemonade lists as not downloaded, and one added on another server', async () => {
  for (const [o, p] of [[{ backend: 'installable' }, {}], [{}, entry()], [{ backend: 'installable' }, entry('http://old:1/v1')]]) {
    const { shelf } = make({ ...o, freeGB: 20 }, p)
    assert.match(model(await shelf.state(), 'qwen4-35b').problem, /free disk space/)
    await assert.rejects(shelf.act('install', 'qwen4-35b'), /free disk space/)
  }
})

test('an entry that points at another address is not "in the picker": Add points it here and keeps the rest', async () => {
  const { settings, shelf } = make({ downloaded: [Q] }, entry('http://old:13305/v1'), { env: { LEMONADE_API_KEY: 'k' } })
  const m = model(await shelf.state(), 'qwen4-35b')
  assert.equal(m.inPicker, false); assert.equal(m.elsewhere, 'http://old:13305/v1')
  assert.equal(settings.writes, 0) // nothing is changed before a click
  await shelf.act('add', 'qwen4-35b')
  assert.deepEqual(settings.providers, entry('http://l/v1', { apiKeyEnv: 'LEMONADE_API_KEY' }))
  const after = model(await shelf.state(), 'qwen4-35b'); assert.equal(after.inPicker, true); assert.equal(after.elsewhere, null)
})

test('an entry elsewhere that does not have the model is written anew', async () => {
  const { settings, shelf } = make({ downloaded: [Q] }, entry('http://old:13305/v1', { models: [] }))
  await shelf.act('add', 'qwen4-35b')
  assert.equal(settings.providers[R].models[0].id, Q); assert.equal(settings.providers[R].reasoning, 'medium')
})

test('the same server written differently is still this one', async () => {
  for (const url of ['http://l/v1/', 'http://l/api/v1']) assert.equal(model(await make({ downloaded: [Q] }, entry(url)).shelf.state(), 'qwen4-35b').inPicker, true, url)
  const { shelf } = make({ downloaded: [Q] }, entry('http://localhost:13305/v1'), { base: 'http://127.0.0.1:13305' })
  assert.equal(model(await shelf.state(), 'qwen4-35b').inPicker, true)
})

test('files not here and an entry elsewhere: nothing is called gone', async () => {
  const m = model(await make({}, entry('http://old:13305/v1')).shelf.state(), 'qwen4-35b')
  assert.equal(m.filesGone, false); assert.equal(m.inPicker, false)
})

test('Remove still takes out an entry that points elsewhere', async () => {
  const { L, settings, shelf } = make({ downloaded: [Q] }, entry('http://old:13305/v1'))
  await shelf.act('remove', 'qwen4-35b'); await shelf.settled()
  assert.equal(R in settings.providers, false); assert.equal(L.downloaded.has(Q), false)
})

test('an entry that is here already keeps what the user changed when the model is installed again', async () => {
  const mine = entry('http://l/v1', { timeoutMs: 1 }); mine[R].models[0].maxTokens = 7
  const { L, settings, shelf } = make({ backend: 'installable', downloaded: [Q] }, structuredClone(mine))
  await shelf.act('install', 'qwen4-35b'); L.finish('backend:halogen:rocm'); await shelf.advance()
  assert.deepEqual(settings.providers, mine)
  shelf.dispose()
})

test('an entry with another model only is written anew', async () => {
  const { settings, shelf } = make({ downloaded: [Q] }, entry('http://old:1/v1', { models: [{ id: 'other' }] }))
  await shelf.act('add', 'qwen4-35b'); assert.equal(settings.providers[R].models[0].id, Q)
})

test('the key and the level also follow for the same server written differently', async () => {
  const offers = [{ id: Q, reasoningEfforts: { off: 'none', medium: 'high' } }]
  const { settings, shelf } = make({ downloaded: [Q] }, entry('http://l/v1/', { reasoning: undefined, models: offers }), { env: { LEMONADE_API_KEY: 'k' } })
  await shelf.state()
  assert.equal(settings.providers[R].apiKeyEnv, 'LEMONADE_API_KEY'); assert.equal(settings.providers[R].reasoning, 'medium'); assert.equal(settings.providers[R].baseURL, 'http://l/v1/')
})
