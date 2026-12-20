/**
 * Everything the workbench answers with, and nothing that changes it.
 *
 * A query reads the store and decorates what it found; it never writes an
 * event, never touches the outbox and never starts a run. The decoration
 * helpers here are the read model the list, the overview and the notification
 * feed share, so a row means the same thing wherever it is shown.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nowIso } from '../domain/ids.js'
import { completionGate, isStatus, nextStatuses } from '../domain/state-machine.js'
import { notFound, validation } from '../domain/errors.js'
import { modelLabel, parseModelRef } from '../domain/model-ref.js'
import { WAITING_STATUSES, bounded, requireId } from './validators.js'
import { LIVE_RUN_STATUSES } from './read-model.js'
import { ACTIVITY_KINDS, listActivity, listGlobalActivity } from './activity.js'
import { REVIEW_OVERDUE_MS, WAKEUP_RULES } from './wakeups.js'
import { isWorkspaceScopeReason } from './workspace-scope.js'

/** The lifecycle phases a playbook may declare, in pipeline order. */
const PLAYBOOK_PHASES = Object.freeze(['shape', 'investigate', 'build', 'verify', 'deliver', 'govern'])

/** A UTC day moved by whole days: the date arithmetic the analytics window uses. */
function shiftUtcDay(day, delta) {
  const next = new Date(day)
  next.setUTCDate(day.getUTCDate() + delta)
  return next
}

/** Whole days since the epoch, so a window is counted without a clock surprise. */
function utcDayNumber(day) {
  return Math.round(day.getTime() / 86400000)
}

/**
 * A UTC day from a request: `YYYY-MM-DD`, or the date of an ISO timestamp.
 * A calendar date that does not exist (2026-02-30) is refused rather than
 * rolled over into March.
 */
