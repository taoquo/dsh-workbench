import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { inside } from './paths.js'

/**
 * Workspace scope guard.
 *
 * A stage may read its workspace plus explicit read-only mounts. The policy is
 * not an OS sandbox, so the next best place to enforce it is before a run
 * starts: if the brief names an existing path outside the readable roots, the
 * task stops and asks for a mount instead of silently relying on absolute
 * paths. Only paths that actually exist are considered, which keeps API routes,
 * code fragments and future output paths from producing false blocks.
 */

/** Paths inside quotes can contain spaces; unquoted paths end at whitespace. */
const QUOTED = /["'`]([^"'`\n]{1,2000})["'`]/g
const PATH = /(?<![\w:/])((?:~|\.{1,2})?\/[^\s"'`<>，。；：、！？（）【】《》]+|[A-Za-z]:\\[^\s"'`<>，。；：、！？（）【】《》]+)/g
const TRAILING = /[.,;:!?，。；：、！？]+$/u
const GLOB = /[*?[{]/

function pathLike(value) {
  if (typeof value !== 'string') return []
  const text = value.trim()
  if (text === '') return []
  return /^(?:~|\.{1,2})?\//.test(text) || /^[A-Za-z]:\\/.test(text) || /^file:\/\//i.test(text)
}

function collectStrings(item) {
  const fields = [item?.title, item?.objective, item?.context]
  for (const list of [item?.scope, item?.exclusions]) {
    if (Array.isArray(list)) fields.push(...list)
  }
  for (const criterion of item?.acceptanceCriteria ?? []) {
    if (typeof criterion === 'string') fields.push(criterion)
    else if (criterion !== null && typeof criterion === 'object') fields.push(criterion.description)
  }
  return fields.filter((value) => typeof value === 'string' && value !== '')
}

function expand(raw) {
  let value = raw.trim().replace(TRAILING, '').replace(/[)\]}'"]+$/u, '')
  if (/^file:\/\//i.test(value)) {
    try {
      value = new URL(value).pathname
    } catch {
      return null
    }
  }
  if (value.startsWith('~')) value = `${homedir()}${value.slice(1)}`
  if (!isAbsolute(value)) return null
  return value
}

/** The directory a glob or a not-yet-existing target actually depends on. */
function staticTarget(value) {
  if (!GLOB.test(value)) return value
  const prefix = value.split(GLOB)[0]
  return prefix.endsWith(sep) ? prefix.slice(0, -1) : dirname(prefix)
}

/** A path-looking fragment inside a URL is data, not a file request. */
function insideUrl(text, index) {
  let start = index
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1
  let end = index
  while (end < text.length && !/\s/.test(text[end])) end += 1
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text.slice(start, end))
}

function readable(target, roots) {
  let real = target
  try {
    real = realpathSync(target)
  } catch {
    // A path that cannot be resolved is judged by its lexical location.
  }
  return roots.some((root) => inside(root, real))
}

function outsidePaths(item, context) {
  const roots = (Array.isArray(context?.readRoots) ? context.readRoots : [])
    .filter((root) => typeof root === 'string' && root !== '')
    .map((root) => {
      const abs = resolve(root.startsWith('~') ? `${homedir()}${root.slice(1)}` : root)
      try {
        // `/var` and `/private/var` are the same directory on macOS; compare
        // where the paths really point, not how they were spelled.
        return realpathSync(abs)
      } catch {
        return abs
      }
    })
  if (roots.length === 0) return []

  const found = new Map()
  const consider = (raw) => {
    const expanded = expand(raw)
    if (expanded === null) return
    const target = resolve(expanded)
    if (target === resolve('/')) return

    let existing = target
    if (!existsSync(existing)) {
      // A glob depends on its static prefix, which must exist to be a real
      // directory. Other missing paths are skipped: they are usually future
      // outputs, not a read that is about to escape the workspace.
      existing = staticTarget(target)
      if (!existsSync(existing)) return
    }
    try {
      statSync(existing)
    } catch {
      return
    }
    if (readable(existing, roots)) return
    // Report what the brief named, but suggest a mount for the resolved
    // location so a symlinked directory is mounted where it really points.
    const label = expanded.length > 500 ? `${expanded.slice(0, 497)}…` : expanded
    if (!found.has(label)) found.set(label, existing)
  }

  for (const field of collectStrings(item)) {
    for (const match of field.matchAll(QUOTED)) {
      if (pathLike(match[1])) consider(match[1])
    }
    for (const match of field.matchAll(PATH)) {
      if (!/:\/\//.test(match[1]) && !insideUrl(field, match.index)) consider(match[1])
    }
  }

  const paths = [...found.keys()]
  const mounts = [...new Set([...found.values()].map((target) => {
    try {
      return statSync(target).isDirectory() ? realpathSync(target) : dirname(realpathSync(target))
    } catch {
      return target
    }
  }))]
  return { paths, mounts }
}

/**
 * @returns {{blocked: boolean, paths: string[], suggestedMounts: string[]}}
 */
export function workspaceScope(item, context) {
  const { paths, mounts } = outsidePaths(item, context)
  if (paths.length === 0) return { blocked: false, paths: [], suggestedMounts: [] }
  return { blocked: true, paths, suggestedMounts: mounts }
}

const PREFIX = 'workspace_scope::'

export function encodeWorkspaceScopeReason(scope) {
  return `${PREFIX}${JSON.stringify({ paths: scope.paths, mounts: scope.suggestedMounts })}`
}

export function isWorkspaceScopeReason(reason) {
  return typeof reason === 'string' && reason.startsWith(PREFIX)
}
