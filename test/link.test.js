import { test } from 'node:test'
import assert from 'node:assert/strict'
import { check, keyOf, levelsFor, toModel } from '../lib/added.js'
import { fakeStore, gguf, make, model, publish } from './fake.js'

const REPO = 'unsloth/Qwen3.5-2B-GGUF', V = 'UD-Q4_K_XL', KEY = keyOf(REPO, V), ID = `unsloth--Qwen3.5-2B-GGUF--${V}`, NAME = 'user.' + ID, ROUTE = 'local-' + KEY
const setup = (o = {}, repo = {}, extra) => { const t = make(o, {}, extra); publish(t.L, REPO, repo); return t }
/** On the page, downloaded and in the picker. */
async function installed(o, repo, extra) {
  const t = setup(o, repo, extra)
  await t.shelf.take(REPO, V); t.L.finish('model:' + NAME); await t.shelf.advance()
  return t
}
const posts = (L, path) => L.calls.filter(([p]) => p === path).map(([, b]) => b)

test('a link shows the versions with one recommended, and starts nothing', async () => {
  const { L, shelf, book } = setup({}, { vision: 0.67e9 })
  const a = await shelf.lookup('https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/blob/main/Qwen3.5-2B-Q8_0.gguf')
  assert.equal(a.repo, REPO); assert.equal(a.vision, true); assert.equal(a.tools, true); assert.equal(a.wanted, 'Q8_0')
  assert.deepEqual(a.versions.map((v) => [v.name, v.recommended, v.context, v.problem]), [['Q4_K_M', false, 131072, null], [V, true, 131072, null], ['Q8_0', false, 131072, null]])
  assert.ok(Math.abs(a.versions[1].downloadGB - 2.01) < 0.001)
  assert.deepEqual(L.calls, []); assert.deepEqual(book.saved, {})
  await shelf.state(); const n = L.hubCalls.length; await shelf.state(); assert.equal(L.hubCalls.length, n) // the page itself never asks Hugging Face
})
test('an original repo offers its GGUF versions', async () => {
  const { L, shelf } = make()
  L.hub['/api/models/Qwen/Qwen3.5-2B?blobs=true'] = { id: 'Qwen/Qwen3.5-2B', siblings: [{ rfilename: 'model.safetensors' }] }
  L.hub['/api/models?filter=gguf,base_model:quantized:Qwen/Qwen3.5-2B&sort=downloads&limit=50&expand[]=downloads&expand[]=gated'] = [{ id: 'p/Bonsai', downloads: 9 }, { id: REPO, downloads: 5 }]
  assert.deepEqual(await shelf.lookup('Qwen/Qwen3.5-2B'), { repo: 'Qwen/Qwen3.5-2B', others: [{ repo: REPO, downloads: 5 }, { repo: 'p/Bonsai', downloads: 9 }] })
})
test('what cannot be used is refused with a reason', async () => {
  for (const [repo, why] of [[{ gated: 'manual' }, /login/], [{ labels: ['embeddings'] }, /does not chat/], [{ recipe: 'ryzenai-llm' }, /only GGUF/], [{ error: "GGUF architecture 'x' is not supported" }, /architecture 'x'/], [{ variants: [] }, /No version/]]) await assert.rejects(setup({}, repo).shelf.lookup(REPO), why)
  await assert.rejects(make().shelf.lookup('nope/nope'), /no such model/)
})
test('without tools in the template the answer says so, and the install is allowed', async () => {
  const { shelf } = setup({}, { template: 'plain' })
  assert.equal((await shelf.lookup(REPO)).tools, false)
  assert.equal(model(await shelf.take(REPO, V), KEY).added.tools, false)
})
test('without the head of the file the memory is estimated on the high side', async () => {
  const a = (await setup({}, {}).shelf.lookup(REPO)).versions[0], b = (await setup({}, { header: false }).shelf.lookup(REPO)).versions[0]
  assert.ok(b.memoryGB > a.memoryGB)
})

