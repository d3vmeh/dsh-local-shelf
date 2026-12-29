import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bestOf, candidates, checkEntry, plainName, DAY } from '../lib/popular.js'
import { fakeStore, gguf, make, publish } from './fake.js'

const m = (id, downloads, more = {}) => ({ id, downloads, gated: false, pipeline_tag: 'text-generation', tags: [], gguf: { chat_template: 'tools' }, ...more })
const from = (base) => ({ tags: ['base_model:' + base, 'base_model:quantized:' + base] })
const ids = (lists, kind = 'normal') => candidates(lists, kind).map((c) => c.repos[0].repo)

test('names without packing words', () => {
  for (const n of ['Qwen/Qwen3.8-27B', 'unsloth/Qwen3.8-27B-GGUF', 'x/Qwen3.8-27B-BF16', 'huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF', 'AtomicChat/Qwen3.8-27B-Uncensored-GGUF', 'a/Qwen3.8-27B-it-qat-q4_0-unquantized']) assert.equal(plainName(n), 'qwen3.8-27b', n)
  assert.notEqual(plainName('Qwen3-4B-Instruct-2507'), plainName('Qwen3-4B-Thinking-2507')); assert.notEqual(plainName('Qwen3-VL-8B'), plainName('Qwen3-8B'))
})
test('one row per model from the first uploader, the most downloaded first', () => {
  assert.deepEqual(ids([[m('unsloth/Muse-30B-GGUF', 5, from('meta/Muse-30B')), m('unsloth/A-GGUF', 1)], [m('ggml-org/B-GGUF', 9)], [m('lmstudio-community/Muse-30B-GGUF', 99, from('meta/Muse-30B-INT4'))]]), ['ggml-org/B-GGUF', 'unsloth/Muse-30B-GGUF', 'unsloth/A-GGUF'])
})
test('left out: a login needed, no tools, not a chat model, no list at all', () => {
  assert.deepEqual(ids([[m('unsloth/G', 1, { gated: 'manual' }), m('unsloth/T', 1, { gguf: { chat_template: 'plain' } }), m('unsloth/N', 1, { gguf: null }), m('unsloth/I', 1, { pipeline_tag: 'text-to-image' }), m('unsloth/S', 1, { pipeline_tag: 'text-to-speech' }), m('unsloth/ok', 1, { pipeline_tag: undefined }), m('../../etc', 1), null, 5], { error: 1 }, null]), ['unsloth/ok'])
})
test('uncensored: only what says so in its name or tags', () => {
  assert.deepEqual(ids([[m('huihui-ai/Huihui-X-abliterated-GGUF', 1)], [m('AtomicChat/Y-GGUF', 9), m('AtomicChat/X-Uncensored-GGUF', 8), m('AtomicChat/Z-GGUF', 7, { tags: ['heretic'] })], []], 'uncensored'), ['AtomicChat/Z-GGUF', 'huihui-ai/Huihui-X-abliterated-GGUF'])
})
test('a kept entry is checked, and a model with too short a context gets no row', () => {
  const e = { repo: 'o/m', plain: 'm', downloads: 1, max: 262144, cost: { perToken: 1000, fixed: 0 }, versions: [{ name: 'Q4_K_M', bytes: 5e9 }] }, room = { memoryGB: 110, freeGB: 500 }
  assert.deepEqual(checkEntry({ ...e, baseURL: 'http://evil' }), e); assert.equal(bestOf(e, room).name, 'Q4_K_M'); assert.equal(bestOf(e, { ...room, memoryGB: 4 }), null); assert.equal(bestOf(e, { ...room, freeGB: 6 }), null); assert.equal(bestOf({ ...e, max: 32768 }, room), null)
  for (const bad of [null, 5, {}, { ...e, repo: '../x' }, { ...e, versions: [] }, { ...e, versions: [{ name: 'a', bytes: -1 }] }, { ...e, max: 'x' }, { ...e, cost: { perToken: -1 } }, { ...e, downloads: 'many' }]) assert.equal(checkEntry(bad), null)
})

