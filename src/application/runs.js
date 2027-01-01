import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { conflict, notFound, validation } from '../domain/errors.js'
import { canTransition } from '../domain/state-machine.js'
import { nowIso } from '../domain/ids.js'
import { stageById, routeWorkItem } from '../domain/workflow.js'
import { parseVerdict } from '../domain/verdict.js'
import { assertWorkspaceTransition } from './workspace-state.js'
import {
  appendActivity, diffEntry, errorEntry, humanEntry, progressEntry, scriptEntry, systemEntry,
} from './activity.js'
import { loadAttachments } from './attachments.js'
import { inside } from './paths.js'
import { DEFAULT_MAX_TOOL_CALLS } from './policy.js'

/**
 * Workflow runs, assignments and the runtime event handler.
 *
 * Everything here follows one rule: a runtime event is evidence, never a status
 * change by itself. The handler decides what a completed stage means for the
 * WorkItem, and the only way a run can end is `awaiting_review` — never
 * `completed`. Completion still needs a human verdict on every criterion.
 */

const TERMINAL_ASSIGNMENT = ['completed', 'failed', 'canceled', 'lost']
/** A sha-1 tree is 40 hex digits, a sha-256 one 64. */
const TREE_HASH = /^[0-9a-f]{40,64}$/

/**
 * Receipts are persisted and shown in the room, so they carry a portable path
 * (`~/WorkSpace/...`) rather than the account name of the machine. The agent
 * itself still receives the real absolute path.
 */
function displayPath(path) {
  if (typeof path !== 'string' || path === '') return path
  const home = homedir()
  return home !== '' && path.startsWith(home) ? `~${path.slice(home.length)}` : path
}

/**
 * Every runtime event names its adapter. The actor is what the event log,
 * grants and verification records show, so it must not claim `local` when a
 * real agent produced the stage.
 */
function runtimeOf(event) {
  const name = event?.payload?.runtime ?? event?.payload?.report?.runtime
  return typeof name === 'string' && name !== '' ? name : 'local'
}

/** Does any stage of this workflow change files in the workspace or run commands in it? */
function needsWorkspace(manifest) {
  return (manifest?.stages ?? []).some((stage) => {
    const capabilities = Array.isArray(stage.capabilities) ? stage.capabilities : []
    return capabilities.includes('edit') || capabilities.includes('execute')
  })
}

/**
 * The tool calls a stage's report accounts for. One stage reports
 * `{ total, names }`; a fan-out reports one such entry per slice, and its
 * slices share the stage's one grant, so the budget is what they add up to.
 */
function toolCallsIn(report) {
  const calls = report?.toolCalls
  if (!Array.isArray(calls)) return Number(calls?.total ?? 0)
  return calls.reduce((total, slice) => total + Number(slice?.total ?? 0), 0)
}

export function expandHome(entry) {
  return typeof entry === 'string' && entry.startsWith('~') ? `${homedir()}${entry.slice(1)}` : entry
}