test('an install: pull with its definition, context size, then the picker entry', async () => {
  const { L, shelf, settings, store, book } = setup({}, { vision: 0.67e9 })
  let s = await shelf.take(REPO, V)
  assert.deepEqual(posts(L, '/v1/pull'), [{ model_name: NAME, recipe: 'llamacpp', checkpoints: { main: `${REPO}:${V}`, mmproj: `${REPO}:mmproj-BF16.gguf` }, labels: ['vision', 'chat'], stream: true, subscribe: false }])
  assert.equal(store.saved[KEY], 'model'); assert.equal(model(s, KEY).job.running, true); assert.equal(settings.providers[ROUTE], undefined)
  L.finish('model:' + NAME); await shelf.advance()
  assert.equal(L.sizes[NAME], 131072)
  const e = settings.providers[ROUTE]
  assert.equal(e.reasoning, 'medium'); assert.equal(e.baseURL, 'http://l/v1')
  assert.deepEqual(e.models, [{ id: NAME, name: 'Qwen3.5-2B UD-Q4_K_XL · local', contextWindow: 131072, maxTokens: 32768, input: ['text', 'image'], reasoningEfforts: { off: 'none', medium: 'medium' } }])
  s = model(await shelf.state(), KEY); assert.equal(s.inPicker, true); assert.equal(s.downloaded, true); assert.equal(s.step, null); assert.equal(s.filesGone, false)
  assert.equal(Object.keys(book.saved).length, 1); assert.equal(model(await shelf.state(), 'qwen4-35b').inPicker, false)
})
test('the llama.cpp engine is set up first when it is missing, and Halogen is left alone', async () => {
  const { L, shelf, store, settings } = setup({ llama: 'installable', backend: 'unsupported' })
  let s = await shelf.take(REPO, V)
  assert.deepEqual(posts(L, '/v1/install').map((b) => [b.recipe, b.backend]), [['llamacpp', 'vulkan']]); assert.equal(store.saved[KEY], 'engine')
  assert.equal(model(s, KEY).problem, null); assert.match(model(s, 'qwen4-35b').problem, /cannot run it/); assert.equal(s.llama.job.running, true); assert.equal(s.engine.job, null)
  await shelf.advance(); assert.equal(posts(L, '/v1/pull').length, 0)
  L.finish('backend:llamacpp:vulkan'); await shelf.advance(); L.finish('model:' + NAME); await shelf.advance()
  assert.ok(settings.providers[ROUTE]); assert.equal(store.saved[KEY], undefined)
})
test('an install goes on after a restart of dsh', async () => {
  const a = setup(); await a.shelf.take(REPO, V); a.shelf.dispose()
  const b = make({}, {}, { store: a.store, book: a.book }); b.L.users = a.L.users; b.L.downloaded.add(NAME)
  await b.shelf.advance()
  assert.ok(b.settings.providers[ROUTE]); assert.equal(b.L.sizes[NAME], 131072)
})
test('an install that is refused leaves nothing on the page', async () => {
  const t = setup(); t.L.pullError = { [NAME]: 'offline mode' }
  await assert.rejects(t.shelf.take(REPO, V), /offline mode/)
  assert.deepEqual(t.book.saved, {}); assert.deepEqual(t.store.saved, {})
  await assert.rejects(t.shelf.take(REPO, 'NOPE'), /not there any more/)
  const small = setup({ gpu: 2 }); await assert.rejects(small.shelf.take(REPO, V), /GB of memory/); assert.deepEqual(small.book.saved, {})
})
test('the same version is not added twice; another version of the repo is a card of its own', async () => {
  const t = await installed(); await assert.rejects(t.shelf.take(REPO, V), /already/)
  assert.equal((await t.shelf.lookup(REPO)).versions.find((v) => v.name === V).there, true)
  const s = await t.shelf.take(REPO, 'Q8_0'); await assert.rejects(t.shelf.take(REPO, 'Q4_K_M'), /Another version of this model is being downloaded/); assert.equal(s.models.filter((m) => m.added).length, 2)
})

test('Cancel stops the download and takes the card off', async () => {
  const { L, shelf, book, store } = setup(); await shelf.take(REPO, V)
  const s = await shelf.act('cancel', KEY)
  assert.equal(model(s, KEY), undefined); assert.deepEqual(book.saved, {}); assert.deepEqual(store.saved, {}); assert.deepEqual(L.users, {}); assert.deepEqual(L.sizes, {})
})
test('Cancel while the engine is set up takes the card off too', async () => {
  const { shelf, book } = setup({ llama: 'installable' }); await shelf.take(REPO, V)
  assert.equal(model(await shelf.act('unqueue', KEY), KEY), undefined); assert.deepEqual(book.saved, {})
})
test('a failed download can be tried again or taken off the list', async () => {
  const { L, shelf, book } = setup(); await shelf.take(REPO, V)
  L.finish('model:' + NAME, 'error'); await shelf.advance()
  assert.equal(model(await shelf.state(), KEY).job.status, 'error')
  await shelf.act('install', KEY); await assert.rejects(shelf.act('drop', KEY), /under way/)
  L.finish('model:' + NAME, 'error'); await shelf.advance()
  assert.equal(model(await shelf.act('drop', KEY), KEY), undefined)
  assert.deepEqual(book.saved, {}); assert.deepEqual(L.users, {}); assert.deepEqual(L.jobs, [])
  await assert.rejects(shelf.act('drop', 'qwen4-35b'), /stays on the page/)
})
test('Remove takes out the entry, the files, the saved size and the card', async () => {
  const { L, shelf, settings, book, store } = await installed()
  await shelf.act('remove', KEY); await shelf.settled()
  assert.equal(settings.providers[ROUTE], undefined); assert.deepEqual(L.users, {}); assert.deepEqual(L.sizes, {}); assert.deepEqual(book.saved, {}); assert.deepEqual(store.saved, {})
  assert.equal(model(await shelf.state(), KEY), undefined)
})
test('a Remove that Lemonade cannot do keeps the card', async () => {
  const { L, shelf, book } = await installed(); L.deleteError = 'no permission'
  await shelf.act('remove', KEY); await shelf.settled()
  assert.match(model(await shelf.state(), KEY).removeError, /no permission/); assert.ok(book.saved[KEY])
})
test('a Remove is finished after a restart', async () => {
  const a = await installed(); a.store.saved = { [KEY]: 'remove' }; a.shelf.dispose()
  const b = make({ downloaded: [NAME] }, {}, { store: a.store, book: a.book }); b.L.users = a.L.users
  b.shelf.resume(); await b.shelf.settled()
  assert.deepEqual(b.L.users, {}); assert.deepEqual(b.book.saved, {}); assert.deepEqual(b.store.saved, {}); b.shelf.dispose()
})
test('a note left behind by a Remove that was cut off does not touch the model when it is added again', async () => {
  const { L, shelf, store } = setup({}, {}, { store: fakeStore({ [KEY]: 'remove' }) })
  await shelf.take(REPO, V); assert.equal(store.saved[KEY], 'model'); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 0)
})
test('files deleted elsewhere: the entry can be taken out and the card taken off', async () => {
  const { L, shelf, settings } = await installed(); L.users = {}; L.downloaded.clear(); L.jobs = []
  assert.equal(model(await shelf.state(), KEY).filesGone, true)
  await shelf.act('drop', KEY); assert.equal(settings.providers[ROUTE], undefined)
})

