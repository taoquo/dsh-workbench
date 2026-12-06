import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, sep } from 'node:path'

/**
 * Content-addressed store for deliverable bodies.
 *
 * The database keeps identity, provenance and review state; the bytes live on
 * disk under `<root>/workbench/artifacts/<aa>/<sha256>`. Writing is idempotent —
 * the same body always lands on the same path — so re-reporting a stage never
 * creates a second copy, and the hash in the row is enough to verify the file.
 */
export function createArtifactStore(rootPath) {
  const base = join(rootPath, 'workbench', 'artifacts')

  function hashOf(body) {
    return createHash('sha256').update(body).digest('hex')
  }

  return {
    base,
    hashOf,

    write(body, hash = hashOf(body)) {
      const relative = join(hash.slice(0, 2), hash)
      const absolute = join(base, relative)
      if (!existsSync(absolute)) {
        mkdirSync(dirname(absolute), { recursive: true })
        writeFileSync(absolute, body)
      }
      return { contentPath: relative, hash: hashOf(body), size: Buffer.byteLength(body) }
    },

    /** Returns the body, or null when the row points outside the store. */
    read(contentPath) {
      if (typeof contentPath !== 'string' || contentPath.length === 0) return null
      const absolute = normalize(join(base, contentPath))
      if (!absolute.startsWith(base + sep)) return null
      if (!existsSync(absolute)) return null
      return readFileSync(absolute)
    },
  }
}
