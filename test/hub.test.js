import { test } from 'node:test'
import assert from 'node:assert/strict'
import { family, modelFacts, readLink, readHeader, contextCost, chooseVersions, createHub, memoryFor, pickContext, sizesFor, Refusal } from '../lib/hub.js'
import { gguf } from './fake.js'

test('every way people paste a link leads to the same repo', () => {
  for (const t of ['unsloth/Qwen3.5-2B-GGUF', ' unsloth/Qwen3.5-2B-GGUF\n', 'hf.co/unsloth/Qwen3.5-2B-GGUF', 'huggingface.co/unsloth/Qwen3.5-2B-GGUF/', 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/tree/main', 'https://www.huggingface.co/unsloth/Qwen3.5-2B-GGUF?library=x#files', '<https://hf.co/unsloth/Qwen3.5-2B-GGUF>']) assert.equal(readLink(t).repo, 'unsloth/Qwen3.5-2B-GGUF', t)
})
test('a link to a file or a version keeps it', () => {
  assert.equal(readLink('https://huggingface.co/a/b/blob/main/sub/x%20y-Q8_0.gguf').file, 'sub/x y-Q8_0.gguf')
  assert.equal(readLink('https://huggingface.co/a/b?show_file_info=x-Q8_0.gguf').file, 'x-Q8_0.gguf')
  assert.equal(readLink('hf.co/a/b:Q8_0').version, 'Q8_0')
  assert.deepEqual(readLink('a/b'), { repo: 'a/b', file: null, version: null })
})
test('what is no model link is refused with a sentence', () => {
  for (const t of ['', '   ', null, 'x', 'https://example.com/a/b', 'https://huggingface.co/datasets/openai/gsm8k', '../../etc/passwd', 'a/..', 'a/b..c', 'https://huggingface.co/unsloth', 'a b/c', 'https://huggingface.co.evil.com/a/b']) assert.throws(() => readLink(t), Refusal, String(t))
})

test('the head of a GGUF file gives the measured 12 KB per token for Qwen3.5 2B', () => {
  const b = gguf('qwen35', { block_count: 24, embedding_length: 2048, 'attention.head_count': 8, 'attention.head_count_kv': 2, 'attention.key_length': 256, 'attention.value_length': 256, full_attention_interval: 4 })
  assert.deepEqual(contextCost(readHeader(b)), { perToken: 12288, fixed: 0 })
})
test('key length from the width, layers with a window cost a set amount, heads per layer', () => {
  assert.equal(contextCost(readHeader(gguf('qwen2', { block_count: 24, embedding_length: 896, 'attention.head_count': 14, 'attention.head_count_kv': 2 }))).perToken, 24 * 2 * 2 * 128)
  const g = contextCost(readHeader(gguf('gemma4', { block_count: 2, embedding_length: 2816, 'attention.head_count': 16, 'attention.head_count_kv': [8, 2], 'attention.key_length': 512, 'attention.value_length': 512, 'attention.key_length_swa': 256, 'attention.value_length_swa': 256, 'attention.sliding_window': 1024, 'attention.sliding_window_pattern': [true, false] })))
  assert.deepEqual(g, { perToken: 2 * 2 * 1024, fixed: 1024 * 8 * 2 * 512 })
})
test('a header that is cut off, broken or something else never throws or hangs', () => {
  const b = gguf('q', { block_count: 24, embedding_length: 2048, 'attention.head_count': 8 })
  for (let n = 0; n <= b.length; n++) contextCost(readHeader(b.subarray(0, n)))
  assert.equal(readHeader(Buffer.from('<html>not a model</html>')), null)
  for (let i = 4; i < b.length; i++) { const c = Buffer.from(b); c[i] = 255; contextCost(readHeader(c)) }
  assert.equal(contextCost(null), null)
  assert.equal(contextCost(new Map()), null)
})

const V = (name, gb) => ({ name, bytes: gb * 1e9 })
const room = { cost: { perToken: 12288, fixed: 0 }, max: 262144, memoryGB: 110, freeGB: 500 }
const best = (list, o = {}) => chooseVersions(list, { ...room, ...o }).find((v) => v.recommended)?.name
test('the usual 4-bit version is recommended when it fits', () => {
  assert.equal(best([V('Q4_K_M', 20), V('UD-Q4_K_XL', 21), V('Q8_0', 40)]), 'UD-Q4_K_XL')
  assert.equal(best([V('Q8_0', 40), V('Model-Q4_K_M', 20)]), 'Model-Q4_K_M')
  assert.equal(best([V('Q8_0', 40), V('F16', 80)]), 'Q8_0')
})
test('else the largest smaller one that fits, and none when nothing does', () => {
  assert.equal(best([V('UD-Q4_K_XL', 150), V('UD-Q2_K_XL', 90), V('UD-IQ1_S', 60), V('Q8_0', 300)]), 'UD-Q2_K_XL')
  assert.equal(best([V('UD-Q4_K_XL', 150)]), undefined)
  const full = chooseVersions([V('Q4_K_M', 20)], { ...room, freeGB: 21 })[0]
  assert.match(full.problem, /25 GB of free disk space; 21 GB is free/); assert.equal(full.recommended, false)
})
test('the vision file counts, and the context goes down to 64K before a version is refused', () => {
  const v = chooseVersions([V('Q4_K_M', 10)], { ...room, extra: 1e9, memoryGB: 13.2 })[0]
  assert.equal(v.downloadGB, 11); assert.equal(v.context, 65536); assert.equal(v.problem, null)
  assert.match(chooseVersions([V('Q4_K_M', 10)], { ...room, memoryGB: 11 })[0].problem, /about 13 GB of memory; 11 GB can be used/)
})
test('context sizes stop at what the model takes', () => {
  assert.deepEqual(sizesFor(262144), [65536, 131072, 262144]); assert.deepEqual(sizesFor(131072), [65536, 131072]); assert.deepEqual(sizesFor(32768), [32768])
  assert.equal(pickContext(1e9, null, 32768, 110), 32768); assert.equal(pickContext(1e9, room.cost, 100000, 110), 65536); assert.equal(pickContext(1e9, room.cost, null, 110), 131072)
})
test('the estimate is a little above what was measured on the GPU', () => {
  // 1.34 GB file: 2.78 GB at 64K, 3.73 GB at 128K
  for (const [n, seen] of [[65536, 2.78], [131072, 3.73]]) { const e = memoryFor(1.34e9, room.cost, n); assert.ok(e > seen && e < seen + 1, `${n}: ${e}`) }
})

const answer = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
test('Hugging Face trouble becomes a sentence', async () => {
  for (const s of [401, 403, 404]) await assert.rejects(createHub(answer({}, s)).describe('a/b'), /no such model, or it is private/)
  await assert.rejects(createHub(answer({}, 429)).describe('a/b'), /wait a moment/)
  await assert.rejects(createHub(answer('<html>', 200)).describe('a/b'), /not answering/)
  await assert.rejects(createHub(async () => { throw new TypeError('fetch failed') }).describe('a/b'), /not answering/)
  await assert.rejects(createHub(answer('x'.repeat(9e6))).describe('a/b'), /too large/)
  assert.equal(await createHub(answer('', 404)).header('a/b', 'f.gguf'), null)
})
test('odd answers of Hugging Face do no harm', async () => {
  const d = await createHub(answer({ id: 'evil/other', siblings: [null, { rfilename: 5 }, { rfilename: 'x.gguf', size: 'big' }], gguf: { context_length: -1, chat_template: {} } })).describe('a/b')
  assert.equal(d.repo, 'a/b'); assert.equal(d.maxContext, null); assert.equal(d.template, ''); assert.equal(d.hasGguf, true)
  assert.deepEqual(await createHub(answer({ error: 1 })).similar('a/b'), [])
})
test('GGUF versions: known uploaders first, then by downloads, five at most, none that needs a login', async () => {
  const list = [['x/Bonsai', 9e6], ['unsloth/M-GGUF', 100], ['y/gated', 8e6, 'manual'], ['ggml-org/M-GGUF', 50], ['a/1', 5], ['a/2', 6], ['a/3', 7], ['bad id/x', 1e9]].map(([id, downloads, gated = false]) => ({ id, downloads, gated }))
  assert.deepEqual((await createHub(answer(list)).similar('o/M')).map((m) => m.repo), ['unsloth/M-GGUF', 'ggml-org/M-GGUF', 'x/Bonsai', 'a/3', 'a/2'])
})
test('a window without a list of its layers: the layers llama.cpp knows by heart', () => {
  const f = { block_count: 12, embedding_length: 1024, 'attention.head_count': 8, 'attention.head_count_kv': 1, 'attention.sliding_window': 1024 }, layer = 2 * 256
  assert.deepEqual(contextCost(readHeader(gguf('gemma3', f))), { perToken: 2 * layer, fixed: 10 * 1024 * layer }); assert.deepEqual(contextCost(readHeader(gguf('gpt-oss', f))), { perToken: 6 * layer, fixed: 6 * 1024 * layer })
  assert.deepEqual(contextCost(readHeader(gguf('unheard-of', f))), { perToken: 12 * layer, fixed: 0 })
})
test('files that differ only in packing are one kind', () => {
  for (const f of ['x/Qwen3-8B-Q8_0.gguf', 'Qwen3-8B-UD-Q4_K_XL.gguf', 'Qwen3-8B-BF16-00001-of-00002.gguf', 'Qwen3-8B-UD-IQ1_S.gguf', 'Qwen3-8B-Q4_K_M-MTP.gguf', 'Qwen3-8B.i1-Q4_K_M.gguf']) assert.equal(family(f), 'qwen3-8b', f)
  assert.notEqual(family('dflash-Qwen3-8B-Q8_0.gguf'), 'qwen3-8b')
})
test('what a header says about chatting', () => {
  for (const k of ['eagle3', 'dflash', 't5encoder', 'bert', 'nomic-bert', 'clip']) assert.equal(modelFacts(readHeader(gguf(k, { block_count: 1 }))), null, k)
  const lora = readHeader(gguf('qwen3', { block_count: 1 })); lora.set('general.type', 'adapter'); assert.equal(modelFacts(lora), null)
  assert.deepEqual(modelFacts(null), { cost: null, max: null }); assert.equal(modelFacts(readHeader(gguf('qwen3', { block_count: 1, context_length: 40960 }))).max, 40960)
})
test('pieces of a model are told from a whole one', () => {
  const head = (tensors, layers, kind = 'deepseek41') => { const h = readHeader(gguf(kind, { block_count: layers })); h.set('tensors', tensors); return h }
  assert.equal(modelFacts(head(40, 40)), null); assert.ok(modelFacts(head(320, 24))); assert.ok(modelFacts(head(196, 32), 'Phi-4-mini-Q8_0.gguf')); assert.ok(modelFacts(head(0, 48))); assert.ok(modelFacts(head(40, 40), 'a/m-00001-of-00005.gguf')); assert.equal(modelFacts(head(40, 40), 'a/m-Q8_0.gguf'), null)
  const patch = head(80, 40); patch.delete('general.architecture'); assert.equal(modelFacts(patch), null)
  const b = gguf('q', { block_count: 1 }); b.writeBigUInt64LE(320n, 8); assert.equal(readHeader(b).get('tensors'), 320)
})