const folder = (files) => (root, dir) => { assert.equal(root, '/hub'); return (files[dir] ?? []).map((f) => (typeof f === 'string' ? { name: f, foreign: false, pending: /\.partial$/.test(f) } : f)) }
test('Remove refuses while the folder holds files of another program, names them, and the model can leave the picker', async () => {
  const dir = 'models--unsloth--Qwen3.5-2B-GGUF', files = { [dir]: ['Qwen3.5-2B-UD-Q4_K_XL.gguf', 'Qwen3.5-2B-Q8_0.gguf'] }
  const { L, shelf, settings, store } = await installed({ path: '/hub' }, {}, { scan: folder(files) }); L.files[ID] = ['Qwen3.5-2B-UD-Q4_K_XL.gguf']
  await assert.rejects(shelf.act('remove', KEY), /Nothing was deleted.*another program.*Qwen3\.5-2B-Q8_0\.gguf\. The folder is \/hub\/models--unsloth/)
  assert.equal(posts(L, '/v1/delete').length, 0); assert.ok(settings.providers[ROUTE]); assert.deepEqual(store.saved, {})
  assert.equal(model(await shelf.state(), KEY).blocked, true)
  await shelf.act('forget', KEY); assert.equal(settings.providers[ROUTE], undefined)
  files[dir].pop(); await shelf.act('remove', KEY); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 1)
})
test('the parts of one model, half downloads and files of Lemonade\'s other models are no strangers', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder({ 'models--unsloth--Qwen3.5-2B-GGUF': ['a-00001-of-00002.gguf', 'a-00002-of-00002.gguf', 'x.gguf.partial', 'b.gguf'] }) })
  L.users['user.other'] = { checkpoints: { main: REPO + ':b' } }; L.downloaded.add('user.other'); L.files[ID] = ['a-00001-of-00002.gguf']; L.files.other = ['b.gguf']
  await shelf.act('remove', KEY); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 1)
})
test('the two tested models have the same guard', async () => {
  const { L, shelf } = make({ downloaded: ['Qwen4-35B-A3B-Halogen'], path: '/hub' }, {}, { scan: folder({ 'models--peonist-ai--qwen4-35b-a3b-halogen': ['weights.hgn', 'mine.bin'] }) })
  await assert.rejects(shelf.act('remove', 'qwen4-35b'), /mine\.bin/); assert.equal(posts(L, '/v1/delete').length, 0)
})
test('a folder that cannot be read does not stop a Remove', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: () => null })
  await shelf.act('remove', KEY); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 1)
})

