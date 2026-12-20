/**
 * Wakeup rules: the small set of transitions that put work back in front of
 * someone without a page reload or a poll.
 *
 * A rule is documentation the UI can read back, not a second scheduler. The
 * actions are already owned by the run engine (release a held dependent, open
 * a review, requeue an answered task); the table says which event triggers
 * which action, so a missing chain is visible instead of implicit in code.
 *
 * `pausable` says whether a person may switch the rule off, and only a rule
 * with state of its own can be. The first three are transitions the run engine
 * makes whatever anyone stores about them, so a pause there would write state
 * no sweep reads — a toggle that does nothing.
 */
export const WAKEUP_RULES = Object.freeze([
  {
    id: 'dependency-released',
    label: 'Dependency released',
    on: ['run.completed', 'work_item.completed', 'artifact.accepted'],
    when: 'every gate on a queued dependent is now satisfied',
    action: 'dispatch the dependent and record wakeup.fired',
    status: 'implemented',
    pausable: false,
  },
  {
    id: 'delivery-review',
    label: 'Delivery needs a verdict',
    on: ['run.completed'],
    when: 'the run finished and the task is awaiting review',
    action: 'start the independent review and notify the owner',
    status: 'implemented',
    pausable: false,
  },
  {
    id: 'input-answered',
    label: 'Question answered',
    on: ['work_item.transition'],
    when: 'awaiting_input moves to queued or in_progress',
    action: 'let the dispatcher start the next assignment',
    status: 'implemented',
    pausable: false,
  },
  {
    id: 'review-overdue',
    label: 'Review overdue',
    on: ['tick'],
    when: 'a task has been awaiting review for 48 hours',
    action: 'write one work_item.review_overdue event per revision',
    status: 'implemented',
    pausable: true,
  },
])

/** The 48-hour review threshold the waiting model and the sweep share. */
export const REVIEW_OVERDUE_MS = 48 * 60 * 60 * 1000

/** Whether a revision has already produced its overdue wakeup. */
export function alreadyWarned(events, revision) {
  return (events ?? []).some((event) => event.type === 'work_item.review_overdue'
    && Number(event.payload?.revision) === Number(revision))
}
