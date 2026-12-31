import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createShelf } from '../lib/index.js'
import { keyOf } from '../lib/added.js'
import { fake, fakeSettings, model } from './fake.js'

const nano = 'nano/mistral-5-nano'
const mine = () => ({ nano: { baseURL: 'http://127.0.0.1:8730/nano/v1', models: [{ id: 'mistral-5-nano', name: 'Mistral 5 Nano', input: ['text', 'image'], contextWindow: 524288 }] } })
function set(alreadyHere, providers = mine(), o = {}) {
  const L = fake(o), settings = fakeSettings(providers), logs = []
  return { L, settings, logs, shelf: createShelf({ settings, credentials: { resolve: async () => null, set: async () => {} }, base: 'http://l', fetch: L.fetch, tick: 5, alreadyHere, log: (m) => logs.push(m) }) }
}

test('a model of the picker gets a card after the tested ones, also without Lemonade', async () => {
  for (const o of [{}, { up: false }]) {
    const { shelf, logs, settings } = set(['qwen4-35b', nano], mine(), o), s = await shelf.state()
    assert.deepEqual(s.models.map((m) => m.key), ['flash-next', 'qwen4-35b', nano])
    const m = model(s, nano); assert.deepEqual([m.name, m.vision, m.contextWindow, m.already, m.outside], ['Mistral 5 Nano', true, 524288, true, true])
    assert.deepEqual([logs, settings.writes], [[], 0]); shelf.dispose()
  }
})
test('the card follows the settings', async () => {
  const providers = mine(), { shelf } = set(nano, providers); providers.nano.models[0].contextWindow = 1000000
  assert.equal(model(await shelf.state(), nano).contextWindow, 1000000); shelf.dispose()
})
test('one that is not in the picker has no card and is named once', async () => {
  const { shelf, logs } = set([nano], {}); await shelf.state(); await shelf.state()
  assert.equal(model(await shelf.state(), nano), undefined); assert.equal(logs.length, 1); assert.match(logs[0], /no "nano\/mistral-5-nano"/); shelf.dispose()
})
test('no action does anything to it', async () => {
  const { shelf, settings, L } = set([nano])
  for (const action of ['install', 'add', 'remove', 'forget', 'cancel', 'unload', 'drop']) await assert.rejects(shelf.act(action, nano))
  assert.deepEqual([settings.providers, settings.writes], [mine(), 0]); assert.equal(L.calls.some(([p]) => /pull|delete|install|unload/.test(p)), false); shelf.dispose()
})
test('what the model does not say comes from its provider, as in dsh', async () => {
  const { shelf } = set([nano], { nano: { defaultContextWindow: 200000, defaultInput: ['text', 'image'], models: [{ id: 'mistral-5-nano', input: [] }] } }) // dsh fills a missing list with an empty one
  const m = model(await shelf.state(), nano)
  assert.deepEqual([m.name, m.contextWindow, m.vision], ['mistral-5-nano', 200000, true]); shelf.dispose()
  const other = set([nano], { nano: { defaultInput: ['text', 'image'], models: [{ id: 'mistral-5-nano', input: ['text'] }] } }), n = model(await other.shelf.state(), nano)
  assert.deepEqual([n.contextWindow, n.vision], [null, false]); other.shelf.dispose()
})
test('its card changes nothing for the others', async () => {
  const { shelf, L } = set([nano], mine(), { freeGB: 50 }), s = await shelf.state()
  assert.deepEqual(s.models.map((m) => Boolean(m.already)), [false, false, true])
  await shelf.act('install', 'qwen4-35b'); assert.ok(L.calls.some(([p]) => p === '/v1/pull')); shelf.dispose()
})
test('odd names are passed over', async () => {
  const names = ['/', 'nano/', '/x', 'constructor/x', '__proto__/x', 'nano/mistral-5-nano/', nano, nano], { shelf, logs } = set(names)
  assert.deepEqual((await shelf.state()).models.map((m) => m.key), ['flash-next', 'qwen4-35b', nano]); assert.equal(logs.length, 6); shelf.dispose()
  const slash = set(['nano/org/model'], { nano: { models: [{ id: 'org/model' }] } }); assert.equal(model(await slash.shelf.state(), 'nano/org/model').name, 'org/model'); slash.shelf.dispose()
})
test('it stands before the models added from Hugging Face, and is named again when it goes a second time', async () => {
  const L = fake(), providers = mine(), logs = [], record = { repo: 'a/b-GGUF', version: 'Q4_K_M', file: 'b-Q4_K_M.gguf', vision: null, bytes: 1e9, max: 131072, context: 131072, cost: null, thinking: 'none', tools: true }
  const book = { [keyOf(record.repo, record.version)]: record }
  const shelf = createShelf({ settings: fakeSettings(providers), credentials: { resolve: async () => null, set: async () => {} }, base: 'http://l', fetch: L.fetch, tick: 5, alreadyHere: nano, shelf: { load: () => book, save: () => {} }, log: (m) => logs.push(m) })
  assert.deepEqual((await shelf.state()).models.map((m) => (m.added ? 'added' : m.key)), ['flash-next', 'qwen4-35b', nano, 'added'])
  const models = providers.nano.models; for (const list of [[], models, []]) { providers.nano.models = list; await shelf.state(); await shelf.state() }
  assert.equal(logs.length, 2); shelf.dispose()
})
const qwen = 'qwen4-35b', q = 'qwen4/qwen4-35b'
const two = () => ({ ...mine(), qwen4: { models: [{ id: 'qwen4-35b', name: 'Mine', contextWindow: 524288, input: ['text'] }] } })
test('a tested model named with its entry shows the context and images of that entry', async () => {
  for (const o of [{}, { up: false }]) {
    const { shelf, logs, settings } = set([{ [qwen]: q }, 'flash-next', nano], two(), o), s = await shelf.state(), m = model(s, qwen)
    assert.deepEqual(s.models.map((x) => x.key), ['flash-next', qwen, nano])
    assert.deepEqual([m.name, m.already, m.contextWindow, m.vision, m.tokensPerSecond, m.memoryGB], ['Qwen4 35B', true, 524288, false, 127, 48])
    assert.deepEqual([model(s, 'flash-next').already, model(s, 'flash-next').contextWindow], [true, 262144])
    await assert.rejects(shelf.act('install', qwen)); assert.deepEqual([logs, settings.writes], [[], 0]); shelf.dispose()
  }
})
test('one mapping for all, and an entry that is named twice has one card', async () => {
  const { shelf, logs } = set({ [qwen]: q, 'flash-next': nano }, two()), s = await shelf.state()
  assert.deepEqual(s.models.map((m) => [m.key, m.contextWindow, m.vision]), [['flash-next', 524288, true], [qwen, 524288, false]]); assert.deepEqual(logs, []); shelf.dispose()
  for (const list of [[{ [qwen]: q }, q], [q, { [qwen]: q }], [{ [qwen]: q }, qwen], [qwen, { [qwen]: q }]]) {
    const { shelf } = set(list, two()), s = await shelf.state(); assert.deepEqual([s.models.length, model(s, qwen).contextWindow], [2, 524288]); shelf.dispose()
  }
})
test('an entry that is not there leaves the numbers of the page, and is named once', async () => {
  for (const wrong of ['qwen4/gone', 'nobody/x', 'noslash', null, 7, { a: 1 }]) {
    const { shelf, logs } = set([{ [qwen]: wrong }], two()); await shelf.state(); const m = model(await shelf.state(), qwen)
    assert.deepEqual([m.already, m.contextWindow, m.vision], [true, 262144, true]); assert.equal(logs.length, wrong === null ? 0 : 1, String(wrong)); shelf.dispose()
  }
  const { shelf, logs } = set([{ nano: q }], two()); assert.deepEqual((await shelf.state()).models.map((m) => m.already), [false, false]); assert.match(logs[0], /no tested model "nano"/); shelf.dispose()
})
test('a download of it that is under way keeps the numbers of the page', async () => {
  const { shelf, L } = set([{ [qwen]: q }], two()); L.jobs.push({ id: 'model:Qwen4-35B-A3B-Halogen', status: 'downloading', running: true, cumulative_bytes_downloaded: 1e9, total_download_size: 40e9 })
  const m = model(await shelf.state(), qwen); assert.deepEqual([m.already, m.contextWindow, m.vision], [false, 262144, true]); shelf.dispose()
})