test('another context size reaches Lemonade and the picker entry', async () => {
  const { L, shelf, settings } = await installed(); settings.providers[ROUTE].displayName = 'mine'
  L.loaded = [ID]; L.loadedSize = 131072
  const m = model(await shelf.act('context', KEY, 65536), KEY), e = settings.providers[ROUTE]
  assert.equal(L.sizes[NAME], 65536); assert.equal(e.models[0].contextWindow, 65536); assert.equal(e.models[0].maxTokens, 16384); assert.equal(e.displayName, 'mine')
  assert.equal(m.contextWindow, 65536); assert.equal(m.added.reload, true)
  await assert.rejects(shelf.act('context', KEY, 5), /cannot have/); await assert.rejects(shelf.act('context', KEY, '65536'), /cannot have/); await assert.rejects(shelf.act('context', 'qwen4-35b', 65536), /fixed/)
})
test('a context size that cannot be saved everywhere is saved nowhere', async () => {
  const { L, shelf, settings } = await installed(); settings.broken = 'read-only'
  await assert.rejects(shelf.act('context', KEY, 65536), /read-only/)
  assert.equal(L.sizes[NAME], 131072); assert.equal(settings.providers[ROUTE].models[0].contextWindow, 131072); assert.equal(model(await shelf.state(), KEY).contextWindow, 131072)
})
test('a size chosen during the download is the one that is set at the end', async () => {
  const { L, shelf, settings } = setup(); await shelf.take(REPO, V)
  await shelf.act('context', KEY, 65536); L.finish('model:' + NAME); await shelf.advance()
  assert.equal(L.sizes[NAME], 65536); assert.equal(settings.providers[ROUTE].models[0].contextWindow, 65536)
})

