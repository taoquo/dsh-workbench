/**
 * What a run produced, and what a person decides about it.
 *
 * Review, acceptance, review comments and attachments all live here, as does
 * the automatic review a finished run may ask for. Accepting or sending a
 * delivery back moves the task, so these commands reach `applyTransition`
 * through `ctx` rather than moving it themselves.
 */

import { join } from 'node:path'
import { transaction } from '../../persistence/db.js'
import { nowIso } from '../../domain/ids.js'
import { completionGate, isClosedStatus } from '../../domain/state-machine.js'
import { conflict, notFound, validation } from '../../domain/errors.js'
import { base64Body, bounded, oneOf, requireId, requireString } from '../validators.js'
import { commentsInstruction, foldCommentsIntoNote } from '../review-comments.js'
import {
  ATTACHMENT_LIMITS,
  attachmentDir,
  attachmentNameFromUri,
  attachmentUri,
  mimeFor,
  removeAttachmentFile,
  sanitizeAttachmentName,
  sweepAttachmentDirs,
  uniqueAttachmentName,
  writeAttachmentFile,
} from '../attachments.js'
import { createCommand } from '../command.js'
import { PREVIEW_LIMITS, officeFormat, previewForArtifact } from '../office-preview.js'
import { SOURCE_LIMITS, normalizeSource } from '../sources.js'

/**
 * `ctx` is the composition root's shared context: what every module may
 * use is destructured from it, and what this module shares is assigned back
 * onto it before the methods are returned.
 */
