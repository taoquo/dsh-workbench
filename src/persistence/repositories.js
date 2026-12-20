import { newId, newEventId, newOutboxId, nowIso } from '../domain/ids.js'
import { parseJson } from './json.js'

const DEFAULT_WORKSPACE_ID = 'ws_default'
const DEFAULT_PROJECT_ID = 'prj_inbox'

function mapProject(row) {
  if (row === undefined) return null
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    description: row.description,
    status: row.status,
    contextRef: row.context_ref,
    contextJson: parseJson(row.context_json, {}),
    policy: parseJson(row.policy_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapTrigger(row) {
  if (row === undefined) return null
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    template: parseJson(row.template_json, {}),
    intervalMinutes: row.interval_minutes === null ? null : Number(row.interval_minutes),
    enabled: Number(row.enabled) === 1,
    lastFiredAt: row.last_fired_at,
    lastDedupeKey: row.last_dedupe_key,
    fireCount: Number(row.fire_count ?? 0),
    pausedReason: row.paused_reason ?? null,
    pausedAt: row.paused_at ?? null,
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    hasSecret: typeof row.secret_hash === 'string' && row.secret_hash !== '',
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapWorkItem(row) {
  if (row === undefined) return null
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    parentId: row.parent_id,
    type: row.type,
    title: row.title,
    objective: row.objective,
    context: row.context,
    scope: parseJson(row.scope_json, []),
    exclusions: parseJson(row.exclusions_json, []),
    acceptanceCriteria: parseJson(row.acceptance_json, []),
    status: row.status,
    priority: row.priority,
    sortOrder: Number(row.sort_order ?? 0),
    autonomy: row.autonomy,
    waitingReason: row.waiting_reason,
    // When the task entered its current waiting status; null when it is not
    // waiting. The room and Focus both answer "how long" from this, not from
    // updatedAt, which every edit moves.
    waitingSince: row.waiting_since ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    dueAt: row.due_at,
    completedAt: row.completed_at,
    activeWorkflowRunId: row.active_workflow_run_id,
    latestReportId: row.latest_report_id,
    // Explicit read-only roots for one task; the workspace policy adds its own.
    mounts: parseJson(row.mounts_json, []),
    // The role chosen for this task's assignments; null keeps the workflow's
    // per-stage profiles.
    agentProfile: row.agent_profile ?? null,
    revision: Number(row.revision),
  }
}

const mapWorkspace = (row) => row === undefined ? null : {
  id: row.id,
  name: row.name,
  rootPath: row.root_path,
  policy: parseJson(row.policy_json, {}),
  // When a person last pointed the workspace at another root; null while the
  // stored root is still the configured default.
  rootChangedAt: row.root_changed_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
}

/**
 * Dependency rows stay close to their columns (the service reads snake_case),
 * with the two execution fields decoded under stable names.
 */
const mapDependency = (row) => row === undefined ? null : {
  ...row,
  gate: row.gate ?? 'completed',
  inputs: parseJson(row.inputs_json, []),
}

function mapEvent(row) {
  return {
    seq: Number(row.seq),
    id: row.id,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    type: row.type,
    payload: parseJson(row.payload_json, {}),
    actor: row.actor,
    occurredAt: row.occurred_at,
  }
}

function mapPlanRevision(row) {
  if (row === undefined) return null
  return {
    id: row.id,
    workItemId: row.work_item_id,
    revisionNo: Number(row.revision_no),
    status: row.status,
    summary: row.summary,
    patch: parseJson(row.patch_json, {}),
    sourceRevisionId: row.source_revision_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
  }
}

function mapKnowledge(row) {
  if (row === undefined) return null
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    uri: row.uri,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapDecision(row) {
  if (row === undefined) return null
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    decision: row.decision,
    rationale: row.rationale,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  }
}

export function createRepositories(db) {
  const q = {
    insertWorkspace: db.prepare(
      `INSERT INTO workspace (id, name, root_path, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ),
    getWorkspace: db.prepare('SELECT * FROM workspace WHERE id = ?'),
    updateWorkspacePolicy: db.prepare(
      'UPDATE workspace SET policy_json = ?, updated_at = ? WHERE id = ?',
    ),
    updateWorkspaceRoot: db.prepare(
      'UPDATE workspace SET root_path = ?, root_changed_at = ?, updated_at = ? WHERE id = ?',
    ),
    insertProject: db.prepare(
      `INSERT INTO project (id, workspace_id, title, description, status, context_ref, context_json,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getProject: db.prepare('SELECT * FROM project WHERE id = ?'),
    listProjects: db.prepare('SELECT * FROM project ORDER BY created_at ASC'),
    updateProject: db.prepare(
      `UPDATE project SET title = ?, description = ?, status = ?, context_json = ?, updated_at = ?
        WHERE id = ?`,
    ),
    updateProjectPolicy: db.prepare(
      'UPDATE project SET policy_json = ?, updated_at = ? WHERE id = ?',
    ),
    deleteProject: db.prepare('DELETE FROM project WHERE id = ?'),
    countWorkItemsInProject: db.prepare('SELECT COUNT(*) AS n FROM work_item WHERE project_id = ?'),
    insertWorkItem: db.prepare(
      `INSERT INTO work_item (
         id, workspace_id, project_id, parent_id, type, title, objective, context,
         scope_json, exclusions_json, acceptance_json, status, priority, sort_order, autonomy,
         waiting_reason, waiting_since, created_by, created_at, updated_at, due_at, revision,
         active_workflow_run_id, latest_report_id, mounts_json, agent_profile
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getWorkItem: db.prepare('SELECT * FROM work_item WHERE id = ?'),
    listWorkItems: db.prepare('SELECT * FROM work_item ORDER BY sort_order ASC, updated_at DESC LIMIT ?'),
    listWorkItemsByStatus: db.prepare(
      'SELECT * FROM work_item WHERE status = ? ORDER BY sort_order ASC, updated_at DESC LIMIT ?',
    ),
    listWorkItemsByProject: db.prepare(
      'SELECT * FROM work_item WHERE project_id = ? ORDER BY sort_order ASC, updated_at DESC LIMIT ?',
    ),
    // The revision the row was read at is part of the WHERE clause: a writer
    // that got there first makes this update touch nothing.
    updateWorkItemCas: db.prepare(
      `UPDATE work_item SET
         title = ?, type = ?, objective = ?, context = ?, scope_json = ?, exclusions_json = ?,
         acceptance_json = ?, project_id = ?, priority = ?, sort_order = ?, autonomy = ?, due_at = ?,
         status = ?, waiting_reason = ?, waiting_since = ?, completed_at = ?, updated_at = ?, revision = ?,
         active_workflow_run_id = ?, latest_report_id = ?, mounts_json = ?, agent_profile = ?
       WHERE id = ? AND revision = ?`,
    ),
    insertDependency: db.prepare(
      `INSERT INTO work_item_dependency (work_item_id, depends_on_id, type, gate, inputs_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ),
    updateDependency: db.prepare(
      `UPDATE work_item_dependency SET gate = ?, inputs_json = ?
        WHERE work_item_id = ? AND depends_on_id = ?`,
    ),
    listDependencies: db.prepare(
      `SELECT d.*, w.title, w.status FROM work_item_dependency d
       JOIN work_item w ON w.id = d.depends_on_id
       WHERE d.work_item_id = ? ORDER BY d.created_at ASC`,
    ),
    // The same edges for many tasks in one read: the read model behind a task
    // list. The ids travel as one JSON array, so the statement is prepared
    // once whatever the page size.
    listDependenciesForItems: db.prepare(
      `SELECT d.*, w.title, w.status FROM work_item_dependency d
       JOIN work_item w ON w.id = d.depends_on_id
       WHERE d.work_item_id IN (SELECT value FROM json_each(?)) ORDER BY d.created_at ASC`,
    ),
    listDependents: db.prepare(
      `SELECT d.*, w.title, w.status FROM work_item_dependency d
       JOIN work_item w ON w.id = d.work_item_id
       WHERE d.depends_on_id = ? ORDER BY d.created_at ASC`,
    ),
    // The whole edge list in one read: Plan Map draws every link once, and the
    // per-item queries above would turn that into one round trip per node.
    listAllDependencies: db.prepare(
      `SELECT d.work_item_id, d.depends_on_id, d.type, d.gate, d.inputs_json, d.created_at,
              child.title AS work_item_title, child.status AS work_item_status,
              parent.title AS depends_on_title, parent.status AS depends_on_status
       FROM work_item_dependency d
       JOIN work_item child ON child.id = d.work_item_id
       JOIN work_item parent ON parent.id = d.depends_on_id
       ORDER BY d.created_at ASC`,
    ),
    insertEvent: db.prepare(
      `INSERT INTO domain_event (id, aggregate_type, aggregate_id, type, payload_json, actor, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    listEventsByType: db.prepare(
      'SELECT * FROM domain_event WHERE type = ? ORDER BY occurred_at DESC LIMIT ?',
    ),
    listEventsFor: db.prepare(
      'SELECT * FROM domain_event WHERE aggregate_id = ? ORDER BY seq DESC LIMIT ?',
    ),
    latestTypeEventFor: db.prepare(
      `SELECT * FROM domain_event
       WHERE aggregate_type = 'work_item' AND aggregate_id = ?
         AND type IN ('work_item.type_inferred', 'work_item.type_changed')
       ORDER BY seq DESC LIMIT 1`,
    ),
    listRecentEvents: db.prepare('SELECT * FROM domain_event ORDER BY seq DESC LIMIT ?'),
    insertOutbox: db.prepare(
      `INSERT INTO outbox_message (
         id, event_id, kind, payload_json, status, attempts, next_attempt_at,
         idempotency_key, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'pending', 0, NULL, ?, ?, ?)`,
    ),
    countOutbox: db.prepare(
      `SELECT status, COUNT(*) AS n FROM outbox_message GROUP BY status`,
    ),
    countByStatus: db.prepare('SELECT status, COUNT(*) AS n FROM work_item GROUP BY status'),
    countProjects: db.prepare('SELECT COUNT(*) AS n FROM project'),
    countWorkItems: db.prepare('SELECT COUNT(*) AS n FROM work_item'),
    maxSortOrder: db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM work_item WHERE status = ?'),
    deleteDependency: db.prepare(
      'DELETE FROM work_item_dependency WHERE work_item_id = ? AND depends_on_id = ?',
    ),
    getDependency: db.prepare(
      'SELECT * FROM work_item_dependency WHERE work_item_id = ? AND depends_on_id = ?',
    ),
    listItemsByStatusOrdered: db.prepare(
      'SELECT * FROM work_item WHERE status = ? ORDER BY sort_order ASC, updated_at DESC',
    ),
    reorderInStatus: db.prepare(
      'UPDATE work_item SET sort_order = ? WHERE id = ? AND status = ?',
    ),
    wouldCreateCycle: db.prepare(
      `WITH RECURSIVE reach(id) AS (
         SELECT depends_on_id FROM work_item_dependency WHERE work_item_id = ?
         UNION
         SELECT d.depends_on_id FROM work_item_dependency d JOIN reach r ON d.work_item_id = r.id
       )
       SELECT 1 AS hit FROM reach WHERE id = ? LIMIT 1`,
    ),

    insertPlanRevision: db.prepare(
      `INSERT INTO plan_revision (id, work_item_id, revision_no, status, summary, patch_json,
         source_revision_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getPlanRevision: db.prepare('SELECT * FROM plan_revision WHERE id = ?'),
    latestPlanRevision: db.prepare(
      'SELECT * FROM plan_revision WHERE work_item_id = ? ORDER BY revision_no DESC LIMIT 1',
    ),
    listPlanRevisions: db.prepare(
      'SELECT * FROM plan_revision WHERE work_item_id = ? ORDER BY revision_no DESC LIMIT ?',
    ),

    insertKnowledge: db.prepare(
      `INSERT INTO project_knowledge (id, project_id, kind, title, body, uri, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    listKnowledge: db.prepare(
      'SELECT * FROM project_knowledge WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    getKnowledge: db.prepare('SELECT * FROM project_knowledge WHERE id = ?'),
    deleteKnowledge: db.prepare('DELETE FROM project_knowledge WHERE id = ?'),
    insertDecision: db.prepare(
      `INSERT INTO project_decision (id, project_id, title, decision, rationale, status, created_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    listDecisions: db.prepare(
      'SELECT * FROM project_decision WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
    ),
    getDecision: db.prepare('SELECT * FROM project_decision WHERE id = ?'),

    readNotification: db.prepare(
      'INSERT OR REPLACE INTO notification_read (key, read_at) VALUES (?, ?)',
    ),
    listReadNotifications: db.prepare('SELECT key FROM notification_read'),
    snoozeNotification: db.prepare(
      'INSERT OR REPLACE INTO notification_snooze (key, until) VALUES (?, ?)',
    ),
    listSnoozedNotifications: db.prepare('SELECT key, until FROM notification_snooze WHERE until > ?'),
    deleteReadNotification: db.prepare('DELETE FROM notification_read WHERE key = ?'),
    deleteSnoozedNotification: db.prepare('DELETE FROM notification_snooze WHERE key = ?'),

    // One row per skill a person has changed. A skill with no row is at the
    // defaults, so the table never has to be seeded with the whole catalogue.
    upsertSkillSetting: db.prepare(
      `INSERT INTO skill_setting (name, enabled, model_invocable, user_invocable, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET
         enabled = excluded.enabled,
         model_invocable = excluded.model_invocable,
         user_invocable = excluded.user_invocable,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    ),
    getSkillSetting: db.prepare('SELECT * FROM skill_setting WHERE name = ?'),
    listSkillSettings: db.prepare('SELECT * FROM skill_setting ORDER BY name ASC'),

    insertSavedView: db.prepare(
      'INSERT INTO saved_view (id, name, filter_json, created_at) VALUES (?, ?, ?, ?)',
    ),
    listSavedViews: db.prepare('SELECT * FROM saved_view ORDER BY created_at ASC'),
    deleteSavedView: db.prepare('DELETE FROM saved_view WHERE id = ?'),

    insertTrigger: db.prepare(
      `INSERT INTO automation_trigger (
         id, name, kind, template_json, interval_minutes, enabled,
         created_by, created_at, updated_at, secret_hash
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getTriggerSecretHash: db.prepare('SELECT secret_hash FROM automation_trigger WHERE id = ?'),
    updateTriggerSecret: db.prepare(
      'UPDATE automation_trigger SET secret_hash = ?, updated_at = ? WHERE id = ?',
    ),
    getTrigger: db.prepare('SELECT * FROM automation_trigger WHERE id = ?'),
    listTriggers: db.prepare('SELECT * FROM automation_trigger ORDER BY created_at ASC'),
    listDueTriggers: db.prepare(
      `SELECT * FROM automation_trigger
        WHERE enabled = 1 AND kind = 'interval'
        ORDER BY created_at ASC`,
    ),
    updateTrigger: db.prepare(
      `UPDATE automation_trigger
          SET name = ?, template_json = ?, interval_minutes = ?, enabled = ?, updated_at = ?
        WHERE id = ?`,
    ),
    deleteTrigger: db.prepare('DELETE FROM automation_trigger WHERE id = ?'),
    markTriggerFired: db.prepare(
      `UPDATE automation_trigger
          SET last_fired_at = ?, last_dedupe_key = ?, fire_count = fire_count + 1,
              consecutive_failures = 0, updated_at = ?
        WHERE id = ?`,
    ),
    pauseTrigger: db.prepare(
      `UPDATE automation_trigger
          SET paused_reason = ?, paused_at = ?, updated_at = ?
        WHERE id = ?`,
    ),
    resumeTrigger: db.prepare(
      `UPDATE automation_trigger
          SET paused_reason = NULL, paused_at = NULL, consecutive_failures = 0, updated_at = ?
        WHERE id = ?`,
    ),
    markTriggerFailed: db.prepare(
      `UPDATE automation_trigger
          SET consecutive_failures = consecutive_failures + 1, updated_at = ?
        WHERE id = ?`,
    ),

    insertTriggerRun: db.prepare(
      `INSERT INTO automation_trigger_run (
         id, trigger_id, work_item_id, status, reason_code, dedupe_key, summary, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    listTriggerRuns: db.prepare(
      `SELECT r.*, t.name AS trigger_name
         FROM automation_trigger_run r LEFT JOIN automation_trigger t ON t.id = r.trigger_id
        WHERE r.trigger_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
    ),
    recentTriggerRuns: db.prepare(
      `SELECT r.*, t.name AS trigger_name
         FROM automation_trigger_run r LEFT JOIN automation_trigger t ON t.id = r.trigger_id
        ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
    ),
    latestTriggerRunForItem: db.prepare(
      `SELECT r.*, t.name AS trigger_name
         FROM automation_trigger_run r LEFT JOIN automation_trigger t ON t.id = r.trigger_id
        WHERE r.work_item_id = ? AND r.status = 'fired'
        ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`,
    ),

    getWakeupState: db.prepare('SELECT * FROM wakeup_rule_state WHERE rule_id = ?'),
    listWakeupStates: db.prepare('SELECT * FROM wakeup_rule_state'),
    upsertWakeupState: db.prepare(
      `INSERT INTO wakeup_rule_state (rule_id, fire_count, last_fired_at, paused_reason, paused_at, max_fires, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(rule_id) DO UPDATE SET
         fire_count = excluded.fire_count,
         last_fired_at = excluded.last_fired_at,
         paused_reason = excluded.paused_reason,
         paused_at = excluded.paused_at,
         max_fires = excluded.max_fires,
         expires_at = excluded.expires_at`,
    ),
  }

  return {
    db,

    ensureDefaults(rootPath, workspaceRoot = null) {
      const now = nowIso()
      const workspace = q.getWorkspace.get(DEFAULT_WORKSPACE_ID)
      if (workspace === undefined) {
        // The configured workspace root, when there is one, is the initial
        // value of the setting; the store home is only the fallback for a
        // caller with no workspace of its own.
        const initialRoot = typeof workspaceRoot === 'string' && workspaceRoot !== '' ? workspaceRoot : rootPath
        q.insertWorkspace.run(DEFAULT_WORKSPACE_ID, 'Personal Workbench', initialRoot, now, now)
      }
      const project = q.getProject.get(DEFAULT_PROJECT_ID)
      if (project === undefined) {
        q.insertProject.run(
          DEFAULT_PROJECT_ID,
          DEFAULT_WORKSPACE_ID,
          'Inbox',
          'Default project for tasks created before a project is chosen.',
          'active',
          null,
          '{}',
          now,
          now,
        )
      }
      return { workspaceId: DEFAULT_WORKSPACE_ID, projectId: DEFAULT_PROJECT_ID }
    },

    getWorkspace: () => q.getWorkspace.get(DEFAULT_WORKSPACE_ID),
    workspaceInfo() {
      return mapWorkspace(q.getWorkspace.get(DEFAULT_WORKSPACE_ID))
    },
    updateWorkspacePolicy(policy) {
      q.updateWorkspacePolicy.run(JSON.stringify(policy ?? {}), nowIso(), DEFAULT_WORKSPACE_ID)
      return mapWorkspace(q.getWorkspace.get(DEFAULT_WORKSPACE_ID))
    },
    /**
     * A root a person set: remembered, and stamped so no boot adopts the
     * configured default over it again.
     */
    updateWorkspaceRoot(rootPath, changedAt = nowIso()) {
      q.updateWorkspaceRoot.run(rootPath, changedAt, nowIso(), DEFAULT_WORKSPACE_ID)
      return mapWorkspace(q.getWorkspace.get(DEFAULT_WORKSPACE_ID))
    },
    /**
     * A store created before the root was a setting holds the store home in
     * `root_path` and has never had a root chosen. The configured default
     * takes its place once; a root a person already set is left alone.
     */
    adoptWorkspaceRoot(configured) {
      const row = q.getWorkspace.get(DEFAULT_WORKSPACE_ID)
      if (row === undefined) return null
      if (row.root_changed_at === null || row.root_changed_at === undefined) {
        if (typeof configured === 'string' && configured !== '' && row.root_path !== configured) {
          q.updateWorkspaceRoot.run(configured, null, nowIso(), DEFAULT_WORKSPACE_ID)
        }
      }
      return mapWorkspace(q.getWorkspace.get(DEFAULT_WORKSPACE_ID))
    },
    defaultIds: () => ({ workspaceId: DEFAULT_WORKSPACE_ID, projectId: DEFAULT_PROJECT_ID }),

    createProject({ title, description, contextRef, contextJson }) {
      const now = nowIso()
      const id = newId('prj')
      q.insertProject.run(
        id,
        DEFAULT_WORKSPACE_ID,
        title,
        description ?? '',
        'active',
        contextRef ?? null,
        JSON.stringify(contextJson ?? {}),
        now,
        now,
      )
      return mapProject(q.getProject.get(id))
    },
    getProject: (id) => mapProject(q.getProject.get(id)),
    listProjects: () => q.listProjects.all().map(mapProject),
    updateProject(id, { title, description, status, contextJson }) {
      q.updateProject.run(title, description ?? '', status, JSON.stringify(contextJson ?? {}), nowIso(), id)
      return mapProject(q.getProject.get(id))
    },
    updateProjectPolicy(id, policy) {
      q.updateProjectPolicy.run(JSON.stringify(policy ?? {}), nowIso(), id)
      return mapProject(q.getProject.get(id))
    },
    deleteProject(id) {
      q.deleteProject.run(id)
      return q.getProject.get(id) === undefined
    },
    countWorkItemsInProject: (id) => Number(q.countWorkItemsInProject.get(id)?.n ?? 0),

    createWorkItem(input) {
      const now = nowIso()
      q.insertWorkItem.run(
        input.id,
        DEFAULT_WORKSPACE_ID,
        input.projectId ?? DEFAULT_PROJECT_ID,
        input.parentId ?? null,
        input.type,
        input.title,
        input.objective,
        input.context ?? null,
        JSON.stringify(input.scope ?? []),
        JSON.stringify(input.exclusions ?? []),
        JSON.stringify(input.acceptanceCriteria ?? []),
        input.status,
        input.priority,
        input.sortOrder ?? (Number(q.maxSortOrder.get(input.status)?.n ?? 0) + 1),
        input.autonomy,
        input.waitingReason ?? null,
        input.waitingSince
          ?? (['awaiting_input', 'awaiting_review', 'blocked'].includes(input.status) ? now : null),
        input.createdBy,
        now,
        now,
        input.dueAt ?? null,
        1,
        input.activeWorkflowRunId ?? null,
        input.latestReportId ?? null,
        JSON.stringify(input.mounts ?? []),
        input.agentProfile ?? null,
      )
      return mapWorkItem(q.getWorkItem.get(input.id))
    },

    getWorkItem: (id) => mapWorkItem(q.getWorkItem.get(id)),

    listAllDependencies() {
      return q.listAllDependencies.all().map(mapDependency)
    },

    listWorkItems({ status, projectId, limit = 200 } = {}) {
      const rows = status !== undefined
        ? q.listWorkItemsByStatus.all(status, limit)
        : projectId !== undefined
          ? q.listWorkItemsByProject.all(projectId, limit)
          : q.listWorkItems.all(limit)
      return rows.map(mapWorkItem)
    },

    /**
     * Save a task against the revision it was read at. Returns the saved row,
     * or null when the row is no longer at `expectedRevision` — the caller
     * reports that as a conflict; nothing is overwritten.
     */
    saveWorkItemCas(item, expectedRevision) {
      const result = q.updateWorkItemCas.run(
        item.title,
        item.type,
        item.objective,
        item.context ?? null,
        JSON.stringify(item.scope ?? []),
        JSON.stringify(item.exclusions ?? []),
        JSON.stringify(item.acceptanceCriteria ?? []),
        item.projectId ?? null,
        item.priority,
        Number(item.sortOrder ?? 0),
        item.autonomy,
        item.dueAt ?? null,
        item.status,
        item.waitingReason ?? null,
        item.waitingSince ?? null,
        item.completedAt ?? null,
        item.updatedAt,
        item.revision,
        item.activeWorkflowRunId ?? null,
        item.latestReportId ?? null,
        JSON.stringify(item.mounts ?? []),
        item.agentProfile ?? null,
        item.id,
        expectedRevision,
      )
      if (Number(result.changes) === 0) return null
      return mapWorkItem(q.getWorkItem.get(item.id))
    },

    addDependency(workItemId, dependsOnId, type = 'blocks', { gate = 'completed', inputs = [] } = {}) {
      q.insertDependency.run(workItemId, dependsOnId, type, gate, JSON.stringify(inputs), nowIso())
    },
    updateDependency(workItemId, dependsOnId, { gate, inputs }) {
      q.updateDependency.run(gate, JSON.stringify(inputs ?? []), workItemId, dependsOnId)
      return mapDependency(q.getDependency.get(workItemId, dependsOnId))
    },
    removeDependency(workItemId, dependsOnId) {
      q.deleteDependency.run(workItemId, dependsOnId)
    },
    getDependency: (workItemId, dependsOnId) => mapDependency(q.getDependency.get(workItemId, dependsOnId)),
    listDependencies: (id) => q.listDependencies.all(id).map(mapDependency),
    listDependenciesForItems: (ids) => (ids.length === 0
      ? []
      : q.listDependenciesForItems.all(JSON.stringify(ids)).map(mapDependency)),
    listDependents: (id) => q.listDependents.all(id).map(mapDependency),
    listItemsByStatusOrdered: (status) => q.listItemsByStatusOrdered.all(status).map(mapWorkItem),

    reorderInStatus(status, orderedIds) {
      orderedIds.forEach((id, index) => q.reorderInStatus.run(index + 1, id, status))
    },

    createPlanRevision({ workItemId, summary, patch, sourceRevisionId, createdBy }) {
      const previous = q.latestPlanRevision.get(workItemId)
      const revisionNo = Number(previous?.revision_no ?? 0) + 1
      const id = newId('pln')
      const now = nowIso()
      q.insertPlanRevision.run(
        id,
        workItemId,
        revisionNo,
        'active',
        summary ?? null,
        JSON.stringify(patch ?? {}),
        sourceRevisionId ?? previous?.id ?? null,
        createdBy,
        now,
      )
      return mapPlanRevision(q.getPlanRevision.get(id))
    },
    latestPlanRevision: (workItemId) => mapPlanRevision(q.latestPlanRevision.get(workItemId)),
    listPlanRevisions: (workItemId, limit = 20) => q.listPlanRevisions.all(workItemId, limit).map(mapPlanRevision),

    createKnowledge({ projectId, kind, title, body, uri }) {
      const id = newId('knw')
      const now = nowIso()
      q.insertKnowledge.run(id, projectId, kind, title, body ?? '', uri ?? null, now, now)
      return mapKnowledge(q.getKnowledge.get(id))
    },
    listKnowledge: (projectId, limit = 100) => q.listKnowledge.all(projectId, limit).map(mapKnowledge),
    getKnowledge: (id) => mapKnowledge(q.getKnowledge.get(id)),
    deleteKnowledge(id) {
      q.deleteKnowledge.run(id)
      return q.getKnowledge.get(id) === undefined
    },

    createDecision({ projectId, title, decision, rationale, status }) {
      const id = newId('dec')
      const now = nowIso()
      q.insertDecision.run(id, projectId, title, decision, rationale ?? '', status ?? 'decided', now,
        status === 'proposed' ? null : now)
      return mapDecision(q.getDecision.get(id))
    },
    listDecisions: (projectId, limit = 50) => q.listDecisions.all(projectId, limit).map(mapDecision),

    markNotificationRead(key) {
      q.readNotification.run(key, nowIso())
    },
    readNotificationKeys() {
      return new Set(q.listReadNotifications.all().map((row) => row.key))
    },
    snoozeNotification(key, until) {
      q.snoozeNotification.run(key, until)
    },
    activeSnoozes() {
      return new Map(q.listSnoozedNotifications.all(nowIso()).map((row) => [row.key, row.until]))
    },

    createSavedView({ name, filter }) {
      const id = newId('vw')
      q.insertSavedView.run(id, name, JSON.stringify(filter ?? {}), nowIso())
      return { id, name, filter: filter ?? {}, createdAt: nowIso() }
    },
    listSavedViews: () => q.listSavedViews.all().map((row) => ({
      id: row.id,
      name: row.name,
      filter: parseJson(row.filter_json, {}),
      createdAt: row.created_at,
    })),
    deleteSavedView(id) {
      q.deleteSavedView.run(id)
      return true
    },

    createTrigger({ name, kind, template, intervalMinutes, createdBy, secretHash = null }) {
      const id = newId('trg')
      const now = nowIso()
      q.insertTrigger.run(
        id, name, kind, JSON.stringify(template ?? {}),
        intervalMinutes ?? null, 1, createdBy, now, now, secretHash,
      )
      return mapTrigger(q.getTrigger.get(id))
    },
    getTriggerSecretHash(id) {
      const row = q.getTriggerSecretHash.get(id)
      return row === undefined || typeof row.secret_hash !== 'string' || row.secret_hash === ''
        ? null
        : row.secret_hash
    },
    updateTriggerSecret(id, secretHash) {
      q.updateTriggerSecret.run(secretHash, nowIso(), id)
      return mapTrigger(q.getTrigger.get(id))
    },
    getTrigger: (id) => mapTrigger(q.getTrigger.get(id)),
    listTriggers: () => q.listTriggers.all().map(mapTrigger),
    listDueTriggers: () => q.listDueTriggers.all().map(mapTrigger),
    updateTrigger({ id, name, template, intervalMinutes, enabled }) {
      q.updateTrigger.run(
        name, JSON.stringify(template ?? {}), intervalMinutes ?? null,
        enabled ? 1 : 0, nowIso(), id,
      )
      return mapTrigger(q.getTrigger.get(id))
    },
    deleteTrigger(id) {
      q.deleteTrigger.run(id)
      return true
    },
    markTriggerFired(id, dedupeKey) {
      const now = nowIso()
      q.markTriggerFired.run(now, dedupeKey ?? null, now, id)
      return mapTrigger(q.getTrigger.get(id))
    },
    markTriggerFailed(id) {
      q.markTriggerFailed.run(nowIso(), id)
      return mapTrigger(q.getTrigger.get(id))
    },
    pauseTrigger(id, reason) {
      const now = nowIso()
      q.pauseTrigger.run(reason, now, now, id)
      return mapTrigger(q.getTrigger.get(id))
    },
    resumeTrigger(id) {
      q.resumeTrigger.run(nowIso(), id)
      return mapTrigger(q.getTrigger.get(id))
    },
    recordTriggerRun({ triggerId, workItemId, status, reasonCode, dedupeKey, summary }) {
      const id = newId('trun')
      const now = nowIso()
      q.insertTriggerRun.run(
        id, triggerId, workItemId ?? null, status, reasonCode ?? null,
        dedupeKey ?? null, summary ?? null, now,
      )
      return {
        id, triggerId, workItemId: workItemId ?? null, status,
        reasonCode: reasonCode ?? null, dedupeKey: dedupeKey ?? null,
        summary: summary ?? null, createdAt: now,
      }
    },
    listTriggerRuns(triggerId, limit = 20) {
      return q.listTriggerRuns.all(triggerId, limit).map((row) => ({
        id: row.id,
        triggerId: row.trigger_id,
        triggerName: row.trigger_name ?? null,
        workItemId: row.work_item_id,
        status: row.status,
        reasonCode: row.reason_code,
        dedupeKey: row.dedupe_key,
        summary: row.summary,
        createdAt: row.created_at,
      }))
    },
    recentTriggerRuns(limit = 20) {
      return q.recentTriggerRuns.all(limit).map((row) => ({
        id: row.id,
        triggerId: row.trigger_id,
        triggerName: row.trigger_name ?? null,
        workItemId: row.work_item_id,
        status: row.status,
        reasonCode: row.reason_code,
        dedupeKey: row.dedupe_key,
        summary: row.summary,
        createdAt: row.created_at,
      }))
    },

    latestTriggerRunForItem(workItemId) {
      const row = q.latestTriggerRunForItem.get(workItemId)
      if (row === undefined) return null
      return {
        id: row.id,
        triggerId: row.trigger_id,
        triggerName: row.trigger_name ?? null,
        status: row.status,
        reasonCode: row.reason_code,
        dedupeKey: row.dedupe_key,
        summary: row.summary,
        createdAt: row.created_at,
      }
    },

    getWakeupState(ruleId) {
      const row = q.getWakeupState.get(ruleId)
      return row === undefined ? null : {
        ruleId: row.rule_id,
        fireCount: Number(row.fire_count ?? 0),
        lastFiredAt: row.last_fired_at,
        pausedReason: row.paused_reason,
        pausedAt: row.paused_at,
        maxFires: row.max_fires === null ? null : Number(row.max_fires),
        expiresAt: row.expires_at,
      }
    },
    listWakeupStates() {
      return q.listWakeupStates.all().map((row) => ({
        ruleId: row.rule_id,
        fireCount: Number(row.fire_count ?? 0),
        lastFiredAt: row.last_fired_at,
        pausedReason: row.paused_reason,
        pausedAt: row.paused_at,
        maxFires: row.max_fires === null ? null : Number(row.max_fires),
        expiresAt: row.expires_at,
      }))
    },
    saveWakeupState(state) {
      q.upsertWakeupState.run(
        state.ruleId,
        state.fireCount ?? 0,
        state.lastFiredAt ?? null,
        state.pausedReason ?? null,
        state.pausedAt ?? null,
        state.maxFires ?? null,
        state.expiresAt ?? null,
      )
      return this.getWakeupState(state.ruleId)
    },

    restoreNotification(key) {
      q.deleteReadNotification.run(key)
      q.deleteSnoozedNotification.run(key)
      return true
    },

    /**
     * The stored decision about one skill, or null when nobody has made one.
     * The caller supplies the defaults, so a row and the absence of a row read
     * through the same shape.
     */
    skillSetting(name) {
      const row = q.getSkillSetting.get(name)
      return row === undefined ? null : {
        name: row.name,
        enabled: row.enabled === 1,
        modelInvocable: row.model_invocable === 1,
        userInvocable: row.user_invocable === 1,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by,
      }
    },

    skillSettings() {
      const settings = {}
      for (const row of q.listSkillSettings.all()) {
        settings[row.name] = {
          name: row.name,
          enabled: row.enabled === 1,
          modelInvocable: row.model_invocable === 1,
          userInvocable: row.user_invocable === 1,
          updatedAt: row.updated_at,
          updatedBy: row.updated_by,
        }
      }
      return settings
    },

    saveSkillSetting(setting) {
      q.upsertSkillSetting.run(
        setting.name,
        setting.enabled ? 1 : 0,
        setting.modelInvocable ? 1 : 0,
        setting.userInvocable ? 1 : 0,
        setting.updatedAt,
        setting.updatedBy,
      )
      return this.skillSetting(setting.name)
    },

    /** True when `dependsOnId` already reaches `workItemId`, so adding the edge would cycle. */
    wouldCreateCycle(workItemId, dependsOnId) {
      if (workItemId === dependsOnId) return true
      return q.wouldCreateCycle.get(dependsOnId, workItemId) !== undefined
    },

    appendEvent({ aggregateType, aggregateId, type, payload, actor }) {
      const id = newEventId()
      const occurredAt = nowIso()
      q.insertEvent.run(
        id,
        aggregateType,
        aggregateId,
        type,
        JSON.stringify(payload ?? {}),
        actor,
        occurredAt,
      )
      return { id, occurredAt }
    },
    listEventsFor: (aggregateId, limit = 50) => q.listEventsFor.all(aggregateId, limit).map(mapEvent),
    /**
     * The newest event that says where a task's type came from, or null when
     * its type is the one it was created with. The two events are rare, so
     * this is one indexed lookup instead of a scan of the task's history.
     */
    latestTypeEventFor: (aggregateId) => {
      const row = q.latestTypeEventFor.get(aggregateId)
      return row === undefined ? null : mapEvent(row)
    },
    listEventsByType: (type, limit = 50) => q.listEventsByType.all(type, limit).map(mapEvent),
    listRecentEvents: (limit = 30) => q.listRecentEvents.all(limit).map(mapEvent),

    enqueueOutbox({ eventId, kind, payload, idempotencyKey }) {
      const id = newOutboxId()
      const now = nowIso()
      q.insertOutbox.run(id, eventId, kind, JSON.stringify(payload ?? {}), idempotencyKey, now, now)
      return id
    },
    outboxCounts() {
      const out = { pending: 0, dispatched: 0, failed: 0, skipped: 0, total: 0 }
      for (const row of q.countOutbox.all()) {
        out[row.status] = Number(row.n)
        out.total += Number(row.n)
      }
      return out
    },

    stats() {
      const byStatus = {}
      for (const row of q.countByStatus.all()) byStatus[row.status] = Number(row.n)
      return {
        projects: Number(q.countProjects.get().n),
        workItems: Number(q.countWorkItems.get().n),
        byStatus,
      }
    },
  }
}
