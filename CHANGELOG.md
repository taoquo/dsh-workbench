# Changelog

The version is written in one place, `package.json`. `tests/version.test.js`
fails when a page or this file names a different one.

## 0.2.9 — 2026-12-19

### Added

- **Brief drafting.** `POST /commands/draft-brief` turns a title or objective
  into an editable brief (title, objective, scope, exclusions, criteria) and
  writes nothing. The runtime's drafting agent writes it when it has one and
  the deterministic organizer otherwise, and `draftedBy` says which. New
  Work's 整理成 Brief step fills the form from what was typed and says who
  wrote it; the person edits the brief before the task exists.
- **Role model routes.** A model route per role (`provider/model[/effort]`) can
  be set on the Team page and is stored in the workspace policy
  (`policy.models`), where it takes precedence over the bundle's
  `stageModels`. The host's own model configuration is not touched, a
  malformed ref is refused, and a stage report records `modelRoute` and where
  it came from.
- **Inbox snooze and bulk actions.** Inbox rows can be selected (全选), snoozed
  in place or in bulk until one shared time (up to 7 days), and restored one
  by one or all at once (`POST /commands/notifications-snooze`,
  `…-restore`). A snoozed item comes back by itself when its time passes and
  is hidden from the bell meanwhile.
- **Trigger editing and firing history.** `POST /commands/update-trigger`
  edits a trigger's name, brief template, interval, enabled state and secret,
  each field optional. The Triggers page edits in place and opens what the
  trigger started (`GET /queries/trigger-runs?id=`).
- **Recovery on demand.** 设置 → 投递队列 has 恢复丢失的执行
  (`POST /commands/recover`), which runs boot recovery for executions that
  have made no progress for 15 minutes and that the runtime no longer holds,
  after a confirmation, and reports how many it recovered.
- **Custom analytics ranges.** `GET /queries/analytics` takes `from` and `to`
  (UTC days, at most 366 apart, either may be left out), and the 分析 tab has
  two date fields and an 应用 button; an impossible window is refused before a
  request is made.
- **Skill settings and evaluation.** Schema v19 adds `skill_setting`. The
  Library's skill card enables or disables a bundled skill and narrows who
  may invoke it (`POST /commands/update-skill-setting`); the plugin's
  provider reads the setting on every listing and tells the host to drop its
  cache, so a disabled skill leaves the host catalogue at once. The card also
  shows the skill's inputs and outputs and an evaluation of four checks, each
  naming its source (`GET /queries/skill?name=`). The host reports no usage,
  so last use is shown as unknown.
- **Site checks and coverage in CI.** `tests/site.test.js` checks that every
  reference in the two site pages and the share card resolves, that none of
  them carries script or inline style, that the stylesheet reads only values
  it defines, and that the two languages are the same page. `npm run
  test:coverage` runs the suite with a 90% line-coverage floor for `src/` and
  `index.js`, and CI runs it.

### Changed

- **Docs.** The design status tables, the known limits in both READMEs and
  `docs/RELEASE.md` describe the implemented features and the boundaries that
  remain on purpose.
- **Tests.** 730 → 777.

## 0.2.8 — 2026-12-17

### Added

- **Network tiers and budget gates.** `web-read` now grants only read-shaped
  network tools; `web-full` also grants network action tools and is required
  for unknown network tools; `none` removes every network tool. A stage's
  `maxToolCalls` budget is enforced live as calls arrive and re-checked at
  completion; `maxAttempts` is checked before resume, retry and recovery
  create an assignment.
- **Global activity explorer and Advanced Inspector.** The 活动 tab shows the
  store-wide activity stream with kind, run/task and text filters, cursor
  paging, task links, and an inspector with identifiers and raw JSON payload
  (`GET /queries/activity-global`).
- **Deliverable previews and version comparison.** PDF files render in a
  browser-native frame; DOCX paragraphs/headings, PPTX slide text and XLSX
  sheet cells are extracted in-process with no dependencies and explicit size
  limits; `GET /queries/artifact-versions?id=` lists same-named versions on a
  task, and the Deliverable dialog compares the current file with an older one
  (line diff for text/Office previews, size and timestamp notes for binary).
