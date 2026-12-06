/**
 * The path comparisons the git half and the scope guards share. They are
 * lexical on purpose — a policy names paths, not inodes — except for
 * `canonicalPath`, which answers what git itself would report for a path.
 */

import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * Where a path really is, the way git reports it. `/var` and `/private/var`
 * are the same directory on macOS, so two spellings of one worktree only
 * compare equal once both are resolved; a path that does not exist (yet) is
 * resolved through the nearest ancestor that does.
 */
export async function canonicalPath(target) {
  const absolute = resolve(target)
  const tail = []
  let current = absolute
  for (;;) {
    try {
      const real = await realpath(current)
      return tail.length === 0 ? real : join(real, ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return absolute
      tail.push(basename(current))
      current = parent
    }
  }
}

/** Is `target` the same path as, or inside, `root`? */
export function inside(root, target) {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Strictly inside `root`: the root itself and anything beside it are not. */
export function strictlyInside(root, target) {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
