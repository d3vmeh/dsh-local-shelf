/** The list of installs under way, kept in a file so that a restart of dsh does not forget them. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function fileStore(file) {
  return {
    /** `strict`: a file that is there and cannot be read is an error, so that nobody writes over it as if it were empty. */
    load(strict = false) {
      let text
      try { text = readFileSync(file, 'utf8') } catch (e) { if (strict && e.code !== 'ENOENT') throw e; return {} }
      try {
        const data = JSON.parse(text)
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
      } catch { return {} }
    },
    save(data) {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp` // a second dsh may be writing too
      try {
        writeFileSync(tmp, JSON.stringify(data) + '\n')
        renameSync(tmp, file)
      } catch (e) {
        rmSync(tmp, { force: true }) // a full disk must not fill up further with these
        throw e
      }
    },
  }
}