const Q = (owner) => `/api/models?author=${owner}&filter=gguf,conversational&sort=downloads&limit=20&expand[]=gguf&expand[]=downloads&expand[]=gated&expand[]=tags&expand[]=pipeline_tag`
/** `n` popular models of unsloth, the first with the most downloads, each 1 GB larger than the one before. */
function shelfWith(n, o = {}, extra) {
  const t = make(o, {}, extra), list = Array.from({ length: n }, (_, i) => m(`unsloth/M${i}x-GGUF`, 1000 - i))
  for (const [i, x] of list.entries()) publish(t.L, x.id, { versions: { 'UD-Q4_K_XL': (i + 1) * 1e9 } })
  Object.assign(t.L.hub, { [Q('unsloth')]: list, [Q('ggml-org')]: [], [Q('lmstudio-community')]: [] })
  return t
}
const names = (a) => a.models.map((x) => x.repo.slice(8, -5))

test('ten rows that fit, without asking about the rest', async () => {
  const { L, shelf, settings, book } = shelfWith(30), a = await shelf.popular('normal')
  assert.deepEqual(names(a), ['M0x', 'M1x', 'M2x', 'M3x', 'M4x', 'M5x', 'M6x', 'M7x', 'M8x', 'M9x']); assert.ok(a.models[0].memoryGB > 1); assert.equal(a.stale, null)
  assert.ok(L.hubCalls.length <= 3 + 13); assert.deepEqual(L.calls, []); assert.deepEqual(settings.providers, {}); assert.deepEqual(book.saved, {})
})
test('kept for a day, and what fits is judged again each time', async () => {
  const a = shelfWith(12); await a.shelf.popular('normal'); const n = a.L.hubCalls.length; await a.shelf.popular('normal'); assert.equal(a.L.hubCalls.length, n)
  const small = shelfWith(12, { gpu: 7 }, { lists: a.lists }), s = await small.shelf.popular('normal'); assert.equal(small.L.hubCalls.length, 0); assert.ok(s.models.length > 0 && s.models.length < 10); assert.ok(s.models.every((x) => x.memoryGB <= 7))
  a.lists.saved.normal.at = Date.now() - DAY - 1; await a.shelf.popular('normal'); assert.ok(a.L.hubCalls.length > n)
})
test('two pages that open at once share one round of questions', async () => {
  const { L, shelf } = shelfWith(12); await Promise.all([shelf.popular('normal'), shelf.popular('normal')]); assert.equal(L.hubCalls.filter((c) => c === Q('unsloth')).length, 1)
})
test('Hugging Face down: the old list with its date, or a sentence when there is none', async () => {
  const a = shelfWith(12); await a.shelf.popular('normal'); const at = a.lists.saved.normal.at = Date.now() - 3 * DAY; a.L.hub = {}
  const s = await a.shelf.popular('normal'); assert.equal(s.at, at); assert.match(s.stale, /Hugging Face/); assert.equal(s.models.length, 10)
  const b = make(); await assert.rejects(b.shelf.popular('normal'), /Hugging Face/); assert.ok((await b.shelf.state()).server.ok)
})
test('one uploader that does not answer: the others are shown, and it is asked again at the next look', async () => {
  const { L, shelf, lists } = shelfWith(3); delete L.hub[Q('ggml-org')]; const a = await shelf.popular('normal'); assert.equal(a.models.length, 3); assert.equal(a.partial, true); assert.deepEqual(lists.saved, {})
})
test('the two tested models are left out where their own engine runs', async () => {
  const run = async (backend) => { const t = shelfWith(1, { backend }); t.L.hub[Q('unsloth')].push(m('unsloth/Qwen4-35B-A3B-GGUF', 5000, from('Qwen/Qwen4-35B-A3B'))); publish(t.L, 'unsloth/Qwen4-35B-A3B-GGUF', { versions: { 'UD-Q4_K_XL': 35e9 } }); return (await t.shelf.popular('normal')).models.map((x) => x.repo) }
  assert.deepEqual(await run('installable'), ['unsloth/M0x-GGUF']); assert.deepEqual(await run('unsupported'), ['unsloth/Qwen4-35B-A3B-GGUF', 'unsloth/M0x-GGUF'])
})
test('what Lemonade refuses, drafts and pieces get no row; one on the page is marked', async () => {
  const { L, shelf } = shelfWith(4), small = { block_count: 40, embedding_length: 2048, 'attention.head_count': 8 }
  L.variants['unsloth/M0x-GGUF'] = { error: "architecture 'x' is not supported" }; L.hub['/unsloth/M1x-GGUF/resolve/main/M1x-UD-Q4_K_XL.gguf'] = gguf('dflash', small)
  const piece = gguf('deepseek41', small); piece.writeBigUInt64LE(40n, 8); L.hub['/unsloth/M2x-GGUF/resolve/main/M2x-UD-Q4_K_XL.gguf'] = piece
  assert.deepEqual(names(await shelf.popular('normal')), ['M3x']); await shelf.take('unsloth/M3x-GGUF', 'UD-Q4_K_XL'); assert.equal((await shelf.popular('normal')).models[0].there, true)
})
test('a huge model beside its small draft is not shown as a small one', async () => {
  const { L, shelf } = shelfWith(0), R = 'unsloth/Big-GGUF'; L.hub[Q('unsloth')].push(m(R, 1)); publish(L, R, { versions: { 'UD-Q4_K_XL': 460e9, dspark: 8e9 } }); L.hub[`/${R}/resolve/main/Big-dspark.gguf`] = gguf('dflash', { block_count: 3 })
  assert.deepEqual((await shelf.popular('normal')).models, [])
})
test('Lemonade silent in the middle: what was found, not kept; nothing found is an error', async () => {
  const { L, shelf, lists } = shelfWith(12), f = L.fetch; let n = 0, from = 4
  L.fetch = (u, i) => (u.includes('/pull/variants') && ++n > from ? Promise.reject(new TypeError('fetch failed')) : f(u, i))
  const a = await shelf.popular('normal'); assert.ok(a.models.length > 0 && a.models.length < 10); assert.equal(a.partial, true); assert.deepEqual(lists.saved, {})
  n = from = 0; await assert.rejects(shelf.popular('normal'), /not answering/); assert.deepEqual(lists.saved, {})
})
test('an unknown group and a damaged file', async () => {
  const { shelf } = shelfWith(2, {}, { lists: fakeStore({ normal: { at: 'x', models: [1] }, uncensored: 5 }) }); assert.equal((await shelf.popular('normal')).models.length, 2)
  for (const k of ['other', 'constructor', '__proto__', undefined]) await assert.rejects(shelf.popular(k), /Invalid/)
})