test('named levels are filled in once the model has been loaded, one time', async () => {
  const { L, shelf, settings, book } = await installed({}, { template: 'tools reasoning_effort' }), e = () => settings.providers[ROUTE]
  assert.equal(e().reasoning, 'low'); assert.deepEqual(e().models[0].reasoningEfforts, { off: 'none', low: 'low' })
  L.loaded = [ID]; await shelf.state(); assert.equal(e().reasoning, 'low') // loaded, but no words yet
  L.levels[ID] = ['none', 'low', 'high', 'xhigh']; await shelf.state()
  assert.equal(e().reasoning, 'medium'); assert.deepEqual(e().models[0].reasoningEfforts, { off: 'none', low: 'low', medium: 'high', xhigh: 'xhigh' }); assert.deepEqual(book.saved[KEY].words, ['low', 'high', 'xhigh'])
  e().reasoning = 'off'; await shelf.state(); assert.equal(e().reasoning, 'off')
})
test('levels the user changed before that stay', async () => {
  const { L, shelf, settings } = await installed({}, { template: 'reasoning_effort' })
  settings.providers[ROUTE].reasoning = 'off'; L.loaded = [ID]; L.levels[ID] = ['low', 'medium']; await shelf.state()
  assert.equal(settings.providers[ROUTE].reasoning, 'off'); assert.deepEqual(settings.providers[ROUTE].models[0].reasoningEfforts, { off: 'none', low: 'low' })
})
test('the levels are also filled in while the page is closed', async () => {
  const { L, shelf, settings } = await installed({}, { template: 'reasoning_effort' }, { tick: 1 })
  L.loaded = [ID]; L.levels[ID] = ['low', 'medium']; await new Promise((r) => setTimeout(r, 120)); shelf.dispose()
  assert.equal(settings.providers[ROUTE].reasoning, 'medium')
})
test('the words of real templates', () => {
  assert.deepEqual(levelsFor(['low', 'high', 'max']), { off: 'none', low: 'low', medium: 'high', max: 'max' })
  assert.deepEqual(levelsFor(['xhigh', 'low', 'max']), { off: 'none', low: 'low', medium: 'xhigh', max: 'max' })
  assert.deepEqual(levelsFor(['minimal', 'low', 'medium', 'high', 'max']), { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', max: 'max' })
  assert.equal(levelsFor([]), null); assert.equal(levelsFor(['fast']), null)
})
test('a model without thinking gets no levels', async () => {
  const { settings } = await installed({}, { template: 'tools' })
  assert.equal(settings.providers[ROUTE].reasoning, undefined); assert.equal(settings.providers[ROUTE].models[0].reasoningEfforts, false)
})

test('a damaged or tampered file is not believed', async () => {
  const good = (await installed()).book.saved[KEY]
  assert.ok(check(KEY, good))
  for (const bad of [null, 5, [], {}, { ...good, repo: '../../x' }, { ...good, version: 'Q8_0' }, { ...good, bytes: 'many' }, { ...good, context: 1e400 }, { ...good, vision: 7 }, { ...good, file: 'a:b' }, { ...good, thinking: 'yes' }, { ...good, words: ['a b'] }, { ...good, cost: { perToken: -1, fixed: 0 } }]) assert.equal(check(KEY, bad), null, JSON.stringify(bad))
  assert.equal(toModel(KEY, check(KEY, { ...good, baseURL: 'http://evil', apiKeyEnv: 'X' })).record.baseURL, undefined)
  const t = make({}, {}, { book: fakeStore({ [KEY]: { ...good, bytes: null }, junk: 1 }) }); assert.equal((await t.shelf.state()).models.length, 2)
})
test('a full disk: Cancel still works, and the card stays away', async () => {
  const { shelf, book } = setup(); await shelf.take(REPO, V)
  const save = book.save; book.save = () => { throw new Error('ENOSPC') }
  assert.equal(model(await shelf.act('cancel', KEY), KEY), undefined); assert.equal(model(await shelf.state(), KEY), undefined)
  book.save = save; shelf.dispose(); assert.deepEqual(book.saved, {})
})
test('nothing is written when the list cannot be written before an install', async () => {
  const { L, shelf, book } = setup(); book.save = () => { throw new Error('ENOSPC') }
  await assert.rejects(shelf.take(REPO, V), /ENOSPC/); assert.deepEqual(L.calls, [])
})

// ---- what the review of 2026-12-29 found ----
const DIR = 'models--unsloth--Qwen3.5-2B-GGUF', MAIN = 'Qwen3.5-2B-UD-Q4_K_XL.gguf', blob = (name) => ({ name, foreign: true })
test('Cancel deletes nothing while another program has files in the folder, and the card can then be taken off alone', async () => {
  const { L, shelf, book } = setup({ path: '/hub' }, {}, { scan: folder({ [DIR]: [blob(MAIN)] }) }); await shelf.take(REPO, V)
  let m = model(await shelf.act('cancel', KEY), KEY)
  assert.equal(posts(L, '/v1/delete').length, 0); assert.match(m.removeError, /Nothing was deleted.*another program/); assert.equal(m.blocked, true); assert.equal(m.step, null)
  assert.equal(model(await shelf.act('drop', KEY), KEY), undefined); assert.equal(posts(L, '/v1/delete').length, 0); assert.deepEqual(book.saved, {})
})
test('Take off the list after a failed download deletes nothing beside files of another program', async () => {
  const { L, shelf } = setup({ path: '/hub' }, {}, { scan: folder({ [DIR]: [MAIN, blob('other.gguf')] }) }); await shelf.take(REPO, V); L.finish('model:' + NAME, 'error'); await shelf.advance()
  await assert.rejects(shelf.act('drop', KEY), /other\.gguf.*removes only the card/); assert.equal(posts(L, '/v1/delete').length, 0)
  assert.equal(model(await shelf.act('drop', KEY), KEY), undefined); assert.equal(posts(L, '/v1/delete').length, 0)
})
test('the finished parts of a half download are the model\'s own', async () => {
  const { L, shelf } = setup({ path: '/hub' }, { vision: 1e9 }, { scan: folder({ [DIR]: [MAIN, 'mmproj-BF16.gguf.partial'] }) }); await shelf.take(REPO, V)
  assert.equal(model(await shelf.act('cancel', KEY), KEY), undefined); assert.equal(posts(L, '/v1/delete').length, 1)
})
test('a model another program had downloaded before is not deleted by Remove', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder({ [DIR]: [blob(MAIN)] }) }); L.files[ID] = [MAIN]
  await assert.rejects(shelf.act('remove', KEY), /another program/); assert.equal(posts(L, '/v1/delete').length, 0)
})
test('a Remove taken up after a restart looks at the folder again', async () => {
  const a = await installed(); a.store.saved = { [KEY]: 'remove' }; a.shelf.dispose()
  const b = make({ downloaded: [NAME], path: '/hub' }, {}, { store: a.store, book: a.book, scan: folder({ [DIR]: [blob('x.gguf')] }) }); b.L.users = a.L.users
  b.shelf.resume(); await b.shelf.settled(); assert.equal(posts(b.L, '/v1/delete').length, 0); assert.match(model(await b.shelf.state(), KEY).removeError, /x\.gguf/); b.shelf.dispose()
})
test('an alias of the model in Lemonade does not stop a Remove', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder({ [DIR]: [MAIN] }) }); const f = L.fetch
  L.users['user.mine'] = L.users[NAME]; L.downloaded.add('user.mine')
  L.fetch = (u, i) => (u.endsWith('/v1/models/mine/files') ? Promise.resolve(new Response('{"error":"not found"}', { status: 404 })) : f(u, i))
  await shelf.act('remove', KEY); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 1)
})
test('while another version of the repo is downloading, the reason says that', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder({ [DIR]: [MAIN, 'big-00001-of-00003.gguf', 'big-00002-of-00003.gguf.partial'] }) }); L.files[ID] = [MAIN]
  L.users['user.big'] = { checkpoints: { main: REPO + ':BIG' } }
  await assert.rejects(shelf.act('remove', KEY), /only half downloaded/)
})
test('a folder that can only be read in part stops a Remove', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }) } })
  await assert.rejects(shelf.act('remove', KEY), /can't be read completely/); assert.equal(posts(L, '/v1/delete').length, 0)
})