- **Task connector sources.** Schema v17 adds `task_source`. `web`, `feed` and
  `repo` sources can be added in New Work step 2 or the Brief room, are
  deduplicated and capped at 20 per task, travel into the stage brief as
  untrusted data and the context receipt, and can be removed. They are
  references only; the plugin never fetches them.
- **Board Agent and project swimlanes.** Schema v18 adds
  `work_item.agent_profile`. Grouping by Agent shows every workflow role plus
  Unassigned as lanes; dropping a card calls
  `POST /commands/reassign-workstream` (CAS, event `work_item.reassigned`) and
  the chosen profile overrides the stage profile for the task's next
  assignment attempts. Project lanes include empty projects and dropping on
  one confirms before moving the task via `update-work-item`. Both moves are
  undoable and cards show their chosen role.
- **Analytics overview.** The 分析 tab and `GET /queries/analytics?days=` show
  daily task creation/completion, run outcomes and role outcomes for 7, 14 or
  30 days, summary tiles (open tasks, completed, average cycle time, run
  success rate, assignment attempts), two trend charts with legends, hover
  tooltips and data tables, and a per-role execution table.
- **Lint and typecheck scripts.** `npm run lint` and `npm run typecheck` run
  without dependencies, checking syntax and style across the plugin, client
  fragments and scripts, and relative import/export resolution.

## 0.2.7 — 2026-12-16

### Added

