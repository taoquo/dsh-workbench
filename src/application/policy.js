/**
 * Policy resolution: how a workspace policy and a project policy become the
 * one effective policy a stage and its grant see.
 *
 * A project may only narrow what the workspace allows. Every field therefore
 * combines by intersection, by the stricter value, or by filtering — never by
 * widening — so a person can lock a project down without a second place that
 * can grant more than the workspace already does. Task-level read-only mounts
 * stay an explicit exception made on the task itself. The tool-call ceiling
 * follows the same rule: the workspace sets it, a project may only lower it.
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { validation } from '../domain/errors.js'
import { AUTONOMY, oneOf, stringList } from './validators.js'
import { inside } from './paths.js'

const NETWORK_RANK = Object.freeze({ none: 0, 'web-read': 1, 'web-full': 2 })
const AUTONOMY_RANK = Object.freeze({ manual: 0, assisted: 1, bounded_auto: 2 })
const NETWORK_VALUES = ['web-read', 'web-full', 'none', true, false]

/**
 * How many tool calls one stage assignment may spend when no policy names a
 * ceiling, and the most a policy may name. Measured on a real host on
 * 2026-12-20: the model needed 51 to 54 calls for a read-only fan-out stage
 * and for a release preflight, so 50 stopped a stage that was working.
 */
export const DEFAULT_MAX_TOOL_CALLS = 150
export const MAX_TOOL_CALLS_ALLOWED = 1000

const trimmedList = (value) => (Array.isArray(value) ? value : [])
  .filter((entry) => typeof entry === 'string' && entry.trim() !== '')
  .map((entry) => entry.trim())

function expandPath(entry) {
  const expanded = typeof entry === 'string' && entry.startsWith('~')
    ? `${homedir()}${entry.slice(1)}`
    : entry
  return resolve(expanded)
}

/**
 * The intersection of two root sets: a path stays readable or writable only
 * where a workspace root and a project root overlap. When the project names a
 * directory inside a workspace root, that narrower directory is the result;
 * when it names a wider directory, the workspace root stays the boundary.
 * Nothing outside both sets can enter.
 */
function intersectRoots(workspaceRoots, projectRoots) {
  const out = []
  for (const workspaceRoot of workspaceRoots) {
    const ws = expandPath(workspaceRoot)
    for (const projectRoot of projectRoots) {
      const pr = expandPath(projectRoot)
      if (inside(ws, pr)) out.push(projectRoot)
      else if (inside(pr, ws)) out.push(workspaceRoot)
    }
  }
  return [...new Set(out)]
}

function networkRank(value) {
  if (value === false || value === 'none') return 0
  if (value === 'web-read') return 1
  // true, 'web-full' and an absent policy all leave the deployment's web tools
  // available; the widest rank lets a project narrow them.
  return 2
}

function networkValue(rank) {
  return rank === 0 ? 'none' : (rank === 1 ? 'web-read' : 'web-full')
}

/**
 * The autonomy a task may have under a ceiling: the stricter of what it was
 * given and what the policy allows. A ceiling of null allows anything.
 */
export function cappedAutonomy(value, ceiling) {
  return tighterAutonomy(value, ceiling)
}

function tighterAutonomy(left, right) {
  if (left === null || left === undefined) return right ?? null
  if (right === null || right === undefined) return left
  return AUTONOMY_RANK[left] <= AUTONOMY_RANK[right] ? left : right
}

function tighterTools(workspaceTools, projectTools) {
  if (workspaceTools === null && projectTools === null) return null
  if (workspaceTools === null) return projectTools
  if (projectTools === null) return workspaceTools
  const allowed = new Set(projectTools)
  return [...new Set(workspaceTools.filter((tool) => allowed.has(tool)))]
}

/**
 * The tool-call ceiling a policy names, or null when it names none. Only a
 * whole number within the allowed range counts; anything else is no ceiling.
 */
function toolCallCeiling(budget) {
  const value = budget !== null && typeof budget === 'object' && !Array.isArray(budget)
    ? budget.maxToolCalls
    : undefined
  return Number.isInteger(value) && value >= 1 && value <= MAX_TOOL_CALLS_ALLOWED ? value : null
}

/**
 * Apply the common policy fields from a request onto the stored policy. The
 * workspace and a project share the shape of these fields; the workspace also
 * owns scripts, which its command handles on top of this.
 *
 * With `inheritNull`, sending null removes a field (the project falls back to
 * the workspace). Without it, the workspace behaviour stays exactly as it was:
 * null clears a scalar field and an empty list is written as written.
 */
