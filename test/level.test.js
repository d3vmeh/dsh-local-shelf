import { test } from 'node:test'
import assert from 'node:assert/strict'
import { make } from './fake.js'

const Q = 'local-qwen4-35b', F = 'local-flash-next', ID = 'Qwen4-35B-A3B-Halogen'
const efforts = { off: 'none', low: 'low', medium: 'high', xhigh: 'xhigh' }
/** The entry 0.1.0 wrote for Qwen4: no `reasoning`. */
const old = (more = {}, model = {}) => ({ displayName: 'mine', api: 'openai-completions', baseURL: 'http://l/v1', apiKeyEnv: 'LOCAL_SHELF_LEMONADE_KEY', models: [{ id: ID, name: 'Q', reasoningEfforts: { ...efforts }, ...model }], ...more })

test('Qwen4 is added with thinking on, sent as "high"', async () => {
  const { settings, shelf } = make({ downloaded: [ID] })
  await shelf.act('add', 'qwen4-35b')
  assert.equal(settings.providers[Q].reasoning, 'medium')
  assert.equal(settings.providers[Q].models[0].reasoningEfforts.medium, 'high')
})

test('an entry written by 0.1.0 gets the level at startup, once, and keeps everything else', async () => {
  const { settings, shelf } = make({ downloaded: [ID] }, { [Q]: old() })
  shelf.resume()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(settings.providers[Q], old({ reasoning: 'medium' }))
  const writes = settings.writes
  await shelf.state(); await shelf.state()
  assert.equal(settings.writes, writes)
  shelf.dispose()
})

test('it gets the level with Lemonade down too', async () => {
  const { settings, shelf } = make({ up: false }, { [Q]: old() })
  await shelf.state()
  assert.equal(settings.providers[Q].reasoning, 'medium')
})

test('the key is put right as well', async () => {
  const { settings, shelf } = make({}, { [Q]: old() }, { env: { LEMONADE_API_KEY: 'k' } })
  await shelf.state()
  assert.equal(settings.providers[Q].reasoning, 'medium')
  assert.equal(settings.providers[Q].apiKeyEnv, 'LEMONADE_API_KEY')
})

test('a level dsh refuses to write is tried once, and does not hold up the key of the other entry', async () => {
  const { settings, shelf, logs } = make({}, { [Q]: old(), [F]: old({ reasoning: 'medium' }) }, { env: { LEMONADE_API_KEY: 'k' } })
  const write = settings.mutate.bind(settings)
  let refused = 0
  settings.mutate = async (ns, ops) => { if (ops.some((o) => o.path[2] === 'reasoning')) { refused++; throw new Error('overlay') } return write(ns, ops) }
  for (let i = 0; i < 3; i++) await shelf.state()
  assert.equal(refused, 1)
  assert.equal(settings.providers[F].apiKeyEnv, 'LEMONADE_API_KEY')
  assert.deepEqual(logs, ['could not turn on thinking for Qwen4 35B: overlay'])
})

test('a level taken out by hand while dsh runs is not put back', async () => {
  for (const entry of [old(), old({ reasoning: 'medium' })]) {
    const { settings, shelf } = make({}, { [Q]: entry })
    await shelf.state()
    delete settings.providers[Q].reasoning
    await shelf.state()
    assert.equal(settings.providers[Q].reasoning, undefined)
  }
})

test('nothing is written after the plugin was closed during the write of the key', async () => {
  const { settings, shelf } = make({}, { [Q]: old() }, { env: { LEMONADE_API_KEY: 'k' } })
  const write = settings.mutate.bind(settings)
  settings.mutate = async (ns, ops) => { await write(ns, ops); shelf.dispose() }
  shelf.resume()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(settings.writes, 1)
  assert.equal(settings.providers[Q].reasoning, undefined)
})

test('a level the user chose stays, "off" included', async () => {
  for (const reasoning of ['off', 'low', 'xhigh', null]) {
    const { settings, shelf } = make({}, { [Q]: old({ reasoning }) })
    await shelf.state()
    assert.equal(settings.providers[Q].reasoning, reasoning)
    assert.equal(settings.writes, 0)
  }
})

test('no level where dsh would refuse it: every model of the entry must offer "medium"', async () => {
  const extra = { id: 'other', name: 'O' }
  for (const entry of [
    old({}, { reasoningEfforts: { off: 'none', low: 'low' } }),
    old({}, { reasoningEfforts: false }),
    old({}, { reasoningEfforts: undefined }),
    old({ models: [...old().models, extra] }),
    old({ models: [] }),
    old({ models: undefined }),
  ]) {
    const { settings, shelf } = make({}, { [Q]: entry })
    await shelf.state()
    assert.equal(settings.providers[Q].reasoning, undefined)
    assert.equal(settings.writes, 0)
  }
})

test('an entry of another server, and Flash-Next without a level, stay as they are', async () => {
  const { settings, shelf } = make({}, { [Q]: old({ baseURL: 'http://elsewhere/v1' }), [F]: old() })
  await shelf.state()
  assert.equal(settings.providers[Q].reasoning, undefined)
  assert.equal(settings.providers[F].reasoning, undefined) // 0.1.0 wrote it with a level, so someone took it out
  assert.equal(settings.writes, 0)
})

test('a refused Free memory is shown although a health request has been waiting for long', async () => {
  const { L, shelf } = make({ downloaded: [ID] }, {}, { wait: 60 })
  L.loaded = [ID]
  const real = L.fetch
  let first = true
  L.fetch = async (url, init) => {
    const p = new URL(url).pathname
    if (p === '/v1/health' && first) { first = false; await new Promise((r) => setTimeout(r, 400)) }
    if (p === '/v1/health') await new Promise((r) => setTimeout(r, 10))
    if (p === '/v1/unload') { await new Promise((r) => setTimeout(r, 150)); return new Response(JSON.stringify({ error: 'no' }), { status: 409 }) }
    return real(url, init)
  }
  await shelf.act('unload', 'qwen4-35b')
  await shelf.settled()
  const s = await shelf.state()
  assert.match(s.models.find((m) => m.key === 'qwen4-35b').stopped ?? '', /could not be freed: no/)
})