- **Project policy narrowing.** Each project carries a policy (schema v16
  `project.policy_json`), edited in the project room's 策略 tab or through
  `POST /commands/update-project-policy` (a person's decision). It accepts
  `tools`, `network`, `readRoots`, `writeRoots`, `defaultAutonomy` and
  `maxAutonomy`; `null` removes a field so it inherits the workspace, `[]`
  explicitly denies extra roots, `scripts` is refused, and no field can widen
  what the workspace allows — tools and roots intersect, network and autonomy
  take the stricter level, and the starting autonomy cannot be raised above
  the workspace default. The effective policy is the workspace policy narrowed
  by the task's project, applied to a new task's default autonomy and to the
  stage execution context.
- **Policy snapshots and versions.** Every execution grant records the exact
  effective policy in `execution_grant.policy_json` and its content-hash
  `policyVersion` (`p_` plus the first 12 hex digits of the SHA-256 of the
  canonical JSON) in `execution_grant.policy_version`; `grant.created` carries
  `policyVersion`. Later grants record a new version after a policy changes.
- **Prune outbox history from Settings.** 设置 → 投递队列 has 清理已结束的历史,
  which calls `POST /commands/prune-outbox` with the default 30-day retention,
  reports how many rows were removed (or the error) and refreshes the counters.

## 0.2.6 — 2026-12-16

### Added

- **Outbox prune route.** `POST /commands/prune-outbox` deletes delivered and
  skipped outbox rows older than `retentionDays` (1–3650, default 30), keeps
  pending and failed rows, and answers `{deleted, before}`. It runs the same
  command the hourly dispatcher tick uses and is an operations command, so a
  named caller has to be a person (`human:*`). While the store cannot be
  opened it is refused with `503 STORE_UNAVAILABLE`.

## 0.2.5 — 2026-12-16

### Added

- **Toggle a criterion between required and optional in Brief.** On an open
  task the 必需/可选 chip on each criterion in the Brief tab is now a button.
  Clicking it updates the criterion through `update-work-item` with the task's
  expected revision, keeping criterion ids, wording and verdicts; the 证据 tab
  stays read-only and the new-task multi-line syntax is unchanged.
- **Tool list in 设置 → 工作区与权限.** The workspace policy's optional `tools`
  list now has a 工具清单 field: one tool name per line, trimmed and
  deduplicated on save, and empty sends `tools: null` so the deployment
  allowlist applies. The hint explains that the list can only narrow what the
  deployment offers, which the Runtime section lists.
- **Pending restore visibility and cancel.** `GET /queries/restore` reports the
  restore waiting for the next start (`staged`, or `null`), and
  `POST /commands/cancel-restore` (a person's decision, also available in
  recovery mode) removes the marker immediately without a restart and records
  `workspace.restore_canceled`. 设置 → 备份 and the recovery panel show
  已安排恢复 with 取消恢复 behind a confirmation, and the restore confirmation
  warns when it would replace an already scheduled restore.

## 0.2.4 — 2026-12-15

### Added

- **View state in the URL fragment.** The active tab, an open task or project
  room and the work view (board, list, plan map) live in `#wb/...` — for
  example `#wb/focus`, `#wb/work/list`, `#wb/task/<id>`, `#wb/project/<id>`.
  A fragment on load opens that view; view changes push history entries so the
  browser's back and forward buttons replay them; an unknown fragment falls
  back to 焦点. The host path and query are never touched, and filters, sort
  and scroll stay out of the URL. The host still does not reopen the panel by
  itself after a reload, so the reader picks 工作台 in the sidebar.
- **Environment passthrough in the scripts form.** 设置 → 工作区与权限 now
  edits `scripts.envPassthrough` beside setup and cleanup (one variable name
  per line, trimmed and deduplicated on save) and saves all three in the same
  `update-workspace-policy` payload. Reserved names (`PATH`, `HOME`, `LANG`,
  `TERM`, `WORKBENCH_*`) are ignored at run time; the field says so.

### Fixed

- README and release notes no longer say the worktree scripts are API-only
  with no settings form; the scripts form has existed since 0.2.2 and now
  covers all three keys. The Web UI sections describe the URL fragment.

## 0.2.3 — 2026-12-15

### Added

- **Restore a backup from the panel.** 设置 → 备份 lists each backup with
  恢复此备份. It asks first, stages the backup for the next start of the host
  and names the `before-restore` safety backup that can undo it.
- **Store-unavailable recovery panel.** When the store cannot be opened the
  page becomes a recovery screen: it says what the integrity check found,
  lists the backups and stages a restore the same way, with a restart hint.
- **`review` workflow.** A seventh workflow, chosen by the declared type alone
  (no keyword rule): three read-only stages ending in a review report with an
  explicit verdict (pass, pass with conditions, or changes required) and
  findings ordered by severity. It does not edit code and does not judge the
  acceptance criteria.
- **Change the workspace root.** `POST /commands/set-workspace-root` (a
  person's decision) and a field in 设置 → 工作区与权限. The target must be an
  existing git repository root with a commit; the move is refused while a run
  is unfinished or a worktree has uncommitted changes, and a `writeRoots`
  entry naming the old root moves with it. The stored root survives restarts
  and is no longer overwritten by the configured `workspaceRoot`, which now
  only seeds it.

### Changed

- Schema v15 adds `workspace.root_changed_at`; a store created before it keeps
  its root until a person changes it or a configured `workspaceRoot` is
  adopted once.
- `workspace.root_path` is now the live setting execution uses, not a seed
  written at creation.

### Fixed

- The README and release notes now match the code: 退回 has 退回后立即重跑
  checked by default, and the dispatcher tick prunes delivered and skipped
  outbox rows hourly after 30 days.

## 0.2.2 — 2026-12-14

### Added

- **Review rounds.** Every review decision is recorded as a round (schema
  v14): what was decided, by whom, when, and which run's work was judged.
  交付物 lists them in order.
- **Send back and run again.** The 退回 dialog has a 退回后立即重跑 checkbox,
  on by default: the next run is queued in the same decision.
- **Merge an accepted run.** A committed run whose change set is accepted
  has a 合并到当前分支 button. It merges the run's branch into the branch
  checked out in the main working tree when that tree is clean and git can
  do it without a conflict; otherwise nothing is merged, the row says why,
  and the `git merge` command stays. Accepting is still not merging, and
  nothing is pushed.
- **Document tasks write files.** A `document` task drafts its file in a
  worktree of its own (`docs/<title>.md` unless the task names a path) and
  is reviewed as a diff. `research` and `investigation` stay read-only.
- **Connection and timeout feedback.** A poll that fails shows 连接中断，重试中…
  above the tabs. A request that passes its deadline — 30 s, or 5 min for
  backup, restore and the integrity check — is abandoned, the buttons are
  handed back and 操作超时，请重试 is shown.

### Changed

- Sending a delivery back is a person's decision, like accepting: an agent
  cannot request changes on a reviewer's behalf.
- The Focus inbox lists one row per task, with what the task is waiting on
  counted in its line, and 待处理 counts tasks.
- A large change set is drawn in pieces: 50 files at first, 500 lines per
  file before 显示全部, and a change set the panel cannot read is a sentence
  rather than raw JSON.
- The loopback check reads the peer address as well as the `Host` header.
- The auto review hint says suggestions are applied by a person; they never
  apply on their own.
- Dead code is removed and the numbers in the docs match the tests again.

## 0.2.1 — 2026-12-14

### Added

- **One writer per store.** A process lease on the SQLite store (schema v13):
  one host process writes it, and a second process that finds the lease held
  starts in read-only standby and says so above every tab.
- **Backups that run themselves.** A backup is taken when the plugin starts
  and the newest one is more than a day old, and the dispatcher looks again on
  a timer. A backup now carries the deliverable and attachment files beside the
  database, and 设置 lists the backups with what each one carries.
- **The API's own token.** On a host with no `connection` service the API asks
  for a token (`apiToken`, made per process unless pinned); the panel asks for
  it and keeps it in the browser.
- **A type for every task.** When a task is created without a type, intake
  infers one and records the choice (`work_item.type_inferred`).
- **Undo for an automatic completion.** A task that completes by itself after
  a deliverable is accepted, or an auto review is applied, offers 撤回 where it
  happened.
- **A project site** under `site/`, and this changelog.
- **Tests for the seams that had none:** the plugin entry under a fake host
  (`tests/plugin-entry.test.js`) and the real page, mounted the way the host
  mounts it, against the real HTTP API (`tests/client-smoke.test.js`).

### Changed

- The panel is restyled on the host's native theme tokens.
- Workspaces are writable by default.
- The default runtime is `dsh`. The local simulator is chosen explicitly
  (`runtime: local`), and the page says so above every tab when it runs.
- Cancelling a run commits the worktree's uncommitted changes to the run's
  branch (`workbench/<run-id>`) before the worktree is removed.
- A stage timeout stops the host turn and kills the script, and so does
  unloading the plugin.
- The bundle grants no command tool (`shellTools: []`).
- Conflicts are told apart by kind, the fixed waiting and blocked reasons are
  shown in the reader's language, the room's stage chips follow a live run,
  polls wait for the answer they are waiting on, and a create that fails after
  the task exists opens the draft it made.
- The version is written only in `package.json`; `/health`, the settings query
  and the tests read it from there.

### Fixed

- Two host processes on one store could dispatch the same stage twice.
- A writable stage whose host will not take a sandbox mode and an approval
  policy is refused instead of run on the host's defaults.
- A read-only stage asks for the unattended approval policy too, and says so in
  its stream when the host will not take it.
- Accepting a deliverable on a closed task is refused.
- Removing a dependency, or loosening a gate, releases the tasks that were
  waiting on it.
- Tests no longer leave temporary directories behind.

### Security

- Without the host's `connection` service the API needs its own token, and the
  actor header (`x-workbench-actor`) is a label rather than a credential.
- Measured on a real host: a stage's `bash` could write outside its worktree
  (the main repository and its `.git`, the worktrees directory, the workbench
  store), read anything the user can and reach the network. The bundle no
  longer grants a command tool. Evidence:
  [docs/evidence/host-capability-probe.md](docs/evidence/host-capability-probe.md).

## 0.2.0 — 2026-12-06

The first release.

- The SQLite business store with versioned migrations (schema v12), the HTTP
  command and query API, the model tools and the methodology skill provider.
- An outbox dispatcher, a runtime port with a deterministic local adapter and
  the DSH adapter, the assignment lifecycle and boot recovery.
- Six workflow manifests and a deterministic router; runs with stage progress.
- Governance: execution grants, human-only approvals bound to an action hash,
  verification runs, and completion that needs verified criteria.
- The panel: 总览 / 任务 / 待审查 / 看板 / 设置, with run and stage progress,
  approval actions, verification records, runtime adapters, outbox counters and
  backup.
- Operations: `VACUUM INTO` backups, a staged restore, and the documented
  configuration and limits in [docs/RELEASE.md](docs/RELEASE.md).
