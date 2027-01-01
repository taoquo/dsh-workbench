import { newId, nowIso } from '../domain/ids.js'
import { parseJson } from './json.js'

/** Storage for runs, assignments, grants, approvals, verification runs and the outbox queue. */

const mapDefinition = (row) => row === undefined ? null : {
  id: row.id,
  version: row.version,
  manifest: parseJson(row.manifest_json, {}),
  contentHash: row.content_hash,
  enabled: Number(row.enabled) === 1,
}

const mapRun = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  definitionId: row.definition_id,
  definitionVersion: row.definition_ver,
  status: row.status,
  waitingReason: row.waiting_reason,
  checkpoint: parseJson(row.checkpoint_json, null),
  routeReason: row.route_reason,
  source: row.source,
  planRevisionId: row.plan_revision_id ?? null,
  attribution: parseJson(row.attribution_json, {}),
  // How this run is isolated: `{ kind: 'worktree' }`, or `{ kind: 'none' }`
  // with `degraded` and `reason` when a writable workflow could not get one.
  isolation: parseJson(row.isolation_json, null),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
}

const mapRunWorkspace = (row) => row === undefined ? null : {
  runId: row.run_id,
  repoRoot: row.repo_root,
  path: row.path,
  branch: row.branch,
  baseCommit: row.base_commit ?? null,
  status: row.status,
  setup: parseJson(row.setup_json, null),
  commit: parseJson(row.commit_json, null),
  error: row.error ?? null,
  createdAt: row.created_at,
  removedAt: row.removed_at ?? null,
}

const mapStageRun = (row) => row === undefined ? null : {
  id: row.id,
  workflowRunId: row.workflow_run_id,
  stageId: row.stage_id,
  stageIndex: Number(row.stage_index),
  status: row.status,
  assignmentId: row.assignment_id,
  checkpoint: parseJson(row.checkpoint_json, null),
  startedAt: row.started_at,
  endedAt: row.ended_at,
}

const mapAssignment = (row) => row === undefined ? null : {
  id: row.id,
  workflowRunId: row.workflow_run_id,
  workItemId: row.work_item_id,
  agentProfile: row.agent_profile,
  status: row.status,
  attempt: Number(row.attempt),
  sessionId: row.session_id,
  stageId: row.stage_id,
  checkpoint: parseJson(row.checkpoint_json, null),
  report: parseJson(row.report_json, null),
  error: row.error,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
}

const mapArtifact = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  workflowRunId: row.workflow_run_id,
  assignmentId: row.assignment_id,
  uri: row.uri,
  hash: row.hash,
  mime: row.mime,
  size: Number(row.size),
  version: Number(row.version),
  contentPath: row.content_path ?? null,
  // primary = the one delivery a review decides; support/receipt = evidence.
  role: row.role ?? 'support',
  reviewStatus: row.review_status ?? 'pending',
  reviewNote: row.review_note ?? null,
  reviewedAt: row.reviewed_at ?? null,
  reviewedBy: row.reviewed_by ?? null,
  createdAt: row.created_at,
}

const mapReviewComment = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  artifactId: row.artifact_id,
  path: row.path,
  line: Number(row.line),
  side: row.side,
  body: row.body,
  status: row.status,
  createdBy: row.created_by,
  createdAt: row.created_at,
  // When the comment was folded into the instruction the next run was given.
  deliveredAt: row.delivered_at ?? null,
  resolvedAt: row.resolved_at ?? null,
  resolvedBy: row.resolved_by ?? null,
}

const mapTaskSource = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  connector: row.connector,
  title: row.title,
  uri: row.uri,
  note: row.note ?? '',
  createdBy: row.created_by ?? null,
  createdAt: row.created_at,
}

const mapReviewRound = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  artifactId: row.artifact_id,
  // The run whose work was judged; null when the run is gone.
  runId: row.run_id ?? null,
  round: Number(row.round),
  decision: row.decision,
  note: row.note ?? null,
  reviewer: row.reviewer,
  createdAt: row.created_at,
}

const mapGrant = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  assignmentId: row.assignment_id,
  policyVersion: row.policy_version,
  policy: parseJson(row.policy_json, {}),
  scope: parseJson(row.scope_json, []),
  capabilities: parseJson(row.capabilities_json, []),
  budget: parseJson(row.budget_json, {}),
  riskLevel: row.risk_level,
  revokedAt: row.revoked_at,
  revokedBy: row.revoked_by,
  createdAt: row.created_at,
}

const mapCommand = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  runId: row.run_id,
  mode: row.mode,
  body: row.body,
  status: row.status,
  deliveryState: row.delivery_state ?? 'pending',
  deliveryError: row.delivery_error ?? null,
  deliveredAt: row.delivered_at ?? null,
  createdBy: row.created_by,
  createdAt: row.created_at,
  consumedAt: row.consumed_at,
  // 1 when the instruction asked for the running turn to be aborted first.
  interrupt: Number(row.interrupt) === 1,
}

const mapApproval = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  actionType: row.action_type,
  actionHash: row.action_hash,
  payload: parseJson(row.payload_json, {}),
  summary: row.summary,
  status: row.status,
  requestedBy: row.requested_by,
  decidedBy: row.decided_by,
  decisionNote: row.decision_note,
  expiresAt: row.expires_at,
  decidedAt: row.decided_at,
  consumedAt: row.consumed_at,
  createdAt: row.created_at,
}

const mapVerification = (row) => row === undefined ? null : {
  id: row.id,
  workItemId: row.work_item_id,
  criterionId: row.criterion_id,
  status: row.status,
  summary: row.summary,
  evidence: parseJson(row.evidence_json, []),
  verifier: row.verifier,
  createdBy: row.created_by,
  createdAt: row.created_at,
}

const mapOutbox = (row) => row === undefined ? null : {
  id: row.id,
  eventId: row.event_id,
  kind: row.kind,
  payload: parseJson(row.payload_json, {}),
  status: row.status,
  attempts: Number(row.attempts),
  nextAttemptAt: row.next_attempt_at,
  idempotencyKey: row.idempotency_key,
  lastError: row.last_error,
  claimedAt: row.claimed_at ?? null,
  claimedBy: row.claimed_by ?? null,
  leaseUntil: row.lease_until ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at,
}

const placeholdersFor = (kinds) => (Array.isArray(kinds) ? kinds.map(() => '?').join(', ') : '')

