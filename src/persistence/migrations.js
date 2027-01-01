/**
 * Schema migrations. Each entry is applied once, in order, inside a
 * transaction; `PRAGMA user_version` records the last applied version.
 *
 * A step is also safe to apply to a store that already has its changes — the
 * version was lost, or a backup from an older plugin sits beside a newer
 * schema. Every statement that adds a table, an index or a column is checked
 * against the catalog first, and a step that found its changes already there
 * does not move data a second time.
 */

const MIGRATIONS = [
  {
    version: 1,
    name: 'core domain',
    sql: `
      CREATE TABLE IF NOT EXISTS workspace (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        root_path     TEXT NOT NULL,
        config_json   TEXT NOT NULL DEFAULT '{}',
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project (
        id            TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        status        TEXT NOT NULL DEFAULT 'active',
        context_ref   TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_workspace ON project(workspace_id);

      CREATE TABLE IF NOT EXISTS work_item (
        id                     TEXT PRIMARY KEY,
        workspace_id           TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
        project_id             TEXT REFERENCES project(id) ON DELETE SET NULL,
        parent_id              TEXT REFERENCES work_item(id) ON DELETE SET NULL,
        type                   TEXT NOT NULL,
        title                  TEXT NOT NULL,
        objective              TEXT NOT NULL,
        context                TEXT,
        scope_json             TEXT NOT NULL DEFAULT '[]',
        exclusions_json        TEXT NOT NULL DEFAULT '[]',
        acceptance_json        TEXT NOT NULL DEFAULT '[]',
        status                 TEXT NOT NULL,
        priority               TEXT NOT NULL DEFAULT 'normal',
        autonomy               TEXT NOT NULL DEFAULT 'assisted',
        waiting_reason         TEXT,
        created_by             TEXT NOT NULL,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL,
        due_at                 TEXT,
        completed_at           TEXT,
        active_workflow_run_id TEXT,
        latest_report_id       TEXT,
        revision               INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_work_item_status ON work_item(status);
      CREATE INDEX IF NOT EXISTS idx_work_item_project ON work_item(project_id);
      CREATE INDEX IF NOT EXISTS idx_work_item_parent ON work_item(parent_id);

      CREATE TABLE IF NOT EXISTS work_item_dependency (
        work_item_id  TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        depends_on_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        type          TEXT NOT NULL DEFAULT 'blocks',
        created_at    TEXT NOT NULL,
        PRIMARY KEY (work_item_id, depends_on_id),
        CHECK (work_item_id <> depends_on_id)
      );
      CREATE INDEX IF NOT EXISTS idx_dependency_target ON work_item_dependency(depends_on_id);

      CREATE TABLE IF NOT EXISTS domain_event (
        seq             INTEGER PRIMARY KEY AUTOINCREMENT,
        id              TEXT NOT NULL UNIQUE,
        aggregate_type  TEXT NOT NULL,
        aggregate_id    TEXT NOT NULL,
        type            TEXT NOT NULL,
        payload_json    TEXT NOT NULL,
        actor           TEXT NOT NULL,
        occurred_at     TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_domain_event_aggregate ON domain_event(aggregate_type, aggregate_id, seq);
      CREATE INDEX IF NOT EXISTS idx_domain_event_time ON domain_event(occurred_at);

      CREATE TABLE IF NOT EXISTS outbox_message (
        id               TEXT PRIMARY KEY,
        event_id         TEXT NOT NULL,
        kind             TEXT NOT NULL,
        payload_json     TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'pending',
        attempts         INTEGER NOT NULL DEFAULT 0,
        next_attempt_at  TEXT,
        idempotency_key  TEXT NOT NULL UNIQUE,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_message(status, next_attempt_at);

      -- Phase 3+ tables. Created now so the schema is stable for contract tests,
      -- but no VS1/VS2 code path writes them yet.
      CREATE TABLE IF NOT EXISTS workflow_definition (
        id            TEXT NOT NULL,
        version       TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        content_hash  TEXT NOT NULL,
        enabled       INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (id, version)
      );

      CREATE TABLE IF NOT EXISTS workflow_run (
        id              TEXT PRIMARY KEY,
        work_item_id    TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        definition_id   TEXT NOT NULL,
        definition_ver  TEXT NOT NULL,
        status          TEXT NOT NULL,
        waiting_reason  TEXT,
        checkpoint_json TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS assignment (
        id              TEXT PRIMARY KEY,
        workflow_run_id TEXT REFERENCES workflow_run(id) ON DELETE SET NULL,
        work_item_id    TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        agent_profile   TEXT NOT NULL,
        status          TEXT NOT NULL,
        attempt         INTEGER NOT NULL DEFAULT 1,
        session_id      TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifact (
        id              TEXT PRIMARY KEY,
        work_item_id    TEXT REFERENCES work_item(id) ON DELETE CASCADE,
        workflow_run_id TEXT REFERENCES workflow_run(id) ON DELETE SET NULL,
        assignment_id   TEXT REFERENCES assignment(id) ON DELETE SET NULL,
        uri             TEXT NOT NULL,
        hash            TEXT NOT NULL,
        mime            TEXT NOT NULL,
        size            INTEGER NOT NULL,
        version         INTEGER NOT NULL DEFAULT 1,
        created_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS verification_run (
        id              TEXT PRIMARY KEY,
        work_item_id    TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        criterion_id    TEXT,
        status          TEXT NOT NULL,
        summary         TEXT,
        evidence_json   TEXT NOT NULL DEFAULT '[]',
        created_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approval_request (
        id              TEXT PRIMARY KEY,
        work_item_id    TEXT REFERENCES work_item(id) ON DELETE CASCADE,
        action_hash     TEXT NOT NULL,
        summary         TEXT NOT NULL,
        status          TEXT NOT NULL,
        expires_at      TEXT,
        created_at      TEXT NOT NULL,
        decided_at      TEXT
      );

      CREATE TABLE IF NOT EXISTS execution_grant (
        id                TEXT PRIMARY KEY,
        work_item_id      TEXT REFERENCES work_item(id) ON DELETE CASCADE,
        policy_version    TEXT NOT NULL,
        scope_json        TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        budget_json       TEXT NOT NULL,
        risk_level        TEXT NOT NULL,
        revoked_at        TEXT,
        created_at        TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'runtime, orchestration and governance',
    sql: `
      ALTER TABLE assignment ADD COLUMN stage_id TEXT;
      ALTER TABLE assignment ADD COLUMN checkpoint_json TEXT;
      ALTER TABLE assignment ADD COLUMN report_json TEXT;
      ALTER TABLE assignment ADD COLUMN error TEXT;
      ALTER TABLE assignment ADD COLUMN started_at TEXT;
      ALTER TABLE assignment ADD COLUMN ended_at TEXT;

      ALTER TABLE outbox_message ADD COLUMN last_error TEXT;
      ALTER TABLE outbox_message ADD COLUMN completed_at TEXT;

      ALTER TABLE workflow_run ADD COLUMN route_reason TEXT;
      ALTER TABLE workflow_run ADD COLUMN source TEXT NOT NULL DEFAULT 'router';

      ALTER TABLE approval_request ADD COLUMN requested_by TEXT;
      ALTER TABLE approval_request ADD COLUMN action_type TEXT;
      ALTER TABLE approval_request ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE approval_request ADD COLUMN decided_by TEXT;
      ALTER TABLE approval_request ADD COLUMN decision_note TEXT;
      ALTER TABLE approval_request ADD COLUMN consumed_at TEXT;

      ALTER TABLE verification_run ADD COLUMN verifier TEXT;
      ALTER TABLE verification_run ADD COLUMN created_by TEXT;

      ALTER TABLE execution_grant ADD COLUMN assignment_id TEXT;
      ALTER TABLE execution_grant ADD COLUMN revoked_by TEXT;

      CREATE TABLE IF NOT EXISTS workflow_stage_run (
        id              TEXT PRIMARY KEY,
        workflow_run_id TEXT NOT NULL REFERENCES workflow_run(id) ON DELETE CASCADE,
        stage_id        TEXT NOT NULL,
        stage_index     INTEGER NOT NULL,
        status          TEXT NOT NULL,
        assignment_id   TEXT REFERENCES assignment(id) ON DELETE SET NULL,
        checkpoint_json TEXT,
        started_at      TEXT,
        ended_at        TEXT,
        UNIQUE (workflow_run_id, stage_index)
      );
      CREATE INDEX IF NOT EXISTS idx_stage_run_run ON workflow_stage_run(workflow_run_id, stage_index);
      CREATE INDEX IF NOT EXISTS idx_assignment_status ON assignment(status);
      CREATE INDEX IF NOT EXISTS idx_approval_status ON approval_request(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_verification_item ON verification_run(work_item_id, criterion_id);
      CREATE INDEX IF NOT EXISTS idx_grant_item ON execution_grant(work_item_id, revoked_at);
    `,
  },
  {
    version: 3,
    name: 'workbench experience: ordering, deliverables, plans, project context',
    sql: `
      -- Board ordering is a human preference, never an execution dependency.
      ALTER TABLE work_item ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_work_item_order ON work_item(status, sort_order, updated_at);

      -- Deliverable content and review. Content lives in a content-addressed
      -- file under <root>/workbench/artifacts; the row keeps the relative path.
      ALTER TABLE artifact ADD COLUMN content_path TEXT;
      ALTER TABLE artifact ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending';
      ALTER TABLE artifact ADD COLUMN review_note TEXT;
      ALTER TABLE artifact ADD COLUMN reviewed_at TEXT;
      ALTER TABLE artifact ADD COLUMN reviewed_by TEXT;

      -- A run is bound to the plan revision it started with. Replanning creates
      -- a new revision; completed work and its evidence are never rewritten.
      ALTER TABLE workflow_run ADD COLUMN plan_revision_id TEXT;
      CREATE TABLE IF NOT EXISTS plan_revision (
        id                 TEXT PRIMARY KEY,
        work_item_id       TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        revision_no        INTEGER NOT NULL,
        status             TEXT NOT NULL DEFAULT 'active',
        summary            TEXT,
        patch_json         TEXT NOT NULL DEFAULT '{}',
        source_revision_id TEXT,
        created_by         TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        UNIQUE (work_item_id, revision_no)
      );
      CREATE INDEX IF NOT EXISTS idx_plan_revision_item ON plan_revision(work_item_id, revision_no DESC);

      -- Project context is a long-lived container: notes, links, decisions and
      -- the instructions that apply to work created in this project.
      ALTER TABLE project ADD COLUMN context_json TEXT NOT NULL DEFAULT '{}';
      CREATE TABLE IF NOT EXISTS project_knowledge (
        id         TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL DEFAULT 'note',
        title      TEXT NOT NULL,
        body       TEXT NOT NULL DEFAULT '',
        uri        TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_knowledge ON project_knowledge(project_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS project_decision (
        id         TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
        title      TEXT NOT NULL,
        decision   TEXT NOT NULL,
        rationale  TEXT NOT NULL DEFAULT '',
        status     TEXT NOT NULL DEFAULT 'decided',
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_project_decision ON project_decision(project_id, created_at DESC);

      -- Notifications are derived from domain events; these two tables only
      -- remember what the reader did with them.
      CREATE TABLE IF NOT EXISTS notification_read (
        key     TEXT PRIMARY KEY,
        read_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notification_snooze (
        key        TEXT PRIMARY KEY,
        until      TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      -- Saved board views. The filter is a small JSON object, so it stays
      -- portable across board changes and never contains work data.
      CREATE TABLE IF NOT EXISTS saved_view (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        filter_json TEXT NOT NULL DEFAULT '{}',
        created_at  TEXT NOT NULL
      );
    `,
    // Backfill so an existing board keeps its visible (updated_at) order.
    after: (db) => db.exec(`
      UPDATE work_item SET sort_order = (
        SELECT COUNT(*) FROM work_item w2
         WHERE w2.status = work_item.status AND w2.updated_at >= work_item.updated_at
      );
    `),
  },
  {
    version: 4,
    name: 'execution contract: delivery roles, dependency gates, mounts, workspace policy',
    sql: `
      -- One review decision per delivery, not one per file. The run's final
      -- answer is 'primary'; earlier answers are 'support'; every JSON receipt
      -- is a 'receipt'. Only primary is reviewable.
      ALTER TABLE artifact ADD COLUMN role TEXT NOT NULL DEFAULT 'support';
      CREATE INDEX IF NOT EXISTS idx_artifact_role ON artifact(work_item_id, role);

      -- An edge is not just a drawing: it says when the dependent may run.
      -- completed = predecessor finished; accepted = its primary deliverable
      -- was accepted; artifact = a primary deliverable exists.
      ALTER TABLE work_item_dependency ADD COLUMN gate TEXT NOT NULL DEFAULT 'completed';
      ALTER TABLE work_item_dependency ADD COLUMN inputs_json TEXT NOT NULL DEFAULT '[]';

      -- Explicit read-only cross-workspace access for one task.
      ALTER TABLE work_item ADD COLUMN mounts_json TEXT NOT NULL DEFAULT '[]';

      -- The workspace is the main permission surface.
      ALTER TABLE workspace ADD COLUMN policy_json TEXT NOT NULL DEFAULT '{}';
    `,
    after: backfillArtifactRoles,
  },
  {
    version: 5,
    name: 'waiting since',
    // A waiting task's age is what makes "stuck" visible. `updated_at` moves
    // on every edit, so it cannot answer "how long has this been waiting for
    // a person?" — record the moment the task entered its waiting status.
    sql: `
      ALTER TABLE work_item ADD COLUMN waiting_since TEXT;
    `,
    after: (db) => db.exec(`
      UPDATE work_item
         SET waiting_since = updated_at
       WHERE status IN ('awaiting_input', 'awaiting_review', 'blocked');
    `),
  },
  {
    version: 6,
    name: 'work item commands',
    // A person watching a run needs to add an instruction without canceling
    // and restarting. A queued command is delivered with the next stage; a
    // steer goes to the live assignment. Pending rows survive a restart.
    sql: `
      CREATE TABLE work_item_command (
        id TEXT PRIMARY KEY,
        work_item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        run_id TEXT,
        mode TEXT NOT NULL CHECK (mode IN ('queue', 'steer')),
        body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'consumed', 'canceled')),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        consumed_at TEXT
      );

      CREATE INDEX idx_command_pending
        ON work_item_command (work_item_id, status, created_at);
    `,
  },
  {
    version: 7,
    name: 'external triggers',
    // A trigger is a durable rule that creates work without a person typing
    // it: a webhook from another system, or a clock. It reuses the ordinary
    // WorkItem path, so the created task has criteria, a run and a review like
    // any other. Dedupe is per trigger so one upstream event fires once.
    sql: `
      CREATE TABLE automation_trigger (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL,
        kind            TEXT NOT NULL CHECK (kind IN ('manual', 'webhook', 'interval')),
        template_json   TEXT NOT NULL,
        interval_minutes INTEGER,
        enabled         INTEGER NOT NULL DEFAULT 1,
        last_fired_at   TEXT,
        last_dedupe_key TEXT,
        fire_count      INTEGER NOT NULL DEFAULT 0,
        created_by      TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE INDEX idx_trigger_due
        ON automation_trigger (enabled, kind, last_fired_at);
    `,
  },
  {
    version: 8,
    name: 'delivery evidence and automation ledgers',
    // Three questions the system could not answer before: did an instruction
    // reach the running stage or only queue, who is accountable for a run that
    // no person started, and what happened on each trigger firing. The wakeup
    // table also gains state so a rule can be paused instead of looping.
    sql: `
      ALTER TABLE work_item_command
        ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'pending'
        CHECK (delivery_state IN ('pending', 'delivering', 'delivered', 'failed'));
      ALTER TABLE work_item_command ADD COLUMN delivery_error TEXT;
      ALTER TABLE work_item_command ADD COLUMN delivered_at TEXT;

      ALTER TABLE workflow_run
        ADD COLUMN attribution_json TEXT NOT NULL DEFAULT '{}';

      ALTER TABLE automation_trigger ADD COLUMN paused_reason TEXT;
      ALTER TABLE automation_trigger ADD COLUMN paused_at TEXT;
      ALTER TABLE automation_trigger
        ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE automation_trigger_run (
        id          TEXT PRIMARY KEY,
        trigger_id  TEXT NOT NULL REFERENCES automation_trigger(id) ON DELETE CASCADE,
        work_item_id TEXT,
        status      TEXT NOT NULL CHECK (status IN ('fired', 'deduped', 'skipped', 'failed')),
        reason_code TEXT,
        dedupe_key  TEXT,
        summary     TEXT,
        created_at  TEXT NOT NULL
      );

      CREATE INDEX idx_trigger_run_trigger
        ON automation_trigger_run (trigger_id, created_at DESC);

      CREATE TABLE wakeup_rule_state (
        rule_id       TEXT PRIMARY KEY,
        fire_count    INTEGER NOT NULL DEFAULT 0,
        last_fired_at TEXT,
        paused_reason TEXT,
        paused_at     TEXT,
        max_fires     INTEGER,
        expires_at    TEXT
      );
    `,
    after: (db) => db.exec(`
      UPDATE work_item_command
         SET delivery_state = 'delivered', delivered_at = consumed_at
       WHERE status = 'consumed';
    `),
  },
  {
    version: 9,
    name: 'writable execution, unified activity and diff review',
    // Three additions that only make sense together: a run that may modify
    // files gets its own isolated workspace, every run keeps one ordered
    // activity stream as evidence of what its stages actually did, and a diff
    // deliverable can carry line-level review comments. An interrupt flag lets
    // a person stop the current turn and add an instruction without changing
    // the command's `mode`.
    sql: `
      CREATE TABLE run_workspace (
        run_id       TEXT PRIMARY KEY REFERENCES workflow_run(id) ON DELETE CASCADE,
        repo_root    TEXT NOT NULL,
        path         TEXT NOT NULL,
        branch       TEXT NOT NULL,
        -- resolved when the worktree is prepared; a 'creating' row does not know it yet
        base_commit  TEXT,
        status       TEXT NOT NULL CHECK (status IN ('creating','ready','committed','failed','removed')),
        setup_json   TEXT,
        commit_json  TEXT,
        error        TEXT,
        created_at   TEXT NOT NULL,
        removed_at   TEXT
      );

      ALTER TABLE workflow_run ADD COLUMN isolation_json TEXT;

      -- One ordered stream per run. seq is the cursor; it never repeats
      -- because AUTOINCREMENT never reuses a rowid.
      CREATE TABLE activity_entry (
        seq           INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id        TEXT NOT NULL,
        work_item_id  TEXT NOT NULL,
        assignment_id TEXT REFERENCES assignment(id) ON DELETE CASCADE,
        stage_id      TEXT,
        kind          TEXT NOT NULL CHECK (kind IN ('system','brief','assistant','tool','script','progress','error','human','diff')),
        payload_json  TEXT NOT NULL,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX idx_activity_run ON activity_entry(run_id, seq);
      CREATE INDEX idx_activity_item ON activity_entry(work_item_id);

      CREATE TABLE review_comment (
        id           TEXT PRIMARY KEY,
        work_item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        artifact_id  TEXT NOT NULL REFERENCES artifact(id) ON DELETE CASCADE,
        path         TEXT NOT NULL,
        line         INTEGER NOT NULL,
        side         TEXT NOT NULL CHECK (side IN ('old','new')),
        body         TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
        created_by   TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        delivered_at TEXT,
        resolved_at  TEXT,
        resolved_by  TEXT
      );
      CREATE INDEX idx_review_comment_artifact ON review_comment(artifact_id, status);

      ALTER TABLE work_item_command ADD COLUMN interrupt INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    name: 'commit failure state and outbox lease',
    // Two independent additions.
    // 1. A workspace whose commit failed is its own state. The worktree holds
    //    accepted work that never reached a branch, so it must not be treated
    //    like a workspace whose preparation failed. SQLite cannot widen a
    //    CHECK constraint in place, so the table is rebuilt with the wider one.
    // 2. A claimed outbox message carries a lease, so two processes draining
    //    the same store never work on the same row.
    // 3. A webhook trigger may carry a secret. Only its SHA-256 is stored.
    sql: `
      DROP TABLE IF EXISTS run_workspace_v10;
      CREATE TABLE run_workspace_v10 (
        run_id       TEXT PRIMARY KEY REFERENCES workflow_run(id) ON DELETE CASCADE,
        repo_root    TEXT NOT NULL,
        path         TEXT NOT NULL,
        branch       TEXT NOT NULL,
        -- resolved when the worktree is prepared; a 'creating' row does not know it yet
        base_commit  TEXT,
        status       TEXT NOT NULL CHECK (status IN ('creating','ready','committed','commit_failed','failed','removed')),
        setup_json   TEXT,
        commit_json  TEXT,
        error        TEXT,
        created_at   TEXT NOT NULL,
        removed_at   TEXT
      );
      INSERT INTO run_workspace_v10
        (run_id, repo_root, path, branch, base_commit, status, setup_json, commit_json, error, created_at, removed_at)
        SELECT run_id, repo_root, path, branch, base_commit, status, setup_json, commit_json, error, created_at, removed_at
        FROM run_workspace;
      DROP TABLE run_workspace;
      ALTER TABLE run_workspace_v10 RENAME TO run_workspace;

      ALTER TABLE automation_trigger ADD COLUMN secret_hash TEXT;

      ALTER TABLE outbox_message ADD COLUMN claimed_at TEXT;
      ALTER TABLE outbox_message ADD COLUMN claimed_by TEXT;
      ALTER TABLE outbox_message ADD COLUMN lease_until TEXT;
    `,
  },
  {
    version: 11,
    name: 'read model indexes',
    // The queries the pages and the dispatcher run all the time. Without these
    // every one of them is a full table scan that grows with the store: a
    // task's runs, the runs in a status, a run's and a task's assignments, an
    // agent's recent assignments, a task's events, the events of a type, an
    // assignment's and a run's artifacts, and the outbox in order.
    sql: `
      CREATE INDEX IF NOT EXISTS idx_run_item ON workflow_run(work_item_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_run_status ON workflow_run(status);
      CREATE INDEX IF NOT EXISTS idx_assignment_run ON assignment(workflow_run_id);
      CREATE INDEX IF NOT EXISTS idx_assignment_item ON assignment(work_item_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_assignment_profile ON assignment(agent_profile, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_event_aggregate_seq ON domain_event(aggregate_id, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_event_type_time ON domain_event(type, occurred_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artifact_assignment ON artifact(assignment_id);
      CREATE INDEX IF NOT EXISTS idx_artifact_run_uri ON artifact(workflow_run_id, uri);
      CREATE INDEX IF NOT EXISTS idx_outbox_created ON outbox_message(created_at DESC);
    `,
  },
  {
    version: 12,
    name: 'drop columns nothing reads',
    // Two columns that were written and never read: the workspace's
    // `config_json`, which only ever held its default, and when a notification
    // snooze was created, which nothing asks for — a snooze is found by its key
    // and its `until`. The other two columns once on this list are read (a
    // definition's `enabled` filters the list of definitions, a project's
    // `context_ref` is returned with the project) and stay.
    sql: `
      ALTER TABLE workspace DROP COLUMN config_json;
      ALTER TABLE notification_snooze DROP COLUMN created_at;
    `,
  },
  {
    version: 13,
    name: 'process lease',
    // One row, one owner. The desktop app and a `dsh web` instance can share
    // this store; what they must not share is the right to recover, dispatch
    // and fire triggers, because a second process that does sees the first
    // one's live stages as lost and starts them again. The row says which
    // process owns that work right now (see persistence/process-lease.js).
    sql: `
      CREATE TABLE IF NOT EXISTS process_lease (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        owner        TEXT NOT NULL,
        hostname     TEXT NOT NULL,
        pid          INTEGER NOT NULL,
        acquired_at  TEXT NOT NULL,
        renewed_at   TEXT NOT NULL,
        expires_at   TEXT NOT NULL
      );
    `,
  },
  {
    version: 14,
    name: 'review rounds',
    // One row per review decision, in order. The artifact still carries the
    // current verdict; this is the history a review that goes back and forth
    // needs: what was decided, by whom, when, and which run's work was judged.
    sql: `
      CREATE TABLE IF NOT EXISTS review_round (
        id           TEXT PRIMARY KEY,
        work_item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        artifact_id  TEXT NOT NULL REFERENCES artifact(id) ON DELETE CASCADE,
        run_id       TEXT REFERENCES workflow_run(id) ON DELETE SET NULL,
        round        INTEGER NOT NULL,
        decision     TEXT NOT NULL CHECK (decision IN ('accepted','changes_requested')),
        note         TEXT,
        reviewer     TEXT NOT NULL,
        created_at   TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_review_round_item ON review_round(work_item_id, round);
    `,
  },
  {
    version: 15,
    name: 'workspace root is a setting, not a seed',
    // `workspace.root_path` was written once, from the store home, and the
    // plugin took its workspace root from the config instead: a person who
    // wanted another repository had to stop the host and write SQL. The root
    // is now a stored setting changed by a command (set-workspace-root). This
    // column records when a person last set it, so a boot adopts the
    // configured default for a store that never had one set and never
    // overwrites a choice already made.
    sql: `
      ALTER TABLE workspace ADD COLUMN root_changed_at TEXT;
    `,
  },
  {
    version: 16,
    name: 'project policy and grant policy snapshots',
    // A project may narrow the workspace policy for its own work, and every
    // grant records the exact effective policy its stage ran under: the
    // content hash in policy_version plus the full snapshot in policy_json.
    // Existing projects inherit the workspace policy ({}), and existing
    // grants keep their recorded v1 version with an empty snapshot.
    sql: `
      ALTER TABLE project ADD COLUMN policy_json TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE execution_grant ADD COLUMN policy_json TEXT NOT NULL DEFAULT '{}';
    `,
  },
  {
    version: 17,
    name: 'task sources (connectors)',
    // External places a task was pointed at: a web page, a feed or a git
    // repository. The address and note travel in the stage brief; the
    // workbench never fetches them on the user's behalf.
    sql: `
      CREATE TABLE IF NOT EXISTS task_source (
        id           TEXT PRIMARY KEY,
        work_item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
        connector    TEXT NOT NULL,
        title        TEXT NOT NULL,
        uri          TEXT NOT NULL,
        note         TEXT NOT NULL DEFAULT '',
        created_by   TEXT,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_task_source_item ON task_source(work_item_id, created_at);
    `,
  },
  {
    version: 18,
    name: 'work item preferred agent profile',
    // Dragging a card onto an Agent lane records the role its next stage
    // assignments should run as. Null keeps the workflow's own per-stage
    // profiles.
    sql: `
      ALTER TABLE work_item ADD COLUMN agent_profile TEXT;
    `,
  },
  {
    version: 19,
    name: 'skill settings',
    // What a person decided about a bundled methodology skill: whether the
    // host is offered it at all, and who may invoke it. A row exists only
    // once a skill has been changed; an absent row is the default (enabled,
    // invocable by both the model and the user).
    sql: `
      CREATE TABLE skill_setting (
        name             TEXT PRIMARY KEY,
        enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        model_invocable  INTEGER NOT NULL DEFAULT 1 CHECK (model_invocable IN (0, 1)),
        user_invocable   INTEGER NOT NULL DEFAULT 1 CHECK (user_invocable IN (0, 1)),
        updated_at       TEXT NOT NULL,
        updated_by       TEXT NOT NULL
      );
    `,
  },
  {
    version: 20,
    name: 'hot lookups',
    // Four lookups that ran on every stage start, artifact write and review
    // scanned their whole table: the grants of an assignment, the newest
    // version of an artifact URI, a task's review comments and its approvals.
    sql: `
      CREATE INDEX idx_grant_assignment ON execution_grant (assignment_id, created_at DESC);
      CREATE INDEX idx_artifact_uri ON artifact (uri);
      CREATE INDEX idx_review_comment_item ON review_comment (work_item_id, status);
      CREATE INDEX idx_approval_item ON approval_request (work_item_id, created_at DESC);
    `,
  },
]

/**
 * Existing rows predate roles. Derive them the same way the UI already reads
 * the list: report.json is a receipt, the newest text deliverable of an item
 * is its primary, everything else is support. Runs once, inside migration 4 —
 * a step that finds its columns already there skips its `after` hook, so a
 * role a person or a later run decided is not derived again.
 */
function backfillArtifactRoles(db) {
  db.exec("UPDATE artifact SET role = 'receipt' WHERE uri LIKE '%/report.json'")
  const items = db.prepare(
    'SELECT DISTINCT work_item_id AS id FROM artifact WHERE work_item_id IS NOT NULL',
  ).all()
  // Prefer the newest non-receipt answer. A task whose only artifacts are
  // receipts (the simulator) still gets one reviewable unit: the latest row.
  const newestAnswer = db.prepare(
    `SELECT id FROM artifact
      WHERE work_item_id = ? AND role = 'support'
      ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
  const newestAny = db.prepare(
    `SELECT id FROM artifact WHERE work_item_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
  const promote = db.prepare("UPDATE artifact SET role = 'primary' WHERE id = ?")
  for (const row of items) {
    const pick = newestAnswer.get(row.id) ?? newestAny.get(row.id)
    if (pick !== undefined) promote.run(pick.id)
  }
}

/**
 * The statements of a step: everything up to a semicolon that is not inside a
 * string, a quoted identifier or a comment. Comments are dropped.
 */
function statementsOf(sql) {
  const statements = []
  let current = ''
  let quote = null
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]
    const next = sql[i + 1]
    if (quote !== null) {
      current += char
      if (char === quote) {
        if (next === quote) {
          current += next
          i += 1
        } else {
          quote = null
        }
      }
      continue
    }
    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i)
      i = end === -1 ? sql.length : end
      continue
    }
    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 1
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      current += char
      continue
    }
    if (char === ';') {
      statements.push(current)
      current = ''
      continue
    }
    current += char
  }
  statements.push(current)
  return statements.map((statement) => statement.trim()).filter((statement) => statement !== '')
}

/** The table, index or column a statement adds or drops, or null when it does neither. */
function changedObject(statement) {
  const column = /^ALTER\s+TABLE\s+(\w+)\s+(ADD|DROP)\s+COLUMN\s+(\w+)\b/i.exec(statement)
  if (column !== null) {
    return { kind: 'column', table: column[1], name: column[3], drop: column[2].toUpperCase() === 'DROP' }
  }
  const object = /^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/i.exec(statement)
  if (object !== null) return { kind: 'object', name: object[1], drop: false }
  return null
}

function objectExists(db, changed) {
  if (changed.kind === 'object') {
    return db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(changed.name) !== undefined
  }
  // A table that is not there has no column to find either: `table_info` of
  // an unknown table answers nothing, and the ALTER then fails as it should.
  return db.prepare(`PRAGMA table_info(${changed.table})`).all().some((row) => row.name === changed.name)
}

/**
 * Run the statements of one step and report how many of them found their
 * change already in the store — adding what is there, dropping what is not.
 */
function applyStep(db, sql) {
  let skipped = 0
  for (const statement of statementsOf(sql)) {
    const changed = changedObject(statement)
    if (changed !== null && objectExists(db, changed) !== changed.drop) {
      skipped += 1
      continue
    }
    db.exec(statement)
  }
  return skipped
}

export function migrate(db) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version ?? 0)
  // A store written by a newer plugin must never be opened and migrated down:
  // the older code does not know the newer columns, so it would read them as
  // absent and write rows the newer plugin cannot read back.
  if (current > SCHEMA_VERSION) {
    const error = new Error(
      `workbench store schema v${current} is newer than this plugin supports (v${SCHEMA_VERSION}); `
      + 'upgrade the plugin or restore a backup',
    )
    error.code = 'ERR_WORKBENCH_STORE_TOO_NEW'
    throw error
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      const skipped = applyStep(db, migration.sql)
      // Some changes need more than SQL (deriving a value per row); they run
      // in the same transaction so a failure rolls the whole step back, and
      // only for a step the store did not have: a board a person reordered, a
      // role a later run decided, a wait that started later stay as they are.
      if (skipped === 0) migration.after?.(db)
      db.exec(`PRAGMA user_version = ${migration.version}`)
      db.exec('COMMIT')
    } catch (error) {
      // A rollback that fails must not hide why the step failed.
      try {
        db.exec('ROLLBACK')
      } catch {
        // Nothing left to roll back.
      }
      throw new Error(
        `migration ${migration.version} (${migration.name}) failed: ${error.message}`,
        { cause: error },
      )
    }
  }
  // A store that reached v10 before the trigger secret existed still needs
  // the column. Adding it is cheap and cannot lose data; without it every
  // trigger query would fail on that store.
  const triggerColumns = new Set(
    db.prepare('PRAGMA table_info(automation_trigger)').all().map((column) => column.name),
  )
  if (triggerColumns.size > 0 && !triggerColumns.has('secret_hash')) {
    db.exec('ALTER TABLE automation_trigger ADD COLUMN secret_hash TEXT')
  }
  return MIGRATIONS.at(-1)?.version ?? 0
}

export const SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0