export function applyPolicyUpdate(current, source, { inheritNull = false } = {}) {
  const next = { ...(current ?? {}) }
  if (source.readRoots !== undefined) {
    if (inheritNull && source.readRoots === null) delete next.readRoots
    else next.readRoots = stringList(source.readRoots, 'readRoots')
  }
  if (source.writeRoots !== undefined) {
    if (inheritNull && source.writeRoots === null) delete next.writeRoots
    else next.writeRoots = stringList(source.writeRoots, 'writeRoots')
  }
  if (source.network !== undefined) {
    if (inheritNull && source.network === null) {
      delete next.network
    } else {
      if (!NETWORK_VALUES.includes(source.network)) {
        validation('network must be true, false, web-read, web-full or none', { field: 'network' })
      }
      next.network = source.network
    }
  }
  if (source.maxAutonomy !== undefined) {
    if (inheritNull && source.maxAutonomy === null) {
      delete next.maxAutonomy
    } else {
      next.maxAutonomy = oneOf(source.maxAutonomy, AUTONOMY, 'maxAutonomy', null)
    }
  }
  // The default a new task starts with. It is still capped by maxAutonomy
  // at run time, so setting it never widens what the workspace allows.
  if (source.defaultAutonomy !== undefined) {
    if (inheritNull && source.defaultAutonomy === null) {
      delete next.defaultAutonomy
    } else {
      next.defaultAutonomy = oneOf(source.defaultAutonomy, AUTONOMY, 'defaultAutonomy', null)
    }
  }
  if (source.tools !== undefined) {
    if (inheritNull && source.tools === null) {
      delete next.tools
    } else {
      if (source.tools !== null && !Array.isArray(source.tools)) {
        validation('tools must be an array or null', { field: 'tools' })
      }
      next.tools = source.tools === null
        ? null
        : source.tools.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
          .map((entry) => entry.trim())
    }
  }
  // How many tool calls one stage assignment may spend. A ceiling, not a
  // permission: the workspace sets it and a project may only lower it.
  if (source.budget !== undefined) {
    if (inheritNull && source.budget === null) {
      delete next.budget
    } else {
      if (source.budget !== null && (typeof source.budget !== 'object' || Array.isArray(source.budget))) {
        validation('budget must be an object or null', { field: 'budget' })
      }
      const ceiling = source.budget === null ? null : source.budget.maxToolCalls
      if (ceiling !== undefined && ceiling !== null
        && !(Number.isInteger(ceiling) && ceiling >= 1 && ceiling <= MAX_TOOL_CALLS_ALLOWED)) {
        validation(`budget.maxToolCalls must be a whole number between 1 and ${MAX_TOOL_CALLS_ALLOWED}`, {
          field: 'budget.maxToolCalls',
        })
      }
      next.budget = { maxToolCalls: ceiling ?? null }
    }
  }
  return next
}

/**
 * The effective policy of a workspace narrowed by one project.
 *
 * `base` and `defaultWritable` only decide what an unwritten `writeRoots`
 * means, matching executionContext: a configured workspace root is writable
 * where it stands until a policy says otherwise; a task with no workspace of
 * its own keeps the deny-by-default it always had.
 */
export function resolvePolicy(workspacePolicy = {}, projectPolicy = {}, {
  base = null,
  defaultWritable = false,
} = {}) {
  const workspace = workspacePolicy ?? {}
  const project = projectPolicy ?? {}

  const workspaceReadRoots = trimmedList(workspace.readRoots)
  const projectReadRoots = Array.isArray(project.readRoots) ? trimmedList(project.readRoots) : null
  const readRoots = projectReadRoots === null
    ? workspaceReadRoots
    : intersectRoots(workspaceReadRoots, projectReadRoots)

  const workspaceWriteRoots = Array.isArray(workspace.writeRoots)
    ? trimmedList(workspace.writeRoots)
    : (defaultWritable && typeof base === 'string' && base !== '' ? [base] : [])
  const projectWriteRoots = Array.isArray(project.writeRoots) ? trimmedList(project.writeRoots) : null
  const writeRoots = projectWriteRoots === null
    ? workspaceWriteRoots
    : intersectRoots(workspaceWriteRoots, projectWriteRoots)

  const workspaceNetwork = networkRank(workspace.network)
  const projectNetwork = project.network === undefined || project.network === null
    ? 2
    : networkRank(project.network)
  const network = networkValue(Math.min(workspaceNetwork, projectNetwork))

  const workspaceTools = Array.isArray(workspace.tools) ? trimmedList(workspace.tools) : null
  const projectTools = Array.isArray(project.tools) ? trimmedList(project.tools) : null
  const tools = tighterTools(workspaceTools, projectTools)

  const maxAutonomy = tighterAutonomy(
    AUTONOMY.includes(workspace.maxAutonomy) ? workspace.maxAutonomy : null,
    AUTONOMY.includes(project.maxAutonomy) ? project.maxAutonomy : null,
  )

  // A project may lower the starting autonomy, never raise it above what the
  // workspace already starts tasks at (or the built-in assisted default).
  const workspaceDefault = AUTONOMY.includes(workspace.defaultAutonomy)
    ? workspace.defaultAutonomy
    : 'assisted'
  const projectDefault = AUTONOMY.includes(project.defaultAutonomy) ? project.defaultAutonomy : null
  const defaultAutonomy = tighterAutonomy(workspaceDefault, projectDefault)

  // The tool-call ceiling is the workspace's (or the built-in default), and a
  // project may only lower it: one place still decides what the most is.
  const workspaceCeiling = toolCallCeiling(workspace.budget) ?? DEFAULT_MAX_TOOL_CALLS
  const projectCeiling = toolCallCeiling(project.budget)
  const maxToolCalls = projectCeiling === null ? workspaceCeiling : Math.min(workspaceCeiling, projectCeiling)

  return {
    readRoots,
    writeRoots,
    network,
    tools,
    maxAutonomy,
    defaultAutonomy,
    maxToolCalls,
  }
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = canonicalValue(value[key])
    return out
  }
  return value
}

/** Stable JSON: the same policy always hashes to the same version. */
export function canonicalPolicy(policy) {
  return canonicalValue(policy ?? {})
}

/** The short content hash a grant records as its policy_version. */
export function policyVersion(policy) {
  const digest = createHash('sha256').update(JSON.stringify(canonicalPolicy(policy))).digest('hex')
  return `p_${digest.slice(0, 12)}`
}
