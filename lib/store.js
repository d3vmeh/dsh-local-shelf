/** The list of installs under way, kept in a file so that a restart of dsh does not forget them. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function fileStore(file) {
  return {
    load() {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'))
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