export function createDeliverableCommands(ctx) {
  const {
    db, warn, autoReviewOnFinish, maxAttachmentBytes, repo, ro, artifacts, attachmentsBase,
    actorOf, assertNoLiveRun, requireHuman, load, primaryArtifact, runtimeFor, assertWritable
  } = ctx
  const command = createCommand(ctx)

  /**
   * A task's attachments, oldest first, each with the path of its copy.
   * They are artifacts with the `input` role, so nothing that decides what a
   * delivery is can ever pick one up.
   */
  function listAttachments(itemId) {
    // The store hands rows back newest first, the later row first when two
    // share a createdAt (one millisecond). Turning that around is oldest
    // first, and the sort on createdAt alone is stable, so a tie keeps the
    // order of adding. A name tie-break would not be age: "report (2).md"
    // sorts before "report.md".
    return ro.listArtifactsForItem(itemId, 200)
      .reverse()
      .map((artifact) => ({ artifact, name: attachmentNameFromUri(artifact.uri) }))
      .filter((entry) => entry.artifact.role === 'input' && entry.name !== null)
      .sort((a, b) => a.artifact.createdAt.localeCompare(b.artifact.createdAt))
      .map(({ artifact, name }) => ({
        ...artifact,
        name,
        path: join(attachmentDir(attachmentsBase, itemId), name),
      }))
  }

  /**
   * Accepting a change set commits it to the run's own branch — and nothing
   * more. No push, no merge, no pull request: a person merges the branch. The
   * commit itself runs outside this transaction, through the outbox.
   */
  function queueWorkspaceCommit(artifact, actor) {
    if (artifact.workflowRunId === null || artifact.workItemId === null) return false
    // A snapshot has no branch to commit to: what a read-only run delivers is
    // its answer, not a change set.
    if (ro.getRun(artifact.workflowRunId)?.isolation?.kind === 'snapshot') return false
    const workspace = ro.getRunWorkspace(artifact.workflowRunId)
    if (workspace === null || workspace.status !== 'ready') return false
    const requested = repo.appendEvent({
      aggregateType: 'work_item',
      aggregateId: artifact.workItemId,
      type: 'run.workspace_commit_requested',
      payload: { runId: artifact.workflowRunId, artifactId: artifact.id, branch: workspace.branch },
      actor: actorOf(actor),
    })
    ctx.runs.queueWorkspace('workspace.commit', artifact.workflowRunId, artifact.workItemId, requested.id)
    return true
  }

  /**
   * One review decision is one round. The artifact keeps the current verdict;
   * this is the history: what was decided, by whom, when, and which run's
   * work was judged.
   */
  function recordRound(artifact, decision, note, actor) {
    if (artifact === null || artifact.workItemId === null) return null
    return ro.createReviewRound({
      workItemId: artifact.workItemId,
      artifactId: artifact.id,
      runId: artifact.workflowRunId ?? null,
      decision,
      note: typeof note === 'string' && note !== '' ? note : null,
      reviewer: actorOf(actor),
    })
  }

  /**
   * Turn reviewer verdicts into criterion verdicts. This is the one place a
   * review settles a criterion, and only as the decision of the person who
   * applied it. A run itself never reaches this function.
   */
  /**
   * A recommendation settles criteria only while the task is in review. Once
   * the task closed, its rubric is the record of why it closed.
   */
  function assertInReview(item) {
    if (item.status !== 'awaiting_review') {
      conflict('a review verdict can only be applied while the task is awaiting review', {
        reason: 'task_not_in_review',
        status: item.status,
      })
    }
  }

  /**
   * A recommendation belongs to the run whose report it read. It may settle
   * the criteria and accept the delivery only while that run's work is still
   * what the task is waiting on: a rerun that has since delivered is not that
   * run, and accepting what it delivered on the strength of a review nobody
   * made of it would close the task around an unread answer.
   *
   * Null when the recommendation is current; otherwise the two runs involved.
   */
  function staleReview(item, runId) {
    const primary = primaryArtifact(item.id)
    return primary !== null && primary.workflowRunId !== runId
      ? { reviewedRunId: runId, currentRunId: primary.workflowRunId }
      : null
  }

  function applyVerdicts(item, verdicts, { appliedBy, reason, runId = null }) {
    requireHuman(appliedBy, 'applying a review verdict')
    assertInReview(item)
    if (runId !== null) {
      const stale = staleReview(item, runId)
      if (stale !== null) {
        conflict('the auto review is for an earlier run; the deliverable under review comes from another one', {
          reason: 'stale_auto_review',
          ...stale,
        })
      }
    }
    const byId = new Map((verdicts ?? []).map((verdict) => [verdict.criterionId, verdict]))
    if (byId.size === 0) return item
    const criteria = (item.acceptanceCriteria ?? []).map((criterion) => {
      const verdict = byId.get(criterion.id)
      if (verdict === undefined) return criterion
      return {
        ...criterion,
        status: verdict.status,
        verifiedAt: nowIso(),
        verifiedBy: appliedBy,
        note: verdict.reason ?? criterion.note ?? null,
      }
    })
    let saved = ctx.patchItem(item, { acceptanceCriteria: criteria }, {
      type: 'work_item.criteria_auto_verified',
      payload: { verdicts, appliedBy, reason },
      actor: appliedBy,
    })
    const unmet = saved.acceptanceCriteria.filter((criterion) => criterion.required && criterion.status !== 'passed')
    if (unmet.length === 0 && saved.status === 'awaiting_review') {
      // A rubric pass is not a delivery decision. When the run produced a
      // primary deliverable, applying the recommendation accepts it too;
      // otherwise completion would close around an unread answer.
      const primary = primaryArtifact(saved.id)
      if (primary !== null && primary.reviewStatus !== 'accepted') {
        ro.reviewArtifact(primary.id, {
          status: 'accepted',
          note: 'auto review passed every required criterion',
          by: appliedBy,
        })
        recordRound(primary, 'accepted', 'auto review passed every required criterion', appliedBy)
        repo.appendEvent({
          aggregateType: 'work_item',
          aggregateId: saved.id,
          type: 'artifact.reviewed',
          payload: { artifactId: primary.id, status: 'accepted', note: null, appliedBy },
          actor: appliedBy,
        })
        // An accepted change set is committed to its run's branch, whoever
        // accepted it; otherwise the work would be left behind when the
        // worktree is removed.
        queueWorkspaceCommit(primary, appliedBy)
      }
      saved = ctx.applyTransition(saved, 'completed', {
        reason: 'auto review passed every required criterion',
        actor: appliedBy,
      })
    }
    return saved
  }

  /**
   * Ask an independent agent to judge the latest completed run's final
   * report against the criteria. The reviewer only recommends: it writes
   * `inconclusive` evidence, and only `apply: true` from a human turns the
   * recommendation into verdicts. Nothing here accepts deliverables or
   * completes a run by itself.
   *
   * Every finished run gets a first reading without anyone clicking.
   * Deferred to the next tick: the run has only just committed, and the
   * reviewer creates an agent and rows of its own. Failure is logged and
   * leaves the task awaiting review, never blocks it.
   */
  function scheduleFinishReview({ item } = {}) {
    if (!autoReviewOnFinish || item?.status !== 'awaiting_review') return
    setImmediate(() => {
      runAutoReview({ id: item.id }, 'system:auto-review').catch((error) => {
        warn(`workbench: auto review failed for ${item.id}: ${error?.message ?? error}`)
      })
    })
  }

  /** How much of a patch the reviewer is shown. Enough for a change set a person would review. */
  const REVIEW_DIFF_CHARS = 14_000

  function diffExcerpt(runArtifacts) {
    const patchArtifact = runArtifacts.find((artifact) => /\/diff\.patch$/.test(artifact.uri)) ?? null
    if (patchArtifact === null) return null
    const patch = artifacts.read(patchArtifact.contentPath)
    const text = typeof patch === 'string' ? patch : String(patch ?? '')
    return { uri: patchArtifact.uri, content: text.slice(0, REVIEW_DIFF_CHARS), truncated: text.length > REVIEW_DIFF_CHARS }
  }

  async function runAutoReview(input = {}, actor) {
    const id = requireId(input.id ?? input.workItemId, 'id')
    const item = load(id)
    if (item.status !== 'awaiting_review' && item.status !== 'in_progress') {
      validation('auto review runs on a task under review')
    }
    // Who may apply, and whether a verdict can land at all, are settled before
    // the reviewer is asked: a verdict that cannot land is not worth a model call.
    const apply = input.apply === true
    if (apply) requireHuman(actor, 'applying an auto review')
    if (apply) assertInReview(item)
    const runs = ro.listRunsForItem(id)
    const run = runs.find((entry) => entry.status === 'completed' && entry.id === item.activeWorkflowRunId)
      ?? runs.find((entry) => entry.status === 'completed')
      ?? null
    if (run === null) conflict('no completed run to review')
    const stages = ro.listStageRuns(run.id)
    const lastAssignmentId = stages.at(-1)?.assignmentId ?? null
    const runArtifacts = ro.listArtifactsForItem(id).filter((artifact) => artifact.workflowRunId === run.id)
    const reportArtifact = runArtifacts.find((artifact) => artifact.assignmentId === lastAssignmentId
      && artifact.mime === 'text/markdown')
      ?? runArtifacts.filter((artifact) => artifact.mime === 'text/markdown').at(-1)
      // The simulator writes only a receipt. Reviewing it is not meaningful,
      // but the path stays uniform; its own reviewer says inconclusive.
      ?? runArtifacts.filter((artifact) => /\/report\.json$/.test(artifact.uri)).at(-1)
      ?? null
    if (reportArtifact === null) conflict('this run has no report to review')
    const adapter = runtimeFor()
    if (typeof adapter.reviewReport !== 'function') conflict('the selected runtime cannot review')
    const body = artifacts.read(reportArtifact.contentPath)
    let content = typeof body === 'string' ? body : String(body ?? '')
    if (/\/report\.json$/.test(reportArtifact.uri)) {
      try {
        const parsed = JSON.parse(content)
        content = typeof parsed.content === 'string' && parsed.content.trim() !== ''
          ? parsed.content
          : JSON.stringify(parsed, null, 2)
      } catch {
        // A malformed receipt is still text; the reviewer can say so.
      }
    }
    const review = await adapter.reviewReport({
      workItem: item,
      criteria: item.acceptanceCriteria ?? [],
      report: { uri: reportArtifact.uri, content },
      // A writable run's answer is the change it made. The reviewer gets the
      // patch as well as the last stage's text, so a criterion about the code
      // can be judged instead of coming back inconclusive.
      diff: diffExcerpt(runArtifacts),
    })
    // Applying a recommendation is the person's decision, so it takes a
    // person. The reviewer's own verdict is evidence whatever the task's
    // autonomy says: only a human writes `passed`.
    const appliedBy = actorOf(actor)
    return transaction(db, () => {
      const current = load(id)
      for (const verdict of review.verdicts ?? []) {
        const recommendation = verdict.status === 'passed' || verdict.status === 'failed'
          ? `auto review recommends ${verdict.status}`
          : 'auto review reached no decision'
        ctx.governance.recordVerificationRun({
          workItemId: id,
          criterionId: verdict.criterionId,
          status: 'inconclusive',
          summary: [recommendation, verdict.reason ?? review.summary ?? null].filter(Boolean).join(': '),
          evidence: [reportArtifact.uri],
          verifier: 'system:auto-review',
        }, 'system:auto-review', { inTransaction: true, skipEvent: true })
      }
      // The task can leave review while the reviewer is still reading. The
      // recommendation is evidence whatever happened meanwhile, so it is kept
      // — but it settles criteria only while the task is in review, and only
      // while the run it read is still the one whose work is under review.
      const settles = current.status === 'awaiting_review'
      const stale = settles ? staleReview(current, run.id) : null
      const applied = apply && settles && stale === null
      repo.appendEvent({
        aggregateType: 'work_item',
        aggregateId: id,
        type: 'work_item.auto_reviewed',
        payload: {
          runId: run.id,
          reportArtifactId: reportArtifact.id,
          summary: review.summary ?? null,
          verdicts: review.verdicts ?? [],
          model: review.model ?? null,
          applied,
        },
        actor: 'system:auto-review',
      })
      // Only a decision settles a criterion. "I could not tell" is a reason
      // for the human to look, not a verdict to copy over.
      const decisive = (review.verdicts ?? []).filter((verdict) => verdict.status === 'passed' || verdict.status === 'failed')
      const saved = applied
        ? applyVerdicts(current, decisive, { appliedBy, reason: 'auto review', runId: run.id })
        : current
      return {
        verdicts: review.verdicts ?? [],
        summary: review.summary ?? null,
        applied,
        completed: saved.status === 'completed',
        item: saved,
        ...(apply && !settles
          ? { notApplied: { reason: 'task_not_in_review', status: current.status } }
          : apply && stale !== null
            ? { notApplied: { reason: 'stale_auto_review', ...stale } }
            : {}),
      }
    })
  }

  // What the other modules and the composition root reach through `ctx`.
  ctx.listAttachments = listAttachments
  ctx.listSources = (itemId) => ro.listTaskSources(itemId)
  ctx.scheduleFinishReview = scheduleFinishReview

  return {
    autoReview(input = {}, actor) {
      assertWritable()
      return runAutoReview(input, actor)
    },

    /** Apply the latest stored auto-review recommendation, as the human's decision. */
    applyAutoReview: command({
      tx: true,
      cas: { field: 'id', read: (input) => input.id ?? input.workItemId },
      human: 'applying an auto review',
    }, (input = {}, actor, { item }) => {
      const event = repo.listEventsFor(item.id, 100).find((entry) => entry.type === 'work_item.auto_reviewed')
      if (event === undefined) conflict('run an auto review first')
      const runId = typeof event.payload?.runId === 'string' && event.payload.runId !== '' ? event.payload.runId : null
      if (runId === null) conflict('the stored auto review names no run; run an auto review again')
      const verdicts = (Array.isArray(event.payload?.verdicts) ? event.payload.verdicts : [])
        .filter((verdict) => verdict.status === 'passed' || verdict.status === 'failed')
      if (verdicts.length === 0) conflict('the last auto review reached no decision to apply')
      return applyVerdicts(item, verdicts, { appliedBy: actor, reason: 'auto review applied', runId })
    }),

    /**
     * The review verdict belongs to the artifact, not to the status machine.
     * Accepting can complete the work only when the completion gate already
     * passes; otherwise the verdict is recorded and the gate keeps its veto.
     */
    acceptDeliverable: command({ tx: true, human: 'accepting a deliverable' }, (input = {}, actor, { event }) => {
      const artifactId = requireId(input.id, 'id')
      const note = typeof input.note === 'string' ? input.note.trim() : ''

      const artifact = ro.getArtifact(artifactId)
      if (artifact === null) notFound('artifact', artifactId)
      if (artifact.role !== 'primary') {
        const primary = artifact.workItemId === null ? null : primaryArtifact(artifact.workItemId)
        conflict('only the primary deliverable is a review decision', {
          reason: 'not_primary_deliverable',
          artifactId,
          role: artifact.role,
          primaryArtifactId: primary?.id ?? null,
        })
      }
      // A closed task has had its decision: its delivery is committed or
      // abandoned, and whoever depended on it has been told. Accepting now
      // would queue another commit and release dependents a second time, so
      // the only acceptance a closed task takes is one it already has.
      const owner = artifact.workItemId === null ? null : load(artifact.workItemId)
      if (owner !== null && isClosedStatus(owner.status)) {
        if (artifact.reviewStatus === 'accepted') {
          return {
            artifact, workItem: null, completed: false, comments: [], commitQueued: false, alreadyAccepted: true,
          }
        }
        conflict('the task is closed; its deliverable can no longer be accepted', {
          reason: 'task_closed', status: owner.status, artifactId,
        })
      }
      // Every version of a file is its own row, so the artifact the reviewer
      // opened can be an older one: a later run may have written the same
      // file again while the dialog stayed open. A verdict belongs to what
      // was read, so an older version is refused and names the current one.
      const newer = artifact.workItemId === null ? null : ro.listArtifactsForItem(artifact.workItemId, 1000)
        .filter((entry) => entry.uri === artifact.uri && entry.version > artifact.version)
        .sort((a, b) => b.version - a.version)[0] ?? null
      if (newer !== null) {
        conflict('a newer version of this file exists; review the latest version', {
          reason: 'superseded',
          artifactId,
          version: artifact.version,
          latestArtifactId: newer.id,
          latestVersion: newer.version,
        })
      }
      const reviewed = ro.reviewArtifact(artifactId, { status: 'accepted', note, by: actorOf(actor) })
      // Accepting again with the same note is the same decision, not a new round.
      if (artifact.reviewStatus !== 'accepted' || (artifact.reviewNote ?? '') !== note) {
        recordRound(artifact, 'accepted', note, actor)
      }
      event('artifact.reviewed', { artifactId, status: 'accepted', note: note || null }, {
        aggregateId: artifact.workItemId,
      })
      // Accepting settles the questions that were still open on this
      // deliverable; the comments stay as the record of what was asked.
      const comments = ro.resolveOpenReviewComments(artifactId, { by: actorOf(actor) })
      // Accepting a diff is not merging it. The work is committed to the
      // run's own branch; merging that branch is a person's decision.
      const commitQueued = queueWorkspaceCommit(artifact, actor)
      // `accepted` is itself a gate some downstream node waits on, whether
      // or not this task also completes right now.
      if (artifact.workItemId !== null) {
        ctx.releaseDependents(artifact.workItemId, actorOf(actor))
      }
      let workItem = null
      let completed = false
      if (input.complete !== false && artifact.workItemId !== null) {
        const item = load(artifact.workItemId)
        const gate = completionGate(item)
        if (item.status === 'awaiting_review' && gate.ok) {
          workItem = ctx.applyTransition(item, 'completed', {
            reason: `deliverable ${artifactId} accepted`,
            actor: actorOf(actor),
          })
          completed = true
        }
      }
      return { artifact: reviewed, workItem, completed, comments, commitQueued }
    }),

    /**
     * Send a delivery back. This is the reviewer's decision, like accepting:
     * an agent cannot ask for changes on the reviewer's behalf.
     */
    requestChanges: command({ tx: true, cas: 'id', human: 'requesting changes' }, (input = {}, actor, { item, event }) => {
      const note = typeof input.note === 'string' ? input.note.trim() : ''
      // One deliverable can be sent back on its own; the note then belongs to
      // that file only. Without an id the whole pending set is sent back.
      const artifactId = typeof input.artifactId === 'string' && input.artifactId !== ''
        ? input.artifactId
        : null
      // Whether the next run starts with this decision. Off unless asked for:
      // the room still offers "start run" as a second click.
      const rerun = input.rerun === true

      const primary = primaryArtifact(item.id)
      if (artifactId !== null) {
        const artifact = ro.getArtifact(artifactId)
        if (artifact === null) notFound('artifact', artifactId)
        if (artifact.workItemId !== item.id) validation('artifact does not belong to this task', { field: 'artifactId' })
        if (artifact.role !== 'primary') {
          conflict('only the primary deliverable is a review decision', {
            reason: 'not_primary_deliverable',
            artifactId,
            role: artifact.role,
          })
        }
      }
      assertNoLiveRun(item.id, 'in_progress')
      const saved = ctx.applyTransition(item, 'in_progress', {
        reason: note || 'changes requested',
        actor: actorOf(actor),
      })
      // Open comments are not lost when a deliverable is sent back: they
      // become part of the note, and the same list becomes one instruction
      // the next run's stages read in their brief.
      const open = ro.listOpenReviewCommentsForItem(item.id)
        .filter((comment) => artifactId === null || comment.artifactId === artifactId)
      const folded = foldCommentsIntoNote(note, open)
      const instruction = commentsInstruction(open)
      let commandId = null
      if (instruction !== null) {
        commandId = ro.createCommand({
          workItemId: item.id,
          runId: null,
          mode: 'queue',
          body: instruction,
          createdBy: actorOf(actor),
        }).id
        for (const comment of open) ro.markReviewCommentDelivered(comment.id)
      }
      // One delivery, one note: the primary is the unit. Older pending
      // support/receipt rows stay as history, not as open questions.
      // Sending the delivery back supersedes an earlier verdict: the one
      // review unit has one current verdict, and every decision is a round of
      // its own, so the note this one replaces is kept in the history.
      const target = artifactId === null ? primary : ro.getArtifact(artifactId)
      const reviewed = target === null ? 0 : 1
      if (target !== null) {
        recordRound(
          ro.reviewArtifact(target.id, { status: 'changes_requested', note: folded, by: actorOf(actor) }),
          'changes_requested',
          folded,
          actor,
        )
      }
      const changeEvent = event('work_item.changes_requested', {
        note: folded || null,
        artifacts: reviewed,
        artifactId: target?.id ?? null,
        comments: open.length,
        commandId,
        rerun,
      })
      // "Run it again" is the reviewer's choice, made with the decision: the
      // dispatcher is told to start the next run. The decision stands even if
      // that run cannot start — the message is then skipped with its reason,
      // and the task waits for a person as it does without the option.
      if (rerun) {
        repo.enqueueOutbox({
          eventId: changeEvent.id,
          kind: 'assignment.dispatch',
          payload: { workItemId: item.id, requestedAt: nowIso(), reason: 'changes_requested' },
          idempotencyKey: `workflow.dispatch:${item.id}:${saved.revision}:changes-requested`,
        })
      }
      return { workItem: saved, reviewed, comments: open.length, commandId, rerunQueued: rerun }
    }),

    /**
     * One comment on one line of a deliverable's diff. `line: 0` comments on
     * the file as a whole. A comment is open until a person resolves it or the
     * deliverable is accepted.
     */
    addReviewComment: command({ tx: true }, (input = {}, actor, { event }) => {
      const artifactId = requireId(input.artifactId, 'artifactId')
      const path = requireString(input.path, 'path', { max: 1000 })
      const body = requireString(input.body, 'body', { max: 4000 })
      const line = bounded(input.line, { field: 'line', fallback: 0, min: 0 })
      const side = oneOf(input.side, ['old', 'new'], 'side', 'new')

      const artifact = ro.getArtifact(artifactId)
      if (artifact === null) notFound('artifact', artifactId)
      if (artifact.workItemId === null) {
        validation('the artifact has no task to comment on', { field: 'artifactId' })
      }
      const item = load(artifact.workItemId)
      if (item.status === 'archived' || item.status === 'canceled') {
        conflict(`work item ${item.id} is ${item.status}; its review is closed`, { status: item.status })
      }
      const comment = ro.createReviewComment({
        workItemId: item.id,
        artifactId,
        path,
        line,
        side,
        body,
        createdBy: actorOf(actor),
      })
      event('review_comment.added', { commentId: comment.id, artifactId, path, line, side }, { aggregateId: item.id })
      return comment
    }),

    /** Settle one comment. Only a person may: an agent cannot answer for the reviewer. */
    resolveReviewComment: command({ tx: true }, (input = {}, actor, { event }) => {
      const commentId = requireId(input.id, 'id')
      const by = actorOf(actor)
      if (!by.startsWith('human:')) {
        conflict('only a person can resolve a review comment', { actor: by })
      }

      const comment = ro.getReviewComment(commentId)
      if (comment === null) notFound('review comment', commentId)
      if (comment.status === 'resolved') return comment
      const resolved = ro.resolveReviewComment(commentId, { by })
      event('review_comment.resolved', { commentId, artifactId: comment.artifactId }, {
        aggregateId: comment.workItemId,
        actor: by,
      })
      return resolved
    }),

    listReviewComments({ artifactId } = {}) {
      const id = requireId(artifactId, 'artifactId')
      return ro.listReviewComments(id)
    },

    artifactContent(input = {}) {
      const id = requireId(input.id)
      const artifact = ro.getArtifact(id)
      if (artifact === null) notFound('artifact', id)
      const body = artifacts.read(artifact.contentPath)
      if (body === null) {
        return { artifact, available: false, encoding: null, content: null, truncated: false, preview: null }
      }
      // An Office package is binary to the text path; its preview is parsed
      // from the whole body below, so the base64 content may stay capped.
      // Checked before the textual MIME test: every Office MIME type contains
      // "openxmlformats", which would otherwise look like an XML text file.
      const isOffice = officeFormat(artifact) !== null
      const textual = !isOffice
        && /^text\/|json|xml|javascript|yaml|x-sh|diff|patch|csv|markdown/i.test(artifact.mime)
      // A run's diff document is what the review reads, and it is routinely
      // larger than a report: it gets its own ceiling instead of being cut at
      // the size a markdown deliverable needs. A PDF is shown by the browser's
      // viewer from the same field, so it gets the larger inline ceiling.
      const isDiff = /\/diff\.json$/.test(artifact.uri)
      const isPdf = artifact.mime === 'application/pdf' || /\.pdf$/i.test(artifact.uri)
      const limit = isDiff ? 8 * 1024 * 1024 : isPdf ? PREVIEW_LIMITS.pdfBytes : 512 * 1024
      const slice = body.subarray(0, limit)
      const preview = isOffice || isPdf ? previewForArtifact(artifact, body) : null
      return {
        artifact,
        available: true,
        encoding: textual ? 'utf8' : 'base64',
        content: slice.toString(textual ? 'utf8' : 'base64'),
        truncated: body.length > limit,
        bytes: body.length,
        preview,
      }
    },

    /**
     * Point a task at an external place through a connector. The source is a
     * reference carried in the stage brief; nothing is fetched here, so the
     * workspace's network policy still decides whether a stage may open it.
     */
    addTaskSource: command({ tx: true }, (input = {}, actor, { event }) => {
      const workItemId = requireId(input.workItemId, 'workItemId')
      const item = load(workItemId)
      if (item.status === 'archived' || item.status === 'canceled') {
        conflict(`work item ${workItemId} is ${item.status}; its sources cannot change`, { status: item.status })
      }
      const checked = normalizeSource(input)
      const existing = ro.listTaskSources(workItemId)
      const same = existing.find((source) => source.connector === checked.connector && source.uri === checked.uri)
      if (same !== undefined) return { source: same, created: false }
      if (existing.length >= SOURCE_LIMITS.maxSources) {
        validation(`a task takes at most ${SOURCE_LIMITS.maxSources} sources`, {
          field: 'uri', max: SOURCE_LIMITS.maxSources,
        })
      }
      const source = ro.createTaskSource({
        workItemId,
        connector: checked.connector,
        title: checked.title,
        uri: checked.uri,
        note: checked.note,
        createdBy: actorOf(actor),
      })
      event('work_item.source_added', {
        sourceId: source.id, connector: source.connector, title: source.title, uri: source.uri,
      }, { aggregateId: workItemId })
      return { source, created: true }
    }),

    /** Detach one source from a task. The reference is removed, nothing remote is touched. */
    removeTaskSource: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')
      const source = ro.getTaskSource(id)
      if (source === null) notFound('task source', id)
      const item = load(source.workItemId)
      if (item.status === 'archived' || item.status === 'canceled') {
        conflict(`work item ${item.id} is ${item.status}; its sources cannot change`, { status: item.status })
      }
      ro.deleteTaskSource(id)
      event('work_item.source_removed', {
        sourceId: id, connector: source.connector, title: source.title, uri: source.uri,
      }, { aggregateId: item.id })
      return { removed: true, id }
    }),

    /**
     * Hand a file to a task. It is stored as an `input` artifact and copied
     * into the task's attachment directory, which every stage of the task may
     * read. Attaching the same file twice is one attachment, not two.
     */
    attachFile: command({ tx: true }, (input = {}, actor, { event }) => {
      const workItemId = requireId(input.workItemId, 'workItemId')
      const item = load(workItemId)
      if (item.status === 'archived' || item.status === 'canceled') {
        conflict(`work item ${workItemId} is ${item.status}; its attachments cannot change`, { status: item.status })
      }
      const checked = sanitizeAttachmentName(input.name)
      if (!checked.ok) validation(checked.reason, { field: 'name' })
      const body = base64Body(input.contentBase64)
      if (body.length === 0) validation('the attachment is empty', { field: 'contentBase64' })
      if (body.length > maxAttachmentBytes) {
        validation(`the attachment is larger than ${maxAttachmentBytes} bytes`, {
          field: 'contentBase64', bytes: body.length, max: maxAttachmentBytes,
        })
      }
      const mime = mimeFor(checked.name, input.mime)
      const hash = artifacts.hashOf(body)

      const existing = listAttachments(workItemId)
      const same = existing.find((entry) => entry.name === checked.name && entry.hash === hash)
      if (same !== undefined) return { attachment: same, created: false }
      if (existing.length >= ATTACHMENT_LIMITS.maxFiles) {
        validation(`a task takes at most ${ATTACHMENT_LIMITS.maxFiles} attachments`, {
          field: 'contentBase64', max: ATTACHMENT_LIMITS.maxFiles,
        })
      }
      const total = existing.reduce((sum, entry) => sum + entry.size, 0)
      if (total + body.length > ATTACHMENT_LIMITS.maxTotalBytes) {
        validation(`a task's attachments total at most ${ATTACHMENT_LIMITS.maxTotalBytes} bytes`, {
          field: 'contentBase64', bytes: total + body.length, max: ATTACHMENT_LIMITS.maxTotalBytes,
        })
      }
      const name = uniqueAttachmentName(existing.map((entry) => entry.name), checked.name)
      const stored = artifacts.write(body, hash)
      const artifact = ro.createArtifact({
        workItemId,
        uri: attachmentUri(workItemId, name),
        hash: stored.hash,
        mime,
        size: stored.size,
        contentPath: stored.contentPath,
        role: 'input',
      })
      // The copy a stage opens is written inside the transaction: if it
      // cannot be written, the row is rolled back with it.
      const path = writeAttachmentFile(attachmentDir(attachmentsBase, workItemId), name, body)
      event('work_item.attachment_added', { artifactId: artifact.id, name, mime, size: stored.size }, {
        aggregateId: workItemId,
      })
      return { attachment: { ...artifact, name, path }, created: true }
    }),

    /** Take a file back from a task. Only attachments can be removed this way. */
    removeAttachment: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id)
      const artifact = ro.getArtifact(id)
      if (artifact === null) notFound('artifact', id)
      const name = attachmentNameFromUri(artifact.uri)
      if (artifact.role !== 'input' || name === null) {
        validation('only an attachment can be removed this way', { id, role: artifact.role })
      }
      const item = load(artifact.workItemId)
      if (item.status === 'archived' || item.status === 'canceled') {
        conflict(`work item ${item.id} is ${item.status}; its attachments cannot change`, { status: item.status })
      }

      ro.deleteArtifact(id)
      removeAttachmentFile(attachmentDir(attachmentsBase, item.id), name)
      event('work_item.attachment_removed', { artifactId: id, name }, { aggregateId: item.id })
      return { removed: true, id, name }
    }),

    /**
     * Delete the attachment copies of archived and canceled tasks. The rows
     * stay; what a stage could have read is gone. Called at boot.
     */
    sweepAttachments() {
      assertWritable()
      return sweepAttachmentDirs(attachmentsBase, new Set(ro.listClosedItemIds()))
    },

    /** "Save to project": the project keeps a pointer, not a second copy. */
    saveArtifactToProject: command({ tx: true }, (input = {}, actor, { event }) => {
      const id = requireId(input.id, 'id')

      const artifact = ro.getArtifact(id)
      if (artifact === null) notFound('artifact', id)
      const projectId = typeof input.projectId === 'string' && input.projectId.length > 0
        ? input.projectId
        : (load(artifact.workItemId).projectId ?? repo.defaultIds().projectId)
      if (repo.getProject(projectId) === null) notFound('project', projectId)
      // Saving twice is one decision, not two entries: the same artifact
      // always points at the same knowledge row.
      const pointer = `workbench://artifact/${artifact.id}`
      const existing = repo.listKnowledge(projectId, 500).find((entry) => entry.uri === pointer)
      if (existing !== undefined) return existing
      const knowledge = repo.createKnowledge({
        projectId,
        kind: 'deliverable',
        title: input.title ?? artifact.uri.split('/').at(-1) ?? artifact.id,
        // No prose when the caller gave none. The row already carries the
        // title, the kind and the workbench:// pointer, and the deliverable
        // tab prints the mime and size; a cached English sentence here would
        // also be frozen in the writer's language for every later reader.
        body: input.note ?? null,
        uri: `workbench://artifact/${artifact.id}`,
      })
      event('project.knowledge_added', {
        knowledgeId: knowledge.id,
        artifactId: artifact.id,
        title: knowledge.title,
        kind: knowledge.kind,
      }, {
        aggregateType: 'project',
        aggregateId: projectId,
      })
      return knowledge
    })
  }
}
