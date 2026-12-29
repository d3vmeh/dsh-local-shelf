/** The files in the folder of one repo. Read only. */
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

const PENDING = /\.partial$|^\.download_manifest\.json$/
const LARGE = 1e6 // smaller files (a readme, a config) are fetched again in no time, and Lemonade writes some of its own

/** Whether the folder Lemonade keeps its models in can be read from here. */
export const readable = (root) => { try { readdirSync(root); return true } catch { return false } }

/**
 * The large files under `root/folder`; null when `root` cannot be read, as with a Lemonade on another computer. Lemonade
 * writes plain files. Hugging Face's own tools keep the data under blobs/ and link to it by name, so such a file is
 * `foreign` whatever it is called. A download that has not ended is `pending`, of any size. Throws when a part of the folder cannot be read.
 */
export function largeFiles(root, folder) {
  if (!readable(root)) return null
  const files = [], names = new Map(), top = join(root, folder)
  const gone = (e) => { if (e.code !== 'ENOENT') throw e }
  const walk = (dir, blobs) => {
    let entries
    try { entries = readdirSync(dir) } catch (e) { return gone(e) }
    for (const name of entries) {
      const path = join(dir, name)
      try {
        const s = lstatSync(path)
        if (s.isDirectory()) walk(path, blobs || (dir === top && name === 'blobs'))
        else if (s.isSymbolicLink()) { const real = realpathSync(path); names.set(real, name); files.push({ path: real, name, foreign: true, link: true }) }
        else if (s.isFile() && (s.size >= LARGE || (!blobs && PENDING.test(name)))) files.push({ path: realpathSync(path), name, foreign: blobs })
      } catch (e) { gone(e) } // gone meanwhile, or a link to nothing
    }
  }
  walk(top, false)
  const big = (path) => { try { return lstatSync(path).size >= LARGE } catch { return false } }
  const out = new Map()
  for (const f of files) if (!f.link || big(f.path)) out.set(f.path, { name: names.get(f.path) ?? f.name, foreign: f.foreign || names.has(f.path), pending: !f.foreign && PENDING.test(f.name) })
  return [...out.values()]
}