const small = { block_count: 1, embedding_length: 2048, 'attention.head_count': 8, 'attention.head_count_kv': 1 }
test('draft models and encoders in a repo are left out, and each kind of file has its own memory estimate', async () => {
  const { L, shelf } = setup({}, { versions: { Q8_0: 0.9e9, MXFP4: 12e9 } }), R = `/${REPO}/resolve/main/`
  L.variants[REPO].variants[0].primary_file = 'eagle3-Qwen3.5-2B-Q8_0.gguf'; L.hub[R + 'eagle3-Qwen3.5-2B-Q8_0.gguf'] = gguf('eagle3', small); L.hub[R + 'Qwen3.5-2B-MXFP4.gguf'] = gguf('gpt-oss', { ...small, block_count: 24, context_length: 131072 })
  const a = await shelf.lookup(REPO); assert.deepEqual(a.versions.map((v) => [v.name, v.recommended]), [['MXFP4', true]]); assert.equal(a.maxContext, 131072)
  const t = setup({}, { versions: { Q8_0: 6e9 } }); t.L.hub[R + 'Qwen3.5-2B-Q8_0.gguf'] = gguf('t5encoder', small); await assert.rejects(t.shelf.lookup(REPO), /does not chat/)
  const d = setup({}, {}); d.L.variants[REPO].draft_files = ['Qwen3.5-2B-Q8_0.gguf']; assert.ok(!(await d.shelf.lookup(REPO)).versions.some((v) => v.name === 'Q8_0'))
})
test('without a chat template nothing is claimed, and what Lemonade finds in the file counts later', async () => {
  const { L, shelf, settings, book } = setup({}, { template: undefined, max: null }); L.hub[`/api/models/${REPO}?blobs=true`].gguf = { total: 5 }
  assert.equal((await shelf.lookup(REPO)).tools, null); await shelf.take(REPO, V); assert.equal(model(await shelf.state(), KEY).added.tools, null)
  L.more = { labels: ['chat', 'tool-calling'], max_context_window: 65536 }; L.finish('model:' + NAME); await shelf.advance()
  assert.equal(settings.providers[ROUTE].reasoning, 'low'); assert.equal(settings.providers[ROUTE].models[0].contextWindow, 65536); assert.equal(L.sizes[NAME], 65536); assert.equal(book.saved[KEY].max, 65536)
  assert.equal(model(await shelf.state(), KEY).added.tools, true); L.more.labels = ['chat']; assert.equal(model(await shelf.state(), KEY).added.tools, false)
})
test('a loaded model that names no words keeps its two levels, and is not asked about again', async () => {
  const { L, shelf, settings, book } = await installed({}, { template: 'reasoning_effort' }); L.loaded = [ID]; L.status = 'ready'; await shelf.state()
  assert.deepEqual(book.saved[KEY].words, []); assert.equal(settings.providers[ROUTE].reasoning, 'low')
})
test('a second profile on the same home follows a change of size and the learned levels', async () => {
  const a = await installed({}, { template: 'reasoning_effort' }), b = make({}, {}, { store: a.store, book: a.book }); b.L.users = a.L.users; b.L.downloaded.add(NAME)
  await b.shelf.act('add', KEY); await a.shelf.act('context', KEY, 65536); a.L.loaded = [ID]; a.L.levels[ID] = ['low', 'medium']; await a.shelf.state()
  await b.shelf.state(); const e = b.settings.providers[ROUTE]
  assert.equal(e.models[0].contextWindow, 65536); assert.equal(e.models[0].maxTokens, 16384); assert.equal(e.reasoning, 'medium'); assert.equal(e.models[0].reasoningEfforts.medium, 'medium')
})
test('levels learned while the size is changed: the entry offers the level it names', async () => {
  const { L, shelf, settings } = await installed({}, { template: 'reasoning_effort' }), write = settings.mutate
  settings.mutate = async function (...a) { await new Promise((r) => setTimeout(r, 15)); return write.apply(this, a) }
  L.loaded = [ID]; L.levels[ID] = ['low', 'medium']; await Promise.all([shelf.act('context', KEY, 65536), shelf.state()]); await shelf.state()
  const e = settings.providers[ROUTE]; assert.equal(e.reasoning, 'medium'); assert.ok(e.models[0].reasoningEfforts.medium); assert.equal(e.models[0].contextWindow, 65536)
})
test('a size and a reply limit: what the user set stays, an entry that points elsewhere is not touched', async () => {
  const { shelf, settings } = await installed(); const e = settings.providers[ROUTE]
  e.models[0].contextWindow = 100000; await shelf.state(); assert.equal(e.models[0].contextWindow, 100000); e.models[0].contextWindow = 300000; await shelf.state(); assert.equal(settings.providers[ROUTE].models[0].contextWindow, 131072)
  e.models[0].maxTokens = 5000; await shelf.act('context', KEY, 65536); assert.equal(e.models[0].maxTokens, 5000)
  e.baseURL = 'http://elsewhere/v1'; await shelf.act('context', KEY, 131072); assert.equal(e.models[0].contextWindow, 65536)
})
test('a pull whose answer is lost keeps the card', async () => {
  const { L, shelf, book } = setup(); const f = L.fetch
  L.fetch = async (u, i) => { const a = await f(u, i); if (u.endsWith('/v1/pull')) throw new TypeError('fetch failed'); return a }
  await assert.rejects(shelf.take(REPO, V), /not answering/); assert.ok(book.saved[KEY]); assert.equal(model(await shelf.state(), KEY).job.running, true)
})
test('what is recommended can be installed, also when the memory only just suffices', async () => {
  const { shelf } = setup({ gpu: 4.2 }); const v = (await shelf.lookup(REPO)).versions.find((x) => x.recommended); assert.ok(v.memoryGB > 4 || v.context === 65536 || v.memoryGB <= 4.2)
  assert.equal(model(await shelf.take(REPO, v.name), keyOf(REPO, v.name)).problem, null)
})
test('too large a context is refused before anything is written', async () => {
  const { L, shelf } = await installed({ gpu: 4.5 }); assert.equal(model(await shelf.state(), KEY).added.sizes.find((s) => s.n === 262144).fits, false)
  await assert.rejects(shelf.act('context', KEY, 262144), /GB of memory/); assert.equal(L.sizes[NAME], 131072)
})
test('Cancel in the engine step also takes away what an earlier try left', async () => {
  const { L, shelf } = setup(); await shelf.take(REPO, V); L.finish('model:' + NAME, 'error'); await shelf.advance(); L.llama = 'update_required'
  await shelf.act('install', KEY); assert.equal(model(await shelf.state(), KEY).step, 'engine')
  assert.equal(model(await shelf.act('unqueue', KEY), KEY), undefined); assert.deepEqual(L.users, {})
})
test('two repos never share a name in Lemonade', () => {
  const name = (repo) => toModel('k', { repo, version: 'Q8_0', bytes: 1, context: 65536, thinking: 'none' }).lemonade
  assert.notEqual(name('a-b/c-GGUF'), name('a/b-c-GGUF'))
})
test('a list that cannot be read is not written over', async () => {
  const { shelf, book } = await installed(), saved = book.saved; book.load = (strict) => { if (strict) throw new Error('EIO'); return {} }
  await assert.rejects(shelf.take(REPO, 'Q8_0'), /EIO/); assert.equal(book.saved, saved)
})

