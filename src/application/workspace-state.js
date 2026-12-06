/**
 * Run workspace lifecycle. Pure module: no persistence, no DSH imports.
 *
 * A workspace is the git worktree a run works in. Its status says what is
 * true about the directory on disk, and the table below is the only authority
 * for how that can change:
 *
 *   creating      the worktree is being made (and its setup script run)
 *   ready         the worktree is there and a stage may work in it
 *   failed        preparation failed; the run is blocked until it is retried
 *   commit_failed accepted work is in the worktree and the commit gave up
 *   committed     the accepted work is on the run's branch
 *   removed       the worktree is gone
 *
 * Nothing outside this module compares workspace status strings to decide
 * what may happen next.
 */

export const WORKSPACE_STATUSES = Object.freeze([
  'creating',
  'ready',
  'failed',
  'commit_failed',
  'committed',
  'removed',
])

/** status -> statuses it may move to */
const TRANSITIONS = Object.freeze({
  creating: ['ready', 'failed', 'removed'],
  ready: ['committed', 'commit_failed', 'removed'],
  failed: ['creating', 'removed'],
  commit_failed: ['ready', 'removed'],
  committed: ['removed'],
  removed: [],
})

function isWorkspaceStatus(value) {
  return WORKSPACE_STATUSES.includes(value)
}

export function nextWorkspaceStatuses(status) {
  return TRANSITIONS[status] ?? []
}

export function canTransitionWorkspace(from, to) {
  return nextWorkspaceStatuses(from).includes(to)
}

class InvalidWorkspaceTransitionError extends Error {
  constructor(from, to) {
    super(`illegal run workspace transition: ${from} -> ${to}`)
    this.name = 'InvalidWorkspaceTransitionError'
    this.code = 'INVALID_TRANSITION'
    this.from = from
    this.to = to
  }
}

export function assertWorkspaceTransition(from, to) {
  if (!isWorkspaceStatus(to)) {
    const error = new Error(`unknown run workspace status: ${to}`)
    error.code = 'INVALID_STATUS'
    throw error
  }
  if (!canTransitionWorkspace(from, to)) throw new InvalidWorkspaceTransitionError(from, to)
}