export function createRunService({
  db, ro, repo, artifactStore, definitions, runtime, governance,
  transaction, appendEvent, applyTransition, patchItem, loadItem, enqueueOutbox,
  /** Called after a run reaches `awaiting_review`; the service decides what to do. */
  onRunFinished = () => {},
  /** Unmet dependency edges for a task; the service owns the gate semantics. */
  dependencyGate = () => [],
  /** Resolved cwd/readRoots/network for a task's workspace and mounts. */
  executionContext = () => null,
  /** Paths named by the brief that the current read roots do not cover. */
  workspaceScopeGate = () => null,
  /** The task's attachments: name, media type, size and the path of their copy. */
  listAttachments = () => [],
  /** The task's connector sources: external addresses carried in the brief. */
  listSources = () => [],
  /** Move a blocked task to `awaiting_input`; the service owns the reason. */
  onWorkspaceScopeBlocked = () => null,
  /** Creates and removes worktrees. Null means this deployment cannot isolate a writable run. */
  workspaces = null,
  /** Where this module reports what it could not do; the store and the stream stay the record. */
  warn = () => {},
  /** The workspace policy: `writeRoots`, and the `scripts` a worktree runs around its stages. */
  workspacePolicy = () => ({}),
}) {
  const definitionFor = (id) => definitions.find((definition) => definition.id === id) ?? null

  /**
   * The definition a run started with. The loaded ones are the files this
   * process found; a run whose workflow was removed from disk since still has
   * its manifest in the store, and a stage must not be refused for a reason
   * that has nothing to do with the stage. Null means nobody has it any more.
   */
  function definitionForRun(run) {
    const loaded = definitionFor(run.definitionId)
    if (loaded !== null) return loaded
    const stored = ro.getDefinition?.(run.definitionId) ?? null
    if (stored === null || !Array.isArray(stored.manifest?.stages)) return null
    return { id: stored.id, version: stored.version, manifest: stored.manifest, hash: stored.contentHash ?? null }
  }

  /** Why a run whose workflow nobody has any more stops where it is. */
  const definitionGone = (run) => `workflow definition ${run.definitionId} is no longer available`

  /**
   * The configured adapter, or a refusal. Nothing is started on a substitute:
   * the local runtime is a simulator whose report restates the brief, so a
   * deployment whose `dsh` adapter cannot run would end with tasks that look
   * finished and hold nothing anyone can review.
   */
  function assertRuntimeAvailable() {
    const status = runtime.status()
    if (status.available) return status
    conflict(`the configured runtime "${status.name}" is unavailable: ${status.reason}`, {
      reason: 'runtime_unavailable', runtime: status.name, detail: status.reason,
    })
  }

  function append(workItemId, type, payload, actor) {
    return appendEvent({ aggregateType: 'work_item', aggregateId: workItemId, type, payload, actor })
  }

  /**
   * Append entries to the run's activity stream. The stream belongs to the
   * run, so an assignment without one has nowhere to write.
   */
  function recordActivity(assignment, entries) {
    if (assignment === null || assignment === undefined) return 0
    if (typeof assignment.workflowRunId !== 'string' || assignment.workflowRunId === '') return 0
    return appendActivity(db, {
      runId: assignment.workflowRunId,
      workItemId: assignment.workItemId,
      assignmentId: assignment.id,
      stageId: assignment.stageId ?? null,
      entries,
    })
  }

  /**
   * Can this run have a worktree? The answer is deliberately cheap — the
   * policy's write roots and the presence of `.git` — because it is computed
   * inside the transaction that starts the run. Whether the directory really
   * is a repository with commits is settled by the preparation step, which is
   * allowed to take its time.
   */
  function workspacePrecheck(item, definition) {
    if (!needsWorkspace(definition.manifest)) return { needed: false }
    if (workspaces === null) return { needed: true, ok: false, reason: 'unavailable' }
    const context = executionContext(item)
    const root = typeof context?.cwd === 'string' && context.cwd !== '' ? context.cwd : null
    const writeRoots = (Array.isArray(context?.writeRoots) ? context.writeRoots : [])
      .filter((entry) => typeof entry === 'string' && entry !== '')
      .map((entry) => resolve(expandHome(entry)))
    if (root === null || !writeRoots.some((entry) => inside(entry, root))) {
      return { needed: true, ok: false, reason: 'policy' }
    }
    if (!existsSync(join(root, '.git'))) return { needed: true, ok: false, reason: 'not_a_repo' }
    return { needed: true, ok: true, repoRoot: root }
  }

  /**
   * Can a read-only run read the repository as it is at one commit? A
   * snapshot needs a repository and nothing else: nothing is ever written to
   * it, so no write policy is asked for. Anything else, and the run reads the
   * checkout as it always did.
   */
  function snapshotPrecheck(item) {
    if (workspaces === null) return { ok: false, reason: 'unavailable' }
    const context = executionContext(item)
    const root = typeof context?.cwd === 'string' && context.cwd !== '' ? context.cwd : null
    if (root === null || !existsSync(join(root, '.git'))) return { ok: false, reason: 'not_a_repo' }
    return { ok: true, repoRoot: root }
  }

  /**
   * The one way a run workspace changes status. The row is read again inside
   * the call, so the transition is checked against what is true now — not
   * against a row read before git ran — and an illegal one is a conflict the
   * dispatcher closes instead of a state nothing designed.
   */
  function transitionWorkspace(runId, to, patch = {}) {
    const current = ro.getRunWorkspace(runId)
    if (current === null) notFound('run workspace', runId)
    try {
      assertWorkspaceTransition(current.status, to)
    } catch (error) {
      if (error?.code !== 'INVALID_TRANSITION') throw error
      conflict(`a run workspace that is ${current.status} cannot become ${to}`, {
        from: current.status, to,
      })
    }
    return ro.updateRunWorkspace({ ...current, ...patch, status: to })
  }

  /**
   * One outbox row per (kind, run). A row that already exists is the same
   * request: a dead one is put back in the queue, a live one is left alone.
   */
  function queueWorkspace(kind, runId, workItemId, eventId) {
    const key = `${kind}:${runId}`
    const existing = ro.getOutboxByKey(key)
    if (existing !== null) {
      if (existing.status === 'failed' || existing.status === 'skipped') ro.manualRetryOutbox(existing.id)
      return existing.id
    }
    return enqueueOutbox({ eventId, kind, payload: { runId, workItemId }, idempotencyKey: key })
  }

  /**
   * A run with no stage yet is continued where it stopped: preparing its
   * workspace, or — when it has none — starting its first stage read-only.
   */
  function continueWithoutStages({ run, definition, item, actor, eventId }) {
    const workspace = ro.getRunWorkspace(run.id)
    if (workspace !== null && (run.isolation?.kind === 'worktree' || run.isolation?.kind === 'snapshot')) {
      // A preparation that failed is tried from the top again; the worktree it
      // already made is reused.
      if (workspace.status === 'failed') {
        transitionWorkspace(run.id, 'creating', { error: null })
      }
      queueWorkspace('workspace.prepare', run.id, item.id, eventId)
      return { preparing: true, stage: null, assignment: null }
    }
    const started = startStage({ run, definition, index: 0, item, actor })
    return { preparing: false, stage: started?.stage.id ?? null, assignment: started?.assignment ?? null }
  }

  /**
   * The grant budget for one stage's next attempt. The grant snapshot is the
   * authority; a missing one falls back to the same defaults the governance
   * module writes (3 attempts, the default tool-call ceiling).
   */
  function budgetForAttempt(runId, stageId) {
    const prior = ro.listAssignmentsForRun(runId)
      .filter((assignment) => assignment.stageId === stageId)
      .sort((a, b) => a.attempt - b.attempt)
    const latest = prior.at(-1) ?? null
    const grant = latest === null ? null : (ro.listGrantsForAssignment?.(latest.id)?.[0] ?? null)
    const maxAttempts = Number.isInteger(grant?.budget?.maxAttempts) ? grant.budget.maxAttempts : 3
    const maxToolCalls = Number.isInteger(grant?.budget?.maxToolCalls) ? grant.budget.maxToolCalls : DEFAULT_MAX_TOOL_CALLS
    const maxPrior = prior.reduce((highest, assignment) => Math.max(highest, Number(assignment.attempt) || 0), 0)
    return { maxAttempts, maxToolCalls, prior, nextAttempt: maxPrior + 1 }
  }

  function assertAttemptBudget(runId, stageId, { conflictMessage = 'stage attempt budget exhausted' } = {}) {
    const budget = budgetForAttempt(runId, stageId)
    if (budget.nextAttempt > budget.maxAttempts) {
      conflict(conflictMessage, {
        reason: 'attempt_budget_exhausted',
        stageId,
        attempts: budget.nextAttempt - 1,
        maxAttempts: budget.maxAttempts,
      })
    }
    return budget
  }

  // The task's chosen agent profile overrides the workflow's per-stage role
  // for the assignments it creates; null keeps the stage's own profile.
  function effectiveStage(stage, agentProfile) {
    if (typeof agentProfile !== 'string' || agentProfile === '' || agentProfile === stage.agentProfile) return stage
    return { ...stage, agentProfile }
  }

  function startStage({ run, definition, index, item, actor }) {
    const declared = definition.manifest.stages[index]
    if (declared === undefined) return null
    const stage = effectiveStage(declared, item.agentProfile)
    const stageRun = ro.createStageRun({
      workflowRunId: run.id,
      stageId: stage.id,
      stageIndex: index,
      status: 'running',
      startedAt: nowIso(),
    })
    const assignment = ro.createAssignment({
      workflowRunId: run.id,
      workItemId: item.id,
      agentProfile: stage.agentProfile,
      stageId: stage.id,
    })
    ro.updateStageRun({ ...stageRun, assignmentId: assignment.id })
    governance.createGrant({ workItem: item, assignment, stage, actor })
    const event = append(item.id, 'assignment.created', {
      assignmentId: assignment.id,
      runId: run.id,
      stageId: stage.id,
      attempt: assignment.attempt,
    }, actor)
    enqueueOutbox({
      eventId: event.id,
      kind: 'assignment.dispatch',
      payload: { assignmentId: assignment.id, workItemId: item.id, runId: run.id },
      idempotencyKey: `assignment.dispatch:${assignment.id}`,
    })
    return { stage, stageRun, assignment }
  }

  function finishRun({ run, definition, item, actor, report = null }) {
    const stages = ro.listStageRuns(run.id)
    const reportArtifact = ro.getReportArtifact(stages.at(-1)?.assignmentId ?? '', 'application/json')
    const lastAssignment = stages.at(-1)?.assignmentId === undefined
      ? null
      : ro.getAssignment(stages.at(-1).assignmentId)
    // The final stage's answer becomes this delivery's one reviewable unit.
    // Earlier answers stay process material; the JSON receipt stays a receipt.
    // The simulator writes no answer, so its final receipt is the only thing a
    // person can read; it becomes the review unit rather than leaving the task
    // with nothing to decide.
    const finalAssignmentId = stages.at(-1)?.assignmentId ?? null
    // A writable run's delivery is its change set. When the last stage produced
    // a diff with files in it, that is what a review decides on and the written
    // answer steps back to support; an empty diff changes nothing.
    const diffArtifact = Number(report?.diff?.files) > 0 ? ro.getRunArtifact(run.id, 'diff.json') : null
    if (diffArtifact !== null) {
      ro.promotePrimary(run.workItemId, diffArtifact.id)
    } else if (finalAssignmentId !== null) {
      const deliverable = ro.deliverableForAssignment(finalAssignmentId)
      if (deliverable !== null) {
        ro.promotePrimary(run.workItemId, deliverable.id)
      } else if (lastAssignment?.report?.runtime === 'local' && reportArtifact !== null) {
        ro.promotePrimary(run.workItemId, reportArtifact.id)
      } else if (lastAssignment?.report?.runtime === 'approval') {
        // An approval gate runs no agent, so it writes no answer of its own,
        // and a run that changed no file has no diff to decide on. What is
        // left is the last answer its stages did write; without it the task
        // would sit in review with nothing to accept.
        const earlier = ro.deliverableForRun(run.id)
        if (earlier !== null) ro.promotePrimary(run.workItemId, earlier.id)
      }
    }
    const completed = ro.updateRun({
      ...run,
      status: 'completed',
      waitingReason: null,
      checkpoint: { stages: stages.map((stage) => stage.stageId), finishedAt: nowIso() },
    })
    // The verifier names the adapter that produced the last stage, so a real
    // run is not recorded as if the simulator had finished it.
    const runtimeName = lastAssignment?.report?.runtime ?? 'local'
    let current = item
    if (current.status === 'awaiting_input') {
      current = applyTransition(current, 'in_progress', {
        reason: 'approval resolved; run resumed',
        actor,
      })
    }
    // The task may have been closed or moved while this run was finishing.
    // The run's completion stands either way; a status is not forced onto a
    // task that can no longer take it.
    if (canTransition(current.status, 'awaiting_review')) {
      current = applyTransition(current, 'awaiting_review', {
        waitingReason: 'run finished; every criterion needs a human verdict',
        reason: `run ${run.id} completed`,
        actor,
        patch: { activeWorkflowRunId: null, latestReportId: reportArtifact?.id ?? null },
      })
    }

    // A snapshot has nothing a person comes back for: what the stages read is
    // on the record as the commit it was taken at. It goes when the run is
    // over.
    if (run.isolation?.kind === 'snapshot') {
      const workspace = ro.getRunWorkspace(run.id)
      const requested = append(run.workItemId, 'run.workspace_cleanup_requested', {
        runId: run.id, path: workspace?.path ?? null, reason: 'run_finished',
      }, actor)
      queueWorkspace('workspace.cleanup', run.id, run.workItemId, requested.id)
    }

    const verifications = []
    for (const criterion of current.acceptanceCriteria) {
      const { verification } = governance.recordVerificationRun({
        workItemId: current.id,
        criterionId: criterion.id,
        status: 'inconclusive',
        summary: `Runtime finished "${definition.manifest.title}" without a human verdict`,
        evidence: reportArtifact === null ? [] : [reportArtifact.uri],
        verifier: `runtime:${runtimeName}`,
      }, actor, { inTransaction: true })
      verifications.push(verification)
    }
    return { run: completed, item: current, verifications, artifact: reportArtifact }
  }

  /**
   * The run's change set as the two artifacts a review reads: the document it
   * decides on and the patch behind it. Same names, same order and the same
   * stream entry as the ones a runtime's last stage emits.
   */
  function recordRunDiff(assignment, run, runDiff, bodies, actor) {
    const stats = runDiff.document?.stats ?? { files: 0, additions: 0, deletions: 0 }
    const files = [
      { uri: `workbench://run/${run.id}/diff.json`, mime: 'application/json', body: bodies.json, stored: bodies.stored.json },
      { uri: `workbench://run/${run.id}/diff.patch`, mime: 'text/x-diff', body: bodies.patch, stored: bodies.stored.patch },
    ]
    for (const file of files) {
      const body = String(file.body ?? '')
      const artifact = ro.createArtifact({
        workItemId: assignment.workItemId,
        workflowRunId: run.id,
        assignmentId: assignment.id,
        uri: file.uri,
        hash: file.stored?.hash ?? createHash('sha256').update(body).digest('hex'),
        mime: file.mime,
        size: file.stored?.size ?? Buffer.byteLength(body),
        contentPath: file.stored?.contentPath ?? null,
      })
      append(assignment.workItemId, 'artifact.created', {
        artifactId: artifact.id, assignmentId: assignment.id, uri: artifact.uri, mime: artifact.mime, size: artifact.size,
      }, actor)
    }
    recordActivity(assignment, [diffEntry({
      ...stats, base: runDiff.document?.base ?? null, branch: runDiff.document?.branch ?? null,
    })])
  }

  /**
   * What a stage's end means for its run: the next stage starts, or the run
   * is finished. The listener that follows a finished run is called here, so
   * that every way a run can end — a stage's own turn, an approved action —
   * releases what waits on it.
   *
   * `options.runDiff` is the change set of a run whose last stage was an
   * approval gate. No agent turn ended there, so the application reads it
   * and passes it in; the files go to disk before the rows, as they do for
   * an artifact a runtime emits.
   */
  function completeStage(assignmentId, report, actor = 'runtime:local', options = {}) {
    const runDiff = options.runDiff ?? null
    let bodies = null
    if (runDiff !== null) {
      const json = JSON.stringify(runDiff.document)
      const patch = String(runDiff.patch ?? '')
      bodies = {
        json,
        patch,
        stored: { json: artifactStore?.write(json), patch: artifactStore?.write(patch) },
      }
    }
    const finished = transaction(db, () => completeStageWithin(assignmentId, report, actor, runDiff, bodies))
    if (finished?.finished === true) {
      // After the transaction, never inside it: a review may create an
      // agent and write more rows of its own.
      try {
        onRunFinished(finished)
      } catch {
        // The run is already recorded; a listener cannot undo it.
      }
    }
    return finished
  }

  /**
   * A gate stage said the work does not pass. Its answer stands as the
   * stage's record, but nothing after the gate starts: the run is blocked
   * with the verdict, the task is blocked with it, and a retry re-runs the
   * gate stage on the same work.
   */
  function stopAtGate({ run, assignment, stageRun, verdict, artifact, actor }) {
    const stageId = assignment.stageId
    const reason = verdict.reason ?? 'no reason given'
    const waitingReason = `stage ${stageId} did not pass its gate: ${reason}`
    ro.updateStageRun({
      ...stageRun,
      status: 'blocked',
      endedAt: nowIso(),
      checkpoint: { artifactId: artifact.id, hash: artifact.hash, verdict: 'fail', reason },
    })
    const blocked = ro.updateRun({ ...run, status: 'blocked', waitingReason })
    recordActivity(assignment, [systemEntry('gate_failed', { reason })])
    append(assignment.workItemId, 'run.gate_blocked', {
      runId: run.id, assignmentId: assignment.id, stageId, reason, line: verdict.line,
    }, actor)
    const item = loadItem(assignment.workItemId)
    if (item.status === 'in_progress' || item.status === 'awaiting_input') {
      applyTransition(item, 'blocked', {
        waitingReason,
        reason: `run ${run.id} stopped at gate ${stageId}`,
        actor,
      })
    }
    return { blocked: true, run: blocked, stage: stageId, verdict, artifact }
  }

  function completeStageWithin(assignmentId, report, actor, runDiff, bodies) {
    return transaction(db, () => {
      const assignment = ro.getAssignment(assignmentId)
      if (assignment === null) notFound('assignment', assignmentId)
      if (TERMINAL_ASSIGNMENT.includes(assignment.status)) {
        return { skipped: true, reason: `assignment is ${assignment.status}` }
      }
      const run = ro.getRun(assignment.workflowRunId)
      if (run === null) notFound('workflow run', assignment.workflowRunId)
      if (run.status !== 'running') {
        ro.updateAssignment({ ...assignment, status: 'canceled', endedAt: nowIso() })
        return { skipped: true, reason: `run is ${run.status}` }
      }
      const definition = definitionForRun(run)
      if (definition === null) {
        // The stage finished, but nothing can say what comes next. The run is
        // blocked with that reason instead of staying `running` on a workflow
        // nobody has.
        return failAssignment(assignmentId, definitionGone(run), actor)
      }
      const stageRuns = ro.listStageRuns(run.id)
      const stageRun = stageRuns.find((stage) => stage.stageId === assignment.stageId)
      if (stageRun === undefined) conflict('assignment has no stage run', { assignmentId })
      const grant = ro.listGrantsForAssignment?.(assignment.id)?.[0] ?? null
      const maxToolCalls = Number.isInteger(grant?.budget?.maxToolCalls) ? grant.budget.maxToolCalls : null
      const usedToolCalls = toolCallsIn(report)
      if (maxToolCalls !== null && usedToolCalls > maxToolCalls) {
        // Defense in depth: a runtime that could not stop mid-turn still may
        // not complete a stage over its grant budget.
        return failAssignment(
          assignmentId,
          `tool call budget exceeded: ${usedToolCalls} calls > ${maxToolCalls} allowed`,
          actor,
        )
      }

      const body = JSON.stringify(report ?? {}, null, 2)
      const stored = artifactStore?.write(body)
      const artifact = ro.createArtifact({
        workItemId: assignment.workItemId,
        workflowRunId: run.id,
        assignmentId: assignment.id,
        uri: `workbench://assignment/${assignment.id}/report.json`,
        hash: stored?.hash ?? createHash('sha256').update(body).digest('hex'),
        mime: 'application/json',
        size: stored?.size ?? Buffer.byteLength(body),
        contentPath: stored?.contentPath ?? null,
      })
      ro.updateAssignment({ ...assignment, status: 'completed', report: report ?? {}, endedAt: nowIso() })
      recordActivity(assignment, [systemEntry('stage_completed', { stageId: assignment.stageId ?? null })])
      governance.revokeGrantsForAssignment(assignment.id, actor)
      ro.updateStageRun({
        ...stageRun,
        status: 'completed',
        endedAt: nowIso(),
        checkpoint: { artifactId: artifact.id, hash: artifact.hash },
      })
      append(assignment.workItemId, 'assignment.completed', {
        assignmentId: assignment.id,
        runId: run.id,
        stageId: assignment.stageId,
        artifactId: artifact.id,
      }, actor)

      // A diff a stage's own turn already delivered is the one a review
      // reads; this only fills the gap an approval gate left.
      if (runDiff !== null && ro.getRunArtifact(run.id, 'diff.json') === null) {
        recordRunDiff(assignment, run, runDiff, bodies, actor)
      }

      // A stage the workflow marks as a gate decides whether the stages after
      // it run. The verdict is read from the answer the stage wrote; a stage
      // that wrote none has made no decision, and the run goes on as it did
      // before with that recorded.
      if (stageById(definition.manifest, assignment.stageId)?.gate === true) {
        const verdict = parseVerdict(report?.content)
        if (verdict === null) {
          // A gate stage that wrote no verdict has not passed its gate. The
          // run stops here as it does on 不通过, and a retry asks the stage
          // again: going on would start the stages after the gate on a
          // decision nobody made.
          recordActivity(assignment, [systemEntry('gate_verdict_missing')])
          return stopAtGate({
            run, assignment, stageRun, artifact, actor,
            verdict: { passed: false, reason: 'the stage wrote no verdict line', line: null },
          })
        }
        if (verdict.passed) {
          recordActivity(assignment, [systemEntry('gate_passed')])
        } else {
          return stopAtGate({ run, assignment, stageRun, verdict, artifact, actor })
        }
      }

      const item = loadItem(assignment.workItemId)
      const nextIndex = stageRun.stageIndex + 1
      if (nextIndex < definition.manifest.stages.length) {
        const next = startStage({ run, definition, index: nextIndex, item, actor })
        return { advanced: true, stage: next?.stage.id ?? null, artifact }
      }
      return { finished: true, ...finishRun({ run, definition, item, actor, report }) }
    })
  }

  function failAssignment(assignmentId, error, actor = 'runtime:local') {
    return transaction(db, () => {
      const assignment = ro.getAssignment(assignmentId)
      if (assignment === null) notFound('assignment', assignmentId)
      if (TERMINAL_ASSIGNMENT.includes(assignment.status)) return { skipped: true }
      const run = ro.getRun(assignment.workflowRunId)
      const message = typeof error === 'string' ? error : (error?.message ?? 'runtime failed')
      ro.updateAssignment({ ...assignment, status: 'failed', error: message, endedAt: nowIso() })
      recordActivity(assignment, [errorEntry(message)])
      governance.revokeGrantsForAssignment(assignment.id, actor)
      const stageRun = ro.listStageRuns(run.id).find((stage) => stage.stageId === assignment.stageId)
      if (stageRun !== undefined) {
        ro.updateStageRun({ ...stageRun, status: 'failed', endedAt: nowIso(), checkpoint: { error: message } })
      }
      ro.updateRun({ ...run, status: 'blocked', waitingReason: `stage ${assignment.stageId} failed: ${message}` })
      append(assignment.workItemId, 'assignment.failed', {
        assignmentId: assignment.id, runId: run.id, stageId: assignment.stageId, error: message,
      }, actor)
      const item = loadItem(assignment.workItemId)
      if (item.status === 'in_progress' || item.status === 'awaiting_input') {
        applyTransition(item, 'blocked', {
          waitingReason: `stage ${assignment.stageId} failed: ${message}`,
          reason: `run ${run.id} blocked`,
          actor,
        })
      }
      return { failed: true, error: message }
    })
  }

  function pauseForApproval({ assignmentId, action, summary }, actor = 'runtime:local') {
    return transaction(db, () => {
      const assignment = ro.getAssignment(assignmentId)
      if (assignment === null) notFound('assignment', assignmentId)
      if (TERMINAL_ASSIGNMENT.includes(assignment.status)) return { skipped: true }
      const run = ro.getRun(assignment.workflowRunId)
      if (run === null || run.status !== 'running') return { skipped: true, reason: 'run is not running' }
      // A stage may only pause for what its workflow says it pauses for. An
      // action nobody declared is not a protected action of this stage, so no
      // approval is requested and the stage is told why.
      const definition = definitionForRun(run)
      if (definition === null) return failAssignment(assignmentId, definitionGone(run), actor)
      const stage = stageById(definition.manifest, assignment.stageId)
      const declared = Array.isArray(stage?.protectedActions) ? stage.protectedActions : []
      if (!declared.includes(action?.type)) {
        const message = `approval refused: stage ${assignment.stageId} does not declare the protected action ${action?.type ?? 'unknown'}`
        recordActivity(assignment, [errorEntry(message)])
        return { skipped: true, reason: 'action_not_declared' }
      }
      const approval = governance.requestApproval({
        workItemId: assignment.workItemId,
        action,
        summary,
        requestedBy: actor,
      }, actor, { inTransaction: true })
      ro.updateAssignment({
        ...assignment,
        status: 'waiting_approval',
        checkpoint: { ...(assignment.checkpoint ?? {}), pendingApprovalId: approval.id },
      })
      recordActivity(assignment, [systemEntry('approval_requested', {
        actionType: action.type ?? null,
        summary: summary ?? null,
      })])
      const item = loadItem(assignment.workItemId)
      const waitingReason = `approval ${approval.id} pending for ${action.type}`
      if (item.status === 'in_progress') {
        applyTransition(item, 'awaiting_input', {
          waitingReason,
          reason: `protected action: ${action.type}`,
          actor,
          patch: { activeWorkflowRunId: run.id },
        })
      } else if (item.status === 'awaiting_input') {
        // A second protected stage pauses again; the reason must name the new
        // approval, not the one that was already executed.
        patchItem(item, { waitingReason }, {
          type: 'work_item.waiting_reason',
          payload: { waitingReason, approvalId: approval.id, actionType: action.type },
          actor,
        })
      }
      ro.updateRun({ ...run, status: 'waiting_approval', waitingReason: `approval ${approval.id}` })
      append(assignment.workItemId, 'run.waiting_approval', {
        runId: run.id, assignmentId, approvalId: approval.id, actionType: action.type,
      }, actor)
      return { approval, assignmentId }
    })
  }

  /**
   * The paused assignment this approval belongs to. It is deliberately not
   * "live" (it is waiting on a human), so it is found by its checkpoint
   * rather than by status.
   */
  function assignmentWaitingOn(approval) {
    if (approval.workItemId === null) return undefined
    return ro.listAssignmentsForItem(approval.workItemId, 20)
      .find((candidate) => candidate.checkpoint?.pendingApprovalId === approval.id
        && !TERMINAL_ASSIGNMENT.includes(candidate.status))
  }

  /** Is this the stage its run ends with? */
  function endsRun(run, assignment) {
    const definition = run === null ? null : definitionForRun(run)
    const stages = definition?.manifest?.stages ?? []
    return stages.length > 0 && stages.at(-1).id === assignment.stageId
  }

  /**
   * What the run's worktree holds, for a run that ends with an approval gate.
   * No agent ran that stage, so no stage turn ended where the runtime would
   * have taken the diff — and without one the run has no primary deliverable
   * to accept, and nothing to commit or merge.
   *
   * Null means there is nothing to read: no worktree, one that is not ready,
   * or a diff the run already has. A diff that cannot be computed is recorded
   * and does not fail the stage, as it does not for a runtime.
   */
  async function readRunDiff(run) {
    if (run === null || workspaces === null || run.isolation?.kind !== 'worktree') return null
    const workspace = ro.getRunWorkspace(run.id)
    if (workspace === null || workspace.status !== 'ready') return null
    if (ro.getRunArtifact(run.id, 'diff.json') !== null) return null
    try {
      return await workspaces.diff({
        path: workspace.path,
        base: workspace.baseCommit,
        branch: workspace.branch,
      })
    } catch (error) {
      const reason = error?.message ?? String(error)
      warn(`workbench: could not read the changes of run ${run.id}: ${reason}`)
      appendActivity(db, {
        runId: run.id,
        workItemId: run.workItemId,
        entries: [systemEntry('diff_unavailable', { reason })],
      })
      return null
    }
  }

  /**
   * Called after an approval is executed; the paused stage finishes.
   *
   * A gate that is the run's last stage ends the run, and a run ends with a
   * delivery: what its worktree holds is read here and handed to the stage's
   * completion, so the review decides on the run's changes as it does for
   * any other run.
   */
  async function resumeAfterApproval(approval, actor = 'system:governance') {
    const assignment = assignmentWaitingOn(approval)
    if (assignment === undefined) return { skipped: true, reason: 'no assignment is waiting on this approval' }
    const run = ro.getRun(assignment.workflowRunId)
    if (run !== null && run.status === 'waiting_approval') {
      transaction(db, () => {
        ro.updateRun({ ...run, status: 'running', waitingReason: null })
      })
    }
    const runDiff = endsRun(run, assignment) ? await readRunDiff(run) : null
    return completeStage(assignment.id, {
      stageId: assignment.stageId,
      summary: `Approved action ${approval.actionType} executed`,
      approvalId: approval.id,
      actionType: approval.actionType,
      evidence: [`approval: ${approval.id}`, `action: ${approval.actionType}`],
      runtime: 'approval',
      changedFiles: runDiff === null ? null : (runDiff.document?.stats?.files ?? 0),
      diff: runDiff === null ? null : { ...(runDiff.document?.stats ?? {}) },
      finishedAt: nowIso(),
    }, actor, { runDiff })
  }

  /**
   * Called after an approval is rejected; the paused stage does not continue.
   * The action it paused for was refused, so the stage has not done what it
   * was asked to do: it fails with the decision and the run is blocked, where
   * a retry starts a fresh attempt that asks again. A rejection nobody acts on
   * would otherwise leave the run waiting on an approval that can no longer
   * be decided.
   */
  function failAfterRejection(approval, actor = 'system:governance') {
    const assignment = assignmentWaitingOn(approval)
    if (assignment === undefined) return { skipped: true, reason: 'no assignment is waiting on this approval' }
    const note = typeof approval.decisionNote === 'string' && approval.decisionNote !== ''
      ? ` (${approval.decisionNote})`
      : ''
    return failAssignment(
      assignment.id,
      `approval ${approval.id} was rejected${note}; ${approval.actionType} was not executed`,
      actor,
    )
  }

  function startAssignment(assignmentId) {
    const assignment = ro.getAssignment(assignmentId)
    if (assignment === null) return { status: 'missing' }
    if (TERMINAL_ASSIGNMENT.includes(assignment.status)
      || assignment.status === 'waiting_approval'
      || assignment.status === 'running') {
      return { status: assignment.status }
    }
    const run = ro.getRun(assignment.workflowRunId)
    if (run === null) return { status: 'missing_run' }
    if (run.status !== 'running') return { status: `run_${run.status}` }
    const definition = definitionForRun(run)
    if (definition === null) {
      // No dispatch can start a stage of a workflow nobody has, and a skipped
      // message would leave the run `running` with an assignment nothing will
      // ever pick up. It is failed here, with the reason.
      return {
        status: 'failed',
        failure: failAssignment(assignment.id, definitionGone(run), 'system:dispatcher'),
      }
    }
    const declaredStage = stageById(definition.manifest, assignment.stageId)
    if (declaredStage === null) return { status: 'missing_stage' }
    const item = loadItem(assignment.workItemId)
    const stage = effectiveStage(declaredStage, assignment.agentProfile ?? item.agentProfile)
    // A stage runs only while its task is being worked on. Any other status
    // means the task moved on without this run, and starting would write into
    // a status nobody chose.
    if (item.status !== 'in_progress' && item.status !== 'awaiting_input') {
      return { status: 'item_not_runnable', reason: item.status }
    }

    const running = ro.updateAssignment({
      ...assignment,
      status: 'running',
      startedAt: assignment.startedAt ?? nowIso(),
    })
    // A later stage is told what the earlier ones produced; otherwise the
    // report stage would write a fresh answer instead of finishing this run's.
    const priorStages = ro.listAssignmentsForRun(run.id)
      .filter((entry) => entry.status === 'completed' && entry.id !== running.id)
      .map((entry) => ({ stageId: entry.stageId, report: entry.report }))
    // A chain edge may also carry data: when it names 'primary', the upstream
    // task's accepted/primary deliverable travels into this stage's brief.
    const priorWork = (repo?.listDependencies(item.id) ?? [])
      .filter((dependency) => (dependency.inputs ?? []).includes('primary'))
      .map((dependency) => {
        const upstream = ro.primaryArtifactForItem(dependency.depends_on_id)
        if (upstream === null) return null
        const body = artifactStore?.read(upstream.contentPath)
        if (body === null || body === undefined) return null
        const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body)
        return {
          workItemId: dependency.depends_on_id,
          title: dependency.title ?? null,
          uri: upstream.uri,
          content: text.slice(0, 6000),
          truncated: text.length > 6000,
        }
      })
      .filter(Boolean)

    // Instructions a person added while the task was running. They travel in
    // the stage brief; a command is consumed only after the runtime accepted
    // the assignment, so a failed start does not lose it.
    const pendingCommands = ro.listPendingCommands(item.id, run.id)
    // cwd, readable roots and network class resolved by the service from the
    // workspace policy and this task's explicit mounts. A run that owns a
    // worktree works inside it; the main working tree is not in its reach.
    const context = executionContext(item, run)
    // The stage runs under its grant's budget; the runtime enforces the tool
    // call ceiling while the turn is live and the completion path checks it
    // again. The grant snapshot is read here, next to the dispatch.
    const grant = ro.listGrantsForAssignment?.(running.id)?.[0] ?? null
    const budget = grant?.budget ?? { maxAttempts: 3, maxToolCalls: DEFAULT_MAX_TOOL_CALLS }
    // Which stage this is, so an adapter can tell the last one — the only one
    // whose changes are the delivery.
    const stageIndex = ro.listStageRuns(run.id).find((entry) => entry.stageId === assignment.stageId)?.stageIndex ?? 0
    const total = definition.manifest.stages.length
    const position = { index: stageIndex, total, last: stageIndex === total - 1 }
    const stageContext = context === null || context === undefined
      ? { position, budget }
      : { ...context, position, budget }
    // What the person handed the task. Text is loaded here, once, so an
    // adapter never has to open the artifact store itself.
    const attachments = loadAttachments(
      listAttachments(item.id),
      (entry) => artifactStore?.read(entry.contentPath) ?? null,
    )
    const sources = listSources(item.id)
    let sessionId = null
    // Set once the runtime has taken the assignment: from then on a failure
    // here is the ledger and the host disagreeing, not a stage that never
    // started.
    let handed = false
    try {
      const started = runtime.startAssignment({
        assignment: running,
        workItem: item,
        stage,
        priorStages,
        priorWork,
        attachments,
        sources,
        commands: pendingCommands,
        context: stageContext,
        emit: (event) => onRuntimeEvent({ ...event, assignmentId: running.id }),
      })
      handed = true
      sessionId = started?.sessionId ?? null
      // What this stage was handed, as metadata only. This is the receipt the
      // review question needs: not "what did it produce", but "what did it see".
      // The receipt, the commands it says were consumed and the stream entries
      // that show them are one fact, so they are written together: a crash
      // between them would leave a brief that claims an instruction nobody
      // consumed, or a consumed instruction with no trace of it.
      transaction(db, () => {
      append(item.id, 'assignment.context', {
        assignmentId: running.id,
        runId: run.id,
        stageId: stage.id,
        receipt: {
          instruction: {
            source: 'work_item.objective',
            chars: item.objective.length,
            hash: createHash('sha256').update(item.objective).digest('hex').slice(0, 12),
          },
          playbook: stage.playbook ?? null,
          principles: Array.isArray(stage.principles) ? [...stage.principles] : [],
          fanout: stage.fanout ?? null,
          priorStages: priorStages.map((entry) => entry.stageId),
          priorWork: priorWork.map((entry) => ({
            workItemId: entry.workItemId,
            uri: entry.uri,
            chars: entry.content.length,
            truncated: entry.truncated === true,
          })),
          commands: pendingCommands.map((command) => ({
            id: command.id,
            mode: command.mode,
            chars: command.body.length,
          })),
          attachments: attachments.map((entry) => ({
            name: entry.name,
            mime: entry.mime,
            size: entry.size,
            hash: entry.hash,
            chars: typeof entry.content === 'string' ? entry.content.length : 0,
          })),
          sources: sources.map((source) => ({
            id: source.id,
            connector: source.connector,
            title: source.title,
            uri: source.uri,
            chars: typeof source.note === 'string' ? source.note.length : 0,
          })),
          context: {
            cwd: displayPath(context?.cwd ?? null),
            readRoots: (context?.readRoots ?? []).map(displayPath),
            offLimits: (context?.offLimits ?? []).map(displayPath),
            network: context?.network ?? 'web-full',
            isolation: context?.isolation ?? { kind: 'none' },
            position,
          },
          // What the stage was handed, by volume. `prepared` is deliberately
          // the only state: a runtime that never confirms reading the prompt
          // must not produce a receipt that claims it was read.
          delivery: {
            state: 'prepared',
            transport: 'prompt',
            load: {
              instructionChars: item.objective.length,
              priorWorkChars: priorWork.reduce((sum, entry) => sum + entry.content.length, 0),
              commandChars: pendingCommands.reduce((sum, command) => sum + command.body.length, 0),
              totalChars: item.objective.length
                + priorWork.reduce((sum, entry) => sum + entry.content.length, 0)
                + pendingCommands.reduce((sum, command) => sum + command.body.length, 0),
            },
            truncated: priorWork.filter((entry) => entry.truncated === true).map((entry) => entry.uri),
            commandCount: pendingCommands.length,
          },
        },
      }, 'system:dispatcher')
      for (const command of pendingCommands) ro.consumeCommand(command.id)
      // A consumed command is now part of a stage's brief. Record it as the
      // person's instruction, in the run this stage belongs to — once, here,
      // rather than in every adapter that might send the brief.
      recordActivity(running, pendingCommands.map((command) => humanEntry(command.id, 'queue', command.body)))
      const latest = ro.getAssignment(running.id)
      if (latest !== null && latest.status !== 'completed' && latest.sessionId !== sessionId) {
        ro.updateAssignment({ ...latest, sessionId })
      }
      })
    } catch (error) {
      if (handed) {
        // The host is working on a stage the ledger is about to fail — the
        // receipt could not be written after the runtime took it. It is told
        // to stop first, so no work continues for an assignment nobody holds.
        cancelInHost(run.id, item.id, [running.id], 'system:dispatcher')
      }
      const failure = failAssignment(running.id, error, 'system:dispatcher')
      // The assignment is terminal now; retrying the dispatch would only repeat
      // the same failure, so the dispatcher is told to stop.
      return { status: 'failed', failure }
    }
    return { status: 'started', sessionId }
  }

  /**
   * A runtime event the handler could not apply. `emit` is a synchronous call
   * from an adapter that is still working, or is about to release the stage,
   * and nothing there is waiting for a throw: the assignment would stay
   * `running` with nothing holding it until the next restart. A stage that
   * reported its end is driven to `failed` through the failure path instead;
   * anything else is put on the run's stream and dropped.
   */
  function eventFailed(event, error, actor) {
    const type = event?.type ?? 'unknown'
    const detail = String(error?.message ?? error ?? 'unknown error')
    const message = `runtime event ${type} could not be applied: ${detail}`
    warn(`workbench: ${message}`)
    // The events a stage's outcome hangs on: its end, the artifact it
    // delivered, the approval it paused for. An adapter does not read what
    // `emit` answers, so a dropped approval would leave the stage running with
    // nothing to decide, and a dropped artifact a delivery nobody can review.
    // Progress and activity entries are notes, and losing one is not a stage
    // that failed.
    if (type === 'assignment.completed' || type === 'assignment.failed'
      || type === 'assignment.artifact' || type === 'assignment.approval_requested') {
      try {
        const assignment = ro.getAssignment(event?.assignmentId)
        if (assignment !== null && !TERMINAL_ASSIGNMENT.includes(assignment.status)) {
          return failAssignment(assignment.id, message, actor)
        }
        return { ignored: true, error: detail }
      } catch (failure) {
        // The failure path failed as well, so nothing more can be written for
        // this stage now. The row is left as it is for boot recovery to find,
        // and the stream says why — if the store can still take it.
        noteFailure(
          event?.assignmentId,
          `${message}; the stage could not be failed (${String(failure?.message ?? failure ?? 'unknown error')}) and is left for boot recovery`,
        )
        return { ignored: true, error: detail, stranded: true }
      }
    }
    noteFailure(event?.assignmentId, message)
    return { ignored: true, error: detail }
  }

  /** The run's stream is where this file puts what it cannot throw. */
  function noteFailure(assignmentId, message) {
    try {
      recordActivity(ro.getAssignment(assignmentId), [errorEntry(message)])
    } catch {
      // The store is what failed; there is nowhere else to put this.
    }
  }

  function onRuntimeEvent(event) {
    try {
      return handleRuntimeEvent(event)
    } catch (error) {
      return eventFailed(event, error, `runtime:${runtimeOf(event)}`)
    }
  }

  function handleRuntimeEvent(event) {
    const assignmentId = event.assignmentId
    const actor = `runtime:${runtimeOf(event)}`
    switch (event.type) {
      case 'assignment.progress': {
        const assignment = ro.getAssignment(assignmentId)
        if (assignment === null || TERMINAL_ASSIGNMENT.includes(assignment.status)) return { ignored: true }
        transaction(db, () => {
          ro.updateAssignment({
            ...assignment,
            checkpoint: {
              ...(assignment.checkpoint ?? {}),
              lastMessage: event.payload?.message ?? null,
              percent: event.payload?.percent ?? null,
              at: nowIso(),
            },
          })
          append(assignment.workItemId, 'assignment.progress', {
            assignmentId,
            message: event.payload?.message ?? null,
            percent: event.payload?.percent ?? null,
          }, actor)
          recordActivity(assignment, [progressEntry(event.payload?.message ?? '', event.payload?.percent ?? null)])
        })
        return { progress: true }
      }
      case 'assignment.completed':
        return completeStage(assignmentId, event.payload?.report ?? {}, actor)
      case 'assignment.failed':
        return failAssignment(assignmentId, event.payload?.error ?? 'runtime failed', actor)
      case 'assignment.approval_requested':
        return pauseForApproval({
          assignmentId,
          action: event.payload?.action ?? { type: 'unknown' },
          summary: event.payload?.summary,
        }, actor)
      case 'assignment.artifact': {
        const assignment = ro.getAssignment(assignmentId)
        // A stage that is over delivers nothing. An artifact that arrives
        // after the run was canceled would otherwise land in the review of
        // work a person stopped.
        if (assignment === null || TERMINAL_ASSIGNMENT.includes(assignment.status)) {
          return { ignored: true, reason: 'the assignment is not running' }
        }
        const body = String(event.payload?.artifact?.body ?? '')
        // The file goes to disk before the rows: a row that points at a file
        // nobody wrote is a broken artifact, and a file with no row is only
        // an orphan.
        const stored = artifactStore?.write(body)
        return transaction(db, () => {
          // Checked again inside the transaction: the run may have been
          // canceled while the file was being written.
          const current = ro.getAssignment(assignmentId)
          if (current === null || TERMINAL_ASSIGNMENT.includes(current.status)) {
            return { ignored: true, reason: 'the assignment is not running' }
          }
          const artifact = ro.createArtifact({
            workItemId: current.workItemId,
            workflowRunId: current.workflowRunId,
            assignmentId,
            uri: event.payload?.artifact?.uri ?? `workbench://assignment/${assignmentId}/artifact`,
            hash: stored?.hash ?? createHash('sha256').update(body).digest('hex'),
            mime: event.payload?.artifact?.mime ?? 'text/plain',
            size: stored?.size ?? Buffer.byteLength(body),
            contentPath: stored?.contentPath ?? null,
          })
          append(current.workItemId, 'artifact.created', {
            artifactId: artifact.id,
            assignmentId,
            uri: artifact.uri,
            mime: artifact.mime,
            size: artifact.size,
          }, actor)
          return { artifact }
        })
      }
      case 'assignment.activity': {
        const assignment = ro.getAssignment(assignmentId)
        if (assignment === null || TERMINAL_ASSIGNMENT.includes(assignment.status)) return { ignored: true }
        return { activity: recordActivity(assignment, event.payload?.entries) }
      }
      default:
        return { ignored: true, type: event.type }
    }
  }

  /**
   * Tell the host to stop assignments the ledger has already canceled. The
   * call is deliberately outside the transaction that wrote the ledger: it is
   * a foreign process's state, and a write lock is not held while it answers.
   * A host that refuses is recorded, so "canceled" is never mistaken for
   * "stopped" — the run's stream says which assignments may still be running.
   */
  function cancelInHost(runId, workItemId, assignmentIds, actor) {
    for (const assignmentId of assignmentIds) {
      try {
        runtime.cancel(assignmentId)
      } catch (error) {
        const message = String(error?.message ?? error ?? 'the runtime refused to stop the stage').slice(0, 500)
        try {
          append(workItemId, 'run.host_cancel_failed', { runId, assignmentId, error: message }, actor)
          appendActivity(db, {
            runId,
            workItemId,
            assignmentId,
            entries: [errorEntry(`the runtime did not stop this stage: ${message}`)],
          })
        } catch {
          // The ledger already says canceled; losing the note about the host
          // is not a reason to fail the pause or the cancel.
        }
      }
    }
  }

  /**
   * Pause stops the queue, not the world: the live assignment is canceled and
   * its grants revoked, the run becomes `paused`, and the WorkItem keeps its
   * status. Resume starts a fresh attempt of the unfinished stage from the
   * same checkpoint, so the old attempt stays in the table as evidence.
   */
  function pauseRun({ runId }, actor = 'human:local') {
    const paused = transaction(db, () => {
      const run = ro.getRun(runId)
      if (run === null) notFound('workflow run', runId)
      if (run.status !== 'running' && run.status !== 'waiting_approval') {
        conflict('only an active run can be paused', { status: run.status })
      }
      const live = ro.listAssignmentsForRun(runId)
        .filter((assignment) => !TERMINAL_ASSIGNMENT.includes(assignment.status))
      for (const assignment of live) {
        ro.updateAssignment({
          ...assignment, status: 'canceled', endedAt: nowIso(), error: 'run paused by you',
        })
        recordActivity(assignment, [systemEntry('canceled', { reason: 'run paused' })])
        governance.revokeGrantsForAssignment(assignment.id, actor)
      }
      const paused = ro.updateRun({
        ...run,
        status: 'paused',
        waitingReason: 'paused by you',
        checkpoint: { ...(run.checkpoint ?? {}), pausedAt: nowIso() },
      })
      append(run.workItemId, 'run.paused', { runId, canceledAssignments: live.length }, actor)
      return { run: paused, canceledAssignments: live.length, stopped: live.map((assignment) => assignment.id) }
    })
    cancelInHost(paused.run.id, paused.run.workItemId, paused.stopped, actor)
    return { run: paused.run, canceledAssignments: paused.canceledAssignments }
  }

  function resumeRun({ runId }, actor = 'human:local') {
    return transaction(db, () => {
      assertRuntimeAvailable()
      const run = ro.getRun(runId)
      if (run === null) notFound('workflow run', runId)
      if (run.status !== 'paused') conflict('only a paused run can be resumed', { status: run.status })
      // One run of a task executes at a time. Another one that is already
      // running would write the same task's evidence and deliver a second
      // primary beside this one's.
      const other = ro.listRunsForItem(run.workItemId).find((entry) => entry.id !== run.id
        && (entry.status === 'running' || entry.status === 'waiting_approval'))
      if (other !== undefined) {
        conflict('another run of this task is active', { runId: other.id, status: other.status })
      }
      const definition = definitionFor(run.definitionId)
      if (definition === null) conflict('workflow definition is no longer loaded', { id: run.definitionId })
      const item = loadItem(run.workItemId)
      if (item.status !== 'in_progress') {
        conflict('the task is not in progress, so the run cannot resume', { status: item.status })
      }
      const stageRun = ro.listStageRuns(run.id).find((stage) => stage.status !== 'completed')
      if (stageRun === undefined) {
        // Paused before its first stage existed: its workspace was still being
        // prepared. There is nothing to resume but that preparation.
        const resumed = ro.updateRun({
          ...run,
          status: 'running',
          waitingReason: null,
          checkpoint: { ...(run.checkpoint ?? {}), resumedAt: nowIso() },
        })
        const event = append(run.workItemId, 'run.resumed', {
          runId, assignmentId: null, stageId: null, preparing: true,
        }, actor)
        const next = continueWithoutStages({ run: resumed, definition, item, actor, eventId: event.id })
        return { run: resumed, assignment: next.assignment, stage: next.stage, preparing: next.preparing }
      }
      const declared = stageById(definition.manifest, stageRun.stageId)
      if (declared === null) conflict('stage is not in the workflow definition', { stageId: stageRun.stageId })
      const stage = effectiveStage(declared, item.agentProfile)
      const previous = ro.listAssignmentsForRun(run.id)
        .filter((assignment) => assignment.stageId === declared.id)
        .at(-1)
      assertAttemptBudget(run.id, declared.id)
      const assignment = ro.createAssignment({
        workflowRunId: run.id,
        workItemId: run.workItemId,
        agentProfile: stage.agentProfile,
        stageId: declared.id,
        checkpoint: previous?.checkpoint ?? undefined,
      })
      ro.updateStageRun({ ...stageRun, status: 'running', assignmentId: assignment.id, endedAt: null })
      governance.createGrant({ workItem: item, assignment, stage, actor })
      const resumed = ro.updateRun({
        ...run,
        status: 'running',
        waitingReason: null,
        checkpoint: { ...(run.checkpoint ?? {}), resumedAt: nowIso() },
      })
      const event = append(run.workItemId, 'run.resumed', {
        runId, assignmentId: assignment.id, stageId: stage.id, attempt: assignment.attempt,
      }, actor)
      enqueueOutbox({
        eventId: event.id,
        kind: 'assignment.dispatch',
        payload: { assignmentId: assignment.id, workItemId: run.workItemId, runId: run.id },
        idempotencyKey: `assignment.dispatch:${assignment.id}`,
      })
      return { run: resumed, assignment, stage: stage.id }
    })
  }

  /**
   * Retry the stage that failed, from the same run and the same checkpoint.
   * The failed attempt stays in the table as evidence; the new attempt gets a
   * higher attempt number, a fresh grant, and one new dispatch message.
   */
  function retryRun({ runId }, actor = 'human:local') {
    return transaction(db, () => {
      assertRuntimeAvailable()
      const run = ro.getRun(runId)
      if (run === null) notFound('workflow run', runId)
      if (run.status !== 'blocked') {
        conflict('only a blocked run can be retried', { status: run.status })
      }
      // A retry executes, so it is refused while another run of the task is
      // executing or paused on the way to it.
      const other = ro.listRunsForItem(run.workItemId).find((entry) => entry.id !== run.id
        && (entry.status === 'running' || entry.status === 'waiting_approval' || entry.status === 'paused'))
      if (other !== undefined) {
        conflict('another run of this task is active', { runId: other.id, status: other.status })
      }
      const definition = definitionFor(run.definitionId)
      if (definition === null) conflict('workflow definition is no longer loaded', { id: run.definitionId })
      const failedStage = ro.listStageRuns(run.id).find((stage) => stage.status !== 'completed')
      if (failedStage === undefined) {
        const workspace = ro.getRunWorkspace(run.id)
        if (workspace === null || run.isolation?.kind !== 'worktree') {
          conflict('every stage of this run is already complete')
        }
        // Blocked before its first stage: the preparation, or the setup script
        // it runs, failed. The retry is that step — not a stage that never ran.
        const item = loadItem(run.workItemId)
        if (!['blocked', 'awaiting_input', 'in_progress'].includes(item.status)) {
          conflict('the task is not in a state that can retry a run', { status: item.status })
        }
        const resumed = ro.updateRun({
          ...run,
          status: 'running',
          waitingReason: null,
          checkpoint: { ...(run.checkpoint ?? {}), retriedAt: nowIso() },
        })
        let current = item
        if (item.status !== 'in_progress') {
          current = applyTransition(item, 'in_progress', {
            reason: `run ${run.id} retried at workspace preparation`,
            actor,
            patch: { activeWorkflowRunId: run.id },
          })
        }
        const event = append(run.workItemId, 'run.retried', {
          runId: run.id, assignmentId: null, stageId: null, preparing: true,
        }, actor)
        const next = continueWithoutStages({ run: resumed, definition, item: current, actor, eventId: event.id })
        return {
          run: resumed, assignment: next.assignment, stage: next.stage, item: current, preparing: next.preparing,
        }
      }
      const declared = stageById(definition.manifest, failedStage.stageId)
      if (declared === null) conflict('stage is not in the workflow definition', { stageId: failedStage.stageId })
      const item = loadItem(run.workItemId)
      if (!['blocked', 'awaiting_input', 'in_progress'].includes(item.status)) {
        conflict('the task is not in a state that can retry a run', { status: item.status })
      }
      const stage = effectiveStage(declared, item.agentProfile)
      const previous = ro.listAssignmentsForRun(run.id)
        .filter((assignment) => assignment.stageId === declared.id)
        .at(-1)
      assertAttemptBudget(run.id, declared.id)
      const assignment = ro.createAssignment({
        workflowRunId: run.id,
        workItemId: run.workItemId,
        agentProfile: stage.agentProfile,
        stageId: declared.id,
        checkpoint: previous?.checkpoint ?? undefined,
      })
      ro.updateStageRun({
        ...failedStage,
        status: 'running',
        assignmentId: assignment.id,
        endedAt: null,
        checkpoint: null,
      })
      governance.createGrant({ workItem: item, assignment, stage, actor })
      const resumed = ro.updateRun({
        ...run,
        status: 'running',
        waitingReason: null,
        checkpoint: { ...(run.checkpoint ?? {}), retriedAt: nowIso() },
      })
      let current = item
      if (item.status !== 'in_progress') {
        current = applyTransition(item, 'in_progress', {
          reason: `run ${run.id} retried at ${stage.id}`,
          actor,
          patch: { activeWorkflowRunId: run.id },
        })
      } else if (item.activeWorkflowRunId !== run.id) {
        current = patchItem(item, { activeWorkflowRunId: run.id }, { actor })
      }
      const event = append(run.workItemId, 'run.retried', {
        runId,
        assignmentId: assignment.id,
        stageId: stage.id,
        attempt: assignment.attempt,
        previousAssignmentId: previous?.id ?? null,
      }, actor)
      enqueueOutbox({
        eventId: event.id,
        kind: 'assignment.dispatch',
        payload: { assignmentId: assignment.id, workItemId: run.workItemId, runId: run.id },
        idempotencyKey: `assignment.dispatch:${assignment.id}`,
      })
      return { run: resumed, assignment, stage: stage.id, item: current }
    })
  }

  function cancelRun({ runId }, actor = 'human:local') {
    const canceled = transaction(db, () => {
      const run = ro.getRun(runId)
      if (run === null) notFound('workflow run', runId)
      if (run.status === 'completed' || run.status === 'canceled') {
        conflict('run is already finished', { status: run.status })
      }
      const live = ro.listAssignmentsForRun(runId)
        .filter((assignment) => !TERMINAL_ASSIGNMENT.includes(assignment.status))
      for (const assignment of live) {
        ro.updateAssignment({ ...assignment, status: 'canceled', endedAt: nowIso(), error: 'run canceled' })
        recordActivity(assignment, [systemEntry('canceled', { reason: 'run canceled' })])
        governance.revokeGrantsForAssignment(assignment.id, actor)
      }
      ro.updateRun({ ...run, status: 'canceled', waitingReason: null })
      const item = loadItem(run.workItemId)
      if (['in_progress', 'awaiting_input', 'awaiting_review'].includes(item.status)) {
        applyTransition(item, 'blocked', {
          waitingReason: 'run canceled',
          reason: `run ${runId} canceled`,
          actor,
          patch: { activeWorkflowRunId: null },
        })
      }
      append(run.workItemId, 'run.canceled', { runId, assignments: live.length }, actor)
      // A canceled run's worktree goes away with it: nothing will work in it
      // again. What a person still needs — accepted changes that are not on a
      // branch yet, a commit that failed — is held back by the cleanup itself;
      // what the run had changed and nobody committed is put on the run's
      // branch before the worktree is removed.
      const workspace = ro.getRunWorkspace(runId)
      if (workspace !== null && workspace.status !== 'removed') {
        const requested = append(run.workItemId, 'run.workspace_cleanup_requested', {
          runId, path: workspace.path, reason: 'run_canceled',
        }, actor)
        queueWorkspace('workspace.cleanup', runId, run.workItemId, requested.id)
      }
      return { run: ro.getRun(runId), canceledAssignments: live.length, stopped: live.map((assignment) => assignment.id) }
    })
    cancelInHost(canceled.run.id, canceled.run.workItemId, canceled.stopped, actor)
    return { run: canceled.run, canceledAssignments: canceled.canceledAssignments }
  }

  /**
   * Boot recovery: a live assignment the runtime no longer holds is lost.
   * A new attempt continues from the last checkpoint — the WorkItem id does
   * not change, and the old attempt stays in the table as evidence.
   */
  function recover({ staleMs = 0, actor = 'system:recovery' } = {}) {
    // An adapter that cannot answer is not an adapter that holds nothing. The
    // question recovery asks — "is this stage still running?" — has no answer
    // while the configured runtime is unavailable, so nothing is marked lost;
    // the next start, with the runtime back, asks again.
    const status = runtime.status()
    if (!status.available) {
      return { recovered: [], scanned: 0, reason: 'runtime_unavailable', runtime: status.name, detail: status.reason }
    }
    // What the runtime still holds is asked before the write lock is taken: a
    // host call has no business inside a transaction. An assignment that
    // changed after it was read is left alone below, so a dispatch that
    // happened in between is not mistaken for a stage nobody holds.
    const held = new Set(runtime.pending())
    const live = ro.listLiveAssignments()
    return transaction(db, () => {
      const recovered = []
      for (const seen of live) {
        const assignment = ro.getAssignment(seen.id)
        if (assignment === null || assignment.status !== seen.status
          || assignment.updatedAt !== seen.updatedAt) continue
        if (TERMINAL_ASSIGNMENT.includes(assignment.status)) continue
        // An assignment waiting on a human is not lost: nothing is holding it.
        if (assignment.status === 'waiting_approval') continue
        if (held.has(assignment.id)) continue
        if (staleMs > 0) {
          // The newest sign of life, not the start: an assignment that was
          // updated a moment ago is being worked on, however long ago it began.
          const lastSeen = Date.parse(assignment.updatedAt ?? assignment.startedAt ?? assignment.createdAt)
          if (Number.isFinite(lastSeen) && Date.now() - lastSeen < staleMs) continue
        }
        const run = ro.getRun(assignment.workflowRunId)
        if (run === null || (run.status !== 'running' && run.status !== 'waiting_approval')) continue
        const definition = definitionForRun(run)
        if (definition === null) {
          // Nothing can replace a stage of a workflow nobody has. The lost
          // assignment is failed here so the run and its task stop with the
          // reason, instead of waiting for a recovery that would skip them
          // again.
          failAssignment(assignment.id, definitionGone(run), actor)
          recovered.push({ previous: assignment.id, definitionMissing: true })
          continue
        }
        const stage = stageById(definition.manifest, assignment.stageId)
        if (stage === null) continue
        ro.updateAssignment({
          ...assignment,
          status: 'lost',
          error: 'runtime no longer holds this assignment',
          endedAt: nowIso(),
        })
        recordActivity(assignment, [systemEntry('lost')])
        governance.revokeGrantsForAssignment(assignment.id, actor)
        const budget = budgetForAttempt(run.id, stage.id)
        if (budget.nextAttempt > budget.maxAttempts) {
          const message = `attempt budget exhausted for stage ${stage.id}: ${budget.maxAttempts} attempts used`
          ro.updateRun({ ...run, status: 'blocked', waitingReason: message })
          append(assignment.workItemId, 'run.blocked_budget', {
            runId: run.id,
            assignmentId: assignment.id,
            stageId: stage.id,
            attempts: budget.nextAttempt - 1,
            maxAttempts: budget.maxAttempts,
          }, actor)
          const item = loadItem(assignment.workItemId)
          if (item.status === 'in_progress') {
            applyTransition(item, 'blocked', { waitingReason: message, reason: 'stage attempt budget exhausted', actor })
          }
          recovered.push({ previous: assignment.id, budgetExhausted: true })
          continue
        }
        const owner = loadItem(assignment.workItemId)
        const replacementStage = effectiveStage(stage, owner.agentProfile)
        const replacement = ro.createAssignment({
          workflowRunId: run.id,
          workItemId: assignment.workItemId,
          agentProfile: replacementStage.agentProfile,
          stageId: stage.id,
          checkpoint: assignment.checkpoint,
        })
        const stageRun = ro.listStageRuns(run.id).find((entry) => entry.stageId === stage.id)
        if (stageRun !== undefined) {
          ro.updateStageRun({ ...stageRun, status: 'running', assignmentId: replacement.id, endedAt: null })
        }
        governance.createGrant({
          workItem: owner, assignment: replacement, stage: replacementStage, actor,
        })
        const event = append(assignment.workItemId, 'assignment.recovered', {
          previousAssignmentId: assignment.id,
          assignmentId: replacement.id,
          runId: run.id,
          attempt: replacement.attempt,
        }, actor)
        enqueueOutbox({
          eventId: event.id,
          kind: 'assignment.dispatch',
          payload: { assignmentId: replacement.id, workItemId: assignment.workItemId, runId: run.id },
          idempotencyKey: `assignment.dispatch:${replacement.id}`,
        })
        recovered.push({ previous: assignment.id, replacement: replacement.id })
      }
      return { recovered, scanned: live.length }
    })
  }

  /** Stage durations for the run timeline. Missing timestamps stay null. */
  function timelineFor(run, stages, assignments) {
    return stages.map((stage) => {
      const assignment = assignments.find((entry) => entry.id === stage.assignmentId)
        ?? assignments.filter((entry) => entry.stageId === stage.stageId).at(-1)
        ?? null
      const startedAt = stage.startedAt ?? assignment?.startedAt ?? assignment?.createdAt ?? null
      const endedAt = stage.endedAt ?? assignment?.endedAt ?? null
      const startedMs = startedAt === null ? NaN : Date.parse(startedAt)
      const endedMs = endedAt === null ? NaN : Date.parse(endedAt)
      const report = assignment?.report ?? null
      return {
        stageId: stage.stageId,
        stageIndex: stage.stageIndex,
        status: stage.status,
        assignmentId: assignment?.id ?? null,
        agentProfile: assignment?.agentProfile ?? null,
        attempt: assignment?.attempt ?? null,
        startedAt,
        endedAt,
        durationMs: Number.isFinite(startedMs) && Number.isFinite(endedMs)
          ? Math.max(0, endedMs - startedMs)
          : null,
        // The model the host ran, as it reported it. Which route chose it is a
        // separate fact, and a stage that named neither has neither.
        model: report?.model ?? report?.modelSelection ?? null,
        modelRoute: report?.modelRoute ?? null,
        modelRouteSource: report?.modelRouteSource ?? null,
        toolCalls: report?.toolCalls ?? null,
        fanout: report?.fanout ?? null,
      }
    })
  }

  /** The latest assignment.context event per assignment for this run. */
  function receiptsFor(run) {
    const events = repo?.listEventsFor(run.workItemId, 500) ?? []
    const byAssignment = new Map()
    for (const event of events) {
      if (event.type !== 'assignment.context' || event.payload?.runId !== run.id) continue
      const assignmentId = event.payload?.assignmentId
      if (typeof assignmentId !== 'string' || byAssignment.has(assignmentId)) continue
      byAssignment.set(assignmentId, {
        assignmentId,
        stageId: event.payload?.stageId ?? null,
        recordedAt: event.occurredAt,
        ...event.payload?.receipt,
      })
    }
    return [...byAssignment.values()]
  }

  /**
   * Create the run's worktree and start its first stage. This is the one place
   * a stage is created by something other than a stage finishing, and it runs
   * outside any transaction: git is an external process, and no transaction is
   * held open while it works. The row that says "ready" and the first stage are
   * written together, so a crash cannot leave a prepared run with no stage.
   */
  async function prepareWorkspace(runId, actor = 'system:dispatcher') {
    const run = ro.getRun(runId)
    if (run === null) return { status: 'missing_run' }
    const workspace = ro.getRunWorkspace(runId)
    if (workspace === null) return { status: 'not_needed' }
    if (workspace.status !== 'creating') return { status: `workspace_${workspace.status}` }
    if (run.status !== 'running') return { status: `run_${run.status}` }
    const definition = definitionFor(run.definitionId)
    if (definition === null) conflict('workflow definition is no longer loaded', { id: run.definitionId })
    const item = loadItem(run.workItemId)
    const scripts = workspacePolicy()?.scripts ?? {}
    // A read-only run reads a snapshot: the repository as it is at the commit
    // it starts from. Nothing is written to it, so no setup script runs in
    // it and no earlier run is a base for it.
    const snapshot = run.isolation?.kind === 'snapshot'
    // A rework run starts from the last accepted state: the newest run whose
    // changes were committed to its branch, when that branch has moved past
    // its own base. A run that was sent back keeps its worktree and is not a
    // base; neither is one whose commit failed. What a sent-back run left is
    // not lost, though: it is carried into this worktree below.
    let previous = snapshot ? null : ro.listRunWorkspacesForItem(item.id)
      .filter((entry) => entry.runId !== runId && entry.status === 'committed')
      .at(-1) ?? null
    // A run that an upstream task's acceptance released starts from that
    // task's accepted work: the tip of the upstream run's branch, once the
    // commit that acceptance queued has landed on it. The acceptance and the
    // release happen in the same moment, so the preparation can get here
    // before that commit — the upstream worktree is still `ready`, and the
    // main branch does not have the commit either. Starting from either would
    // leave this run without the changes it depends on, so it waits for the
    // commit; the dispatcher retries it. A commit that failed is waited for
    // too, until the attempts run out and the run degrades to read-only with
    // the reason on the record.
    //
    // Two accepted upstreams are two branches, and a run starts from one: with
    // more than one it starts from the main branch, as it always did, and the
    // person merges them.
    if (!snapshot && previous === null) {
      const upstreams = repo.listDependenciesForItems([item.id])
        .filter((edge) => edge.work_item_id === item.id && (edge.gate ?? 'completed') !== 'artifact')
        .map((edge) => {
          const entries = ro.listRunWorkspacesForItem(edge.depends_on_id)
          const held = entries
            .map((entry) => ({ entry, hold: workspaceHold(ro.getRun(entry.runId), entry) }))
            .find(({ hold }) => hold !== null)
          const committed = entries.filter((entry) => entry.status === 'committed').at(-1)
          return held ?? (committed === undefined ? null : { entry: committed, hold: null })
        })
        .filter((upstream) => upstream !== null)
      if (upstreams.length === 1) {
        const { entry, hold } = upstreams[0]
        if (hold !== null) {
          return {
            status: 'commit_pending',
            reason: `waiting for the commit of run ${entry.runId}: ${hold.reason}`,
          }
        }
        previous = entry
      }
    }
    const scriptOutput = (phase) => (chunk) => {
      appendActivity(db, {
        runId,
        workItemId: item.id,
        entries: [scriptEntry({ phase, stream: chunk.stream, text: chunk.text })],
      })
    }
    // The setup script belongs to the creation of the worktree. A worktree
    // that is being reused — a retry after something else failed, a
    // preparation the last process never finished — keeps the setup it
    // already has; a script that failed or never ran is tried again.
    const setupDone = workspace.setup?.ok === true
    const setupAgain = !setupDone
    let base
    let prepared
    try {
      base = await workspaces.baseFor({
        repoRoot: workspace.repoRoot,
        previousBranch: previous?.branch ?? null,
        previousBaseCommit: previous?.baseCommit ?? null,
      })
      prepared = await workspaces.prepare({
        repoRoot: workspace.repoRoot,
        runId,
        taskId: item.id,
        base: base.base,
        setup: snapshot ? undefined : scripts.setup,
        setupAgain: snapshot ? false : setupAgain,
        envPassthrough: scripts.envPassthrough,
        onOutput: scriptOutput('setup'),
        detach: snapshot,
      })
    } catch (error) {
      if (snapshot) {
        // A read-only run does not stop because it could not have a snapshot:
        // it reads the checkout as it did before, and says why.
        return degradeWorkspace(runId, 'snapshot_unavailable', error?.message ?? String(error), actor)
      }
      // Nothing a retry does would turn this directory into a repository with
      // commits, or put git on this machine, so the run degrades now instead
      // of after five attempts.
      if (error?.code === 'NOT_A_REPO' || error?.code === 'NO_COMMITS' || error?.code === 'ENOENT') {
        return degradeWorkspace(
          runId,
          error.code === 'NOT_A_REPO' ? 'not_a_repo' : error.code === 'NO_COMMITS' ? 'no_commits' : 'git_unavailable',
          error.message,
          actor,
        )
      }
      throw error
    }
    if (prepared.setup !== null && prepared.setup.ok !== true) {
      // A setup script that failed is a fact about the project, not a hiccup:
      // the run stops and says so, with the exit code, instead of sending a
      // stage into a half-installed worktree.
      const detail = prepared.setup.timedOut
        ? `setup script timed out after ${prepared.setup.durationMs} ms`
        : `setup script failed with exit code ${prepared.setup.code ?? prepared.setup.signal}`
      const stopped = transaction(db, () => {
        const current = ro.getRun(runId)
        if (current === null || current.status !== 'running') return false
        transitionWorkspace(runId, 'failed', {
          baseCommit: prepared.baseCommit, setup: prepared.setup, error: detail,
        })
        ro.updateRun({
          ...current,
          status: 'blocked',
          waitingReason: detail,
          checkpoint: { ...(current.checkpoint ?? {}), blockedAt: nowIso() },
        })
        const fresh = loadItem(item.id)
        if (fresh.status === 'in_progress' || fresh.status === 'awaiting_input') {
          applyTransition(fresh, 'blocked', {
            waitingReason: detail,
            reason: `run ${runId} blocked: ${detail}`,
            actor,
          })
        }
        append(item.id, 'run.workspace_failed', {
          runId, reason: 'setup_failed', detail, exitCode: prepared.setup.code ?? null,
        }, actor)
        appendActivity(db, {
          runId, workItemId: item.id, entries: [systemEntry('workspace_failed', { reason: 'setup_failed', detail })],
        })
        return true
      })
      return stopped ? { status: 'blocked', reason: detail } : { status: 'run_not_running' }
    }
    // Work a person sent back is not thrown away. The last run of this task
    // still has its worktree, and its delivery is the one that was sent back:
    // this run's worktree starts with what that worktree holds, as uncommitted
    // changes of its own. A worktree that is being reused already has whatever
    // was carried into it.
    let carried = null
    if (!snapshot && prepared.reused !== true) {
      const earlier = ro.listRunWorkspacesForItem(item.id).filter((entry) => entry.runId !== runId).at(-1) ?? null
      const primary = ro.primaryArtifactForItem(item.id)
      const sentBack = earlier !== null && earlier.status === 'ready'
        && primary !== null && primary.workflowRunId === earlier.runId && primary.reviewStatus === 'changes_requested'
        ? earlier
        : null
      if (sentBack !== null) {
        let result
        try {
          result = await workspaces.carry({
            repoRoot: workspace.repoRoot,
            from: sentBack.path,
            fromBase: sentBack.baseCommit,
            to: prepared.path,
          })
        } catch (error) {
          result = { carried: false, files: 0, reason: 'failed', detail: error?.message ?? String(error) }
        }
        // A worktree with nothing in it is no news.
        if (result?.reason !== 'nothing') carried = { from: sentBack, ...result }
      }
    }
    const started = transaction(db, () => {
      const current = ro.getRun(runId)
      if (current === null || current.status !== 'running') return null
      // What this attempt did to the worktree: a script that ran, or — when a
      // worktree with a successful setup was reused — nothing at all.
      const setup = prepared.setup ?? (setupAgain ? null : workspace.setup)
      const setupReused = prepared.setup === null && setupDone
      if (carried !== null) {
        append(item.id, 'run.workspace_carried', {
          runId,
          fromRunId: carried.from.runId,
          fromPath: carried.from.path,
          carried: carried.carried,
          files: carried.files,
          reason: carried.reason ?? null,
          detail: carried.detail ?? null,
        }, actor)
        appendActivity(db, {
          runId,
          workItemId: item.id,
          entries: [systemEntry(carried.carried ? 'workspace_carried' : 'workspace_carry_failed', {
            fromRunId: carried.from.runId,
            files: carried.files,
            reason: carried.reason ?? null,
            detail: carried.detail ?? null,
          })],
        })
      }
      transitionWorkspace(runId, 'ready', {
        baseCommit: prepared.baseCommit, setup, error: null,
      })
      append(item.id, 'run.workspace_ready', {
        runId,
        kind: run.isolation?.kind ?? 'worktree',
        path: prepared.path,
        branch: prepared.branch,
        baseCommit: prepared.baseCommit,
        base: base.source,
        reused: prepared.reused,
        setup: prepared.setup,
        setupReused,
      }, actor)
      appendActivity(db, {
        runId,
        workItemId: item.id,
        entries: [systemEntry(snapshot ? 'snapshot_ready' : 'workspace_ready', {
          branch: prepared.branch,
          baseCommit: prepared.baseCommit,
          base: base.source,
          setup: prepared.setup === null ? (setupReused ? 'reused' : null) : 'ok',
        })],
      })
      return startStage({ run: current, definition, index: 0, item: loadItem(item.id), actor })
    })
    if (started === null) return { status: 'run_not_running' }
    return { status: 'ready', stage: started.stage.id, assignment: started.assignment }
  }

  /**
   * A run that asked for a worktree and could not have one runs read-only
   * instead. Its stages get no write or command tools and their briefs say
   * why, so a task routed to a writable workflow by a keyword still produces
   * an analysis rather than stopping.
   */
  function degradeWorkspace(runId, reason, detail, actor = 'system:dispatcher') {
    const note = detail === null || detail === undefined ? null : String(detail).slice(0, 500)
    return transaction(db, () => {
      const run = ro.getRun(runId)
      const workspace = ro.getRunWorkspace(runId)
      if (run === null || workspace === null) return { status: 'missing_run' }
      if (run.isolation?.kind !== 'worktree' && run.isolation?.kind !== 'snapshot') return { status: 'already_degraded' }
      const definition = definitionFor(run.definitionId)
      if (definition === null) conflict('workflow definition is no longer loaded', { id: run.definitionId })
      const isolation = { kind: 'none', degraded: ['edit', 'execute'], reason, detail: note }
      transitionWorkspace(runId, 'failed', { error: note ?? reason })
      const degraded = ro.updateRun({ ...run, isolation })
      append(run.workItemId, 'run.workspace_failed', { runId, reason, detail: note }, actor)
      appendActivity(db, {
        runId, workItemId: run.workItemId, entries: [systemEntry('workspace_failed', { reason, detail: note })],
      })
      let stage = null
      if (run.status === 'running' && ro.listStageRuns(runId).length === 0) {
        stage = startStage({ run: degraded, definition, index: 0, item: loadItem(run.workItemId), actor })
      }
      return { status: 'degraded', isolation, stage: stage?.stage.id ?? null }
    })
  }

  /**
   * Accepted work that is not on a branch yet. The worktree holds the only
   * copy, so nothing may delete it until a person says so. `commit_failed`
   * needs a person; `uncommitted_accepted` only needs the commit to run.
   */
  function workspaceHold(run, workspace) {
    if (run === null || workspace === null) return null
    // A snapshot holds nothing anyone could commit.
    if (run.isolation?.kind === 'snapshot') return null
    if (workspace.status === 'commit_failed') {
      const detail = workspace.error === null ? '' : `: ${workspace.error}`
      return { status: 'commit_failed', reason: `the commit failed${detail}` }
    }
    if (workspace.status !== 'ready') return null
    // The item's primary is what a review decides on. It is this run's own
    // delivery only while this run produced it: a run that was sent back has
    // nothing accepted in its worktree, whatever happened to later runs.
    const primary = ro.primaryArtifactForItem(run.workItemId)
    if (primary !== null && primary.workflowRunId === run.id && primary.reviewStatus === 'accepted') {
      return {
        status: 'uncommitted_accepted',
        reason: 'the deliverable is accepted but its changes are not committed yet',
      }
    }
    return null
  }

  /** What keeps a run's worktree from being deleted, if anything. */
  function workspaceHoldFor(runId) {
    return workspaceHold(ro.getRun(runId), ro.getRunWorkspace(runId))
  }

  /**
   * The commit used up its attempts (or failed in a way no retry fixes). The
   * worktree keeps the accepted changes; the state says so until a person
   * retries the commit or gives the worktree up.
   */
  function markCommitFailed(runId, detail, actor = 'system:dispatcher') {
    return transaction(db, () => {
      const run = ro.getRun(runId)
      if (run === null) return { status: 'missing_run' }
      const workspace = ro.getRunWorkspace(runId)
      if (workspace === null || workspace.status !== 'ready') {
        return { status: 'unchanged', workspaceStatus: workspace?.status ?? null }
      }
      const message = String(detail ?? 'commit failed').slice(0, 500)
      const failed = transitionWorkspace(runId, 'commit_failed', { error: message })
      append(run.workItemId, 'run.workspace_commit_failed', {
        runId, branch: workspace.branch, detail: message,
      }, actor)
      appendActivity(db, {
        runId,
        workItemId: run.workItemId,
        entries: [errorEntry(`commit failed: ${message}`)],
      })
      return { status: 'commit_failed', workspace: failed }
    })
  }

  /**
   * Put a workspace whose commit failed back in line. A fresh outbox row: the
   * old one is terminal, and its idempotency key names the request that
   * already ran.
   */
  function retryWorkspaceCommit({ runId }, actor = 'human:local') {
    return transaction(db, () => {
      const run = ro.getRun(runId)
      if (run === null) notFound('workflow run', runId)
      const workspace = ro.getRunWorkspace(runId)
      if (workspace === null) notFound('run workspace', runId)
      if (workspace.status !== 'commit_failed') {
        conflict('only a workspace whose commit failed can be retried', { status: workspace.status })
      }
      const item = loadItem(run.workItemId)
      const primary = ro.primaryArtifactForItem(item.id)
      const accepted = primary !== null && primary.reviewStatus === 'accepted'
      // A canceled run's worktree is held for another reason: the changes it
      // could not put on its branch. There is no acceptance to check — the
      // retry is the rescue, and it runs as the cleanup it was part of. So is
      // any other run's worktree whose removal was stopped for the same
      // reason, and the last failure on record says which kind of hold this is.
      const lastFailure = repo.listEventsFor(item.id, 200).find((entry) =>
        (entry.type === 'run.workspace_rescue_failed' || entry.type === 'run.workspace_commit_failed')
        && entry.payload?.runId === run.id)
      const rescue = !accepted && (run.status === 'canceled' || lastFailure?.type === 'run.workspace_rescue_failed')
      if (!accepted && !rescue) {
        conflict('the deliverable is no longer accepted, so there is nothing to commit')
      }
      transitionWorkspace(runId, 'ready', { error: null })
      // The dead row is closed as superseded, so the outbox does not keep
      // showing a failure that has just been put right.
      const dead = ro.getOutboxByKey(`workspace.commit:${runId}`)
      if (dead !== null && dead.status === 'failed') {
        ro.markOutboxSkipped(dead.id, 'superseded: the commit was retried by hand')
      }
      const requested = append(item.id, 'run.workspace_commit_retried', {
        runId, branch: workspace.branch, rescue,
      }, actor)
      const outboxId = rescue
        ? queueWorkspace('workspace.cleanup', runId, item.id, requested.id)
        : enqueueOutbox({
          eventId: requested.id,
          kind: 'workspace.commit',
          payload: { runId, workItemId: item.id },
          idempotencyKey: `workspace.commit:${runId}:${requested.id}`,
        })
      return { queued: true, outboxId, rescue, workspace: ro.getRunWorkspace(runId) }
    })
  }

  /**
   * Commit what an accepted run left in its worktree to the run's own branch.
   * Accepting is not merging: nothing is pushed, and the branch stays local
   * until a person merges it. The repository's hooks run and its signing
   * configuration is honoured — this is a commit made on a person's behalf,
   * and it has to pass the same gates as theirs.
   */
  /**
   * The tree of the diff this run's last stage produced — the one a review
   * decided on. Null when the run recorded no diff (or one from before trees
   * were recorded): then there is nothing to compare a commit with.
   */
  function reviewedTree(runId) {
    const artifact = ro.getRunArtifact(runId, 'diff.json')
    if (artifact === null) return null
    const body = artifactStore?.read(artifact.contentPath)
    if (body === null || body === undefined) return null
    try {
      const tree = JSON.parse(String(body))?.tree
      return typeof tree === 'string' && TREE_HASH.test(tree) ? tree : null
    } catch {
      return null
    }
  }

  async function commitWorkspace(runId, actor = 'system:dispatcher') {
    const run = ro.getRun(runId)
    if (run === null) return { status: 'missing_run' }
    const workspace = ro.getRunWorkspace(runId)
    if (workspace === null) return { status: 'not_needed' }
    if (run.isolation?.kind === 'snapshot') return { status: 'not_needed' }
    if (workspace.status === 'committed') return { status: 'already_committed' }
    if (workspace.status !== 'ready') return { status: `workspace_${workspace.status}` }
    const item = loadItem(run.workItemId)
    // The commit follows the acceptance. A deliverable that was sent back
    // after the commit was queued is not committed after all.
    const primary = ro.primaryArtifactForItem(item.id)
    if (primary === null || primary.reviewStatus !== 'accepted') {
      return { status: 'not_accepted', reason: 'the deliverable is not accepted' }
    }
    const message = `workbench: ${item.title} (run ${run.id})`
    // What gets committed is what was reviewed: a worktree that changed after
    // the diff was taken is refused, and the refusal needs a person.
    const expectedTree = reviewedTree(run.id)
    const committed = await workspaces.commit({
      repoRoot: workspace.repoRoot,
      path: workspace.path,
      message,
      expectedTree,
    })
    transaction(db, () => {
      const current = ro.getRunWorkspace(runId)
      if (current === null) return
      const commit = committed.sha === null ? null : { sha: committed.sha, message, at: nowIso() }
      transitionWorkspace(runId, 'committed', { commit, error: null })
      append(item.id, 'run.workspace_committed', {
        runId, branch: current.branch, sha: committed.sha, reason: committed.reason ?? null,
        tree: expectedTree,
      }, actor)
      appendActivity(db, {
        runId,
        workItemId: item.id,
        entries: [systemEntry('workspace_committed', { branch: current.branch, sha: committed.sha })],
      })
    })
    return { status: 'committed', sha: committed.sha, reason: committed.reason ?? null }
  }

  /**
   * Put what a run left in its worktree on the run's own branch, because the
   * worktree is about to be deleted.
   *
   * Removing a worktree is not a verdict on the work: a run is canceled
   * because it was going the wrong way, because it was in the way, or because
   * the machine was needed; a task is closed, or a person removes a finished
   * run's worktree by hand, with changes in it that nobody accepted. What it
   * had changed is on no branch yet, and its worktree is the only place it
   * exists. So the changes are committed first — to the run's own branch,
   * which nobody has to merge — and the worktree can go without taking them
   * along. A retry of the task still starts from the last accepted state; this
   * is the record of what the attempt did, not a base to build on.
   *
   * A commit that cannot be made keeps the worktree: it is held like any
   * other failed commit until a person retries it or gives it up.
   */
  async function rescueWorkspace(run, workspace, actor) {
    const item = repo?.getWorkItem(run.workItemId) ?? null
    const before = run.status === 'canceled' ? 'canceled before review' : 'removed before review'
    const message = `workbench: ${item?.title ?? run.workItemId} (run ${run.id}, ${before})`
    try {
      const committed = await workspaces.commit({ repoRoot: workspace.repoRoot, path: workspace.path, message })
      // A worktree with nothing in it has nothing to keep, and nothing to record.
      if (committed.sha === null) return { status: 'nothing', sha: null }
      transaction(db, () => {
        append(run.workItemId, 'run.workspace_rescued', {
          runId: run.id, branch: workspace.branch, sha: committed.sha,
        }, actor)
        appendActivity(db, {
          runId: run.id,
          workItemId: run.workItemId,
          entries: [systemEntry('workspace_rescued', { branch: workspace.branch, sha: committed.sha })],
        })
      })
      return { status: 'rescued', sha: committed.sha }
    } catch (error) {
      const detail = String(error?.message ?? error).slice(0, 500)
      // The worktree is only held while it is still the `ready` one that was
      // rescued. A commit that went through in the meantime (a deliverable
      // accepted while this ran) has already put the changes on the branch.
      if (ro.getRunWorkspace(run.id)?.status !== 'ready') return { status: 'nothing', sha: null }
      transaction(db, () => {
        transitionWorkspace(run.id, 'commit_failed', { error: `rescuing the run's uncommitted changes failed: ${detail}` })
        append(run.workItemId, 'run.workspace_rescue_failed', {
          runId: run.id, branch: workspace.branch, detail,
        }, actor)
        appendActivity(db, {
          runId: run.id,
          workItemId: run.workItemId,
          entries: [errorEntry(`rescuing the canceled run's changes failed: ${detail}`)],
        })
      })
      return { status: 'failed', detail }
    }
  }

  /**
   * Remove the run's worktree. The branch stays: it is where accepted work was
   * committed. A worktree that holds accepted work nobody committed is not
   * removed — unless a person forces it (`force: true`), which gives that work
   * up. Any other uncommitted changes are put on the run's branch first, as a
   * canceled run's are: the worktree is the only place they exist, and
   * removing it is not a decision on the work. A worktree whose status cannot
   * be read is not removed at all.
   */
  async function cleanupWorkspace(runId, { force = false } = {}, actor = 'system:dispatcher') {
    const workspace = ro.getRunWorkspace(runId)
    if (workspace === null) return { status: 'not_needed' }
    if (workspace.status === 'removed') return { status: 'already_removed' }
    const run = ro.getRun(runId)
    const hold = workspaceHold(run, workspace)
    if (hold !== null && !force) return { status: hold.status, reason: hold.reason }
    const workItemId = run?.workItemId ?? ''
    const snapshot = run?.isolation?.kind === 'snapshot'
    // What the worktree holds that is on no branch. Only a `ready` worktree
    // has had a stage work in it; one that never got that far holds whatever
    // its setup script left, and is removed as it always was.
    let dirty = false
    if (!snapshot && workspace.status === 'ready') {
      try {
        dirty = await workspaces.isDirty(workspace.path)
      } catch (error) {
        // A worktree that is no longer there has nothing to lose, and the
        // removal below is what marks it removed. One that is there and
        // cannot be read might hold anything: it stays until git can say.
        if (existsSync(workspace.path)) {
          return { status: 'status_unreadable', reason: String(error?.message ?? error).slice(0, 500) }
        }
      }
    }
    let rescued = null
    if (dirty && !force && run !== null) {
      rescued = await rescueWorkspace(run, workspace, actor)
      if (rescued.status === 'failed') return { status: 'commit_failed', reason: rescued.detail }
    }
    const scripts = workspacePolicy()?.scripts ?? {}
    const result = await workspaces.cleanup({
      repoRoot: workspace.repoRoot,
      path: workspace.path,
      taskId: workItemId === '' ? null : workItemId,
      runId,
      cleanupScript: snapshot ? undefined : scripts.cleanup,
      envPassthrough: scripts.envPassthrough,
      onOutput: (chunk) => appendActivity(db, {
        runId, workItemId, entries: [scriptEntry({ phase: 'cleanup', stream: chunk.stream, text: chunk.text })],
      }),
    })
    transaction(db, () => {
      const current = ro.getRunWorkspace(runId)
      if (current === null || current.status === 'removed') return
      transitionWorkspace(runId, 'removed', { removedAt: nowIso(), error: null })
      if (workItemId !== '') {
        append(workItemId, 'run.workspace_removed', {
          runId,
          path: workspace.path,
          branch: workspace.branch,
          script: result.script,
          // Uncommitted changes that were not put on the branch went away with
          // the worktree: an accepted change set nobody committed, or what a
          // person gave up by forcing the removal.
          gaveUp: (hold !== null && force) || (dirty && rescued?.status !== 'rescued'),
          // What a canceled run had changed, now on its branch; null when
          // there was nothing to keep.
          rescued: rescued?.sha ?? null,
        }, actor)
      }
    })
    return { status: 'removed', removed: result.removed, script: result.script, rescued: rescued?.sha ?? null }
  }

  /**
   * Boot-time reconciliation between the rows and the disk: a preparation the
   * previous process never finished is queued again, a workspace whose
   * directory is gone is marked removed, a closed task's workspace is queued
   * for removal, and whatever git still has registered without a row is
   * removed by the manager.
   */
  async function sweepWorkspaces(actor = 'system:recovery') {
    const rows = ro.listRunWorkspaces()
    const requeued = []
    const removed = []
    for (const workspace of rows) {
      if (workspace.status === 'removed') continue
      const run = ro.getRun(workspace.runId)
      if (run === null) continue
      const item = repo?.getWorkItem(run.workItemId) ?? null
      const active = run.status === 'running' || run.status === 'waiting_approval' || run.status === 'paused'
      if (workspace.status === 'creating' && run.status === 'running') {
        const event = append(run.workItemId, 'run.workspace_requested', {
          runId: run.id, path: workspace.path, branch: workspace.branch, repoRoot: workspace.repoRoot, reason: 'boot_sweep',
        }, actor)
        queueWorkspace('workspace.prepare', run.id, run.workItemId, event.id)
        requeued.push({ runId: run.id, kind: 'workspace.prepare' })
        continue
      }
      // A preparation whose run was canceled before it finished is not
      // resumable: it falls through, so a closed task still has its worktree
      // removed and a directory that is gone is still marked removed.
      if (!existsSync(workspace.path)) {
        transitionWorkspace(workspace.runId, 'removed', { removedAt: nowIso() })
        removed.push(workspace.path)
        continue
      }
      // Accepted work that is not on a branch is never swept away. If the
      // commit is merely missing it is queued again; if it failed, a person
      // decides (retry it, or give the worktree up).
      const hold = workspaceHold(run, workspace)
      if (hold !== null) {
        if (hold.status === 'uncommitted_accepted') {
          const event = append(run.workItemId, 'run.workspace_commit_requested', {
            runId: run.id, path: workspace.path, branch: workspace.branch, reason: 'boot_sweep',
          }, actor)
          queueWorkspace('workspace.commit', run.id, run.workItemId, event.id)
          requeued.push({ runId: run.id, kind: 'workspace.commit' })
        }
        continue
      }
      // A snapshot of a run that is over is spent: nothing will read it again.
      const spent = run.isolation?.kind === 'snapshot' && run.status === 'completed'
      if (!active && (spent || (item !== null && (item.status === 'archived' || item.status === 'canceled')))) {
        const event = append(run.workItemId, 'run.workspace_cleanup_requested', {
          runId: run.id, path: workspace.path, reason: 'boot_sweep',
        }, actor)
        queueWorkspace('workspace.cleanup', run.id, run.workItemId, event.id)
        requeued.push({ runId: run.id, kind: 'workspace.cleanup' })
      }
    }
    // The rows are handed over as something to read, not as a snapshot: the
    // sweep asks again with each repository's lane held, so a worktree
    // prepared while the sweep was running is not taken for an orphan.
    const registered = () => ro.listRunWorkspaces()
      .filter((entry) => entry.status !== 'removed')
      .map((entry) => ({ repoRoot: entry.repoRoot, path: entry.path }))
    const repoRoots = [...new Set(rows.map((entry) => entry.repoRoot))]
    const swept = workspaces === null
      ? { removed: [], pruned: [], strays: [] }
      : await workspaces.sweep({ repoRoots, registered })
    return { requeued, removed, orphans: swept.removed, pruned: swept.pruned, strays: swept.strays }
  }

  return {
    definitions: () => definitions.map(({ manifest, hash, version }) => ({
      id: manifest.id,
      title: manifest.title,
      version,
      hash,
      stages: manifest.stages.map((stage) => ({
        id: stage.id,
        title: stage.title,
        agentProfile: stage.agentProfile,
        capabilities: stage.capabilities ?? [],
        protectedActions: stage.protectedActions ?? [],
        // The method this stage executes. Named so the plan preview and the
        // room can show it, not just the prompt builder.
        playbook: stage.playbook ?? null,
        principles: stage.principles ?? [],
        fanout: stage.fanout ?? null,
      })),
    })),

    route: (workItemId) => routeWorkItem(loadItem(workItemId)),
    startRun,
    startAssignment,
    onRuntimeEvent,
    completeStage,
    failAssignment,
    pauseForApproval,
    resumeAfterApproval,
    failAfterRejection,
    pauseRun,
    resumeRun,
    retryRun,
    cancelRun,
    recover,
    prepareWorkspace,
    commitWorkspace,
    markCommitFailed,
    retryWorkspaceCommit,
    degradeWorkspace,
    cleanupWorkspace,
    workspaceHoldFor,
    sweepWorkspaces,
    queueWorkspace,

    /**
     * Per-stage duration and what it did. `durationMs` is wall-clock for the
     * stage, not a split into model and tool time: the session log does not
     * timestamp each call, and inventing a split would be worse than omitting
     * it. Tool count and names are exact and travel with it.
     */
    getRunDetail(runId) {
      const run = ro.getRun(runId)
      if (run === null) notFound('workflow run', runId)
      const definition = definitionForRun(run)
      const stages = ro.listStageRuns(run.id)
      const assignments = ro.listAssignmentsForRun(run.id)
      return {
        run,
        // Where the run works when it may change files: its own worktree, and
        // what became of it. Null for a run that never needed one.
        workspace: ro.getRunWorkspace(run.id),
        definition: definition === null ? null : {
          id: definition.manifest.id,
          title: definition.manifest.title,
          version: definition.version,
          hash: definition.hash,
          stages: definition.manifest.stages,
        },
        stages,
        assignments,
        // Where the wall-clock went, per stage, with the tool calls it made.
        timeline: timelineFor(run, stages, assignments),
        // What each stage was handed, as metadata. Mapped from the
        // assignment.context events written when the stage started.
        receipts: receiptsFor(run),
        grants: ro.listGrantsForItem(run.workItemId),
        approvals: ro.listApprovalsForItem(run.workItemId),
        verifications: ro.listVerificationsFor(run.workItemId),
        artifacts: ro.listArtifactsForItem(run.workItemId),
      }
    },

    listRunsForItem: (workItemId) => ro.listRunsForItem(workItemId),
  }

  function startRun({ workItemId, workflowId }, actor = 'system:runs') {
    return transaction(db, () => {
      // A manual choice names a workflow this deployment has to have. A typo
      // or a stale client would otherwise run `investigation` in its place
      // and record it as a run the person asked for.
      if (workflowId !== undefined && definitionFor(workflowId) === null) {
        validation(`unknown workflow: ${workflowId}`, { field: 'workflowId', workflowId })
      }
      assertRuntimeAvailable()
      const item = loadItem(workItemId)
      if (item.status !== 'queued' && item.status !== 'in_progress') {
        conflict('a run can only start from queued or in_progress', { status: item.status })
      }
      // Auto-dispatch may queue early; the chain decides when execution starts.
      const unmet = dependencyGate(item)
      if (unmet.length > 0) {
        conflict('dependencies are not met', { reason: 'dependencies_unmet', unmet })
      }
      // A run that is executing, or paused on the way to being continued, is
      // the task's one run: starting a second beside it would leave two runs
      // to finish the same task, each with a primary deliverable of its own.
      const active = ro.listRunsForItem(workItemId).find((run) => run.status === 'running'
        || run.status === 'waiting_approval' || run.status === 'paused')
      if (active !== undefined) {
        conflict('a run is already active for this task', { runId: active.id, status: active.status })
      }
      // A path outside the workspace stops here, before a stage is created:
      // the task waits for an explicit read-only mount. Returning (rather than
      // throwing) keeps the status change that explains the stop committed.
      const scope = workspaceScopeGate(item)
      if (scope?.blocked === true) {
        const blocked = onWorkspaceScopeBlocked(item, scope, actor)
        return { blocked: true, reason: 'workspace_scope', workItem: blocked, scope }
      }
      // A run executes the plan revision that was current when it started.
      // Later replanning creates a new revision and leaves this one intact.
      const planRevision = repo?.latestPlanRevision(workItemId) ?? null
      // An explicit command wins; then the plan the user confirmed, which is
      // the whole point of keeping revisions; only then the router.
      const planned = planRevision?.patch?.workflowId ?? null
      const route = workflowId !== undefined
        ? { workflowId, reason: 'manual', source: 'manual' }
        : planned !== null && definitionFor(planned) !== null
          ? { workflowId: planned, reason: 'plan', source: 'plan' }
          : routeWorkItem(item)
      const definition = definitionFor(route.workflowId) ?? definitionFor('investigation')
      if (definition === null) conflict('no workflow definitions are loaded')

      // A verdict given before the run has nothing to judge: it was recorded
      // against an empty evidence tab. Carrying it into review would make the
      // task look accepted without anyone reading this run's output. Reset
      // those criteria so the human judges the result, not the plan.
      const staleVerdicts = (item.acceptanceCriteria ?? []).filter((criterion) => criterion.status !== 'pending')
      let current = item
      if (staleVerdicts.length > 0) {
        current = patchItem(item, {
          acceptanceCriteria: item.acceptanceCriteria.map((criterion) => criterion.status === 'pending'
            ? criterion
            : { ...criterion, status: 'pending', note: null, verifiedAt: null, verifiedBy: null }),
        }, {
          type: 'work_item.criteria_reset',
          payload: {
            criteria: staleVerdicts.map((criterion) => ({ criterionId: criterion.id, previous: criterion.status })),
            reason: 'run started',
          },
          actor,
        })
      }

      // A run answers "who asked for this", not only "which workflow ran".
      // The trigger ledger is the link back to the rule that created the task;
      // a person, a plan or the router are the other three origins.
      const triggerOrigin = typeof repo.latestTriggerRunForItem === 'function'
        ? repo.latestTriggerRunForItem(workItemId)
        : null
      // A workflow that changes files or runs commands needs a worktree of its
      // own. The cheap check happens here so the run starts in one of two
      // honest shapes — preparing a workspace, or read-only with the reason
      // recorded — and never as a writable run without one.
      const check = workspacePrecheck(current, definition)
      let isolation = { kind: 'none' }
      let preparing = false
      let repoRoot = null
      if (check.needed && check.ok) {
        isolation = { kind: 'worktree' }
        preparing = true
        repoRoot = check.repoRoot
      } else if (check.needed) {
        isolation = { kind: 'none', degraded: ['edit', 'execute'], reason: check.reason }
      } else {
        // A read-only run reads a snapshot of the repository at the commit it
        // starts from, so what its stages see is what was committed then —
        // not an edit someone made in the checkout while the run was working.
        const snapshot = snapshotPrecheck(current)
        if (snapshot.ok) {
          isolation = { kind: 'snapshot' }
          preparing = true
          repoRoot = snapshot.repoRoot
        }
      }
      const run = ro.createRun({
        workItemId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        routeReason: route.reason,
        // The run records where its workflow came from: manual override, the
        // plan revision, or the router (whatever rule the router used).
        source: route.source === 'manual' || route.source === 'plan' ? route.source : 'router',
        planRevisionId: planRevision?.id ?? null,
        isolation,
        attribution: {
          origin: triggerOrigin !== null
            ? 'trigger'
            : route.source === 'manual'
              ? 'manual'
              : route.source === 'plan' ? 'plan' : 'router',
          requestedBy: item.createdBy ?? null,
          actor,
          trigger: triggerOrigin === null ? null : {
            triggerId: triggerOrigin.triggerId,
            triggerRunId: triggerOrigin.id,
            name: triggerOrigin.triggerName,
          },
          route: { source: route.source ?? 'router', reason: route.reason ?? null },
          planRevisionId: planRevision?.id ?? null,
        },
      })
      let started = null
      if (preparing) {
        const workspace = ro.createRunWorkspace({
          runId: run.id,
          repoRoot,
          path: workspaces.pathFor(run.id),
          // A snapshot is on no branch, and has nothing to commit to one.
          branch: isolation.kind === 'snapshot' ? '' : workspaces.branchFor(run.id),
        })
        const requested = append(workItemId, 'run.workspace_requested', {
          runId: run.id, path: workspace.path, branch: workspace.branch, repoRoot: workspace.repoRoot, kind: isolation.kind,
        }, actor)
        queueWorkspace('workspace.prepare', run.id, workItemId, requested.id)
      } else {
        started = startStage({ run, definition, index: 0, item: current, actor })
        if (check.needed) {
          append(workItemId, 'run.workspace_degraded', { runId: run.id, reason: check.reason }, actor)
          appendActivity(db, {
            runId: run.id,
            workItemId,
            entries: [systemEntry('workspace_degraded', { reason: check.reason })],
          })
        }
      }
      if (current.status !== 'in_progress') {
        current = applyTransition(current, 'in_progress', {
          reason: `run ${run.id} started (${definition.id}: ${route.reason})`,
          actor,
          patch: { activeWorkflowRunId: run.id },
        })
      } else if (current.activeWorkflowRunId !== run.id) {
        // The task is already in progress — a human moved it there, or an
        // earlier run ended without changing the status. Re-entering the same
        // status is not a legal transition, so attach the run in place; the
        // `run.started` event below records why the revision moved.
        current = patchItem(current, { activeWorkflowRunId: run.id }, { actor })
      }
      append(workItemId, 'run.started', {
        runId: run.id,
        definitionId: definition.id,
        routeReason: route.reason,
        source: route.source ?? 'router',
      }, actor)
      return {
        run,
        item: current,
        stage: started?.stage.id ?? null,
        assignment: started?.assignment ?? null,
        preparing,
        isolation,
      }
    })
  }
}