// ---- what the review found ----
/** Hugging Face answers 429 to headers from the nth on. */
const limited = (L, n) => { const f = L.fetch; let seen = 0; L.fetch = (u, i) => (u.includes('/resolve/') && ++seen > n ? Promise.resolve(new Response('', { status: 429 })) : f(u, i)); return () => { L.fetch = f } }
test('a limit in the middle: what was found is shown with a word about it, and not kept', async () => {
  const { L, shelf, lists } = shelfWith(12), free = limited(L, 2), a = await shelf.popular('normal')
  assert.equal(a.models.length, 2); assert.equal(a.partial, true); assert.deepEqual(lists.saved, {}); free()
  const b = await shelf.popular('normal'); assert.equal(b.models.length, 10); assert.equal(b.partial, false); assert.ok(lists.saved.normal)
})
test('a limit before anything was found is an error, not "none fits"', async () => { const { L, shelf } = shelfWith(12); limited(L, 0); await assert.rejects(shelf.popular('normal'), /Hugging Face/) })
test('an old whole list beats a new one with gaps', async () => {
  const { L, shelf, lists } = shelfWith(12); await shelf.popular('normal'); lists.saved.normal.at -= 2 * DAY; const at = lists.saved.normal.at; limited(L, 1)
  const a = await shelf.popular('normal'); assert.equal(a.models.length, 10); assert.equal(a.at, at); assert.match(a.stale, /did not answer/); assert.equal(lists.saved.normal.at, at)
})
test('one repo that gives trouble does not take the list away', async () => {
  for (const answer of [() => Promise.reject(Object.assign(new Error('t'), { name: 'TimeoutError' })), () => Promise.resolve(new Response('{"error":"x"}', { status: 500 }))]) {
    const { L, shelf, lists } = shelfWith(12), f = L.fetch; L.fetch = (u, i) => (u.includes('/pull/variants') && u.includes('M3x') ? answer() : f(u, i))
    const a = await shelf.popular('normal'); assert.equal(a.models.length, 10); assert.ok(!names(a).includes('M3x')); assert.equal(a.partial, false); assert.ok(lists.saved.normal)
  }
})
test('a repo that never answers ends the wait at the limit', async () => {
  const { L, shelf } = shelfWith(3, {}, { limit: 60 }), f = L.fetch; L.fetch = (u, i) => (u.includes('/pull/variants') && u.includes('M1x') ? new Promise(() => {}) : f(u, i))
  const a = await shelf.popular('normal'); assert.deepEqual(names(a), ['M0x', 'M2x']); assert.equal(a.partial, true)
})
test('when the first uploader\'s repo does not run, the next one of the same model is tried', async () => {
  const { L, shelf } = shelfWith(1), R = 'ggml-org/M0x-GGUF'; L.hub[Q('ggml-org')] = [m(R, 3)]; publish(L, R, { versions: { 'UD-Q4_K_XL': 1e9 } }); L.variants['unsloth/M0x-GGUF'] = { error: 'no' }
  const a = await shelf.popular('normal'); assert.deepEqual(a.models.map((x) => [x.repo, x.downloads]), [[R, 3]]); assert.equal(a.partial, false)
})
test('a folder with several models in it is no version, the parts of one are', async () => {
  const { L, shelf } = shelfWith(1), v = L.variants['unsloth/M0x-GGUF'].variants
  v.push({ name: 'MIX', primary_file: 'MIX/a-Q2.gguf', files: ['MIX/a-Q2.gguf', 'MIX/a-Q3.gguf'], size_bytes: 5e9 }, { name: 'Q8_0', primary_file: 'Q8/M0x-Q8_0-00001-of-00002.gguf', files: ['Q8/M0x-Q8_0-00001-of-00002.gguf', 'Q8/M0x-Q8_0-00002-of-00002.gguf'], size_bytes: 5e9 })
  assert.deepEqual((await shelf.lookup('unsloth/M0x-GGUF')).versions.map((x) => x.name), ['UD-Q4_K_XL', 'Q8_0'])
})
test('two versions of one name are not offered', async () => {
  const { L, shelf } = shelfWith(1), v = L.variants['unsloth/M0x-GGUF'].variants; v.push({ ...v[0], name: 'Q8_0' }, { ...v[0], name: 'Q8_0', size_bytes: 9e9 })
  assert.deepEqual((await shelf.lookup('unsloth/M0x-GGUF')).versions.map((x) => x.name), ['UD-Q4_K_XL'])
})
test('a list from the future is put together again', async () => {
  const { L, shelf, lists } = shelfWith(12); await shelf.popular('normal'); lists.saved.normal.at = Date.now() + 400 * DAY; const n = L.hubCalls.length; await shelf.popular('normal'); assert.ok(L.hubCalls.length > n); assert.ok(lists.saved.normal.at <= Date.now())
})
test('an uncensored repo never stands among the normal ones', () => { assert.deepEqual(ids([[], [], [m('lmstudio-community/X-Uncensored-GGUF', 9), m('lmstudio-community/X-GGUF', 1)]]), ['lmstudio-community/X-GGUF']) })
test('each group is kept beside the other, and a full disk does no harm', async () => {
  const { L, shelf, lists } = shelfWith(2); for (const o of ['AtomicChat', 'OpenUncensored']) L.hub[Q(o)] = []; const R = 'huihui-ai/Huihui-Qwen4-35B-A3B-abliterated-GGUF'; L.hub[Q('huihui-ai')] = [m(R, 1, from('Qwen/Qwen4-35B-A3B'))]; publish(L, R, { versions: { 'UD-Q4_K_XL': 35e9 } })
  await shelf.popular('normal'); assert.deepEqual((await shelf.popular('uncensored')).models.map((x) => x.repo), [R]); assert.deepEqual(Object.keys(lists.saved).sort(), ['normal', 'uncensored']) // the tested two are left out of the normal group only
  const b = shelfWith(2); b.lists.save = () => { throw new Error('ENOSPC') }; assert.equal((await b.shelf.popular('normal')).models.length, 2)
})
test('the vision file counts', async () => {
  const size = async (vision) => { const { L, shelf } = shelfWith(1); publish(L, 'unsloth/M0x-GGUF', { versions: { 'UD-Q4_K_XL': 5e9 }, vision }); return (await shelf.popular('normal')).models[0].memoryGB }
  assert.ok(await size(0.9e9) - await size(null) >= 0.99)
})
