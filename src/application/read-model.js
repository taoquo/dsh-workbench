/**
 * The batch read model behind every decorated task.
 *
 * `decorate` answers three questions a row cannot answer by itself: what the
 * task is waiting for, whether it has a live run, and what its primary
 * deliverable is. Asked per row, a list of 500 tasks ran up to 1,500 queries.
 * This module asks each question once for a whole page and hands back Maps;
 * `decorate` then reads them, and the number of queries no longer depends on
 * the number of rows.
 *
 * Only the statuses that ask a question are read here: a draft task has no
 * run to look for and no deliverable to review. The one question that does
 * not depend on status — what a task is still waiting for — is
 * `unmetDependenciesFor`, which the gate and this module share.
 */

/** A run that is actually executing the work, not just one that exists. */
export const LIVE_RUN_STATUSES = new Set(['running', 'waiting_approval', 'paused'])

/** The newest runs kept per task: enough for "is one live" and "which one is blocked". */
const RUNS_PER_ITEM = 10

/**
 * An edge is a gate: when may the dependent actually execute? A `completed`
 * gate is satisfied by the other task's status; any other gate by its primary
 * deliverable, which the caller has already read.
 */
export function isDependencySatisfied(dependency, primary = null) {
  const gate = dependency.gate ?? 'completed'
  if (gate === 'completed') return dependency.status === 'completed'
  if (primary === null || primary === undefined) return false
  return gate === 'accepted' ? primary.reviewStatus === 'accepted' : true
}

/**
 * The unmet edges of each task, whatever its status. A gate asks this before
 * it queues or starts a task, and those tasks are not `queued` yet.
 *
 * Returns `{ unmet, primaries }`: the second Map holds the primary deliverable
 * of every predecessor whose gate is not `completed`. It is what the gates
 * were decided by; it is not any task's own deliverable.
 */
export function unmetDependenciesFor({ repo, ro }, itemIds) {
  const unmet = new Map()
  const primaries = new Map()
  if (itemIds.length === 0) return { unmet, primaries }
  const dependencies = repo.listDependenciesForItems(itemIds)
  // An edge whose gate is not `completed` is decided by the other task's
  // primary deliverable, so those are read too — once, for all of them.
  const gated = dependencies
    .filter((dependency) => (dependency.gate ?? 'completed') !== 'completed')
    .map((dependency) => dependency.depends_on_id)
  if (gated.length > 0) {
    for (const [id, artifact] of ro.primaryArtifactsForItems(gated)) primaries.set(id, artifact)
  }
  for (const dependency of dependencies) {
    const primary = primaries.get(dependency.depends_on_id) ?? null
    if (isDependencySatisfied(dependency, primary)) continue
    const list = unmet.get(dependency.work_item_id) ?? []
    list.push({
      id: dependency.depends_on_id,
      title: dependency.title ?? null,
      status: dependency.status ?? null,
      gate: dependency.gate ?? 'completed',
    })
    unmet.set(dependency.work_item_id, list)
  }
  return { unmet, primaries }
}

/**
 * What a list of tasks needs to be decorated, read once for the whole page.
 * Every Map is keyed by work item id; a task that is not in a Map has nothing
 * to say about that question, and the caller reads `?? []` / `?? null`.
 */
export function buildReadModel({ repo, ro }, items) {
  const model = { unmet: new Map(), primaries: new Map(), runs: new Map() }
  const queued = []
  const reviewing = []
  const running = []
  for (const item of items) {
    if (item.status === 'queued') queued.push(item.id)
    else if (item.status === 'awaiting_review') reviewing.push(item.id)
    else if (item.status === 'in_progress' || item.status === 'blocked') running.push(item.id)
  }

  if (queued.length > 0) {
    const { unmet } = unmetDependenciesFor({ repo, ro }, queued)
    for (const [id, list] of unmet) model.unmet.set(id, list)
  }
  // A task's own primary is what decides whether it could be completed, and
  // that question is asked of every status that can have one — so it is read
  // for each of them, once, and never taken from what a predecessor
  // delivered. (Whether a task's `completion` was true used to depend on
  // another task that happened to depend on it sharing the same page.)
  const withDelivery = [...queued, ...reviewing, ...running]
  if (withDelivery.length > 0) {
    for (const [id, artifact] of ro.primaryArtifactsForItems(withDelivery)) model.primaries.set(id, artifact)
  }
  if (running.length > 0) {
    for (const [id, runs] of ro.listRunsForItems(running, RUNS_PER_ITEM)) model.runs.set(id, runs)
  }
  return model
}