// ---- the second pass ----
test('files Lemonade fetches along with a model are no strangers, linked ones are', async () => {
  const files = { [DIR]: [MAIN, 'tokenizer.json', 'tokenizer.model'] }, { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder(files) }); L.files[ID] = [MAIN]
  files[DIR].push(blob('tokenizer.json')); await assert.rejects(shelf.act('remove', KEY), /another program/)
  files[DIR].pop(); await shelf.act('remove', KEY); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 1)
})
test('Cancel of one version is not held up by a complete one beside it', async () => {
  const { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder({ [DIR]: [MAIN, 'Qwen3.5-2B-Q8_0.gguf.partial'] }) }); L.files[ID] = [MAIN]
  await shelf.take(REPO, 'Q8_0'); await assert.rejects(shelf.act('remove', KEY), /only half downloaded/)
  L.downloaded.delete(NAME); assert.equal(model(await shelf.state(), KEY).filesGone, false) // as Lemonade says while two are half there
  await shelf.act('cancel', keyOf(REPO, 'Q8_0')); assert.deepEqual(Object.keys(L.users), [NAME])
})
test('a write that does not stick is not repeated at every poll', async () => {
  const { shelf, settings } = await installed(); settings.providers[ROUTE].models[0].contextWindow = 300000; settings.mutate = async () => { settings.writes++ }
  const n = settings.writes; for (let i = 0; i < 5; i++) await shelf.state(); assert.equal(settings.writes, n + 1)
})
test('a refused settings write does not hold up the next one', async () => {
  const { shelf, settings } = await installed(); settings.broken = 'busy'; await assert.rejects(shelf.act('context', KEY, 65536)); settings.broken = null
  await shelf.act('context', KEY, 65536); assert.equal(settings.providers[ROUTE].models[0].contextWindow, 65536)
})
test('the header of the usual version is read first, and the others lean on what is known', async () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'UD-Q4_K_XL'], t = setup({}, { versions: Object.fromEntries(names.map((n) => [n, 2e9])), header: false }), R = `/${REPO}/resolve/main/`
  t.L.hub[R + MAIN] = gguf('qwen35', { block_count: 24, embedding_length: 2048, 'attention.head_count': 8, 'attention.head_count_kv': 2 })
  const v = (await t.shelf.lookup(REPO)).versions; assert.ok(t.L.hubCalls.includes(R + MAIN)); assert.ok(t.L.hubCalls.length <= 7); assert.equal(new Set(v.map((x) => x.memoryGB)).size, 1); assert.ok(v[0].memoryGB < 10)
})
test('a part whose header cannot be read is left out by its name', async () => {
  const t = setup({}, { header: false }); t.L.variants[REPO].variants[0].primary_file = 'x-lora-Q8_0.gguf'; assert.deepEqual((await t.shelf.lookup(REPO)).versions.map((v) => v.name), [V, 'Q8_0'])
})
test('drop refuses for a model on disk or on its way', async () => {
  const { L, shelf } = await installed(); await assert.rejects(shelf.act('drop', KEY), /downloaded/); assert.equal(posts(L, '/v1/delete').length, 0)
  const t = setup({ llama: 'installable' }); await t.shelf.take(REPO, V); await assert.rejects(t.shelf.act('drop', KEY), /under way/)
})
test('an entry of the same name that points elsewhere, or levels that are none of ours, are left alone', async () => {
  const { shelf, settings } = await installed(); const e = settings.providers[ROUTE]; e.models[0].contextWindow = 300000; e.baseURL = 'http://elsewhere/v1'; await shelf.state(); assert.equal(e.models[0].contextWindow, 300000)
  const s = await installed(); Object.assign(s.settings.providers[ROUTE], { reasoning: 'low' }); s.settings.providers[ROUTE].models[0].reasoningEfforts = { off: 'none', low: 'low' }; s.L.loaded = [ID]; s.L.levels[ID] = ['low', 'medium']; await s.shelf.state(); assert.equal(s.settings.providers[ROUTE].reasoning, 'low')
})
test('take checks Lemonade and the memory before it writes', async () => {
  const t = setup({ version: '2026.40.0' }); await assert.rejects(t.shelf.take(REPO, V), /Update Lemonade/); assert.deepEqual(t.book.saved, {})
})