function utcDay(value, field) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(String(value ?? '').trim())
  if (match === null) validation(`${field} must be a UTC date (YYYY-MM-DD)`, { field })
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const day = new Date(Date.UTC(year, month - 1, date))
  if (Number.isNaN(day.getTime()) || day.getUTCFullYear() !== year
    || day.getUTCMonth() !== month - 1 || day.getUTCDate() !== date) {
    validation(`${field} is not a real date`, { field })
  }
  return day
}

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createQueries(ctx) {
  const {
    db, workflowsDir, warn, repo, ro, load, dependencySatisfied, readModel, definitions
  } = ctx

  /**
   * What a waiting task is waiting for, in the terms a person uses: who can
   * unblock it, what exactly is missing, and how long it has been that way.
   *
   * This is the read model behind every "等待原因" chip. It is derived, never
   * stored, so it cannot drift from the state machine: the status, the rubric
   * and the delivery are the only inputs.
   */
  const WORKSPACE_SCOPE_PREFIX = 'workspace_scope::'

  /** The same question, answered from a read model built for a whole list. */
  function liveRunIn(model, itemId) {
    return (model.runs.get(itemId) ?? []).some((run) => LIVE_RUN_STATUSES.has(run.status))
  }

  function waitingFor(item, model) {
    const since = item.waitingSince ?? (WAITING_STATUSES.includes(item.status) ? item.updatedAt : null)
    const sinceMs = since === null ? NaN : Date.parse(since)
    const ageMs = Number.isFinite(sinceMs) ? Math.max(0, Date.now() - sinceMs) : null
    const base = {
      kind: 'none',
      code: null,
      actor: null,
      since,
      ageMs,
      overdue: false,
      reason: item.waitingReason ?? null,
      summaryKey: null,
      params: {},
      detail: null,
    }

    if (item.status === 'awaiting_input') {
      if (isWorkspaceScopeReason(item.waitingReason)) {
        let data = {}
        try {
          data = JSON.parse(item.waitingReason.slice(WORKSPACE_SCOPE_PREFIX.length))
        } catch {
          data = {}
        }
        const paths = Array.isArray(data?.paths) ? data.paths.filter((path) => typeof path === 'string') : []
        const mounts = Array.isArray(data?.mounts) ? data.mounts.filter((path) => typeof path === 'string') : []
        return {
          ...base,
          kind: 'input',
          code: 'workspace_scope',
          actor: 'human',
          summaryKey: paths.length === 0 ? 'waitingSummaryScopeShort' : 'waitingSummaryScope',
          params: { paths: paths.join('、') },
          detail: { paths, suggestedMounts: mounts },
        }
      }
      return {
        ...base,
        kind: 'input',
        code: 'awaiting_input',
        actor: 'human',
        summaryKey: 'waitingSummaryInput',
        detail: { question: item.waitingReason ?? null },
      }
    }

    if (item.status === 'blocked') {
      return {
        ...base,
        kind: 'blocked',
        code: 'blocked',
        actor: 'human',
        summaryKey: 'waitingSummaryBlocked',
        detail: { reason: item.waitingReason ?? null },
      }
    }

    if (item.status === 'awaiting_review') {
      const criteria = (item.acceptanceCriteria ?? []).filter((criterion) => criterion?.required !== false)
      const unmet = criteria.filter((criterion) => criterion?.status !== 'passed')
      const primary = model.primaries.get(item.id) ?? null
      const overdue = ageMs !== null && ageMs >= REVIEW_OVERDUE_MS
      if (criteria.length === 0) {
        return {
          ...base,
          kind: 'review',
          code: 'review_no_criteria',
          actor: 'human',
          overdue,
          summaryKey: 'waitingSummaryReviewNoCriteria',
        }
      }
      if (unmet.length > 0) {
        return {
          ...base,
          kind: 'review',
          code: 'review_criteria',
          actor: 'human',
          overdue,
          summaryKey: unmet.length === 1 ? 'waitingSummaryReviewCriteriaOne' : 'waitingSummaryReviewCriteria',
          params: { count: unmet.length, total: criteria.length },
          detail: {
            unmet: unmet.map((criterion) => ({
              description: criterion?.description ?? '',
              status: criterion?.status ?? 'pending',
            })),
          },
        }
      }
      if (primary !== null && primary.reviewStatus !== 'accepted') {
        return {
          ...base,
          kind: 'review',
          code: 'review_deliverable',
          actor: 'human',
          overdue,
          summaryKey: 'waitingSummaryReviewDeliverable',
          detail: { artifactId: primary.id, reviewStatus: primary.reviewStatus },
        }
      }
      return {
        ...base,
        kind: 'review',
        code: 'review_ready',
        actor: 'human',
        overdue,
        summaryKey: 'waitingSummaryReviewReady',
      }
    }

    if (item.status === 'queued') {
      const unmet = model.unmet.get(item.id) ?? []
      if (unmet.length > 0) {
        return {
          ...base,
          kind: 'dependency',
          code: 'dependency',
          actor: 'team',
          summaryKey: 'waitingSummaryDependency',
          params: { titles: unmet.map((dependency) => dependency.title ?? dependency.id).join('、') },
          detail: { unmet },
        }
      }
      return {
        ...base,
        kind: 'dispatch',
        code: 'dispatch_pending',
        actor: 'system',
        summaryKey: 'waitingSummaryDispatch',
      }
    }

    if (item.status === 'ready') {
      return {
        ...base,
        kind: 'dispatch',
        code: 'ready_not_queued',
        actor: 'system',
        summaryKey: 'waitingSummaryReady',
      }
    }

    if (item.status === 'in_progress') {
      // Rework moves a task back to in_progress without starting anything;
      // claiming "the team is working" there left the reader waiting on a run
      // that would never come. Say what is true and offer the one action.
      if (!liveRunIn(model, item.id)) {
        return {
          ...base,
          kind: 'dispatch',
          code: 'run_not_started',
          actor: 'human',
          summaryKey: 'waitingSummaryIdle',
        }
      }
      return {
        ...base,
        kind: 'run',
        code: 'running',
        actor: 'team',
        summaryKey: 'waitingSummaryRunning',
      }
    }

    return base
  }

  /**
   * The one honest next move for a task, as a descriptor the client renders.
   *
   * The room, Focus and the API used to answer this differently; a task could
   * say "the team is working" in one place and "waiting for 2 prerequisites"
   * in another. Keys are translated by the client, so the shape is the same in
   * both languages and the server never writes prose.
   */
  function nextStepFor(item, model) {
    const status = item.status
    const criteria = (item.acceptanceCriteria ?? []).filter((criterion) => criterion?.required !== false)
    const unmet = criteria.filter((criterion) => criterion?.status !== 'passed')
    const failed = criteria.filter((criterion) => criterion?.status === 'failed').length
    const pending = unmet.length - failed
    const allowed = nextStatuses(status)
    const step = (key, titleKey, bodyKey, params = {}, actions = []) => ({
      key, titleKey, bodyKey, params, actions,
    })
    const transition = (to, labelKey, testId) => ({
      key: to, kind: 'transition', to, labelKey, testId, primary: true,
    })
    const tab = (target, labelKey, testId, primary = false, editCriteria = false) => ({
      key: target, kind: 'tab', target, labelKey, testId, primary, editCriteria,
    })

    if (status === 'draft') {
      if (criteria.length === 0) {
        return step('draft-criteria', 'nextStepDraftTitle', 'nextStepDraftBody', {},
          [tab('evidence', 'nextStepStartCriteria', 'next-step-criteria', true, true)])
      }
      return step('draft-ready', 'nextStepDraftReadyTitle', 'nextStepDraftReadyBody', {},
        allowed.includes('ready') ? [transition('ready', 'nextStepMarkReady', 'next-step-ready')] : [])
    }

    if (status === 'ready') {
      return step('ready', 'nextStepReadyTitle', 'nextStepReadyBody')
    }

    if (status === 'queued') {
      const unmetDependenciesForItem = model.unmet.get(item.id) ?? []
      if (unmetDependenciesForItem.length > 0) {
        return step('held', 'nextStepHeldTitle', 'dispatchHeldHint', {
          titles: unmetDependenciesForItem.map((dependency) => dependency.title ?? dependency.id).join('、'),
        }, [tab('plan', 'nextStepViewPlan', 'next-step-plan')])
      }
      return step('active', 'nextStepActiveTitle', 'nextStepActiveBody')
    }

    if (status === 'in_progress') {
      if (!liveRunIn(model, item.id)) {
        return step('idle', 'nextStepIdleTitle', 'nextStepIdleBody', {}, [{
          key: 'start-run', kind: 'start-run', labelKey: 'startRun',
          testId: 'next-step-start-run', primary: true,
        }])
      }
      return step('active', 'nextStepActiveTitle', 'nextStepActiveBody')
    }

    if (status === 'awaiting_input' || status === 'blocked') {
      if (isWorkspaceScopeReason(item.waitingReason)) {
        let data = {}
        try {
          data = JSON.parse(item.waitingReason.slice(WORKSPACE_SCOPE_PREFIX.length))
        } catch {
          data = {}
        }
        const paths = Array.isArray(data?.paths) ? data.paths.filter((path) => typeof path === 'string') : []
        return step('scope', 'nextStepScopeTitle', 'nextStepScopeBody', {
          paths: paths.length === 0 ? '' : paths.join('、'),
        }, [{
          key: 'mounts', kind: 'mounts', labelKey: 'nextStepScopeMounts',
          testId: 'next-step-scope-mounts', primary: true,
        }])
      }
      if (status === 'blocked') {
        const blockedRun = (model.runs.get(item.id) ?? [])
          .find((run) => run.status === 'blocked')
        if (blockedRun !== undefined) {
          return step('retry', 'nextStepRetryTitle', 'nextStepRetryBody', {
            reason: item.waitingReason ?? '',
          }, [{
            key: 'retry', kind: 'retry', runId: blockedRun.id,
            labelKey: 'nextStepRetry', testId: 'next-step-retry', primary: true,
          }])
        }
      }
      return step('input', 'nextStepInputTitle', 'nextStepInputBody', {},
        [tab('progress', 'nextStepViewProgress', 'next-step-progress', true)])
    }

    if (status === 'awaiting_review') {
      const primary = model.primaries.get(item.id) ?? null
      if (criteria.length === 0) {
        return step('review-no-criteria', 'nextStepReviewNoCriteriaTitle', 'completeBlockedNoCriteria', {},
          [tab('evidence', 'nextStepStartCriteria', 'next-step-criteria', true, true)])
      }
      if (unmet.length === 0 && (primary === null || primary.reviewStatus === 'accepted')) {
        return step('review-complete', 'nextStepReviewReadyTitle', 'nextStepReviewReadyBody', {},
          allowed.includes('completed') ? [transition('completed', 'markComplete', 'next-step-complete')] : [])
      }
      if (unmet.length === 0) {
        return step('review-accept', 'nextStepReviewAcceptTitle', 'nextStepReviewAcceptBody', {},
          primary === null ? [] : [{
            key: 'deliverable', kind: 'artifact', artifactId: primary.id,
            labelKey: 'nextStepReviewOpenPrimary', testId: 'next-step-primary', primary: true,
          }])
      }
      const pendingDeliverables = primary !== null && primary.reviewStatus === 'pending' ? 1 : 0
      const bodyKey = pendingDeliverables > 0
        ? 'nextStepReviewArtifacts'
        : failed > 0
          ? (failed === 1 ? 'nextStepReviewFailedOne' : 'nextStepReviewFailed')
          : (pending === 1 ? 'nextStepReviewPendingOne' : 'nextStepReviewPending')
      const actions = []
      if (pendingDeliverables > 0) {
        actions.push(tab('deliverables', 'nextStepViewDeliverables', 'next-step-deliverables', true))
      }
      actions.push(tab('evidence', 'openEvidence', 'next-step-evidence', actions.length === 0))
      // `nextStepReviewArtifacts` counts deliverables; the other bodies count
      // criteria. Passing the criteria count to the deliverable string showed
      // "0 pending review" while a delivery sat there unread.
      const params = bodyKey === 'nextStepReviewArtifacts'
        ? { count: pendingDeliverables, failed }
        : { count: pending, failed }
      return step('review', 'nextStepReviewTitle', bodyKey, params, actions)
    }

    if (status === 'completed') {
      return step('done', 'nextStepDoneTitle', 'nextStepDoneBody')
    }

    return null
  }

  /**
   * A task with its read model attached. A list passes the model built for
   * the whole page; a single task gets its own.
   */
  /**
   * Whether a task could be completed right now, and what is missing when it
   * could not. This is the completion gate itself — every required criterion
   * passed by a person, and the primary deliverable accepted — so a surface
   * that offers "completed" and the command that refuses it cannot disagree.
   *
   * @returns {{ok: boolean, reason: string | null, unmet: number}}
   */
  function completionFor(item, model) {
    const gate = completionGate(item)
    if (!gate.ok) {
      return { ok: false, reason: gate.reason ?? 'unverified_criteria', unmet: gate.unmet.length }
    }
    const primary = model.primaries.get(item.id) ?? null
    if (primary !== null && primary.reviewStatus !== 'accepted') {
      return { ok: false, reason: 'deliverable_not_accepted', unmet: 0 }
    }
    return { ok: true, reason: null, unmet: 0 }
  }

  function decorate(item, model = readModel([item])) {
    return {
      ...item,
      waiting: waitingFor(item, model),
      nextStep: nextStepFor(item, model),
      completion: completionFor(item, model),
    }
  }

  /**
   * Notifications are derived from live work, never a separate write path:
   * a WorkItem in a waiting status is the notification. A key carries the
   * revision, so reading it dismisses this occurrence, not the task.
   */
  /**
   * Severity is a claim about what happens if a person ignores the row, not a
   * colour. Critical means a gate closes on its own (an approval expires);
   * high means work is stopped; normal means work can still move.
   */
  const APPROVAL_CRITICAL_MS = 24 * 60 * 60 * 1000

  function severityOf(kind, entry, now) {
    if (kind === 'approval') {
      const expiresMs = entry.expiresAt === null ? NaN : Date.parse(entry.expiresAt)
      return Number.isFinite(expiresMs) && expiresMs - now <= APPROVAL_CRITICAL_MS
        ? 'critical'
        : 'high'
    }
    if (kind === 'decision' || kind === 'attention' || kind === 'system') return 'high'
    return 'normal'
  }

  /**
   * System notices are the feed's other source: a paused trigger or wakeup is
   * not a WorkItem, but it is exactly the kind of thing a person must see and
   * be able to resume. Each pause occurrence gets its own key so dismissing it
   * does not hide the next one.
   */
  function systemNoticeEntries() {
    const entries = []
    for (const trigger of repo.listTriggers()) {
      if (!trigger.pausedReason) continue
      entries.push({
        kind: 'system',
        key: `system:trigger:${trigger.id}:${trigger.pausedAt ?? 'paused'}`,
        title: trigger.name,
        status: 'paused',
        priority: 'high',
        projectId: null,
        updatedAt: trigger.pausedAt ?? trigger.updatedAt,
        waiting: null,
        subject: { type: 'trigger', id: trigger.id },
        summary: trigger.pausedReason,
      })
    }
    for (const state of repo.listWakeupStates()) {
      if (!state.pausedReason) continue
      const rule = WAKEUP_RULES.find((entry) => entry.id === state.ruleId)
      // A paused rule nobody can resume is not an occurrence: the engine-owned
      // rules cannot be paused, and whatever an older version stored about one
      // is state no sweep reads.
      if (rule?.pausable !== true) continue
      entries.push({
        kind: 'system',
        key: `system:wakeup:${state.ruleId}:${state.pausedAt ?? 'paused'}`,
        title: rule?.label ?? state.ruleId,
        status: 'paused',
        priority: 'high',
        projectId: null,
        updatedAt: state.pausedAt ?? nowIso(),
        waiting: null,
        subject: { type: 'wakeup_rule', id: state.ruleId },
        summary: state.pausedReason,
      })
    }
    return entries
  }

  /** The kind a waiting status is in the feed, and the key of this occurrence. */
  function waitingKind(status) {
    if (status === 'awaiting_input') return 'decision'
    if (status === 'awaiting_review') return 'review'
    if (status === 'blocked') return 'attention'
    return null
  }

  function notificationKey(kind, item) {
    return `${kind}:${item.id}:${item.revision}`
  }

  function notificationFeed() {
    const items = repo.listWorkItems({ limit: 500 })
    const read = repo.readNotificationKeys()
    const snoozes = repo.activeSnoozes()
    const now = Date.now()
    const entries = []
    const open = items.filter((item) => item.status !== 'archived' && item.status !== 'canceled')
    const model = readModel(open)
    // One read for every task's pending approvals, not one per task.
    const approvals = new Map(ro.listPendingApprovalsForItems(open.map((item) => item.id)))
    for (const item of open) {
      const base = {
        workItemId: item.id,
        title: item.title,
        status: item.status,
        priority: item.priority,
        projectId: item.projectId,
        updatedAt: item.updatedAt,
        // The feed is where a person decides what to look at first; each row
        // carries the same waiting model the room does, so it can say why.
        waiting: waitingFor(item, model),
      }
      const add = (kind, key, extra = {}) => entries.push({ ...base, kind, key, ...extra })
      const kind = waitingKind(item.status)
      if (kind !== null) add(kind, notificationKey(kind, item))
      for (const approval of approvals.get(item.id) ?? []) {
        add('approval', `approval:${approval.id}`, {
          approvalId: approval.id,
          summary: approval.summary,
          expiresAt: approval.expiresAt,
        })
      }
    }
    entries.push(...systemNoticeEntries())
    const order = { decision: 0, approval: 1, review: 2, attention: 3, system: 4 }
    const severityRank = { critical: 0, high: 1, normal: 2 }
    const live = entries
      .filter((entry) => !read.has(entry.key))
      .map((entry) => ({
        ...entry,
        severity: severityOf(entry.kind, entry, now),
        snoozedUntil: snoozes.get(entry.key) ?? null,
      }))
      .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9)
        || (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9)
        || String(a.updatedAt).localeCompare(String(b.updatedAt)))
    const visible = live.filter((entry) => entry.snoozedUntil === null
      || Date.parse(entry.snoozedUntil) <= now)
    const counts = { decision: 0, approval: 0, review: 0, attention: 0, system: 0 }
    const severities = { critical: 0, high: 0, normal: 0 }
    for (const entry of visible) {
      counts[entry.kind] += 1
      severities[entry.severity] += 1
    }
    return {
      entries: visible,
      snoozed: live.filter((entry) => !visible.includes(entry)),
      counts,
      severities,
      total: visible.length,
    }
  }

  // What the other modules and the composition root reach through `ctx`.
  ctx.waitingFor = waitingFor

  return {
    overview() {
      const feed = notificationFeed()
      const stats = repo.stats()
      const items = repo.listWorkItems({ limit: 500 })
      const attentionStatuses = ['awaiting_input', 'awaiting_review', 'blocked']
      const liveRuns = ro.listRunsByStatus('running', 50)
        .concat(ro.listRunsByStatus('waiting_approval', 50))
      // The visible sections are capped at 20 rows so the page stays short. The
      // stat cards must still count everything: a card that says 20 while the
      // queue holds 40 teaches the user to distrust every number on the page.
      // `items` is a page of 500 itself, so the attention total is counted from
      // the workspace histogram instead, and the approvals through the same
      // statement that lists them, with no limit of its own.
      const attention = items.filter((item) => attentionStatuses.includes(item.status))
      const active = items.filter((item) => item.status === 'in_progress' || item.status === 'queued')
      const projects = repo.listProjects()
      const shown = attention.slice(0, 20).concat(active.slice(0, 20))
      const model = readModel(shown)
      return {
        stats,
        counts: {
          needsAttention: attentionStatuses.reduce((total, status) => total + (stats.byStatus[status] ?? 0), 0),
          active: (stats.byStatus.in_progress ?? 0) + (stats.byStatus.queued ?? 0),
          pendingApprovals: ro.countApprovals('pending'),
          projects: projects.filter((project) => project.status !== 'archived').length,
          completed: stats.byStatus.completed ?? 0,
        },
        outbox: repo.outboxCounts(),
        notifications: { counts: feed.counts, total: feed.total },
        // The Inbox acts on the same occurrences the feed does (snooze, undo),
        // so each row carries the key the feed gave it instead of the client
        // rebuilding the key format for itself.
        pendingApprovals: ro.listApprovals('pending', 20)
          .map((approval) => ({ ...approval, notificationKey: `approval:${approval.id}` })),
        liveRuns,
        needsAttention: attention.slice(0, 20).map((item) => ({
          ...decorate(item, model),
          notificationKey: waitingKind(item.status) === null
            ? null
            : notificationKey(waitingKind(item.status), item),
        })),
        active: active.slice(0, 20).map((item) => decorate(item, model)),
        recentEvents: repo.listRecentEvents(25),
        projects,
      }
    },

    listProjects() {
      // Counts belong to the project they are shown next to. Reusing the
      // workspace-wide status histogram made every project report the same
      // numbers, including work it does not own.
      return repo.listProjects().map((project) => {
        const items = repo.listWorkItems({ projectId: project.id, limit: 1000 })
        const counts = {}
        let openWorkItemCount = 0
        for (const item of items) {
          counts[item.status] = (counts[item.status] ?? 0) + 1
          if (item.status !== 'archived' && item.status !== 'canceled') openWorkItemCount += 1
        }
        return {
          ...project,
          isDefault: project.id === repo.defaultIds().projectId,
          workItemCount: items.length,
          openWorkItemCount,
          counts,
        }
      })
    },

    listWorkItems(filter = {}) {
      const status = filter.status !== undefined && filter.status !== 'all' ? filter.status : undefined
      if (status !== undefined && !isStatus(status)) validation(`unknown status: ${status}`)
      const limit = bounded(filter.limit, { fallback: 200, max: 500, cap: true })
      const q = typeof filter.q === 'string' ? filter.q.trim().toLowerCase() : ''
      const rows = repo.listWorkItems({
        status,
        projectId: filter.projectId,
        // A copy search must be able to see the whole workspace, not just the
        // newest page the unfiltered list happened to hold.
        limit: q === '' ? limit : 500,
      })
      const model = readModel(rows)
      const decorated = rows.map((item) => decorate(item, model))
      if (q === '') return decorated
      const matches = decorated.filter((row) => [
        row.title,
        row.id,
        row.objective,
        ...(row.acceptanceCriteria ?? []).map((entry) => entry?.description),
        ...(row.scope ?? []),
        ...(row.exclusions ?? []),
      ].some((value) => String(value ?? '').toLowerCase().includes(q)))
      return matches.slice(0, limit)
    },

    /**
     * Plan Map reads nodes and edges in one query. Archived and canceled items
     * are excluded, and an edge is dropped when either endpoint is: a link to a
     * node the map cannot draw would render as a dangling line into nothing.
     */
    dependencyGraph() {
      const items = repo.listWorkItems({ limit: 500 })
        .filter((item) => item.status !== 'archived' && item.status !== 'canceled')
        .map((item) => ({
          id: item.id,
          title: item.title,
          status: item.status,
          priority: item.priority,
          projectId: item.projectId,
          revision: item.revision,
        }))
      const visible = new Set(items.map((item) => item.id))
      const edges = repo.listAllDependencies()
        .filter((edge) => visible.has(edge.work_item_id) && visible.has(edge.depends_on_id))
        .map((edge) => ({
          workItemId: edge.work_item_id,
          dependsOnId: edge.depends_on_id,
          type: edge.type,
          gate: edge.gate ?? 'completed',
          inputs: edge.inputs ?? [],
          createdAt: edge.created_at,
        }))
      return { items, edges }
    },

    getWorkItem(id) {
      id = requireId(id)
      const item = load(id)
      const runsForItem = ro.listRunsForItem(id, 10)
      const activeRun = runsForItem.find((run) => run.status === 'running'
        || run.status === 'waiting_approval' || run.status === 'paused') ?? null
      const activeDefinition = activeRun === null ? null
        : definitions.find((entry) => entry.manifest.id === activeRun.definitionId) ?? null
      // The run the task is showing: the live one, else the most recent. Its
      // workspace and isolation are what the room needs to explain "where did
      // this work happen, and could it write at all?".
      const shownRun = activeRun ?? runsForItem[0] ?? null
      const model = readModel([item])
      // Who decided the type: the drafting agent, the rules, or a person (or
      // an agent) who changed it afterwards. Null is a task that was created
      // with its type and never had it inferred.
      const typeEvent = repo.latestTypeEventFor(id)
      const inferred = typeEvent?.type === 'work_item.type_inferred'
      return {
        workItem: item,
        typeSource: typeEvent === null ? null : (inferred ? typeEvent.payload?.source ?? null : typeEvent.payload?.source ?? 'human'),
        typeReason: inferred ? typeEvent.payload?.reason ?? null : null,
        nextStatuses: nextStatuses(item.status),
        runWorkspace: shownRun === null ? null : ro.getRunWorkspace(shownRun.id),
        isolation: shownRun?.isolation ?? { kind: 'none' },
        // One read model for "why is this stopped?" — shared by the room
        // header, Focus and every other surface that shows the task.
        waiting: waitingFor(item, model),
        nextStep: nextStepFor(item, model),
        completion: completionFor(item, model),
        dependencies: repo.listDependencies(id).map((row) => ({
          id: row.depends_on_id,
          title: row.title,
          status: row.status,
          type: row.type,
          gate: row.gate ?? 'completed',
          inputs: row.inputs ?? [],
          met: dependencySatisfied(row),
        })),
        dependents: repo.listDependents(id).map((row) => ({
          id: row.work_item_id,
          title: row.title,
          status: row.status,
          type: row.type,
          gate: row.gate ?? 'completed',
          inputs: row.inputs ?? [],
        })),
        project: item.projectId === null ? null : repo.getProject(item.projectId),
        events: repo.listEventsFor(id, 100),
        commands: ro.listCommandsForItem(id, 50),
        runs: runsForItem,
        activeRun,
        // The stages of the run the user is looking at, so the room can name
        // the current phase and the next milestone without a second query.
        workflow: activeDefinition === null ? null : {
          id: activeDefinition.manifest.id,
          title: activeDefinition.manifest.title,
          stages: activeDefinition.manifest.stages.map((stage) => ({
            id: stage.id,
            title: stage.title,
            agentProfile: stage.agentProfile,
            objective: stage.objective,
            playbook: stage.playbook ?? null,
            principles: stage.principles ?? [],
            fanout: stage.fanout ?? null,
          })),
        },
        stageRuns: activeRun === null ? [] : ro.listStageRuns(activeRun.id),
        assignments: ro.listAssignmentsForItem(id, 20),
        grants: ro.listGrantsForItem(id, 10),
        approvals: ro.listApprovalsForItem(id, 10),
        verifications: ro.listVerificationsFor(id, 30),
        artifacts: ro.listArtifactsForItem(id, 50),
        attachments: ctx.listAttachments(id),
        sources: ro.listTaskSources(id),
        planRevisions: repo.listPlanRevisions(id, 20),
        // Every review decision this task has had, oldest first.
        reviewRounds: ro.listReviewRounds(id),
      }
    },

    getProjectDetail(id) {
      const project = repo.getProject(requireId(id))
      if (project === null) notFound('project', id)
      const workItems = repo.listWorkItems({ projectId: id, limit: 500 })
      const counts = {}
      for (const item of workItems) counts[item.status] = (counts[item.status] ?? 0) + 1
      const knowledge = repo.listKnowledge(id, 100)
      const decisions = repo.listDecisions(id, 50)
      const recentCompleted = workItems
        .filter((item) => item.status === 'completed')
        .slice(0, 10)
      const artifacts = []
      for (const item of workItems.slice(0, 50)) {
        for (const artifact of ro.listArtifactsForItem(item.id, 10)) {
          if (artifact.reviewStatus === 'accepted' || knowledge.some((entry) => entry.uri === `workbench://artifact/${artifact.id}`)) {
            artifacts.push({ ...artifact, workItemTitle: item.title })
          }
        }
      }
      return {
        project,
        workItems,
        counts,
        knowledge,
        decisions,
        recentCompleted,
        deliverables: artifacts.slice(0, 50),
      }
    },

    listEvents(id, limit = 100) {
      return repo.listEventsFor(requireId(id), bounded(limit, { fallback: 100, max: 500, cap: true }))
    },

    /**
     * The pack's principles are a shipped document, not a database row. Reading
     * it from disk keeps one source of truth; the response says whether the
     * file was actually there so the surface can be honest about absence.
     */
    principles() {
      const path = fileURLToPath(new URL('../../packs/core/PRINCIPLES.md', import.meta.url))
      try {
        const bytes = readFileSync(path)
        const limit = 64 * 1024
        return {
          available: true,
          path: 'packs/core/PRINCIPLES.md',
          content: bytes.subarray(0, limit).toString('utf8'),
          bytes: bytes.length,
          truncated: bytes.length > limit,
        }
      } catch (error) {
        return {
          available: false,
          path: 'packs/core/PRINCIPLES.md',
          content: '',
          bytes: 0,
          truncated: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },

    getRun(id) {
      return ctx.runs.getRunDetail(requireId(id))
    },

    listRunsForItem(id) {
      return ctx.runs.listRunsForItem(requireId(id))
    },

    listWorkflows() {
      return ctx.runs.definitions()
    },

    /**
     * The method library: every playbook file in the pack, in pipeline order,
     * with the stages that name it. Which stages reference a playbook is read
     * from the loaded workflow definitions, so there is no second index to
     * keep in step with the pack. A file that declares no phase is still
     * listed (`phase: null`) rather than dropped.
     */
    listPlaybooks() {
      const dir = join(workflowsDir, '..', 'playbooks')
      let names
      try {
        names = readdirSync(dir)
      } catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
      const referencedBy = new Map()
      for (const definition of definitions) {
        for (const stage of definition.manifest.stages) {
          if (stage.playbook === undefined) continue
          const labels = referencedBy.get(stage.playbook) ?? []
          labels.push(`${definition.manifest.id}/${stage.id}`)
          referencedBy.set(stage.playbook, labels)
        }
      }
      const catalogue = []
      for (const name of names.filter((entry) => entry.endsWith('.md')).sort()) {
        const id = name.slice(0, -3)
        const content = readFileSync(join(dir, name), 'utf8')
        const front = /^---\n([\s\S]*?)\n---\n/.exec(content)
        const fields = {}
        if (front !== null) {
          for (const line of front[1].split('\n')) {
            const entry = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line)
            if (entry !== null) fields[entry[1]] = entry[2].trim()
          }
        }
        const body = front === null ? content : content.slice(front[0].length)
        const heading = /^# (.+)$/m.exec(body)
        const phase = PLAYBOOK_PHASES.includes(fields.phase) ? fields.phase : null
        if (phase === null) warn(`playbook ${id} declares no known phase; listed without one`)
        catalogue.push({
          id,
          title: fields.title || heading?.[1]?.trim() || id,
          phase,
          summary: fields.summary ?? '',
          referencedBy: referencedBy.get(id) ?? [],
          content,
        })
      }
      const rank = (entry) => {
        const index = PLAYBOOK_PHASES.indexOf(entry.phase)
        return index === -1 ? PLAYBOOK_PHASES.length : index
      }
      return catalogue.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
    },

    // Team is a roster of professional roles, not virtual employees: roles come
    // from workflow stage profiles, activity from real assignments. Nothing here
    // is a global "online agents" number.
    teamRoster() {
      const counts = new Map()
      for (const row of ro.assignmentCounts()) {
        const entry = counts.get(row.profile) ?? { total: 0, active: 0, completed: 0, failed: 0 }
        entry.total += row.count
        if (row.status === 'starting' || row.status === 'running') entry.active += row.count
        if (row.status === 'completed') entry.completed += row.count
        if (row.status === 'failed') entry.failed += row.count
        counts.set(row.profile, entry)
      }
      // Presence and workload describe now; the counts above describe the
      // role's history. Mixing the two would make an idle role look busy.
      const now = Date.now()
      const current = new Map()
      for (const assignment of ro.currentAssignments()) current.set(assignment.profile, assignment)
      const activityWindowMs = 7 * 24 * 60 * 60 * 1000
      const windowIso = new Date(now - activityWindowMs).toISOString()
      const activity = new Map()
      for (const row of ro.activityCounts(windowIso)) {
        const entry = activity.get(row.profile) ?? {
          windowDays: 7, completed: 0, failed: 0, lastActiveAt: null,
        }
        if (row.status === 'completed') entry.completed += row.count
        if (row.status === 'failed') entry.failed += row.count
        if (entry.lastActiveAt === null || String(row.lastAt) > String(entry.lastActiveAt)) {
          entry.lastActiveAt = row.lastAt
        }
        activity.set(row.profile, entry)
      }
      // How long a role's finished attempts took in the same window. The
      // store records when an attempt started and ended, so this is measured,
      // not estimated; a role with no finished attempt has no average.
      const duration = new Map()
      for (const row of ro.analyticsInputs(windowIso).assignments) {
        const startedMs = Date.parse(row.startedAt ?? row.createdAt)
        const endedMs = Date.parse(row.endedAt ?? row.createdAt)
        if (!Number.isFinite(startedMs) || !Number.isFinite(endedMs) || endedMs < startedMs) continue
        const entry = duration.get(row.profile) ?? { totalMs: 0, count: 0 }
        entry.totalMs += endedMs - startedMs
        entry.count += 1
        duration.set(row.profile, entry)
      }
      // What each role runs on: a route set in the workbench wins over the
      // bundle's, and either wins over the host's own selection. The roster
      // says which of the three applies; it never guesses a model.
      const policyModels = repo.workspaceInfo()?.policy?.models ?? {}
      const bundleModels = ctx.stageModels ?? {}
      const roles = new Map()
      for (const definition of ctx.runs.definitions()) {
        for (const stage of definition.stages) {
          const entry = roles.get(stage.agentProfile) ?? {
            profile: stage.agentProfile, capabilities: [], stages: [], playbooks: [], workflows: [],
          }
          for (const capability of stage.capabilities) {
            if (!entry.capabilities.includes(capability)) entry.capabilities.push(capability)
          }
          if (!entry.stages.includes(stage.title)) entry.stages.push(stage.title)
          if (!entry.workflows.includes(definition.title)) entry.workflows.push(definition.title)
          // `playbooks` is the method files this role actually executes, not
          // the workflow names it appears in. The two were conflated before,
          // so the roster claimed six "playbooks" while none was readable.
          if (stage.playbook && !entry.playbooks.includes(stage.playbook)) {
            entry.playbooks.push(stage.playbook)
          }
          roles.set(stage.agentProfile, entry)
        }
      }
      return [...roles.values()].map((role) => {
        const live = current.get(role.profile) ?? null
        const stats = activity.get(role.profile) ?? {
          windowDays: 7, completed: 0, failed: 0, lastActiveAt: null,
        }
        const verdicts = stats.completed + stats.failed
        const lastActiveMs = stats.lastActiveAt === null ? NaN : Date.parse(stats.lastActiveAt)
        const recentAssignments = ro.recentAssignmentsForProfile(role.profile, 3)
        const storedRef = typeof policyModels[role.profile] === 'string' ? policyModels[role.profile] : null
        const stored = storedRef === null ? null : parseModelRef(storedRef)
        const configured = bundleModels[role.profile] ?? null
        const route = stored ?? configured
        const timings = duration.get(role.profile) ?? { totalMs: 0, count: 0 }
        // The model the host actually ran, from the latest attempt that
        // reported one — a fact about the past, not a claim about the next.
        const used = recentAssignments
          .map((assignment) => ({
            model: modelLabel(assignment.report?.model),
            at: assignment.updatedAt ?? assignment.createdAt ?? null,
          }))
          .find((entry) => entry.model !== null) ?? null
        return {
          ...role,
          counts: counts.get(role.profile) ?? { total: 0, active: 0, completed: 0, failed: 0 },
          presence: live !== null ? 'busy' : (Number.isFinite(lastActiveMs) && now - lastActiveMs < 24 * 60 * 60 * 1000 ? 'idle' : 'offline'),
          activity: {
            ...stats,
            successRate: verdicts === 0 ? null : Math.round((stats.completed / verdicts) * 100) / 100,
          },
          model: {
            route: route === null ? null : {
              provider: route.provider ?? null,
              model: route.model,
              reasoningEffort: route.reasoningEffort ?? null,
            },
            source: stored !== null ? 'workspace' : (configured === null ? 'default' : 'config'),
            lastUsed: used,
          },
          latency: {
            windowDays: 7,
            count: timings.count,
            avgMinutes: timings.count === 0
              ? null
              : Math.round((timings.totalMs / timings.count / 60000) * 10) / 10,
          },
          current: live === null ? null : {
            assignmentId: live.assignmentId,
            workItemId: live.workItemId,
            itemTitle: live.itemTitle,
            stageId: live.stageId,
            startedAt: live.startedAt,
          },
          recent: recentAssignments.map((assignment) => ({
            id: assignment.id,
            workItemId: assignment.workItemId,
            itemTitle: assignment.itemTitle,
            // The row names the task, so it shows the task's status: an
            // assignment that finished still belongs to work awaiting review.
            status: assignment.itemStatus ?? assignment.status,
            attempt: assignment.attempt,
            updatedAt: assignment.updatedAt ?? assignment.createdAt,
          })),
        }
      })
    },

    routeWorkItem(id) {
      return ctx.runs.route(requireId(id))
    },

    listApprovals(status = 'pending', limit = 50) {
      const pageSize = bounded(limit, { fallback: 50, max: 200, cap: true })
      if (status === 'all' || status === 'history') return ro.listApprovalsHistory(pageSize)
      return ro.listApprovals(status, pageSize)
    },

    listVerifications(id, limit = 50) {
      return ro.listVerificationsFor(requireId(id), bounded(limit, { fallback: 50, max: 200, cap: true }))
    },

    listPlanRevisions(id, limit = 20) {
      const resolved = requireId(id)
      load(resolved)
      return repo.listPlanRevisions(resolved, bounded(limit, { fallback: 20, max: 100, cap: true }))
    },

    /**
     * Notifications are derived from live work, never a separate write path:
     * a WorkItem in a waiting status is the notification. A key carries the
     * revision, so reading it dismisses this occurrence, not the task.
     */
    notifications() {
      return notificationFeed()
    },

    /**
     * One page of a run's activity stream, after a cursor. The client polls
     * this while a run is live; `cursor` is what to send as `after` next time.
     * An unknown run is a 404 rather than an empty page, so a typo is visible.
     */
    listActivity({ runId, after = 0, limit } = {}) {
      const id = requireId(runId, 'runId')
      if (ro.getRun(id) === null) notFound('run', id)
      const cursor = bounded(after, { field: 'after', fallback: 0, min: 0 })
      return listActivity(db, { runId: id, after: cursor, limit: bounded(limit, { max: 500, cap: true }) })
    },

    /** The store-wide activity timeline, filtered; the Activity Explorer reads this. */
    listGlobalActivity({ runId, workItemId, kind, q, after = 0, limit } = {}) {
      const cursor = bounded(after, { field: 'after', fallback: 0, min: 0 })
      const filterKind = typeof kind === 'string' && kind !== '' ? kind : null
      if (filterKind !== null && !ACTIVITY_KINDS.includes(filterKind)) {
        validation(`kind must be one of: ${ACTIVITY_KINDS.join(', ')}`, { field: 'kind' })
      }
      const filterRun = typeof runId === 'string' && runId !== '' ? runId : null
      if (filterRun !== null && ro.getRun(filterRun) === null) notFound('run', filterRun)
      return listGlobalActivity(db, {
        runId: filterRun,
        workItemId: typeof workItemId === 'string' && workItemId !== '' ? workItemId : null,
        kind: filterKind,
        q: typeof q === 'string' ? q : null,
        after: cursor,
        limit: bounded(limit, { max: 200, cap: true }),
      })
    },

    /**
     * Older and newer artifacts with the same file name on the same task.
     * `version` is per URI, so a re-run writes a fresh v1 under a new run
     * path; grouping by file name is what lets a reviewer compare a report
     * with the one the previous run produced.
     */
    getArtifactVersions({ id } = {}) {
      const artifactId = requireId(id, 'id')
      const artifact = ro.getArtifact(artifactId)
      if (artifact === null) notFound('artifact', artifactId)
      const fileName = artifact.uri.split('/').pop()
      if (artifact.workItemId === null) {
        return {
          artifactId: artifact.id,
          workItemId: null,
          fileName,
          versions: [{ ...artifact, sequence: 1, current: true }],
        }
      }
      const siblings = ro.listArtifactsForItem(artifact.workItemId, 500)
        .filter((entry) => entry.role !== 'input' && entry.uri.split('/').pop() === fileName)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)
          || (a.version ?? 0) - (b.version ?? 0)
          || a.id.localeCompare(b.id))
      return {
        artifactId: artifact.id,
        workItemId: artifact.workItemId,
        fileName,
        versions: siblings.map((entry, index) => ({
          ...entry,
          sequence: index + 1,
          current: entry.id === artifact.id,
        })),
      }
    },

    /**
     * Daily trends for the basic Analytics view: task creation and completion,
     * run outcomes, and assignment outcomes by role, all bucketed by UTC day.
     * The window is either the last N days (default 14, 7..90) or two UTC days
     * the caller names (`from` and `to`, at most 366 days apart; `to` defaults
     * to today and `from` to 13 days before `to`). Open tasks are a now-number
     * and do not change with the window. Every number is derived from rows the
     * store already keeps; nothing is sampled.
     */
    analytics({ days, from, to } = {}) {
      const now = new Date()
      const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
      let start
      let end
      if (from === undefined && to === undefined) {
        const preset = bounded(days, { field: 'days', fallback: 14, min: 7, max: 90 })
        end = today
        start = shiftUtcDay(today, -(preset - 1))
      } else {
        end = to === undefined ? today : utcDay(to, 'to')
        start = from === undefined ? shiftUtcDay(end, -13) : utcDay(from, 'from')
        if (start.getTime() > end.getTime()) validation('from must not be after to', { field: 'from' })
        if (utcDayNumber(end) - utcDayNumber(start) > 365) {
          validation('the range must be at most 366 days', { field: 'from' })
        }
      }
      const span = utcDayNumber(end) - utcDayNumber(start) + 1
      const dates = []
      const buckets = new Map()
      for (let offset = 0; offset < span; offset += 1) {
        const key = shiftUtcDay(start, offset).toISOString().slice(0, 10)
        dates.push(key)
        buckets.set(key, {
          date: key,
          tasksCreated: 0,
          tasksCompleted: 0,
          runsCompleted: 0,
          runsFailed: 0,
          assignmentsCompleted: 0,
          assignmentsFailed: 0,
        })
      }
      // Half-open: the whole last day belongs to the window, and nothing after
      // it is counted in a summary whose chart does not show it.
      const sinceIso = start.toISOString()
      const untilIso = shiftUtcDay(end, 1).toISOString()
      const inputs = ro.analyticsInputs(sinceIso)
      const bucketOf = (timestamp) => {
        if (typeof timestamp !== 'string') return null
        const key = timestamp.slice(0, 10)
        return buckets.get(key) ?? null
      }
      let openTasks = 0
      let createdTasks = 0
      let completedTasks = 0
      let cycleMs = 0
      let cycleCount = 0
      for (const row of inputs.tasks) {
        if (!['completed', 'archived', 'canceled'].includes(row.status)) openTasks += 1
        if (typeof row.createdAt === 'string' && row.createdAt >= sinceIso && row.createdAt < untilIso) {
          createdTasks += 1
          const bucket = bucketOf(row.createdAt)
          if (bucket !== null) bucket.tasksCreated += 1
        }
        if (typeof row.completedAt === 'string' && row.completedAt >= sinceIso && row.completedAt < untilIso) {
          completedTasks += 1
          const bucket = bucketOf(row.completedAt)
          if (bucket !== null) bucket.tasksCompleted += 1
          const startedMs = Date.parse(row.createdAt)
          const endedMs = Date.parse(row.completedAt)
          if (Number.isFinite(startedMs) && Number.isFinite(endedMs) && endedMs >= startedMs) {
            cycleMs += endedMs - startedMs
            cycleCount += 1
          }
        }
      }
      let runsCompleted = 0
      let runsFailed = 0
      for (const row of inputs.runs) {
        if (row.status !== 'completed' && row.status !== 'failed') continue
        if (typeof row.updatedAt !== 'string' || row.updatedAt < sinceIso || row.updatedAt >= untilIso) continue
        if (row.status === 'completed') runsCompleted += 1
        else runsFailed += 1
        const bucket = bucketOf(row.updatedAt)
        if (bucket !== null) {
          if (row.status === 'completed') bucket.runsCompleted += 1
          else bucket.runsFailed += 1
        }
      }
      let assignmentsCompleted = 0
      let assignmentsFailed = 0
      let assignmentMs = 0
      let assignmentCount = 0
      const roleMap = new Map()
      for (const row of inputs.assignments) {
        const endedAt = row.endedAt ?? row.createdAt
        if (typeof endedAt !== 'string' || endedAt < sinceIso || endedAt >= untilIso) continue
        const role = roleMap.get(row.profile) ?? {
          profile: row.profile, completed: 0, failed: 0, durationMs: 0, durationCount: 0,
        }
        if (row.status === 'completed') {
          assignmentsCompleted += 1
          role.completed += 1
        } else {
          assignmentsFailed += 1
          role.failed += 1
        }
        const bucket = bucketOf(endedAt)
        if (bucket !== null) {
          if (row.status === 'completed') bucket.assignmentsCompleted += 1
          else bucket.assignmentsFailed += 1
        }
        const startedMs = Date.parse(row.startedAt ?? row.createdAt)
        const endedMs = Date.parse(endedAt)
        if (Number.isFinite(startedMs) && Number.isFinite(endedMs) && endedMs >= startedMs) {
          const duration = endedMs - startedMs
          role.durationMs += duration
          role.durationCount += 1
          assignmentMs += duration
          assignmentCount += 1
        }
        roleMap.set(row.profile, role)
      }
      const rate = (good, bad) => (good + bad === 0 ? null : Math.round((good / (good + bad)) * 100) / 100)
      const roles = [...roleMap.values()].map((role) => ({
        profile: role.profile,
        completed: role.completed,
        failed: role.failed,
        successRate: rate(role.completed, role.failed),
        avgMinutes: role.durationCount === 0
          ? null
          : Math.round((role.durationMs / role.durationCount / 60000) * 10) / 10,
      })).sort((a, b) => (b.completed + b.failed) - (a.completed + a.failed) || a.profile.localeCompare(b.profile))
      return {
        range: { days: span, from: sinceIso, to: untilIso, dates },
        summary: {
          openTasks,
          createdTasks,
          completedTasks,
          avgCycleHours: cycleCount === 0 ? null : Math.round((cycleMs / cycleCount / 3600000) * 10) / 10,
          runsCompleted,
          runsFailed,
          runSuccessRate: rate(runsCompleted, runsFailed),
          assignmentsCompleted,
          assignmentsFailed,
          assignmentSuccessRate: rate(assignmentsCompleted, assignmentsFailed),
          avgAssignmentMinutes: assignmentCount === 0
            ? null
            : Math.round((assignmentMs / assignmentCount / 60000) * 10) / 10,
        },
        series: dates.map((key) => buckets.get(key)),
        roles,
      }
    },

    listCommands({ workItemId } = {}) {
      const id = requireId(workItemId, 'workItemId')
      return ro.listCommandsForItem(id, 50)
    },

    savedViews() {
      return repo.listSavedViews()
    },

    /**
     * What a person decided about each skill they changed, by name. A skill
     * that is absent is at the defaults, which the provider and the Library
     * both supply — this query never repeats them as rows.
     */
    skillSettings() {
      return repo.skillSettings()
    },
  }
}
