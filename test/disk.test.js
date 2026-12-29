import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { largeFiles, readable } from '../lib/disk.js'
import { fileStore } from '../lib/store.js'

const D = 'models--o--m', big = Buffer.alloc(1.1e6)
function hub(t, build) {
  const root = mkdtempSync(join(tmpdir(), 'shelf-disk-')); t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path, data = big) => { mkdirSync(join(root, D, path, '..'), { recursive: true }); writeFileSync(join(root, D, path), data) }
  build?.(put, (to, path) => { mkdirSync(join(root, D, path, '..'), { recursive: true }); symlinkSync(to, join(root, D, path)) }, root)
  return root
}
const list = (root) => largeFiles(root, D).map((f) => `${f.name}${f.foreign ? ' foreign' : ''}`).sort()

test('files as Lemonade writes them: the large ones, in every subfolder', (t) => {
  assert.deepEqual(list(hub(t, (put) => { put('snapshots/a/m-Q8_0.gguf'); put('snapshots/a/UD/m-00001-of-00002.gguf'); put('snapshots/a/config.json', '{}'); put('refs/main', 'a') })), ['m-00001-of-00002.gguf', 'm-Q8_0.gguf'])
})
test('files of Hugging Face\'s own tools are foreign, once, under the name people know; also half downloads', (t) => {
  assert.deepEqual(list(hub(t, (put, link) => { put('blobs/abc'); link('../../blobs/abc', 'snapshots/a/m-Q8_0.gguf'); put('blobs/def.incomplete'); put('blobs/tiny', 'x'); link('../../blobs/tiny', 'snapshots/a/config.json') })), ['def.incomplete foreign', 'm-Q8_0.gguf foreign'])
})
test('half downloads of Lemonade are marked, however small', (t) => {
  const f = largeFiles(hub(t, (put) => { put('snapshots/a/x.gguf.partial', 'x'); put('snapshots/a/.download_manifest.json', '{}'); put('snapshots/a/m.gguf'); put('snapshots/blobs/n.gguf') }), D)
  assert.deepEqual(f.map((x) => [x.name, x.pending, x.foreign]).sort(), [['.download_manifest.json', true, false], ['m.gguf', false, false], ['n.gguf', false, false], ['x.gguf.partial', true, false]])
})
test('a link to nothing, a missing folder and an unreadable root', (t) => {
  const root = hub(t, (_, link) => link('../../blobs/none', 'snapshots/a/x.gguf'))
  assert.deepEqual(list(root), []); assert.deepEqual(largeFiles(root, 'models--not--here'), []); assert.equal(largeFiles(join(root, 'no'), D), null); assert.equal(readable(root), true); assert.equal(readable(join(root, 'no')), false)
})
test('a folder that can be read only in part is an error', { skip: process.getuid?.() === 0 }, (t) => {
  const root = hub(t, (put) => put('snapshots/a/m.gguf')), shut = join(root, D, 'snapshots'); chmodSync(shut, 0)
  try { assert.throws(() => largeFiles(root, D), /EACCES/) } finally { chmodSync(shut, 0o700) }
})
test('a store file that is there and cannot be read is an error when it matters', { skip: process.getuid?.() === 0 }, (t) => {
  const root = hub(t), file = join(root, 's', 'x.json'), store = fileStore(file)
  assert.deepEqual(store.load(true), {}); store.save({ a: 1 }); chmodSync(file, 0); assert.deepEqual(store.load(), {}); assert.throws(() => store.load(true), /EACCES/); chmodSync(file, 0o600); assert.deepEqual(store.load(true), { a: 1 }); assert.ok(existsSync(file) && readFileSync(file))
})