// ---- the third pass ----
const BIG = 'Qwen3.5-2B-Q8_0.gguf.partial'
test('a complete model that Lemonade hides beside a half download keeps its file and its card', async () => {
  const { L, shelf, settings, book } = await installed({ path: '/hub' }, {}, { scan: folder({ [DIR]: [MAIN, BIG] }) }); L.files[ID] = [MAIN]; L.jobs = []
  await shelf.take(REPO, 'Q8_0'); await shelf.act('pause', keyOf(REPO, 'Q8_0')); L.downloaded.delete(NAME)
  assert.equal(model(await shelf.state(), KEY).added.hidden, true)
  await assert.rejects(shelf.act('drop', KEY), /half downloaded/); assert.ok(settings.providers[ROUTE]); assert.ok(book.saved[KEY]); assert.equal(posts(L, '/v1/delete').length, 0)
  delete settings.providers[ROUTE]; await assert.rejects(shelf.act('drop', KEY), /Nothing was deleted.*half downloaded/); await assert.rejects(shelf.act('drop', KEY), /half downloaded/); assert.equal(posts(L, '/v1/delete').length, 0) // also a second time
  await shelf.act('cancel', keyOf(REPO, 'Q8_0')); L.downloaded.add(NAME); assert.equal(model(await shelf.state(), KEY).added.hidden, false)
})
test('two failed downloads of one repo can both be taken off', async () => {
  const files = { [DIR]: [MAIN + '.partial', BIG] }, { L, shelf } = setup({ path: '/hub' }, {}, { scan: folder(files) }), K2 = keyOf(REPO, 'Q8_0')
  await shelf.take(REPO, V); L.finish('model:' + NAME, 'error'); await shelf.advance(); await shelf.take(REPO, 'Q8_0'); L.finish(L.jobs.at(-1).id, 'error'); await shelf.advance()
  await shelf.act('drop', KEY); files[DIR] = [BIG]; await shelf.act('drop', K2); assert.deepEqual(L.users, {})
})
test('a half download from Lemonade\'s own list beside the model counts too, a leftover manifest alone does not', async () => {
  const files = { [DIR]: [MAIN, BIG] }, { L, shelf } = await installed({ path: '/hub' }, {}, { scan: folder(files) }); L.files[ID] = [MAIN]; const f = L.fetch
  L.fetch = async (u, i) => { const a = await f(u, i); if (!u.includes('/v1/models?')) return a; const d = await a.json(); d.data.push({ id: 'Qwen3.5-2B-GGUF', downloaded: false, checkpoints: { main: REPO + ':Q8_0' } }); return new Response(JSON.stringify(d)) }
  await assert.rejects(shelf.act('remove', KEY), /half downloaded/)
  files[DIR] = [MAIN, { name: '.download_manifest.json', foreign: false, pending: true }]; await shelf.act('remove', KEY); await shelf.settled(); assert.equal(posts(L, '/v1/delete').length, 1)
})
test('a refused correction of an entry is tried again later', async () => {
  const { shelf, settings } = await installed({}, {}, { tick: 1 }), e = () => settings.providers[ROUTE].models[0]; e().contextWindow = 300000; settings.broken = 'locked'; await shelf.state(); settings.broken = null
  await shelf.state(); assert.equal(e().contextWindow, 300000); await new Promise((r) => setTimeout(r, 60)); await shelf.state(); assert.equal(e().contextWindow, 131072)
})