export function createRuntimeRepo(db) {
  // A claim's SQL depends on how many kinds it filters for. The dispatcher asks
  // for the same few every tick, so each shape is prepared once; a caller that
  // invents a new shape on every call gets a bounded cache, not a leak.
  const claims = new Map()
  const claimFor = (shape, sql) => {
    let prepared = claims.get(shape)
    if (prepared === undefined) {
      if (claims.size >= 16) claims.clear()
      prepared = db.prepare(sql)
      claims.set(shape, prepared)
    }
    return prepared
  }
  const q = {
    upsertDefinition: db.prepare(
      `INSERT INTO workflow_definition (id, version, manifest_json, content_hash, enabled)
       VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(id, version) DO UPDATE SET
         manifest_json = excluded.manifest_json,
         content_hash = excluded.content_hash`,
    ),
    listDefinitions: db.prepare('SELECT * FROM workflow_definition WHERE enabled = 1 ORDER BY id'),
    getDefinition: db.prepare('SELECT * FROM workflow_definition WHERE id = ? ORDER BY version DESC LIMIT 1'),

    insertRun: db.prepare(
      `INSERT INTO workflow_run (id, work_item_id, definition_id, definition_ver, status,
         waiting_reason, checkpoint_json, route_reason, source, plan_revision_id,
         attribution_json, isolation_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    bindRunPlan: db.prepare('UPDATE workflow_run SET plan_revision_id = ? WHERE id = ?'),
    getRun: db.prepare('SELECT * FROM workflow_run WHERE id = ?'),
    updateRun: db.prepare(
      `UPDATE workflow_run SET status = ?, waiting_reason = ?, checkpoint_json = ?,
         isolation_json = ?, updated_at = ?
       WHERE id = ?`,
    ),
    listRunsForItem: db.prepare(
      'SELECT * FROM workflow_run WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    // The newest runs of many tasks in one read, `limit` per task (see
    // `listRunsForItems`).
    listRunsForItems: db.prepare(
      `SELECT * FROM (
         SELECT *, ROW_NUMBER() OVER (
           PARTITION BY work_item_id ORDER BY created_at DESC
         ) AS row_no
         FROM workflow_run
         WHERE work_item_id IN (SELECT value FROM json_each(?))
       ) WHERE row_no <= ?`,
    ),
    listRunsByStatus: db.prepare('SELECT * FROM workflow_run WHERE status = ? ORDER BY created_at DESC LIMIT ?'),

    // The isolated workspace of a run. One row per run that asked for one; a
    // run that degraded to read-only execution has no row, and its `isolation`
    // says why.
    insertRunWorkspace: db.prepare(
      `INSERT INTO run_workspace (run_id, repo_root, path, branch, base_commit, status,
         setup_json, commit_json, error, created_at, removed_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL)`,
    ),
    getRunWorkspace: db.prepare('SELECT * FROM run_workspace WHERE run_id = ?'),
    updateRunWorkspace: db.prepare(
      `UPDATE run_workspace SET base_commit = ?, status = ?, setup_json = ?, commit_json = ?,
         error = ?, removed_at = ?
       WHERE run_id = ?`,
    ),
    listRunWorkspaces: db.prepare('SELECT * FROM run_workspace ORDER BY created_at ASC, rowid ASC'),
    listRunWorkspacesForItem: db.prepare(
      `SELECT w.* FROM run_workspace w JOIN workflow_run r ON r.id = w.run_id
       WHERE r.work_item_id = ? ORDER BY w.created_at ASC, w.rowid ASC`,
    ),

    insertStage: db.prepare(
      `INSERT INTO workflow_stage_run (id, workflow_run_id, stage_id, stage_index, status,
         assignment_id, checkpoint_json, started_at, ended_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getStage: db.prepare('SELECT * FROM workflow_stage_run WHERE workflow_run_id = ? AND stage_index = ?'),
    updateStage: db.prepare(
      `UPDATE workflow_stage_run SET status = ?, assignment_id = ?, checkpoint_json = ?, ended_at = ?
       WHERE id = ?`,
    ),
    listStages: db.prepare(
      'SELECT * FROM workflow_stage_run WHERE workflow_run_id = ? ORDER BY stage_index ASC',
    ),

    insertAssignment: db.prepare(
      `INSERT INTO assignment (id, workflow_run_id, work_item_id, agent_profile, status, attempt,
         session_id, stage_id, checkpoint_json, report_json, error, started_at, ended_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getAssignment: db.prepare('SELECT * FROM assignment WHERE id = ?'),
    updateAssignment: db.prepare(
      `UPDATE assignment SET status = ?, session_id = ?, checkpoint_json = ?, report_json = ?,
         error = ?, started_at = ?, ended_at = ?, updated_at = ? WHERE id = ?`,
    ),
    listAssignmentsForRun: db.prepare(
      'SELECT * FROM assignment WHERE workflow_run_id = ? ORDER BY created_at ASC',
    ),
    listAssignmentsForItem: db.prepare(
      'SELECT * FROM assignment WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    listLiveAssignments: db.prepare(
      "SELECT * FROM assignment WHERE status IN ('starting', 'running') ORDER BY created_at ASC",
    ),
    latestAttempt: db.prepare(
      'SELECT MAX(attempt) AS attempt FROM assignment WHERE workflow_run_id = ? AND stage_id = ?',
    ),
    // Team page: one row per (profile, status); the UI folds them into counts.
    // Counts match the roster's recent list: both describe live work, so a
    // profile never says "16 runs" above "no execution records".
    assignmentCounts: db.prepare(
      `SELECT a.agent_profile AS profile, a.status, COUNT(*) AS n
         FROM assignment a JOIN work_item w ON w.id = a.work_item_id
        WHERE w.status NOT IN ('archived', 'canceled')
        GROUP BY a.agent_profile, a.status`,
    ),
    // Archived and canceled work is still history, but it is not what the team
    // is doing now; the roster lists only live work.
    recentAssignmentsForProfile: db.prepare(
      `SELECT a.*, w.title AS item_title, w.status AS item_status FROM assignment a
         JOIN work_item w ON w.id = a.work_item_id
        WHERE a.agent_profile = ? AND w.status NOT IN ('archived', 'canceled')
        ORDER BY a.created_at DESC LIMIT ?`,
    ),
    // Presence needs a clock, not a lifetime total: an agent that finished
    // twenty runs last month is not working now.
    activityCounts: db.prepare(
      `SELECT a.agent_profile AS profile, a.status, COUNT(*) AS n, MAX(a.updated_at) AS last_at
         FROM assignment a JOIN work_item w ON w.id = a.work_item_id
        WHERE a.created_at >= ? AND w.status NOT IN ('archived', 'canceled')
        GROUP BY a.agent_profile, a.status`,
    ),
    currentAssignments: db.prepare(
      `SELECT a.agent_profile AS profile, a.id, a.work_item_id, a.stage_id, a.status,
              a.started_at, w.title AS item_title
         FROM assignment a JOIN work_item w ON w.id = a.work_item_id
        WHERE a.status IN ('starting', 'running')
        ORDER BY a.started_at ASC`,
    ),
    // Analytics reads three narrow projections: open tasks plus anything that
    // was touched in the window, terminal runs in the window, and terminal
    // assignment attempts in the window. Aggregation happens in the service.
    analyticsTaskRows: db.prepare(
      `SELECT status, created_at, completed_at FROM work_item
        WHERE created_at >= ? OR completed_at >= ?
           OR status NOT IN ('completed', 'archived', 'canceled')`,
    ),
    analyticsRunRows: db.prepare(
      `SELECT status, created_at, updated_at FROM workflow_run
        WHERE created_at >= ? OR updated_at >= ?`,
    ),
    analyticsAssignmentRows: db.prepare(
      `SELECT agent_profile, status, created_at, started_at, ended_at FROM assignment
        WHERE status IN ('completed', 'failed')
          AND (ended_at >= ? OR (ended_at IS NULL AND created_at >= ?))`,
    ),

    insertArtifact: db.prepare(
      `INSERT INTO artifact (id, work_item_id, workflow_run_id, assignment_id, uri, hash, mime,
         size, version, content_path, role, review_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getArtifact: db.prepare('SELECT * FROM artifact WHERE id = ?'),
    deleteArtifact: db.prepare('DELETE FROM artifact WHERE id = ?'),
    closedItemIds: db.prepare("SELECT id FROM work_item WHERE status IN ('archived', 'canceled')"),
    setArtifactRole: db.prepare('UPDATE artifact SET role = ? WHERE id = ?'),
    demotePrimary: db.prepare(
      "UPDATE artifact SET role = 'support' WHERE work_item_id = ? AND role = 'primary'",
    ),
    reviewArtifact: db.prepare(
      `UPDATE artifact SET review_status = ?, review_note = ?, reviewed_at = ?, reviewed_by = ?
        WHERE id = ?`,
    ),
    latestArtifactVersion: db.prepare(
      `SELECT COALESCE(MAX(version), 0) AS v FROM artifact WHERE uri = ?`,
    ),
    // Newest first, and the later row first when two share a created_at: one
    // millisecond can hold several writes, and a caller that turns the order
    // around for "oldest first" needs the rows of a tie in a known order.
    listArtifactsForItem: db.prepare(
      'SELECT * FROM artifact WHERE work_item_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ),
    primaryArtifact: db.prepare(
      `SELECT * FROM artifact WHERE work_item_id = ? AND role = 'primary'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ),
    // The primary of many tasks in one read (see `primaryArtifactsForItems`).
    // The ids travel as one JSON array, so the statement is prepared once
    // whatever the page size.
    primaryArtifactsForItems: db.prepare(
      `SELECT * FROM (
         SELECT *, ROW_NUMBER() OVER (
           PARTITION BY work_item_id ORDER BY created_at DESC, rowid DESC
         ) AS row_no
         FROM artifact
         WHERE work_item_id IN (SELECT value FROM json_each(?)) AND role = 'primary'
       ) WHERE row_no = 1`,
    ),
    // The answer a stage wrote, as opposed to its JSON receipt.
    deliverableForAssignment: db.prepare(
      `SELECT * FROM artifact WHERE assignment_id = ? AND uri LIKE '%/deliverable.md'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ),
    // The last answer any stage of a run wrote.
    deliverableForRun: db.prepare(
      `SELECT * FROM artifact WHERE workflow_run_id = ? AND uri LIKE '%/deliverable.md'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ),
    getReportArtifact: db.prepare(
      'SELECT * FROM artifact WHERE assignment_id = ? AND mime = ? ORDER BY created_at DESC LIMIT 1',
    ),
    // One of a run's own artifacts, by the last segment of its URI
    // (`workbench://run/<runId>/diff.json`).
    getRunArtifact: db.prepare(
      'SELECT * FROM artifact WHERE workflow_run_id = ? AND uri = ? ORDER BY created_at DESC LIMIT 1',
    ),

    // Line-level review comments. A comment belongs to one artifact (the diff
    // it was written on) and lives until it is resolved; `delivered_at` says
    // when it was handed to a run as an instruction.
    insertReviewComment: db.prepare(
      `INSERT INTO review_comment (id, work_item_id, artifact_id, path, line, side, body, status,
         created_by, created_at, delivered_at, resolved_at, resolved_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL, NULL, NULL)`,
    ),
    getReviewComment: db.prepare('SELECT * FROM review_comment WHERE id = ?'),
    listReviewComments: db.prepare(
      'SELECT * FROM review_comment WHERE artifact_id = ? ORDER BY created_at ASC, rowid ASC',
    ),
    listOpenReviewCommentsForItem: db.prepare(
      `SELECT * FROM review_comment WHERE work_item_id = ? AND status = 'open'
       ORDER BY created_at ASC, rowid ASC`,
    ),
    deliverReviewComment: db.prepare('UPDATE review_comment SET delivered_at = ? WHERE id = ?'),
    resolveReviewComment: db.prepare(
      "UPDATE review_comment SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE id = ?",
    ),
    resolveOpenReviewComments: db.prepare(
      `UPDATE review_comment SET status = 'resolved', resolved_at = ?, resolved_by = ?
        WHERE artifact_id = ? AND status = 'open'`,
    ),

    // Review rounds: one row per review decision, in order (see migration 14).
    insertReviewRound: db.prepare(
      `INSERT INTO review_round (id, work_item_id, artifact_id, run_id, round, decision, note,
         reviewer, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getReviewRound: db.prepare('SELECT * FROM review_round WHERE id = ?'),
    nextReviewRound: db.prepare(
      'SELECT COALESCE(MAX(round), 0) + 1 AS round FROM review_round WHERE work_item_id = ?',
    ),
    listReviewRounds: db.prepare(
      'SELECT * FROM review_round WHERE work_item_id = ? ORDER BY round ASC',
    ),

    // Task sources: external addresses attached through a connector.
    insertTaskSource: db.prepare(
      `INSERT INTO task_source (id, work_item_id, connector, title, uri, note, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getTaskSource: db.prepare('SELECT * FROM task_source WHERE id = ?'),
    listTaskSources: db.prepare(
      'SELECT * FROM task_source WHERE work_item_id = ? ORDER BY created_at ASC, rowid ASC',
    ),
    deleteTaskSource: db.prepare('DELETE FROM task_source WHERE id = ?'),

    insertGrant: db.prepare(
      `INSERT INTO execution_grant (id, work_item_id, assignment_id, policy_version, scope_json,
         capabilities_json, budget_json, risk_level, policy_json, revoked_at, revoked_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    ),
    revokeGrant: db.prepare(
      'UPDATE execution_grant SET revoked_at = ?, revoked_by = ? WHERE id = ?',
    ),
    revokeGrantsForAssignment: db.prepare(
      'UPDATE execution_grant SET revoked_at = ?, revoked_by = ? WHERE assignment_id = ? AND revoked_at IS NULL',
    ),
    getGrant: db.prepare('SELECT * FROM execution_grant WHERE id = ?'),
    listGrantsForAssignment: db.prepare(
      'SELECT * FROM execution_grant WHERE assignment_id = ? ORDER BY created_at DESC, rowid DESC',
    ),
    listGrantsForItem: db.prepare(
      'SELECT * FROM execution_grant WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    activeGrantsForItem: db.prepare(
      'SELECT * FROM execution_grant WHERE work_item_id = ? AND revoked_at IS NULL ORDER BY created_at DESC',
    ),

    insertApproval: db.prepare(
      `INSERT INTO approval_request (id, work_item_id, action_type, action_hash, payload_json, summary,
         status, requested_by, decided_by, decision_note, expires_at, decided_at, consumed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?)`,
    ),
    getApproval: db.prepare('SELECT * FROM approval_request WHERE id = ?'),
    // Archived/canceled items must not surface as live blockers. Approvals
    // without a work item have no lifecycle to check and stay listed.
    listApprovals: db.prepare(
      `SELECT a.* FROM approval_request a
       LEFT JOIN work_item w ON w.id = a.work_item_id
       WHERE a.status = ? AND (w.status IS NULL OR w.status NOT IN ('archived', 'canceled'))
       ORDER BY a.created_at ASC LIMIT ?`,
    ),
    // History keeps every decision, including ones whose task was archived or
    // canceled: the question "what did I approve last week" survives the task.
    // The Inbox total: the rows `listApprovals` shows, counted without
    // reading them, so a count is exact however many there are.
    countApprovals: db.prepare(
      `SELECT COUNT(*) AS n FROM approval_request a
       LEFT JOIN work_item w ON w.id = a.work_item_id
       WHERE a.status = ? AND (w.status IS NULL OR w.status NOT IN ('archived', 'canceled'))`,
    ),
    listApprovalsHistory: db.prepare(
      'SELECT * FROM approval_request ORDER BY created_at DESC LIMIT ?',
    ),
    listApprovalsForItem: db.prepare(
      'SELECT * FROM approval_request WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    listPendingApprovalsForItem: db.prepare(
      `SELECT * FROM approval_request WHERE work_item_id = ? AND status = 'pending'
       ORDER BY created_at ASC`,
    ),
    // The same for many tasks in one read: the notification feed. The ids
    // travel as one JSON array, so the statement is prepared once whatever
    // the page size.
    listPendingApprovalsForItems: db.prepare(
      `SELECT * FROM approval_request
       WHERE work_item_id IN (SELECT value FROM json_each(?)) AND status = 'pending'
       ORDER BY created_at ASC`,
    ),
    // An approval past its deadline is a fact, not a pending decision. Marking
    // it keeps the Inbox honest and leaves the row (with decided_at) as history.
    expireApprovals: db.prepare(
      `UPDATE approval_request SET status = 'expired', decided_at = ?
        WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`,
    ),
    // Both are conditional on the state the caller read: the database, not the
    // caller's memory of the row, is what refuses a second decision or a
    // second execution.
    decideApproval: db.prepare(
      `UPDATE approval_request SET status = ?, decided_by = ?, decision_note = ?, decided_at = ?
       WHERE id = ? AND status = 'pending'`,
    ),
    consumeApproval: db.prepare(
      `UPDATE approval_request SET consumed_at = ?
       WHERE id = ? AND consumed_at IS NULL AND status = 'approved'`,
    ),

    insertCommand: db.prepare(
      `INSERT INTO work_item_command (id, work_item_id, run_id, mode, body, status, created_by, created_at, interrupt)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    ),
    getCommand: db.prepare('SELECT * FROM work_item_command WHERE id = ?'),
    listCommandsForItem: db.prepare(
      'SELECT * FROM work_item_command WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    listPendingCommands: db.prepare(
      `SELECT * FROM work_item_command
        WHERE work_item_id = ? AND status = 'pending' AND (run_id IS NULL OR run_id = ?)
        ORDER BY created_at ASC`,
    ),
    consumeCommand: db.prepare(
      `UPDATE work_item_command
          SET status = 'consumed', consumed_at = ?,
              delivery_state = 'delivered', delivered_at = ?, delivery_error = NULL
        WHERE id = ?`,
    ),
    setCommandDelivery: db.prepare(
      `UPDATE work_item_command SET delivery_state = ?, delivery_error = ? WHERE id = ?`,
    ),
    setCommandDeliveredAt: db.prepare(
      `UPDATE work_item_command SET delivered_at = ? WHERE id = ?`,
    ),

    insertVerification: db.prepare(
      `INSERT INTO verification_run (id, work_item_id, criterion_id, status, summary, evidence_json,
         verifier, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getVerification: db.prepare('SELECT * FROM verification_run WHERE id = ?'),
    listVerificationsFor: db.prepare(
      'SELECT * FROM verification_run WHERE work_item_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    listVerificationsForCriterion: db.prepare(
      'SELECT * FROM verification_run WHERE work_item_id = ? AND criterion_id = ? ORDER BY created_at DESC LIMIT ?',
    ),

    claimOutbox: db.prepare(
      `SELECT * FROM outbox_message
       WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
       ORDER BY created_at ASC LIMIT ?`,
    ),
    // The kind-filtered claims are built in claimOutbox, once per shape of the
    // filter; this is the heartbeat a lease renews with.
    renewOutboxLease: db.prepare(
      `UPDATE outbox_message SET lease_until = ?, updated_at = ?
        WHERE id = ? AND claimed_by = ? AND status = 'pending'`,
    ),
    // A pending row whose lease ran out was held by a process that is gone (or
    // stopped answering). Clearing the lease makes the row plainly claimable.
    releaseExpiredOutboxLeases: db.prepare(
      `UPDATE outbox_message SET claimed_by = NULL, claimed_at = NULL, lease_until = NULL
        WHERE status = 'pending' AND lease_until IS NOT NULL AND lease_until <= ?`,
    ),
    getOutbox: db.prepare('SELECT * FROM outbox_message WHERE id = ?'),
    getOutboxByKey: db.prepare('SELECT * FROM outbox_message WHERE idempotency_key = ?'),
    listOutbox: db.prepare('SELECT * FROM outbox_message ORDER BY created_at DESC LIMIT ?'),
    // A failure can be older than the newest N rows, so the UI asks for the
    // status directly instead of scanning a page of history.
    listOutboxByStatus: db.prepare(
      'SELECT * FROM outbox_message WHERE status = ? ORDER BY created_at DESC LIMIT ?',
    ),
    // The three statements that finish a message take the lease off the row in
    // the same step. With an owner, they only finish a row that owner still
    // holds: a worker whose lease expired must not overwrite the work of the
    // one that took over, nor touch a row that is already finished.
    markDispatched: db.prepare(
      `UPDATE outbox_message SET status = 'dispatched', attempts = attempts + 1, completed_at = ?,
         last_error = NULL, updated_at = ?, claimed_by = NULL, claimed_at = NULL, lease_until = NULL
       WHERE id = ? AND (? IS NULL OR claimed_by = ?)`,
    ),
    markSkipped: db.prepare(
      `UPDATE outbox_message SET status = 'skipped', attempts = attempts + 1, completed_at = ?,
         last_error = ?, updated_at = ?, claimed_by = NULL, claimed_at = NULL, lease_until = NULL
       WHERE id = ? AND (? IS NULL OR claimed_by = ?)`,
    ),
    retryOutbox: db.prepare(
      `UPDATE outbox_message SET status = ?, attempts = attempts + 1, next_attempt_at = ?,
         last_error = ?, updated_at = ?, claimed_by = NULL, claimed_at = NULL, lease_until = NULL
       WHERE id = ? AND (? IS NULL OR claimed_by = ?)`,
    ),
    // A human retry is a fresh start: the attempt budget resets, otherwise a
    // dead row that already spent five attempts dies again on the first error.
    manualRetryOutbox: db.prepare(
      `UPDATE outbox_message SET status = 'pending', attempts = 0, next_attempt_at = NULL,
         last_error = NULL, completed_at = NULL, updated_at = ?,
         claimed_by = NULL, claimed_at = NULL, lease_until = NULL WHERE id = ?`,
    ),
    // Delivered and skipped rows are history: past the retention window they
    // are deleted. Pending and failed rows are work, or a decision, and stay.
    // A row finished before `completed_at` existed is dated by its last update.
    pruneFinishedOutbox: db.prepare(
      `DELETE FROM outbox_message
        WHERE status IN ('dispatched', 'skipped') AND COALESCE(completed_at, updated_at) < ?`,
    ),
  }

  return {
    upsertDefinition(definition) {
      q.upsertDefinition.run(
        definition.id,
        definition.version,
        JSON.stringify(definition.manifest),
        definition.hash,
      )
    },
    listDefinitions: () => q.listDefinitions.all().map(mapDefinition),
    getDefinition: (id) => mapDefinition(q.getDefinition.get(id)),

    createRun(input) {
      const id = input.id ?? newId('run')
      const now = nowIso()
      q.insertRun.run(
        id,
        input.workItemId,
        input.definitionId,
        input.definitionVersion,
        input.status ?? 'running',
        input.waitingReason ?? null,
        input.checkpoint === undefined ? null : JSON.stringify(input.checkpoint),
        input.routeReason ?? null,
        input.source ?? 'router',
        input.planRevisionId ?? null,
        JSON.stringify(input.attribution ?? {}),
        input.isolation === undefined || input.isolation === null ? null : JSON.stringify(input.isolation),
        now,
        now,
      )
      return mapRun(q.getRun.get(id))
    },
    bindRunPlanRevision(runId, planRevisionId) {
      q.bindRunPlan.run(planRevisionId, runId)
      return mapRun(q.getRun.get(runId))
    },
    getRun: (id) => mapRun(q.getRun.get(id)),
    updateRun(run) {
      q.updateRun.run(
        run.status,
        run.waitingReason ?? null,
        run.checkpoint === undefined || run.checkpoint === null ? null : JSON.stringify(run.checkpoint),
        run.isolation === undefined || run.isolation === null ? null : JSON.stringify(run.isolation),
        nowIso(),
        run.id,
      )
      return mapRun(q.getRun.get(run.id))
    },
    listRunsForItem: (id, limit = 20) => q.listRunsForItem.all(id, limit).map(mapRun),
    /** `[itemId, runs[]]` for every task that has a run, newest first. */
    listRunsForItems: (itemIds, limit = 10) => {
      const byItem = new Map()
      if (itemIds.length === 0) return []
      for (const row of q.listRunsForItems.all(JSON.stringify(itemIds), limit)) {
        const runs = byItem.get(row.work_item_id) ?? []
        runs.push(mapRun(row))
        byItem.set(row.work_item_id, runs)
      }
      return [...byItem]
    },
    listRunsByStatus: (status, limit = 50) => q.listRunsByStatus.all(status, limit).map(mapRun),

    createRunWorkspace(input) {
      q.insertRunWorkspace.run(
        input.runId,
        input.repoRoot,
        input.path,
        input.branch,
        input.baseCommit ?? null,
        input.status ?? 'creating',
        nowIso(),
      )
      return mapRunWorkspace(q.getRunWorkspace.get(input.runId))
    },
    getRunWorkspace: (runId) => mapRunWorkspace(q.getRunWorkspace.get(runId)),
    updateRunWorkspace(workspace) {
      q.updateRunWorkspace.run(
        workspace.baseCommit ?? null,
        workspace.status,
        workspace.setup === undefined || workspace.setup === null ? null : JSON.stringify(workspace.setup),
        workspace.commit === undefined || workspace.commit === null ? null : JSON.stringify(workspace.commit),
        workspace.error ?? null,
        workspace.removedAt ?? null,
        workspace.runId,
      )
      return mapRunWorkspace(q.getRunWorkspace.get(workspace.runId))
    },
    listRunWorkspaces: () => q.listRunWorkspaces.all().map(mapRunWorkspace),
    listRunWorkspacesForItem: (itemId) => q.listRunWorkspacesForItem.all(itemId).map(mapRunWorkspace),

    createStageRun(input) {
      const id = input.id ?? newId('stg')
      const now = nowIso()
      q.insertStage.run(
        id,
        input.workflowRunId,
        input.stageId,
        input.stageIndex,
        input.status ?? 'pending',
        input.assignmentId ?? null,
        null,
        input.startedAt ?? null,
        null,
      )
      return mapStageRun(q.getStage.get(input.workflowRunId, input.stageIndex))
    },
    getStageRun: (runId, index) => mapStageRun(q.getStage.get(runId, index)),
    updateStageRun(stageRun) {
      q.updateStage.run(
        stageRun.status,
        stageRun.assignmentId ?? null,
        stageRun.checkpoint === undefined || stageRun.checkpoint === null
          ? null
          : JSON.stringify(stageRun.checkpoint),
        stageRun.endedAt ?? null,
        stageRun.id,
      )
      return mapStageRun(q.getStage.get(stageRun.workflowRunId, stageRun.stageIndex))
    },
    listStageRuns: (runId) => q.listStages.all(runId).map(mapStageRun),

    createAssignment(input) {
      const id = input.id ?? newId('asg')
      const now = nowIso()
      const attemptRow = q.latestAttempt.get(input.workflowRunId ?? '', input.stageId ?? '')
      const attempt = input.attempt ?? (Number(attemptRow?.attempt ?? 0) + 1)
      q.insertAssignment.run(
        id,
        input.workflowRunId ?? null,
        input.workItemId,
        input.agentProfile,
        input.status ?? 'starting',
        attempt,
        input.sessionId ?? null,
        input.stageId ?? null,
        null,
        null,
        null,
        null,
        null,
        now,
        now,
      )
      return mapAssignment(q.getAssignment.get(id))
    },
    getAssignment: (id) => mapAssignment(q.getAssignment.get(id)),
    updateAssignment(assignment) {
      q.updateAssignment.run(
        assignment.status,
        assignment.sessionId ?? null,
        assignment.checkpoint === undefined || assignment.checkpoint === null
          ? null
          : JSON.stringify(assignment.checkpoint),
        assignment.report === undefined || assignment.report === null
          ? null
          : JSON.stringify(assignment.report),
        assignment.error ?? null,
        assignment.startedAt ?? null,
        assignment.endedAt ?? null,
        nowIso(),
        assignment.id,
      )
      return mapAssignment(q.getAssignment.get(assignment.id))
    },
    listAssignmentsForRun: (runId) => q.listAssignmentsForRun.all(runId).map(mapAssignment),
    listAssignmentsForItem: (itemId, limit = 20) => q.listAssignmentsForItem.all(itemId, limit).map(mapAssignment),
    listLiveAssignments: () => q.listLiveAssignments.all().map(mapAssignment),
    assignmentCounts: () => q.assignmentCounts.all().map((row) => ({
      profile: row.profile, status: row.status, count: Number(row.n),
    })),
    recentAssignmentsForProfile: (profile, limit = 3) => q.recentAssignmentsForProfile.all(profile, limit)
      .map((row) => ({ ...mapAssignment(row), itemTitle: row.item_title, itemStatus: row.item_status })),
    activityCounts: (sinceIso) => q.activityCounts.all(sinceIso).map((row) => ({
      profile: row.profile, status: row.status, count: Number(row.n), lastAt: row.last_at,
    })),
    currentAssignments: () => q.currentAssignments.all().map((row) => ({
      profile: row.profile,
      assignmentId: row.id,
      workItemId: row.work_item_id,
      stageId: row.stage_id,
      status: row.status,
      startedAt: row.started_at,
      itemTitle: row.item_title,
    })),
    analyticsInputs(sinceIso) {
      return {
        tasks: q.analyticsTaskRows.all(sinceIso, sinceIso).map((row) => ({
          status: row.status,
          createdAt: row.created_at,
          completedAt: row.completed_at,
        })),
        runs: q.analyticsRunRows.all(sinceIso, sinceIso).map((row) => ({
          status: row.status,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        })),
        assignments: q.analyticsAssignmentRows.all(sinceIso, sinceIso).map((row) => ({
          profile: row.agent_profile,
          status: row.status,
          createdAt: row.created_at,
          startedAt: row.started_at,
          endedAt: row.ended_at,
        })),
      }
    },

    createArtifact(input) {
      const id = input.id ?? newId('art')
      const version = input.version ?? (Number(q.latestArtifactVersion.get(input.uri)?.v ?? 0) + 1)
      // A JSON receipt is never the delivery, even when a caller forgets to
      // say so. Everything else starts as support; finishing a run promotes
      // its final answer to primary.
      const role = input.role ?? (/\/report\.json$/.test(input.uri) ? 'receipt' : 'support')
      q.insertArtifact.run(
        id,
        input.workItemId ?? null,
        input.workflowRunId ?? null,
        input.assignmentId ?? null,
        input.uri,
        input.hash,
        input.mime,
        input.size ?? 0,
        version,
        input.contentPath ?? null,
        role,
        input.reviewStatus ?? 'pending',
        nowIso(),
      )
      return mapArtifact(q.getArtifact.get(id))
    },
    getArtifact: (id) => mapArtifact(q.getArtifact.get(id)),
    /** Forget one artifact row. The body stays in the content-addressed store. */
    deleteArtifact: (id) => Number(q.deleteArtifact.run(id)?.changes ?? 0),
    /** Tasks whose attachments and activity no longer need to exist on disk. */
    listClosedItemIds: () => q.closedItemIds.all().map((row) => row.id),
    setArtifactRole(id, role) {
      q.setArtifactRole.run(role, id)
      return mapArtifact(q.getArtifact.get(id))
    },
    /** Make one artifact the item's delivery decision; the previous one steps back. */
    promotePrimary(itemId, artifactId) {
      q.demotePrimary.run(itemId)
      q.setArtifactRole.run('primary', artifactId)
      return mapArtifact(q.getArtifact.get(artifactId))
    },
    /** The run's final answer if a runtime wrote one (the simulator does not). */
    deliverableForAssignment: (assignmentId) =>
      mapArtifact(q.deliverableForAssignment.get(assignmentId)),
    /** The run's last answer, whichever of its stages wrote it. */
    deliverableForRun: (runId) => mapArtifact(q.deliverableForRun.get(runId)),
    reviewArtifact(id, { status, note, by }) {
      q.reviewArtifact.run(status, note ?? null, nowIso(), by ?? 'human:local', id)
      return mapArtifact(q.getArtifact.get(id))
    },
    listArtifactsForItem: (itemId, limit = 50) => q.listArtifactsForItem.all(itemId, limit).map(mapArtifact),
    primaryArtifactForItem: (itemId) => mapArtifact(q.primaryArtifact.get(itemId)),
    /** `[itemId, artifact]` for every task that has a primary deliverable. */
    primaryArtifactsForItems: (itemIds) => (itemIds.length === 0
      ? []
      : q.primaryArtifactsForItems.all(JSON.stringify(itemIds))
        .map((row) => [row.work_item_id, mapArtifact(row)])),
    getReportArtifact: (assignmentId, mime = 'application/json') =>
      mapArtifact(q.getReportArtifact.get(assignmentId, mime)),
    getRunArtifact: (runId, name) =>
      mapArtifact(q.getRunArtifact.get(runId, `workbench://run/${runId}/${name}`)),

    createReviewComment(input) {
      const id = input.id ?? newId('rcm')
      q.insertReviewComment.run(
        id,
        input.workItemId,
        input.artifactId,
        input.path,
        input.line,
        input.side,
        input.body,
        input.createdBy ?? 'human:local',
        nowIso(),
      )
      return mapReviewComment(q.getReviewComment.get(id))
    },
    getReviewComment: (id) => mapReviewComment(q.getReviewComment.get(id)),
    listReviewComments: (artifactId) => q.listReviewComments.all(artifactId).map(mapReviewComment),
    listOpenReviewCommentsForItem: (itemId) =>
      q.listOpenReviewCommentsForItem.all(itemId).map(mapReviewComment),
    markReviewCommentDelivered(id, at = nowIso()) {
      q.deliverReviewComment.run(at, id)
      return mapReviewComment(q.getReviewComment.get(id))
    },
    resolveReviewComment(id, { by = 'human:local', at = nowIso() } = {}) {
      q.resolveReviewComment.run(at, by, id)
      return mapReviewComment(q.getReviewComment.get(id))
    },
    /** Accepting a deliverable settles the questions still open on it. Returns how many. */
    resolveOpenReviewComments(artifactId, { by = 'human:local', at = nowIso() } = {}) {
      return Number(q.resolveOpenReviewComments.run(at, by, artifactId)?.changes ?? 0)
    },

    /**
     * Record one review decision as the next round of this task's review.
     * Rounds are numbered per task, so its first decision is round 1 whatever
     * it was made on.
     */
    createReviewRound(input) {
      const id = input.id ?? newId('rvr')
      const round = Number(q.nextReviewRound.get(input.workItemId)?.round ?? 1)
      q.insertReviewRound.run(
        id,
        input.workItemId,
        input.artifactId,
        input.runId ?? null,
        round,
        input.decision,
        input.note ?? null,
        input.reviewer ?? 'human:local',
        nowIso(),
      )
      return mapReviewRound(q.getReviewRound.get(id))
    },
    listReviewRounds: (itemId) => q.listReviewRounds.all(itemId).map(mapReviewRound),

    createTaskSource(input) {
      const id = input.id ?? newId('src')
      q.insertTaskSource.run(
        id,
        input.workItemId,
        input.connector,
        input.title,
        input.uri,
        input.note ?? '',
        input.createdBy ?? 'human:local',
        nowIso(),
      )
      return mapTaskSource(q.getTaskSource.get(id))
    },
    getTaskSource: (id) => mapTaskSource(q.getTaskSource.get(id)),
    listTaskSources: (itemId) => q.listTaskSources.all(itemId).map(mapTaskSource),
    deleteTaskSource: (id) => Number(q.deleteTaskSource.run(id)?.changes ?? 0),

    createGrant(input) {
      const id = input.id ?? newId('grt')
      q.insertGrant.run(
        id,
        input.workItemId,
        input.assignmentId ?? null,
        input.policyVersion ?? 'v1',
        JSON.stringify(input.scope ?? []),
        JSON.stringify(input.capabilities ?? []),
        JSON.stringify(input.budget ?? {}),
        input.riskLevel ?? 'low',
        JSON.stringify(input.policy ?? {}),
        nowIso(),
      )
      return mapGrant(q.getGrant.get(id));
    },
    revokeGrant(id, by = 'system') {
      q.revokeGrant.run(nowIso(), by, id)
      return mapGrant(q.getGrant.get(id))
    },
    revokeGrantsForAssignment(assignmentId, by = 'system') {
      q.revokeGrantsForAssignment.run(nowIso(), by, assignmentId)
    },
    listGrantsForItem: (itemId, limit = 20) => q.listGrantsForItem.all(itemId, limit).map(mapGrant),
    listGrantsForAssignment: (assignmentId) => q.listGrantsForAssignment.all(assignmentId).map(mapGrant),
    activeGrantsForItem: (itemId) => q.activeGrantsForItem.all(itemId).map(mapGrant),

    createApproval(input) {
      const id = input.id ?? newId('apv')
      q.insertApproval.run(
        id,
        input.workItemId ?? null,
        input.actionType,
        input.actionHash,
        JSON.stringify(input.payload ?? {}),
        input.summary,
        input.status ?? 'pending',
        input.requestedBy ?? 'system',
        input.expiresAt ?? null,
        nowIso(),
      )
      return mapApproval(q.getApproval.get(id))
    },
    createCommand(input) {
      const id = input.id ?? newId('cmd')
      q.insertCommand.run(
        id,
        input.workItemId,
        input.runId ?? null,
        input.mode,
        input.body,
        input.createdBy,
        nowIso(),
        input.interrupt === true ? 1 : 0,
      )
      return mapCommand(q.getCommand.get(id))
    },
    getCommand: (id) => mapCommand(q.getCommand.get(id)),
    listCommandsForItem: (itemId, limit = 50) =>
      q.listCommandsForItem.all(itemId, limit).map(mapCommand),
    listPendingCommands: (itemId, runId) =>
      q.listPendingCommands.all(itemId, runId ?? '').map(mapCommand),
    consumeCommand(id) {
      const now = nowIso()
      q.consumeCommand.run(now, now, id)
      return mapCommand(q.getCommand.get(id))
    },
    setCommandDelivery(id, state, error = null) {
      q.setCommandDelivery.run(state, error, id)
      if (state === 'delivered') q.setCommandDeliveredAt.run(nowIso(), id)
      return mapCommand(q.getCommand.get(id))
    },

    getApproval: (id) => mapApproval(q.getApproval.get(id)),
    expireApprovals(now = nowIso()) {
      return Number(q.expireApprovals.run(now, now).changes ?? 0)
    },
    listApprovals: (status = 'pending', limit = 50) => q.listApprovals.all(status, limit).map(mapApproval),
    countApprovals: (status = 'pending') => Number(q.countApprovals.get(status)?.n ?? 0),
    listApprovalsHistory: (limit = 50) => q.listApprovalsHistory.all(limit).map(mapApproval),
    listApprovalsForItem: (itemId, limit = 20) => q.listApprovalsForItem.all(itemId, limit).map(mapApproval),
    listPendingApprovalsForItem: (itemId) => q.listPendingApprovalsForItem.all(itemId).map(mapApproval),
    /** `[itemId, approvals[]]` for every task that has a pending approval. */
    listPendingApprovalsForItems: (itemIds) => {
      const byItem = new Map()
      if (itemIds.length === 0) return []
      for (const row of q.listPendingApprovalsForItems.all(JSON.stringify(itemIds))) {
        const approvals = byItem.get(row.work_item_id) ?? []
        approvals.push(mapApproval(row))
        byItem.set(row.work_item_id, approvals)
      }
      return [...byItem]
    },
    /** The decided approval, or null when it was no longer pending. */
    decideApproval(id, { status, decidedBy, note }) {
      const changed = q.decideApproval.run(status, decidedBy, note ?? null, nowIso(), id).changes
      return changed > 0 ? mapApproval(q.getApproval.get(id)) : null
    },
    /** The consumed approval, or null when it was no longer an unexecuted, approved one. */
    consumeApproval(id) {
      const changed = q.consumeApproval.run(nowIso(), id).changes
      return changed > 0 ? mapApproval(q.getApproval.get(id)) : null
    },

    createVerificationRun(input) {
      const id = input.id ?? newId('ver')
      q.insertVerification.run(
        id,
        input.workItemId,
        input.criterionId ?? null,
        input.status,
        input.summary ?? null,
        JSON.stringify(input.evidence ?? []),
        input.verifier ?? null,
        input.createdBy ?? null,
        nowIso(),
      )
      return mapVerification(q.getVerification.get(id))
    },
    listVerificationsFor: (itemId, limit = 50) => q.listVerificationsFor.all(itemId, limit).map(mapVerification),
    listVerificationsForCriterion: (itemId, criterionId, limit = 20) =>
      q.listVerificationsForCriterion.all(itemId, criterionId, limit).map(mapVerification),

    /**
     * Due messages, optionally of certain kinds only, oldest first.
     *
     * With an `owner` the claim takes a lease on each row in the same
     * statement that selects it, so two drains — two processes, a reload, a
     * tick that overlaps the one before — never take the same row, and a row
     * whose lease has not expired is invisible to everyone but its holder.
     * Without an owner it is a plain read, which is only safe for a caller
     * that is the single reader of the table.
     */
    claimOutbox(now = nowIso(), limit = 10, kinds = null, { owner = null, leaseMs = 0 } = {}) {
      const hasKinds = Array.isArray(kinds) && kinds.length > 0
      if (typeof owner !== 'string' || owner === '') {
        if (!hasKinds) return q.claimOutbox.all(now, limit).map(mapOutbox)
        const placeholders = kinds.map(() => '?').join(', ')
        return claimFor(`read:${placeholders}`, `SELECT * FROM outbox_message
           WHERE status = 'pending' AND kind IN (${placeholders})
             AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           ORDER BY created_at ASC LIMIT ?`)
          .all(...kinds, now, limit).map(mapOutbox)
      }
      const leaseUntil = new Date(Date.parse(now) + Math.max(1, Number(leaseMs) || 0)).toISOString()
      const kindsClause = hasKinds ? ` AND kind IN (${kinds.map(() => '?').join(', ')})` : ''
      return claimFor(`lease:${placeholdersFor(kinds)}`, `UPDATE outbox_message
            SET claimed_by = ?, claimed_at = ?, lease_until = ?, updated_at = ?
          WHERE id IN (
            SELECT id FROM outbox_message
             WHERE status = 'pending'
               AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
               AND (lease_until IS NULL OR lease_until <= ?)${kindsClause}
             ORDER BY created_at ASC LIMIT ?
          )
          RETURNING *`)
        .all(owner, now, leaseUntil, now, now, now, ...(hasKinds ? kinds : []), limit).map(mapOutbox)
    },
    /** Extend the lease of a message this owner still holds. False when it no longer does. */
    renewOutboxLease(id, owner, leaseMs, now = nowIso()) {
      const leaseUntil = new Date(Date.parse(now) + Math.max(1, Number(leaseMs) || 0)).toISOString()
      return q.renewOutboxLease.run(leaseUntil, now, id, owner).changes > 0
    },
    /** Clear the leases of pending rows whose holder let them run out. Returns how many. */
    releaseExpiredOutboxLeases(now = nowIso()) {
      return q.releaseExpiredOutboxLeases.run(now).changes
    },
    getOutbox: (id) => mapOutbox(q.getOutbox.get(id)),
    getOutboxByKey: (key) => mapOutbox(q.getOutboxByKey.get(key)),
    listOutbox: (limit = 100, status = null) => (
      typeof status === 'string' && status !== ''
        ? q.listOutboxByStatus.all(status, limit)
        : q.listOutbox.all(limit)
    ).map(mapOutbox),
    // The three finishers return null when the row is gone, or when `owner`
    // no longer holds its lease: the row then belongs to another worker, and
    // whatever this one did must not be written over it.
    markOutboxDispatched(id, owner = null) {
      const now = nowIso()
      if (q.markDispatched.run(now, now, id, owner, owner).changes === 0) return null
      return mapOutbox(q.getOutbox.get(id))
    },
    markOutboxSkipped(id, error = null, owner = null) {
      const now = nowIso()
      if (q.markSkipped.run(now, error, now, id, owner, owner).changes === 0) return null
      return mapOutbox(q.getOutbox.get(id))
    },
    retryOutbox(id, { status = 'pending', nextAttemptAt = null, error = '' } = {}, owner = null) {
      if (q.retryOutbox.run(status, nextAttemptAt, error, nowIso(), id, owner, owner).changes === 0) return null
      return mapOutbox(q.getOutbox.get(id))
    },
    manualRetryOutbox(id) {
      q.manualRetryOutbox.run(nowIso(), id)
      return mapOutbox(q.getOutbox.get(id))
    },
    /** Forget delivered and skipped messages that finished before `before`. Returns how many. */
    pruneFinishedOutbox(before) {
      return q.pruneFinishedOutbox.run(before).changes
    },
  }
}
