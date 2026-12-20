/**
 * The parts that move without a person asking: wake-up rules, saved views and
 * triggers.
 *
 * A trigger turns an outside event into a task; a wake-up rule reminds a
 * person about work that is waiting. Both write through the same commands a
 * person would use, so nothing here has a private path into the store.
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { transaction } from '../../persistence/db.js'
import { nowIso } from '../../domain/ids.js'
import { conflict, notFound, validation } from '../../domain/errors.js'
import {
  AUTONOMY,
  PRIORITIES,
  TYPES,
  bounded,
  hashTriggerSecret,
  oneOf,
  requireId,
  requireString,
  stringList,
} from '../validators.js'
import { deleteActivityForClosedItems } from '../activity.js'
import { REVIEW_OVERDUE_MS, WAKEUP_RULES, alreadyWarned } from '../wakeups.js'
import { createCommand } from '../command.js'

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createAutomationCommands(ctx) {
  const { db, warn, repo, actorOf, readModel, assertWritable } = ctx
  const command = createCommand(ctx)

  const TRIGGER_KINDS = ['manual', 'webhook', 'interval']

  const NOTIFICATION_KEY_MAX = 200
  const NOTIFICATION_SELECTION_MAX = 200

  /**
   * A selection of notification keys, as the Inbox sends it: non-empty,
   * de-duplicated, every entry short enough to be a key. The keys are opaque
   * here — whether one still names a live occurrence is the feed's answer.
   */
  function requireKeys(value) {
    const keys = [...new Set(stringList(value, 'keys'))]
    if (keys.length === 0) validation('keys must name at least one notification', { field: 'keys' })
    if (keys.length > NOTIFICATION_SELECTION_MAX) {
      validation(`keys must name at most ${NOTIFICATION_SELECTION_MAX} notifications`, { field: 'keys' })
    }
    for (const key of keys) {
      if (key.length > NOTIFICATION_KEY_MAX) {
        validation(`a notification key is too long (max ${NOTIFICATION_KEY_MAX})`, { field: 'keys' })
      }
    }
    return keys
  }

  /** One `until` for the whole selection, so a batch comes back together. */
  function snooze(keys, minutes) {
    const amount = bounded(minutes, { field: 'minutes', min: 1, max: 7 * 24 * 60, integer: false, required: true })
    const until = new Date(Date.now() + amount * 60_000).toISOString()
    for (const key of keys) repo.snoozeNotification(key, until)
    return { keys, until }
  }

  /** Undo for read and snooze: the keys return to the feed on the next read. */
  function restore(keys) {
    for (const key of keys) repo.restoreNotification(key)
    return { keys, restored: true }
  }

  /**
   * Time-based wakeups. The 48-hour review mark is already visible in the
   * waiting model; this writes one event per revision so the fact survives a
   * reload and can drive a notification or an automation later.
   */
  const WAKEUP_RULE_MAX_FIRES = 200

  const WAKEUP_SWEEP_BURST = 20

  function sweepWakes() {
    const state = repo.getWakeupState('review-overdue') ?? {
      ruleId: 'review-overdue',
      fireCount: 0,
      lastFiredAt: null,
      pausedReason: null,
      pausedAt: null,
      maxFires: WAKEUP_RULE_MAX_FIRES,
      expiresAt: null,
    }
    if (state.pausedReason) return { fired: [], paused: true, reason: state.pausedReason }
    if (state.expiresAt !== null && Date.parse(state.expiresAt) <= Date.now()) {
      return { fired: [], paused: true, reason: 'wakeup.expired' }
    }
    const due = []
    const reviewing = repo.listWorkItems({ limit: 500 })
      .filter((item) => item.status === 'awaiting_review')
    const model = readModel(reviewing)
    for (const item of reviewing) {
      const waiting = ctx.waitingFor(item, model)
      if (waiting.overdue !== true) continue
      if (alreadyWarned(repo.listEventsFor(item.id, 100), item.revision)) continue
      due.push({ item, waiting })
    }
    // Safety valves: a rule may fire only so many times in total and only so
    // many times per sweep. The rest wait for the next tick instead of the
    // system writing hundreds of events in one pass.
    const maxFires = state.maxFires ?? WAKEUP_RULE_MAX_FIRES
    const remaining = Math.max(0, maxFires - state.fireCount)
    const selected = due.slice(0, Math.min(remaining, WAKEUP_SWEEP_BURST))
    const fired = []
    for (const { item, waiting } of selected) {
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: item.id,
        type: 'work_item.review_overdue',
        payload: {
          rule: 'review-overdue',
          revision: item.revision,
          since: waiting.since,
          ageMs: waiting.ageMs,
          thresholdMs: REVIEW_OVERDUE_MS,
        },
        actor: 'system:wakeup',
      })
      fired.push({ workItemId: item.id, revision: item.revision })
    }
    let next = {
      ...state,
      fireCount: state.fireCount + fired.length,
      lastFiredAt: fired.length > 0 ? nowIso() : state.lastFiredAt,
      maxFires,
    }
    if (remaining <= selected.length && due.length > selected.length) {
      next = {
        ...next,
        pausedReason: 'wakeup.max_fires_reached',
        pausedAt: nowIso(),
      }
      repo.appendEvent({
        aggregateType: 'wakeup_rule',
        aggregateId: 'review-overdue',
        type: 'wakeup.rule_paused',
        payload: {
          rule: 'review-overdue',
          reason: 'wakeup.max_fires_reached',
          fireCount: next.fireCount,
          maxFires,
        },
        actor: 'system:wakeup',
      })
    }
    if (fired.length > 0 || next.pausedReason !== state.pausedReason) {
      repo.saveWakeupState(next)
    }
    return { fired, paused: next.pausedReason !== null, reason: next.pausedReason }
  }

  /**
   * The rule a pause or a resume names. Only a rule with state of its own can
   * be paused: the others are transitions the run engine makes on its own, so
   * a pause would store state that no sweep ever reads.
   */
  function requirePausableRule(ruleId) {
    const resolved = requireId(ruleId, 'ruleId')
    const rule = WAKEUP_RULES.find((entry) => entry.id === resolved)
    if (rule === undefined) notFound('wakeup rule', resolved)
    if (rule.pausable !== true) {
      conflict(`wakeup rule ${resolved} cannot be paused: the run engine owns it`, {
        reason: 'rule_not_pausable', ruleId: resolved,
      })
    }
    return resolved
  }

  function requireInterval(value) {
    return bounded(value, { field: 'intervalMinutes', min: 1, max: 7 * 24 * 60, required: true })
  }

  /** A trigger template is a WorkItem brief; only known fields are kept. */
  function normalizeTriggerTemplate(input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      validation('template is required', { field: 'template' })
    }
    const out = {
      title: requireString(input.title, 'template.title', { max: 300 }),
      objective: requireString(input.objective, 'template.objective', { max: 8000 }),
      status: oneOf(input.status, ['draft', 'ready'], 'template.status', 'ready'),
    }
    if (input.type !== undefined) out.type = oneOf(input.type, TYPES, 'template.type', 'automation')
    if (input.priority !== undefined) out.priority = oneOf(input.priority, PRIORITIES, 'template.priority', 'normal')
    if (input.autonomy !== undefined) out.autonomy = oneOf(input.autonomy, AUTONOMY, 'template.autonomy', 'assisted')
    if (typeof input.projectId === 'string' && input.projectId !== '') out.projectId = input.projectId
    if (typeof input.context === 'string') out.context = input.context.slice(0, 8000)
    if (typeof input.dueAt === 'string') out.dueAt = input.dueAt
    if (Array.isArray(input.scope)) {
      out.scope = input.scope.filter((entry) => typeof entry === 'string').slice(0, 20)
    }
    if (Array.isArray(input.exclusions)) {
      out.exclusions = input.exclusions.filter((entry) => typeof entry === 'string').slice(0, 20)
    }
    if (Array.isArray(input.acceptanceCriteria)) {
      out.acceptanceCriteria = input.acceptanceCriteria.slice(0, 12)
    }
    return out
  }

  /**
   * Create a task from a trigger template. There is no separate "automation
   * work item": the trigger only decides *when* and *from what*, and the task
   * then follows the ordinary lifecycle, including review.
   */
  const TRIGGER_FAILURE_PAUSE = 3

  /** A stable code an operator can filter on, not a stack trace. */
  function triggerFailureCode(error) {
    const code = typeof error?.code === 'string' ? error.code.toLowerCase() : 'unknown'
    return `trigger.fire_failed:${code}`
  }

  function fireTriggerNow(trigger, { dedupeKey = null, source = 'manual' } = {}) {
    return transaction(db, () => {
      if (trigger.pausedReason) {
        conflict('trigger is paused', { triggerId: trigger.id, reason: trigger.pausedReason })
      }
      if (!trigger.enabled) conflict('trigger is disabled', { triggerId: trigger.id })
      if (typeof dedupeKey === 'string' && dedupeKey !== '' && dedupeKey === trigger.lastDedupeKey) {
        repo.recordTriggerRun({
          triggerId: trigger.id,
          status: 'deduped',
          reasonCode: 'trigger.duplicate_event',
          dedupeKey,
          summary: trigger.template?.title ?? null,
        })
        return { deduped: true, trigger, source }
      }
      const template = trigger.template ?? {}
      try {
        // A savepoint around the whole attempt: a task half created when
        // something fails must not be committed next to the record of the
        // failure. What is left in the failure path is that record alone.
        const { item, fired } = transaction(db, () => {
          const created = ctx.createWorkItemNow(template, 'system:trigger')
          repo.recordTriggerRun({
            triggerId: trigger.id,
            workItemId: created.id,
            status: 'fired',
            reasonCode: 'trigger.fired',
            dedupeKey,
            summary: template.title ?? null,
          })
          repo.appendEvent({
            aggregateType: 'automation_trigger',
            aggregateId: trigger.id,
            type: 'trigger.fired',
            payload: {
              kind: trigger.kind,
              workItemId: created.id,
              dedupeKey,
              templateTitle: template.title ?? null,
              source,
            },
            actor: 'system:trigger',
          })
          return { item: created, fired: repo.markTriggerFired(trigger.id, dedupeKey) }
        })
        return { deduped: false, trigger: fired, workItem: item, source }
      } catch (error) {
        const reasonCode = triggerFailureCode(error)
        repo.recordTriggerRun({
          triggerId: trigger.id,
          status: 'failed',
          reasonCode,
          dedupeKey,
          summary: String(error?.message ?? error).slice(0, 500),
        })
        const failed = repo.markTriggerFailed(trigger.id)
        if (failed.consecutiveFailures >= TRIGGER_FAILURE_PAUSE) {
          const paused = repo.pauseTrigger(trigger.id, 'trigger.repeated_failures')
          repo.appendEvent({
            aggregateType: 'automation_trigger',
            aggregateId: trigger.id,
            type: 'trigger.paused',
            payload: {
              reason: 'trigger.repeated_failures',
              consecutiveFailures: failed.consecutiveFailures,
              lastError: reasonCode,
            },
            actor: 'system:trigger',
          })
          return {
            deduped: false, failed: true, paused: true, trigger: paused,
            error: { reasonCode, message: String(error?.message ?? error) },
          }
        }
        warn(`workbench: trigger ${trigger.id} failed: ${error?.message ?? error}`)
        return {
          deduped: false, failed: true, paused: false, trigger: failed,
          error: { reasonCode, message: String(error?.message ?? error) },
        }
      }
    })
  }

  /** Interval triggers whose clock has elapsed. Called on every dispatch tick. */
  function tickTriggers() {
    const fired = []
    const failures = []
    const now = Date.now()
    for (const trigger of repo.listDueTriggers()) {
      if (trigger.pausedReason) continue
      const minutes = Number(trigger.intervalMinutes)
      if (!Number.isFinite(minutes) || minutes <= 0) continue
      const lastMs = trigger.lastFiredAt === null ? NaN : Date.parse(trigger.lastFiredAt)
      if (Number.isFinite(lastMs) && now - lastMs < minutes * 60_000) continue
      const result = fireTriggerNow(trigger, { source: 'interval' })
      if (result.failed === true) {
        failures.push({ triggerId: trigger.id, paused: result.paused === true, error: result.error })
        warn(`workbench: trigger ${trigger.id} failed: ${result.error.message}`)
        continue
      }
      if (result.deduped !== true) fired.push({ triggerId: trigger.id, workItemId: result.workItem.id })
    }
    return { fired, failures }
  }

  // What the other modules and the composition root reach through `ctx`.
  ctx.sweepWakes = sweepWakes
  ctx.tickTriggers = tickTriggers

  return {
    /**
     * The wakeup table, plus what has actually fired recently. This is the
     * read-back that turns "the system should tell me" into a checkable list.
     */
    wakeupRules() {
      const events = repo.listEventsByType('work_item.review_overdue', 20)
      const releaseEvents = repo.listEventsByType('wakeup.fired', 20)
      const pausedEvents = repo.listEventsByType('wakeup.rule_paused', 20)
      const states = new Map(repo.listWakeupStates().map((state) => [state.ruleId, state]))
      return {
        // Only a rule with state of its own has any to show. What an older
        // version stored about an engine-owned rule is state no sweep reads.
        rules: WAKEUP_RULES.map((rule) => ({
          ...rule,
          state: rule.pausable === true ? (states.get(rule.id) ?? null) : null,
        })),
        recent: [...events, ...releaseEvents, ...pausedEvents]
          .sort((left, right) => String(right.occurredAt).localeCompare(String(left.occurredAt)))
          .slice(0, 20)
          .map((event) => ({
            type: event.type,
            workItemId: event.type === 'wakeup.rule_paused' ? null : event.aggregateId,
            rule: event.payload?.rule ?? null,
            revision: event.payload?.revision ?? null,
            reason: event.payload?.reason ?? null,
            occurredAt: event.occurredAt,
          })),
      }
    },

    pauseWakeupRule: command({ tx: true }, ({ ruleId, reason } = {}, actor, { event }) => {
      const resolved = requirePausableRule(ruleId)

      const why = typeof reason === 'string' && reason.trim() !== ''
        ? reason.trim().slice(0, 200)
        : 'operator.paused'
      const state = repo.getWakeupState(resolved) ?? {
        ruleId: resolved, fireCount: 0, lastFiredAt: null, maxFires: WAKEUP_RULE_MAX_FIRES,
      }
      const saved = repo.saveWakeupState({ ...state, pausedReason: why, pausedAt: nowIso() })
      event('wakeup.rule_paused', { rule: resolved, reason: why, fireCount: saved.fireCount }, {
        aggregateType: 'wakeup_rule',
        aggregateId: resolved,
      })
      return saved
    }),

    resumeWakeupRule: command({ tx: true }, ({ ruleId } = {}, actor, { event }) => {
      const resolved = requirePausableRule(ruleId)

      const state = repo.getWakeupState(resolved) ?? {
        ruleId: resolved, fireCount: 0, lastFiredAt: null, maxFires: WAKEUP_RULE_MAX_FIRES,
      }
      const saved = repo.saveWakeupState({
        ...state, pausedReason: null, pausedAt: null, fireCount: 0, maxFires: WAKEUP_RULE_MAX_FIRES,
      })
      event('wakeup.rule_resumed', { rule: resolved }, { aggregateType: 'wakeup_rule', aggregateId: resolved })
      return saved
    }),

    markNotificationRead: command({ tx: true }, ({ key } = {}, actor) => {
      const resolved = requireString(key, 'key', { max: NOTIFICATION_KEY_MAX })

      repo.markNotificationRead(resolved)
      return { key: resolved, read: true, by: actorOf(actor) }
    }),

    restoreNotification: command({ tx: true }, ({ key } = {}) => {
      const resolved = requireString(key, 'key', { max: NOTIFICATION_KEY_MAX })
      const { restored } = restore([resolved])
      return { key: resolved, restored }
    }),

    snoozeNotification: command({ tx: true }, ({ key, minutes } = {}) => {
      const resolved = requireString(key, 'key', { max: NOTIFICATION_KEY_MAX })
      const { until } = snooze([resolved], minutes)
      return { key: resolved, until }
    }),

    /**
     * The same two for a whole selection. The Inbox works through a queue in
     * batches, and one call per row would leave half a batch snoozed when a
     * request fails part-way through.
     */
    restoreNotifications: command({ tx: true }, ({ keys } = {}) => restore(requireKeys(keys))),

    snoozeNotifications: command({ tx: true }, ({ keys, minutes } = {}) => snooze(requireKeys(keys), minutes)),

    createSavedView: command({ tx: true }, (input = {}) => {
      const name = requireString(input.name, 'name', { max: 60 })
      const filter = input.filter ?? {}
      if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
        validation('filter must be an object', { field: 'filter' })
      }
      return repo.createSavedView({ name, filter })
    }),

    deleteSavedView: command({ tx: true }, ({ id } = {}) => {
      const resolved = requireId(id, 'id')

      repo.deleteSavedView(resolved)
      return { id: resolved, deleted: true }
    }),

    /**
     * A trigger is a durable rule that creates a task from a template. It is
     * deliberately small: the template is an ordinary WorkItem brief, so the
     * created task has a rubric, a run and a review like any other.
     */
    listTriggers() {
      return repo.listTriggers().map((trigger) => {
        const runs = repo.listTriggerRuns(trigger.id, 5)
        return { ...trigger, recentRuns: runs, lastRun: runs[0] ?? null }
      })
    },

    triggerRuns({ triggerId } = {}) {
      const id = requireId(triggerId, 'triggerId')
      if (repo.getTrigger(id) === null) notFound('trigger', id)
      return repo.listTriggerRuns(id, 50)
    },

    pauseTrigger: command({ tx: true }, ({ id, reason } = {}, actor, { event }) => {
      const resolved = requireId(id, 'id')
      if (repo.getTrigger(resolved) === null) notFound('trigger', resolved)

      const why = typeof reason === 'string' && reason.trim() !== ''
        ? reason.trim().slice(0, 200)
        : 'operator.paused'
      const paused = repo.pauseTrigger(resolved, why)
      event('trigger.paused', { reason: why }, { aggregateType: 'automation_trigger', aggregateId: resolved })
      return paused
    }),

    resumeTrigger: command({ tx: true }, ({ id } = {}, actor, { event }) => {
      const resolved = requireId(id, 'id')
      if (repo.getTrigger(resolved) === null) notFound('trigger', resolved)

      const resumed = repo.resumeTrigger(resolved)
      event('trigger.resumed', {}, { aggregateType: 'automation_trigger', aggregateId: resolved })
      return resumed
    }),

    createTrigger: command({ tx: true }, (input = {}, actor, { event }) => {
      const name = requireString(input.name, 'name', { max: 200 })
      const kind = oneOf(input.kind, TRIGGER_KINDS, 'kind', 'manual')
      const template = normalizeTriggerTemplate(input.template)
      const intervalMinutes = kind === 'interval'
        ? requireInterval(input.intervalMinutes)
        : null

      const trigger = repo.createTrigger({
        name, kind, template, intervalMinutes, createdBy: actorOf(actor),
        secretHash: hashTriggerSecret(input.secret),
      })
      event('trigger.created', {
        name,
        kind,
        intervalMinutes,
        templateTitle: template.title,
        hasSecret: trigger.hasSecret,
      }, {
        aggregateType: 'automation_trigger',
        aggregateId: trigger.id,
      })
      return trigger
    }),

    updateTrigger: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')
      const existing = repo.getTrigger(id)
      if (existing === null) notFound('trigger', id)
      const name = input.name === undefined ? existing.name : requireString(input.name, 'name', { max: 200 })
      const template = input.template === undefined
        ? existing.template
        : normalizeTriggerTemplate(input.template)
      const intervalMinutes = existing.kind === 'interval'
        ? (input.intervalMinutes === undefined
            ? existing.intervalMinutes
            : requireInterval(input.intervalMinutes))
        : null
      const enabled = input.enabled === undefined ? existing.enabled : input.enabled === true

      let updated = repo.updateTrigger({ id, name, template, intervalMinutes, enabled })
      // A secret is never read back: a string sets it, null or '' removes
      // it, and leaving it out keeps the one the trigger already has.
      if (input.secret !== undefined) updated = repo.updateTriggerSecret(id, hashTriggerSecret(input.secret))
      event('trigger.updated', { name, intervalMinutes, enabled, hasSecret: updated.hasSecret }, {
        aggregateType: 'automation_trigger',
        aggregateId: id,
      })
      return updated
    }),

    deleteTrigger: command({ tx: true }, ({ id } = {}) => {
      const resolved = requireId(id, 'id')
      if (repo.getTrigger(resolved) === null) notFound('trigger', resolved)

      repo.deleteTrigger(resolved)
      return { id: resolved, deleted: true }
    }),

    /**
     * Whether a presented webhook secret opens this trigger. A trigger with
     * no secret, an unknown trigger and a wrong secret are all `false`, so
     * the answer says nothing about which of the three it was.
     */
    webhookSecretMatches({ id, secret } = {}) {
      if (typeof id !== 'string' || typeof secret !== 'string' || secret === '') return false
      const expected = repo.getTriggerSecretHash(id)
      if (expected === null) return false
      const presented = Buffer.from(createHash('sha256').update(secret, 'utf8').digest('hex'))
      const stored = Buffer.from(expected)
      return presented.length === stored.length && timingSafeEqual(presented, stored)
    },

    /** Manual fire, and the entry point a webhook uses. */
    fireTrigger({ id, dedupeKey, source } = {}, actor) {
      assertWritable()
      const resolved = requireId(id, 'id')
      const trigger = repo.getTrigger(resolved)
      if (trigger === null) notFound('trigger', resolved)
      const key = typeof dedupeKey === 'string' && dedupeKey.trim() !== ''
        ? dedupeKey.trim().slice(0, 200)
        : null
      const via = source === 'webhook' ? 'webhook' : 'manual'
      const result = transaction(db, () => {
        const fired = fireTriggerNow(trigger, { dedupeKey: key, source: via })
        if (fired.deduped !== true && fired.failed !== true) {
          repo.appendEvent({
            aggregateType: 'automation_trigger',
            aggregateId: resolved,
            type: via === 'webhook' ? 'trigger.webhook_fire' : 'trigger.manual_fire',
            payload: { workItemId: fired.workItem.id, dedupeKey: key },
            actor: actorOf(actor),
          })
        }
        return fired
      })
      if (result.failed === true) {
        conflict('trigger could not create a task', {
          triggerId: resolved,
          reasonCode: result.error.reasonCode,
          paused: result.paused === true,
        })
      }
      return result
    },

    /** Forget the streams of archived and canceled tasks. Called at boot. */
    pruneActivity: command({ tx: true }, () => ({ deleted: deleteActivityForClosedItems(db) }))
  }
}
