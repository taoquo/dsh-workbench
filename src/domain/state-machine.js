/**
 * WorkItem lifecycle. Pure module: no persistence, no DSH imports.
 *
 * The table is the only authority for legal transitions; every other layer
 * asks this module instead of comparing status strings.
 */

export const WORK_ITEM_STATUSES = Object.freeze([
  'draft',
  'ready',
  'queued',
  'in_progress',
  'awaiting_input',
  'awaiting_review',
  'blocked',
  'completed',
  'canceled',
  'archived',
])

/** status -> statuses it may move to */
const TRANSITIONS = Object.freeze({
  draft: ['ready', 'canceled'],
  ready: ['queued', 'draft', 'canceled'],
  queued: ['in_progress', 'awaiting_input', 'ready', 'canceled'],
  in_progress: ['awaiting_input', 'awaiting_review', 'blocked', 'canceled'],
  awaiting_input: ['queued', 'in_progress', 'blocked', 'canceled'],
  awaiting_review: ['completed', 'in_progress', 'blocked', 'canceled'],
  blocked: ['queued', 'ready', 'in_progress', 'canceled'],
  completed: ['archived'],
  canceled: ['archived'],
  archived: [],
})

export function isStatus(value) {
  return WORK_ITEM_STATUSES.includes(value)
}

/**
 * The statuses a task does not come back from: it is done, given up, or filed
 * away. A decision that would change what a closed task did — accepting its
 * delivery, committing its worktree, releasing whoever waited on it — is
 * refused rather than applied late.
 */
export const CLOSED_STATUSES = Object.freeze(['completed', 'canceled', 'archived'])

export function isClosedStatus(status) {
  return CLOSED_STATUSES.includes(status)
}

export function nextStatuses(status) {
  return TRANSITIONS[status] ?? []
}

export function canTransition(from, to) {
  return nextStatuses(from).includes(to)
}

export class InvalidTransitionError extends Error {
  constructor(from, to) {
    super(`illegal WorkItem transition: ${from} -> ${to}`)
    this.name = 'InvalidTransitionError'
    this.code = 'INVALID_TRANSITION'
    this.from = from
    this.to = to
  }
}

export function assertTransition(from, to) {
  if (!isStatus(to)) {
    const error = new Error(`unknown WorkItem status: ${to}`)
    error.code = 'INVALID_STATUS'
    throw error
  }
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to)
}

/**
 * Completion gate. A WorkItem may only complete when every *required*
 * acceptance criterion has been explicitly verified as passed.
 *
 * Verification is a recorded fact (`status` + `verifiedAt` + `verifiedBy`),
 * never inferred from the absence of complaints, and `passed` counts only
 * when a human actor recorded it.
 *
 * A WorkItem with no required criteria is *not* completeable: vacuous truth is
 * the most common way unverified work gets closed, so it is refused explicitly
 * with `reason: 'no_acceptance_criteria'`.
 *
 * @param {{acceptanceCriteria?: Array<{required?: boolean, status?: string, description?: string}>}} workItem
 * @returns {{ok: boolean, unmet: Array<{index: number, description: string, status: string}>, reason?: string}}
 */
export function completionGate(workItem) {
  const criteria = Array.isArray(workItem?.acceptanceCriteria) ? workItem.acceptanceCriteria : []
  const required = criteria.filter((criterion) => criterion?.required !== false)
  if (required.length === 0) {
    return { ok: false, unmet: [], reason: 'no_acceptance_criteria' }
  }
  const unmet = []
  criteria.forEach((criterion, index) => {
    if (criterion?.required === false) return
    const description = typeof criterion?.description === 'string' ? criterion.description : ''
    if (criterion?.status === 'passed') {
      // A verdict is a person's recorded decision. A `passed` that no human
      // stands behind is evidence at best, so it does not open the gate.
      if (typeof criterion.verifiedBy === 'string' && criterion.verifiedBy.startsWith('human:')) return
      unmet.push({ index, description, status: 'passed', reason: 'not_verified_by_a_human' })
      return
    }
    unmet.push({
      index,
      description,
      status: typeof criterion?.status === 'string' ? criterion.status : 'pending',
    })
  })
  return { ok: unmet.length === 0, unmet }
}
