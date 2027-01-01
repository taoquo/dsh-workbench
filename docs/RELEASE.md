# Release Notes and Operations

Version **0.2.9**, schema **v20**, verified against DSH `0.2.2-rc.5` (profile
`web`). The evidence for 0.2.0 is in [VERIFICATION.md](VERIFICATION.md); the
real-host probes behind 0.2.1 are in
[evidence/host-capability-probe.md](evidence/host-capability-probe.md), and the
0.2.2, 0.2.3, 0.2.4, 0.2.5, 0.2.6, 0.2.7, 0.2.8 and 0.2.9 probes are described in §1.
`CHANGELOG.md` in the repository root lists the same changes by release.

## 1. What changed in 0.2.9

| Area | Before (0.2.8) | Now |
|---|---|---|
| Brief drafting | the New Work form was filled in by hand; only the acceptance criteria of a task created without them were drafted for you | `POST /commands/draft-brief` turns a title or objective into an editable brief (title, objective, scope, exclusions, criteria) and writes nothing. The runtime's drafting agent writes it when it has one and the deterministic organizer otherwise, and `draftedBy` says which; the form's 整理成 Brief step fills the fields from what was typed and says who wrote them. The person edits the brief before the task exists |
| Role model routes | a role ran on whatever model the host had selected, unless the bundle configuration's `stageModels` named one | the Team page sets a route per role (`provider/model[/effort]`) in the workspace policy (`POST /commands/update-workspace-policy`, `policy.models`), which takes precedence over `stageModels`; a role with no route keeps the host's selection. The host's own model configuration is not touched, a malformed ref is refused, and a stage report records `modelRoute` and where it came from (`workspace`, `config` or `default`) |
| Inbox snooze and bulk | the notification centre could mark one notification read or snooze it; the Inbox could only open an item or answer it | every Inbox row has a checkbox, with 全选 and a bulk bar that snoozes the selection until one shared time (up to 7 days) or clears its read and snoozed state (`POST /commands/notifications-snooze`, `…-restore`); a single row can be snoozed in place. Snoozed items are listed under the live ones with their return time and can be restored one by one or all at once; they come back by themselves when the time passes, and the bell hides them meanwhile |
| Trigger editing and history | a trigger could be created, fired, paused, resumed and deleted, never edited; what it had started could only be inferred from the tasks it created | `POST /commands/update-trigger` edits a trigger's name, brief template, interval, enabled state and secret, each field optional. The Triggers page edits in place and opens a firing history (`GET /queries/trigger-runs?id=`) listing what the trigger started, newest first, with a link into each task |
| Recovery on demand | boot recovery (a lost assignment gets attempt N+1) ran only when the host started | 设置 → 投递队列 has 恢复丢失的执行, which runs the same recovery on demand (`POST /commands/recover`) for executions that have made no progress for 15 minutes and that the runtime no longer holds; it asks first, leaves executions in other processes alone, and reports how many it recovered |
| Analytics range | `GET /queries/analytics?days=` answered for the last 7, 14 or 30 days | the same route takes `from` and `to` (UTC days, at most 366 apart, either may be left out), and the 分析 tab has two date fields and an 应用 button; an impossible window is refused before a request is made and said so under the fields |
| Skill settings | every bundled skill was offered to the host, and a skill card showed its file's facts | schema v19 adds `skill_setting`. The Library's skill card enables or disables a skill and narrows who may invoke it (the model, a person); `POST /commands/update-skill-setting` stores the decision — a person's only, and an enabled skill keeps at least one caller. The plugin's provider reads the setting on every listing and tells the host to drop its cache, so a disabled skill leaves the host catalogue at once. The card also shows the skill's inputs and outputs and an evaluation of four checks, each naming its source; the host reports no usage, so 最近使用 says so |
| Site and coverage checks | CI ran the tests, the bundle check, lint and typecheck; nothing checked the site | `tests/site.test.js` checks that every reference in the two site pages and the share card resolves, that none of them carries script or inline style, that the stylesheet reads only values it defines and carries the eight roles the site document lists, and that the two languages are the same page. `npm run test:coverage` runs the suite with a 90% line-coverage floor for `src/` and `index.js`, and CI runs it; the browser bundle is not in that report because Node's coverage does not see its functions inside the test harness |
| Docs | the design status tables still listed Brief generation, Inbox snooze and bulk, skill enable / configure / evaluate and custom analytics ranges as not done | the status tables in `docs/REDESIGN_IMPLEMENTATION.md` and `docs/REDESIGN_EXECUTION_PLAN.md`, the known limits in both READMEs and §8 below describe what is implemented and what is still an intentional boundary |
| Tests | 730 | 777 (new coverage for brief drafting, model routes, Inbox snooze and bulk, trigger editing and history, manual recovery, custom analytics ranges, skill settings, and the site) |
| Schema | v18 | v19 (`skill_setting`, see §6) |
| Touch targets | the trigger form's fields were bare controls, the analytics date fields kept a 12px font on touch screens, and the skill-scope and Inbox 全选 checkboxes had no touch floor | the trigger form uses the panel's field classes (40px floor and 16px text on touch, as every other form); the analytics date fields are 16px on touch; the two checkbox labels are 40px tall with 20px boxes on touch. This was verified by reading the stylesheet, not on a device (see the probe below) |

The real-host probe for 0.2.9: the plugin was started in the DSH host named
above on scratch paths with the local runtime, so the real store was never
opened. The host reported plugin version 0.2.9, and the routes below were
called from the authenticated browser session — the panel's API, not its UI.
Three tasks were created, queued, and ran to `awaiting_review`. A trigger was
created and fired once, starting a fourth task; `update-trigger` renamed it,
and `GET /queries/trigger-runs` listed that one firing. `draft-brief` answered
`draftedBy: "auto"` with the reason "the configured runtime \"local\" has no
drafting agent" and four criteria — the local runtime has no drafting agent,
so the model-written brief was not exercised on the host. `recover` answered
`{recovered: [], scanned: 0}`. `GET /queries/analytics?from=…&to=…` returned
seven UTC days with `to` exclusive, and a reversed window was refused with
`400 VALIDATION`. A skill's detail reported `enabled` and `hostListed` true,
`version: "0.2.9"` and `usage: null`, and its `offered` check agreed with the
setting; disabling it with `update-skill-setting` made the detail and the list
row report it disabled and not host-listed, and enabling it restored both.
`notifications-snooze` with two keys for 60 minutes left two live and two
snoozed items, `notifications-restore` returned all four to live, and an empty
key list was refused. `update-workspace-policy` with
`policy.models.engineer = "probe-provider/probe-model/high"` read back as that
route from source `workspace`, and `null` cleared it. The 390px visual check of
the new controls was not completed: the browser could not be driven for it.

### What changed in 0.2.8 (previous release)

| Area | Before (0.2.7) | Now |
|---|---|---|
| Network tiers and budgets | `web-read` and `web-full` both only meant "web tools are available"; a stage's `maxToolCalls` budget was recorded on the grant but not enforced live, and attempt budgets were not checked on resume/retry/recovery | `web-read` grants only network read tools (search, fetch and other read-shaped tools); `web-full` also grants network action tools (page interaction and remote state changes) and is required for any unknown network tool; `none` removes every network tool. A stage's `maxToolCalls` limit is enforced the moment the next call would exceed it, the turn is stopped, and completion re-checks the count; `maxAttempts` is checked before resume, retry and recovery create an assignment |
| Global activity explorer | the unified activity stream was readable only inside one run | the 活动 tab lists activity across every task and run, filters by kind, task/run id or free text, pages with a cursor, links entries to their task, and opens an Advanced Inspector with identifiers and the raw JSON payload |
| Deliverable previews and versions | text reports and diffs were readable; PDF/Office files fell back to download and versions could not be compared | PDF artifacts render in the browser's native viewer (20 MB cap); DOCX, PPTX and XLSX packages are parsed in-process without dependencies into paragraphs/headings, slide text and sheet rows (with explicit size limits and unreadable/too-large states); `GET /queries/artifact-versions?id=` groups same-named artifacts on a task, and the Deliverable dialog compares the current file with an older version — a line diff for text or Office previews, byte sizes and timestamps for binary files |
| Task connector sources | tasks had attachments but no way to record external sources | schema v17 adds `task_source`; `web`, `feed` and `repo` connector sources (validated http/https, RSS/Atom or git addresses without credentials, up to 20 per task, deduplicated) can be added or removed in New Work step 2 and the Brief room, travel into the stage brief as untrusted data, and are recorded in the `assignment.context` receipt. The plugin stores references only and never fetches them |
| Board Agent and project lanes | swimlanes were Project/Priority only and a card could not be dragged to a role or another project | schema v18 adds nullable `work_item.agent_profile`. The board's new Agent grouping shows every workflow role as a lane (plus Unassigned); dropping a card calls `POST /commands/reassign-workstream` (revision CAS, role validated against loaded workflows, event `work_item.reassigned`) and the chosen profile overrides the stage profile for the task's next assignment attempts in new runs, resume, retry and recovery. Project lanes now include empty projects; dropping on one asks for confirmation and moves the task via `update-work-item`; both kinds of move are one-step undoable, and cards show their chosen role |
| Analytics overview | no trend view | the 分析 tab and `GET /queries/analytics?days=` return daily task creation/completion, run outcomes and assignment outcomes by role over 7, 14 or 30 days (UTC day buckets), plus summary tiles (open tasks, completed, average cycle time, run success rate, assignment attempts) and a role table; two line charts carry legends, hover tooltips and a data-table fallback |
| Tooling | no lint or typecheck script | `npm run lint` checks syntax across the plugin, client fragments and scripts and flags style violations; `npm run typecheck` verifies relative module imports/exports resolve; both run without dependencies |
| Docs | README, design status tables and known limits lagged behind | README, README.zh-CN, the redesign status tables, the execution-chain status and known limits describe the implemented features and the remaining intentional boundaries |
| Tests | 710 | 730 (new coverage for network tiers, sources, previews, versions, reassignment, global activity, analytics and board lanes) |
| Schema | v16 | v18 (`task_source`; `work_item.agent_profile`, see §6) |

The real-host probe for 0.2.8: the plugin was started in the DSH host named
above on scratch paths, so the real store was never opened. The host reported
plugin version 0.2.8 and schema 18, and `GET /queries/integrity` returned `ok`.
Over the authenticated browser session, a project and a research task were
created, then a `web` source and a `repo` source (`git@github.com:org/tool.git`)
were attached: they received the default titles `example.com/docs/report` and
`github.com/org/tool`, a duplicate add returned `created: false`, a
`javascript:` address was rejected with `400 VALIDATION`, and removing the repo
source left the web source and recorded `work_item.source_removed`. Reassigning
the task to `analyst` moved its revision by one and the read-back task carried
`agentProfile: analyst`. With the workspace policy at `web-read`, queueing the
task started the research workflow on the local runtime and its four stages
completed with `agentProfile: analyst` on every assignment; the
`assignment.context` receipt reported `network: web-read` and the source list.
`GET /queries/artifact-versions` on the first `report.json` artifact returned
four versions in sequence with the fourth marked current, and a missing id
answered `404 NOT_FOUND`. Attaching a minimal DOCX and PDF and reading
`GET /queries/artifact` returned a DOCX preview with the paragraph `Probe Docx`
and base64 content matching the upload, a `pdf` preview, and an `unreadable`
preview for a malformed PDF. `GET /queries/analytics?days=7` returned seven
buckets and a summary of one created task, one open task, one completed run and
four completed assignments, while `days=6` and `activity-global?limit=0` were
rejected with `400 VALIDATION`. In the panel, the Activity tab rendered the
stream and opened the Advanced Inspector with raw JSON; the Analytics tab
rendered its tiles, two line charts, tables and the analyst role row; and the
Work board grouped by project (including the empty Inbox lane and the probe
project lane) and by agent (five role lanes plus Unassigned) with the task's
`Analyst` chip.

### What changed in 0.2.7 (previous release)

| Area | Before (0.2.6) | Now |
|---|---|---|
| Project policy | permissions existed only at the workspace level; a project had no policy of its own | each project carries a policy (schema v16 adds `project.policy_json`), edited in the project room's 策略 tab or with `POST /commands/update-project-policy` (a person's decision). It accepts `tools`, `network`, `readRoots`, `writeRoots`, `defaultAutonomy` and `maxAutonomy`; `null` removes a field so it inherits the workspace, `[]` explicitly denies extra roots, `scripts` is refused, and no field widens the workspace: tools and roots intersect, network and autonomy take the stricter level, and a project cannot raise the starting autonomy above the workspace default. The effective policy is the workspace policy narrowed by the project, applied to a new task's default autonomy and to the execution context a stage receives |
| Policy snapshots and versions | every grant stored `policyVersion: 'v1'` and no snapshot; an audit could not tell what permissions a stage ran under | each grant stores the canonical effective policy in `execution_grant.policy_json` and its content-hash version (`p_` plus the first 12 hex digits of the SHA-256 of the canonical JSON) in `execution_grant.policy_version`; `grant.created` carries `policyVersion`, and changing a policy changes the version recorded by later grants |
| Outbox prune in Settings | the prune route existed but the panel had no button for it | 设置 → 投递队列 has 清理已结束的历史, which calls `POST /commands/prune-outbox` with the default 30-day retention, reports how many rows it removed (or the error) and refreshes the counters |
| Docs | README, README.zh-CN and the design status table called project policy and policy snapshots unimplemented | both READMEs document the project policy tab, the narrowing rules and grant snapshots; the API table lists the new route; the design status row is marked implemented |
| Tests | 706 | 710 |
| Schema | v15 | v16 (`project.policy_json`, `execution_grant.policy_json`, see §6) |

The real-host probe for 0.2.7: the plugin was started in the DSH host named
above on scratch paths, so the real store was never opened. The host reported
plugin version 0.2.7 and schema 16, and `GET /queries/integrity` returned `ok`.
Over the authenticated browser session, the workspace policy was set over HTTP
with two read roots, a write root, three tools, `web-full` network and
`bounded_auto` autonomy, and a project was created. In the project room's 策略
tab the project policy was filled and saved — `read` and `web_search`, one read
root, an explicitly empty write-root list, `web-read`, `assisted` default and
ceiling — and `GET /queries/project` read back exactly those fields. A new task
in that project started at `assisted` although the workspace default was
`bounded_auto`; after queueing and dispatch, the stage's context receipt listed
only the narrowed read root, and its grants stored the effective policy
snapshot (`web-read`, the two tools, `defaultAutonomy: assisted`) with a
`p_` content-hash `policyVersion`. In 设置 → 投递队列, 清理已结束的历史 ran the
default prune: a dispatched outbox row aged past 30 days was deleted, the panel
reported `Pruned 1 finished outbox row(s)`, and the remaining recent rows
stayed.

### What changed in 0.2.6 (previous release)

| Area | Before (0.2.5) | Now |
|---|---|---|
| Outbox prune route | `pruneOutbox` could delete finished outbox rows with a custom `retentionDays` only from the service layer; the dispatcher pruned after 30 days on its hourly tick and README said there was no HTTP route | `POST /commands/prune-outbox` runs the same command with an optional `retentionDays` (1–3650, default 30) and answers `{deleted, before}`. It is an operations command, so a named caller has to be a person (`human:*`); pending and failed rows are never deleted. While the store cannot be opened it answers `503 STORE_UNAVAILABLE` |
| Docs | README and the known limits called the prune command service-only | README, README.zh-CN and §8 document the route; tests cover the service gate, validation, HTTP route and recovery-mode refusal |
| Tests | 705 | 706 |
| Schema | v15 | v15 (unchanged; no migration) |

The real-host probe for 0.2.6: the plugin was started in the DSH host named
above on scratch paths, so the real store was never opened. The host reported
plugin version 0.2.6 and schema 15, and `GET /queries/integrity` returned `ok`
with result `ok`. Over the authenticated browser session, seeding scratch
outbox rows and calling `POST /commands/prune-outbox` with no body deleted the
finished row older than 30 days and returned `{deleted: 1, before}`, keeping
the pending and failed rows; `retentionDays: 1` deleted a finished row two
days old, and `retentionDays: 0` answered `400 VALIDATION`. After stopping the
host and corrupting only the scratch store, recovery mode answered the same
route with `503 STORE_UNAVAILABLE`.

### What changed in 0.2.5

| Area | Before (0.2.4) | Now |
|---|---|---|
| Optional criteria | Brief showed each criterion's 必需/可选 flag as static text; only the multi-line editor could keep an optional flag on an unchanged line | in Brief, an open task's 必需/可选 chip is a button. Clicking it flips the flag through `update-work-item` with the expected revision, sending the whole list with criterion ids and verifier types so wording and verdicts stay; closed tasks show plain text, the 证据 tab stays read-only, and the new-task multi-line syntax is unchanged |
| Workspace policy tools | `tools` was accepted by `update-workspace-policy` and used to narrow a stage's allowlist, and README described it, but Settings had no field | 设置 → 工作区与权限 has 工具清单: one tool name per line, trimmed and deduplicated on save; empty sends `tools: null` (the deployment default). The hint says the list can only narrow tools, and the Runtime section lists what the deployment offers |
| Staged restore visibility and cancel | staging wrote `workbench.sqlite.restore` and returned `restartRequired`; after a reload neither page showed the pending restore, and canceling it meant removing the file by hand | `GET /queries/restore` reports the pending restore (backup name, time, applying flag) and `POST /commands/cancel-restore` (a person's decision, also available in recovery mode) removes the marker immediately without a restart and records `workspace.restore_canceled`. 设置 → 备份 and the recovery panel show 已安排恢复 with 取消恢复 behind a confirmation; staging a backup while another is pending warns that it replaces it, and staging again drops a half-applied marker |
| Docs | README and the API tables stopped at the restore command | the new query and command and the tools field are documented in README, README.zh-CN and §5/§7/§8 |
| Tests | 701 | 705 |
| Schema | v15 | v15 (unchanged; no migration) |

The real-host probe for 0.2.5: the plugin was started in the DSH host named
above on scratch paths, so the real store was never opened. Over HTTP it
verified plugin version 0.2.5, schema v15 and seven workflows. In the panel it
opened a scratch task's Brief room and clicked one criterion from required to
optional and another from optional to required; the item read back with the
same ids, wording and pending verdicts, and the Evidence tab had no toggles.
In 设置 → 工作区与权限 it saved a tool list with blank lines and duplicates and
read back the trimmed, deduplicated array, then cleared the field and read back
`tools: null`. It took a backup, staged a restore, reloaded and reopened the
panel to see the pending restore without the staging notice, checked the
replace-pending warning in the restore dialog, and canceled the pending restore
behind its confirmation; `GET /queries/restore` returned `staged: null` and the
marker was gone from disk. After stopping the host and corrupting only the
scratch store, the host came up in recovery mode: the recovery panel listed
backups, staged a restore, showed the pending restore and the replace warning,
and canceled it the same way; staging once more and restarting applied the
backup, passed integrity, cleared the marker and brought the scratch task back
with its toggled criteria.

### What changed in 0.2.4

| Area | Before (0.2.3) | Now |
|---|---|---|
| View in the URL | the work view survived a reload in local storage, but the tab and open rooms did not; back left the panel | the tab, an open task or project room and the work view live in the URL fragment (`#wb/focus`, `#wb/work/list`, `#wb/task/<id>`, `#wb/project/<id>`, …). A fragment on load opens that view, changes push history entries and back/forward replay them; an unknown fragment falls back to 焦点. The host path and query are untouched; filters, sort and scroll stay out. The host still does not reopen the panel after a reload — the reader picks 工作台 in the sidebar, and the fragment restores the view |
| Scripts form | `scripts: { setup, cleanup, envPassthrough }` was documented as API-only | 设置 → 工作区与权限 edits setup, cleanup and envPassthrough (one name per line, trimmed and deduplicated on save; reserved names `PATH`, `HOME`, `LANG`, `TERM`, `WORKBENCH_*` are ignored when a script runs) and saves all three in one `update-workspace-policy` payload |
| Docs | README and these notes said the scripts had no settings form | corrected; the Web UI sections describe the URL fragment and the scripts form |
| Tests | 696 | 701 |
| Schema | v15 | v15 (unchanged; no migration) |

The real-host probe for 0.2.4: the plugin was started in the DSH host named
above on scratch paths, so the real store was never opened. In the panel it
opened a task room from a deep link (`#wb/task/<id>`), checked the fragment
written when switching tabs and work views, replayed back and forward through
those views, reloaded with a fragment and reopened the panel to the same view,
and saved setup, cleanup and envPassthrough in 设置 → 工作区与权限, then read
them back over HTTP. An unknown fragment fell back to 焦点, and the host path
and query were left alone.

### What changed in 0.2.3

| Area | Before (0.2.2) | Now |
|---|---|---|
| Restore from the panel | only `POST /commands/restore` could stage a restore | 设置 → 备份 has 恢复此备份 on each listed backup. It asks first, stages the backup for the next start of the host, and the answer names the `before-restore` safety backup that can undo it. A page whose store cannot be opened becomes a recovery panel with the same backup list and restore action (recovery mode writes no safety backup) |
| Review workflow | six workflows; `review` was only a task type | a seventh workflow, `review`, chosen by the declared type alone (no keyword rule): three read-only stages ending in a review report with an explicit verdict and findings ordered by severity. It does not edit code and does not judge criteria |
| Workspace root | written once at store creation from `rootPath`; changing it meant SQL with the host stopped | a stored setting (schema v15 adds `workspace.root_changed_at`). 设置 → 工作区与权限 changes it through `POST /commands/set-workspace-root`; the target must be an existing git repository root with a commit, and the move is refused while a run is unfinished or a worktree has uncommitted changes. A `writeRoots` entry naming the old root moves with it |
| Docs | the known limits said requesting changes never starts a run and that no restore form or outbox prune timer exists | corrected to the behaviour above |
| Tests | 684 | 696 |
| Schema | v14 | v15 (`workspace.root_changed_at`, see §6) |

The real-host probe for 0.2.3: the plugin was started in the DSH host named
above on scratch paths, so the real store was never opened. Over HTTP it
verified schema v15, the seven workflows, `set-workspace-root` (refusal for a
directory that is not a repository root, and a chosen root surviving restarts
over the configured `workspaceRoot`), the service restore answer with its
`safetyBackup`, and the recovery mode (`503 STORE_UNAVAILABLE` with the
integrity result, backups listed, restore staged without a safety backup, then
a restart that opens the restored store). In the panel it exercised the
restore confirmation dialog in 设置 → 备份, the workspace-root field and its
refusal notice, and the recovery panel listing backups and staging a restore.

### What changed in 0.2.2

| Area | Before (0.2.1) | Now |
|---|---|---|
| Review | a deliverable carried only the current verdict | every decision is a round (schema v14) — what was decided, by whom, when, and which run's work was judged — listed in 交付物 |
| Send back | any caller could send a delivery back, and the next run was started by hand | it is a person's decision, like accepting; the dialog asks 退回后立即重跑 (on by default) and queues the next run in the same step |
| Merge | accepting committed to the run's branch; merging was a command to copy | 合并到当前分支 merges the run's branch into the branch checked out in the main working tree when that tree is clean and git can do it without a conflict; otherwise nothing is merged, the row says why, and the command stays. Only an accepted change set is offered. Nothing is pushed |
| Document tasks | `document` was read-only and answered in its report | a `document` task drafts its file in a worktree of its own (`docs/<title>.md` unless the task names a path) and is reviewed as a diff; `research` and `investigation` stay read-only |
| Requests | a host that stopped answering left a button disabled and a poll frozen | every request has a deadline (30 s; 5 min for backup, restore and the integrity check); a failed poll shows 连接中断，重试中… above the tabs; a timed-out action hands the buttons back with 操作超时，请重试 |
| Large diffs | every file's table was built before the first paint; a change set the transfer cut short was shown as raw JSON | 50 files at first and 500 lines per file before 显示全部; a notice when the server cut the set; a sentence instead of raw JSON when it cannot be read |
| Focus inbox | one row per thing a task was waiting on, so one task could appear several times and be counted several times | one row per task, with what it waits on counted in its line; 待处理 counts tasks |
| Loopback check | the `Host` header decided whether a request was loopback | the peer address and the `Host` header must both be loopback |
| Tests | 627 | 684 |
| Schema | v13 | v14 (the review rounds table, see §6) |

The real-host probe for 0.2.2: the plugin was started in the DSH host
named above on scratch paths, the panel was opened in a browser, and a probe
task was carried through send-back, rerun, acceptance and merge.

## 2. What changed in 0.2.1

| Area | Before (0.2.0) | Now |
|---|---|---|
| Store | any number of host processes could write one store | a process lease: one process writes, a second starts in read-only standby and the page says so |
| Execution | a timeout gave up on a stage while its host turn and scripts kept running | the timeout stops the host turn and kills the script, and so does unloading the plugin |
| Unattended work | a writable stage ran on the host's defaults when the host would not take a sandbox mode and an approval policy | that stage is refused; a read-only stage that cannot get the policy says so in its stream |
| Writable stages | cancelling a run deleted uncommitted worktree changes; command tools were granted on trust | a cancelled run's changes are committed to its branch first; no command tool is granted, because `bash` was measured to write outside the worktree |
| Governance | a deliverable could be accepted on a closed task; removing a dependency left queued tasks waiting | the first is refused, the second releases them |
| Release | manual backups of the database only | a backup carries the deliverable and attachment files, is taken at start when the newest is over a day old, and is listed in 设置 |
| API | on a host with no `connection` service, loopback was the only protection | the API asks for a token of its own (`apiToken`) |
| Runtime | `local` was the default | `dsh` is the default; the simulator is chosen explicitly and the page says so when it runs |
| Intake | the task type was whatever the caller passed | a type is inferred when none is given, and the choice is recorded |
| UI | every conflict showed one message; fixed waiting reasons were raw English; polls could stack | conflicts are told apart, the fixed reasons are translated, polls wait for the answer, an automatic completion can be undone, and a create that fails after the task exists opens the draft |
| Tests | 540 | 627, including the plugin entry under a fake host and the real page against the real API |
| Schema | v12 | v13 (the process lease table, see §6) |
| Release | the version was written in four places | `package.json` is the only place that writes it |

## 3. What changed in 0.2.0

| Area | Before (0.1.0) | Now |
|---|---|---|
| Execution | outbox rows written and left `pending` | outbox dispatcher + runtime port + assignment lifecycle + boot recovery |
| Workflow | tasks moved by hand | 6 manifests and a deterministic router; runs with stage progress |
| Governance | completion needed verified criteria | plus execution grants, human-only approvals bound to an action hash, and verification runs where agent verdicts are evidence only; a closed task refuses new verdicts until it is reopened, and an auto review is applied only while the task is in review |
| UI | 总览 / 任务 / 待审查 / 设置 | adds 看板, run/stage progress, approval actions, verification records, runtime adapters, outbox counters, backup |
| Schema | v1 | v12 (`ALTER TABLE` migrations, new tables and indexes, see §6) |
| Tests | 27 | 540, including a seeded property walk, chaos/backoff, backup, staged restore and restart |

## 4. Backup

```bash
curl -s -X POST -H 'content-type: application/json' -d '{}' \
  http://127.0.0.1:3080/workbench/api/commands/backup
```

```json
{ "ok": true, "value": { "path": "~/.dsh/workbench/backups/workbench-2026-12-06T09-15-42.318Z-4821-0001.sqlite",
                         "size": 266240, "at": "2026-12-06T09:15:42.318Z", "pruned": 0 } }
```

The copy is made with `VACUUM INTO`, so it is a self-contained database with the
WAL already folded in — a plain `cp` of a live WAL store is not a valid backup.
The 设置 tab has a 立即备份 button that calls the same command. The same backup
is taken when the plugin starts and the newest one is more than a day old, and
the dispatcher looks again on a timer while it runs. A backup carries the
deliverable and attachment files beside the database, and the 设置 tab lists the
backups with what each one carries. On a host with a
`connection` service the `curl` form above answers `401 UNAUTHORIZED` — a
terminal has no browser session — so there the button is the way to take a
backup ([COMPATIBILITY.md](COMPATIBILITY.md) §7).

The file name carries the millisecond, the process id and a counter, so two
backups taken in the same millisecond are still two files. The newest ten
automatic backups and the newest thirty manual ones are kept, and `pruned` says
how many older ones this backup removed.
`GET /queries/backups` lists them, newest first.

Verify a backup before relying on it:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);console.log(db.prepare('PRAGMA integrity_check').get());console.log(db.prepare('PRAGMA user_version').get())" ~/.dsh/workbench/backups/workbench-2026-12-06T09-15-42.318Z-4821-0001.sqlite
```

## 5. Restore

A restore never touches the store that is running. It is staged, and the next
start of the host carries it out.

1. Stage a backup by name (`GET /queries/backups` lists them, newest first):

   ```bash
   curl -s -X POST -H 'content-type: application/json' \
     -d '{"name":"workbench-2026-12-06T09-15-42.318Z-4821-0001.sqlite"}' \
     http://127.0.0.1:3080/workbench/api/commands/restore
   ```

   The command takes a person. The name must be a file in the store's
   `backups` directory, and the backup is opened read-only and checked: its
   integrity check passes, it has the workbench tables, and its schema is not
   newer than this plugin's. Anything else is refused with the reason and
   nothing is staged. On success a marker is written beside the store
   (`workbench.sqlite.restore`) and the answer says `restartRequired: true`.
   The same restore can be staged from the panel: 设置 → 备份 lists the backups
   with 恢复此备份, and a page whose store cannot be opened shows a recovery
   panel with the same list and restore action; both ask for confirmation
   first. The service command also writes a `before-restore` backup and names
   it in the answer (`safetyBackup`); recovery mode cannot write one and the
   answer has no `safetyBackup` field. On a host with a `connection` service
   the `curl` form answers `401 UNAUTHORIZED` like the backup command. While a
   restore is staged, `GET /queries/restore` reports it (`{ "staged": { "name",
   "stagedAt", "applying", … } }`, or `{"staged":null}` when none is waiting).
   Cancel it without touching the running store:

   ```bash
   curl -s -X POST -H 'content-type: application/json' -d '{}' \
     http://127.0.0.1:3080/workbench/api/commands/cancel-restore
   ```

   The command takes a person, removes the marker immediately (no restart
   needed, the next start keeps the current store), records
   `workspace.restore_canceled`, and answers `409 CONFLICT` when nothing is
   staged. Staging a new restore drops any earlier pending one, including a
   half-applied marker left by an interrupted start. 设置 → 备份 and the
   recovery panel both show 已安排恢复 with 取消恢复, confirm before canceling,
   and warn in the restore confirmation when a restore is already scheduled.
2. Restart the host. Before the store is opened, the marker is honoured: the
   current file is moved aside to `workbench.sqlite.replaced-<stamp>` together
   with its `-wal` and `-shm` files, and the backup takes its place. A backup
   that no longer passes the check is dropped rather than kept as a boot loop.
3. Check `GET /workbench/api/queries/integrity` → `{"ok":true,"result":"ok"}`,
   then `GET /queries/settings` for the schema version and row counts. The
   store that was replaced is still there, beside the new one.

A store that cannot be opened at all — it is not a database, or its integrity
check fails — still loads the plugin: only `/health`, `/queries/integrity`,
`/queries/backups`, `/queries/restore`, `/commands/restore` and
`/commands/cancel-restore` answer, so the same restore (or canceling a pending
one) is the way out. `tests/release.test.js` performs the equivalent
in-process: it writes a backup, stages it, reads and cancels it, stages it
again, reopens the store and compares rows.

## 6. Upgrade and rollback

Migrations are versioned by `PRAGMA user_version`. Each one runs
once, in order, inside its own transaction; a failing step rolls back and stops
the boot rather than leaving a half-migrated store.

| Version | What it adds |
|---|---|
| v1 | the core domain: workspace, project, work item, dependency, event, outbox, and the orchestration and governance tables |
| v2 | stage runs; assignment, approval, verification and outbox columns |
| v3 | board ordering, artifact content and review, plan revisions, project context / knowledge / decisions, notification state, saved views |
| v4 | delivery roles, dependency gates and inputs, task mounts, workspace policy |
| v5 | `waiting_since` |
| v6 | queued and steered work-item commands |
| v7 | external triggers |
| v8 | command delivery state, run attribution, the trigger-run ledger, wakeup rule state |
| v9 | run workspaces (worktrees), the unified activity stream, diff review comments |
| v10 | the `commit_failed` run-workspace state and the outbox lease (`claimed_at`, `claimed_by`, `lease_until`) |
| v11 | read-model indexes: a task's runs, runs by status, assignments by run, item and profile, events by aggregate and by type, artifacts by assignment and run, the outbox in order |
| v12 | drops two columns nothing reads: `workspace.config_json` and `notification_snooze.created_at` |
| v13 | the process lease table: one row that says which process owns the work of writing this store |
| v14 | the review rounds table: one row per review decision — what was decided, by whom, when, and which run's work was judged |
| v15 | `workspace.root_changed_at`: the workspace root becomes a stored setting, stamped when a person chooses it so no boot adopts the configured `workspaceRoot` over it again |
| v16 | `project.policy_json` (a project's narrowing policy) and `execution_grant.policy_json` (the effective policy snapshot a stage grant ran under) |
| v17 | `task_source`: external connector references attached to a task (connector, title, uri, note, creator, time) |
| v18 | `work_item.agent_profile`: the task-level preferred agent profile for future assignment attempts (null keeps each stage's own profile) |
| v19 | `skill_setting`: one row per skill a person decided about — enabled, whether the model may invoke it, whether a person may invoke it, when and by whom |
| v20 | four indexes for lookups that ran on every stage start, artifact write and review: `execution_grant (assignment_id, created_at)`, `artifact (uri)`, `review_comment (work_item_id, status)`, `approval_request (work_item_id, created_at)` |

v12 is the one migration that removes anything: two columns that were written
and never read. Everything else is added. An older plugin refuses a newer store
outright (see below), so rollback means restoring a backup taken before the
upgrade, not downgrading the code in place.

### A store newer than the plugin

Opening a store whose `user_version` is **higher** than the plugin's
`SCHEMA_VERSION` is refused, never migrated down. The older code does not know
the newer columns, so it would read them as absent and write rows the newer
plugin cannot read back. `openDatabase()` throws before it changes anything:

```
Error: workbench store schema v21 is newer than this plugin supports (v20); upgrade the plugin or restore a backup
  code: 'ERR_WORKBENCH_STORE_TOO_NEW'
```

Nothing is written — no table is created and the version is left as it was — so
the store is exactly as the newer plugin left it. The operator has two choices:
install the plugin version that wrote the store, or restore a backup taken
before the upgrade (§5). `GET /queries/settings` is not available in that
state, because the host never gets a service; the message above is the whole
diagnosis. `tests/persistence.test.js` pins both halves: a v1 store migrates up
to `SCHEMA_VERSION` with its rows intact, and a store one version ahead is
refused with that code.

To roll back:

1. Stop the host.
2. Replace `workbench.sqlite` with the pre-upgrade backup (§5).
3. Install the previous bundle version into the profile and start again.

## 7. Operational configuration

Configuration is the plugin's bundle config object (`cordis.patch.yml` / profile
`dsh.profile.bundles` entry), resolved by `src/config.js`:

| Key | Default | Meaning |
|---|---|---|
| `runtime` | `dsh` | `dsh` (one real agent per stage; a run is refused when this host cannot create agents) or `local` (deterministic, no model) |
| `apiToken` | (made per process) | the API's own token on a host with no `connection` service; set it here to keep the same one across restarts |
| `runtimeStepMs` | `900` | delay between a stage's simulated steps in the local runtime; `0` in tests |
| `runtimeTimeoutMs` | `900000` | how long one `dsh` stage, or one fan-out slice, may run before its agent is given up on |
| `dispatcherIntervalMs` | `1500` | outbox dispatcher tick |
| `recoveryStaleMs` | `5000` | boot recovery treats a live assignment older than this with no session as lost |
| `autoDispatch` | `true` | a task that reaches `ready` is queued without a manual drag |
| `autoCriteria` | `true` | a brief drafts its acceptance criteria |
| `criteriaDraftTimeoutMs` | `60000` | how long the drafting model may take before the deterministic fallback is used |
| `autoReviewOnFinish` | `true` | a finished run gets a first independent review without anyone clicking |
| `dbPath` / `workbenchDir` | `~/.dsh/workbench/…` | store location (honours `DSH_HOME`) |
| `rootPath` | `~/.dsh` | store home: artifacts, attachments and backups live under it (honours `DSH_HOME`) |
| `workspaceRoot` | `~/.dsh/workspace` | seeds the stored workspace root when the store is created; a person can change the stored root in 设置 or with `POST /commands/set-workspace-root`; where a stage with no worktree of its own starts; never the store |
| `worktreesDir` | `<workbenchDir>/worktrees` | where a writable run's worktree is created, one directory per run |
| `scriptTimeoutMs` | `600000` | how long a worktree setup or cleanup script may run |
| `maxBodyBytes` | `1048576` | request body cap (`/commands/attach-file` gets the envelope of the largest attachment instead) |
| `maxAttachmentBytes` | `10485760` | size cap of one attachment |
| `runtimeTools` | `[]` | read-class tools a stage may use; the bundle sets the read-only file, metadata and web tools |
| `writableTools` | `[]` | host tools that change files; a stage gets them only with the `edit` capability and a worktree. A `workbench_*` name is never accepted here |
| `shellTools` | `[]` | host tools that run commands; a stage gets them only with the `execute` capability and a worktree. The bundle grants none: measured on a real host, `bash` could write outside the worktree ([the evidence](evidence/host-capability-probe.md)) |
| `agentPreset` | `""` | agent preset a stage mounts before narrowing its tools; empty is the profile default |
| `stageModels` | `{}` | per-profile or per-stage model routes (`provider/model[/effort]`) |
| `reviewModel` | `""` | the independent reviewer's model route; empty is the profile default, and the reviewer then says it is not independent |

An unusable value is never fatal: it is replaced by the default and reported as
a warning, and the plugin logs every warning when it starts. A path that is not
absolute is refused, and the refusal names the key. When the configured runtime
is unavailable, a run is refused with `runtime_unavailable` rather than started
on another adapter.

The stored workspace root is what execution uses once it has been set: 设置 →
工作区与权限 (or `POST /commands/set-workspace-root`) moves it to an existing git
repository root with at least one commit, refuses while a run is unfinished or
a worktree has uncommitted changes, and moves a `writeRoots` entry that named
the old root along with it.

The workspace policy (设置 → 工作区与权限, or `POST /commands/update-workspace-policy`)
carries `writeRoots`, which is the daily switch for writable execution: a run whose
execution root is not covered by `writeRoots` runs read-only and says so. The same
policy accepts `scripts: { setup, cleanup, envPassthrough }` for the scripts a
worktree runs around its stages; 设置 → 工作区与权限 edits all three and saves
them in the same `update-workspace-policy` payload. `envPassthrough` takes one
variable name per line (trimmed and deduplicated on save); reserved names
(`PATH`, `HOME`, `LANG`, `TERM`, `WORKBENCH_*`) are ignored when a script runs.
The policy's optional `tools` list is edited in the same place as 工具清单, one
tool name per line (trimmed and deduplicated on save; empty sends `tools: null`
to keep the deployment allowlist). It only narrows the tools the deployment
offers and never grants one the runtime does not list; the Runtime section of
设置 shows what the deployment offers.

Each project narrows that workspace policy in its room's 策略 tab (or
`POST /commands/update-project-policy`, a person's decision): `tools`, `network`,
`readRoots`, `writeRoots`, `defaultAutonomy` and `maxAutonomy`. A field left
inherited (JSON `null`) follows the workspace; `[]` denies extra roots; and a
project can only narrow — tools and roots intersect, network and autonomy take
the stricter level, and the starting autonomy cannot be raised above the
workspace default. `scripts` is a workspace field and is refused on a project.
The effective policy is resolved when a stage's execution context is built and
when a new task takes its default autonomy; each stage grant stores the exact
effective policy snapshot and its content-hash `policyVersion` (`p_` plus the
first 12 hex digits of the SHA-256 of the canonical JSON). Like the workspace
policy, the narrow fields are a contract passed to the stage, not an OS-level
sandbox.

There is no environment switch to disable the dispatcher; `POST
/commands/dispatch` drains it synchronously, which is what the tests use.

Health checks, in order:

```bash
curl -s http://127.0.0.1:3080/workbench/api/health
curl -s http://127.0.0.1:3080/workbench/api/queries/runtime
curl -s http://127.0.0.1:3080/workbench/api/queries/integrity
```

`/health` is the one route a terminal can reach on a host with a `connection`
service; the other two need the owner's browser session, so read them in 设置.

## 8. Known limits

1. **Authentication is the host's, not the workbench's.** On a host with a
   `connection` service every route but `/health` and `/hooks/trigger` needs the
   owner's signed browser session ([COMPATIBILITY.md](COMPATIBILITY.md) §7). On
   a host without it the API takes loopback, same-origin requests only and asks
   for a token of its own (`apiToken`, made per process unless pinned); the
   actor header (`x-workbench-actor`) is a label, not a credential. Do not
   expose the port beyond loopback.
2. **A stage is one model turn with an allowlist.** The `dsh` adapter creates a
   real agent per stage and stores its assistant text as `deliverable.md`. A
   read-only stage gets the configured read tools; a stage of a writable run may
   also get the configured write and command tools, but only when its manifest
   declares the capability and the run has a worktree. The prompt marks
   unverified claims 「待确认」. The `local` adapter is the offline path.
3. **Writable execution never pushes, and merging is a person's decision.**
   Accepting a diff commits it on the run's branch (`workbench/<run-id>`);
   merging that branch happens only when a person asks for it — 合并到当前分支 in
   the panel, which merges into the branch the main working tree has checked out
   when that tree is clean and git can do it without a conflict, or a `git merge`
   they run. A worktree with uncommitted changes, or a working tree no run claims,
   is kept by the boot sweep and reported as a stray. A commit that keeps
   failing leaves the accepted work in place, and the run stays in
   `commit_failed` until a person retries it or gives the worktree up.
4. **No dynamic planning.** A run follows the manifest of the chosen workflow;
   the router's choice is deterministic and recorded.
5. **One local user.** No per-user authorization, quotas or rate limits.
6. **No task deletion.** Tasks are canceled/archived so the event log stays
   complete; archived rows still appear under 全部状态.
7. **Outbox history is pruned hourly and on demand.** The dispatcher tick
   deletes delivered and skipped rows older than 30 days; pending and failed
   rows are kept. `POST /commands/prune-outbox` (a person's decision) runs the
   same prune immediately with an optional `retentionDays` (1–3650, default
   30) and answers `{deleted, before}`. 设置 → 投递队列 has 清理已结束的历史
   to run the default prune and show how many rows it removed. It is unavailable
   in recovery mode (`503 STORE_UNAVAILABLE`).
8. **The panel is not restored after a reload** — this is host behaviour, see
   [COMPATIBILITY.md](COMPATIBILITY.md) §3. Reopening the panel restores the
   view named by the URL fragment (`#wb/...`).
9. **A restore is staged and takes a host restart.** 设置 → 备份 and the
   store-unavailable recovery panel both stage a backup (§5) after asking;
   neither can replace the running store, and both can show a pending restore
   and cancel it without a restart. The recovery panel can only list backups
   that already exist, read the pending restore, stage one, and cancel a
   pending one; moving the workspace root is refused while work is in flight
   or a worktree is dirty.
10. **A skill setting changes what this plugin offers, not what the host has.**
    Enabling, disabling and narrowing the callers of a bundled skill change
    the plugin's own provider; the host's own skills and its configuration are
    untouched. When the store cannot be read the provider offers nothing
    rather than guessing, so a store that will not open takes the bundled
    skills offline with it. The host reports no skill usage, so the Library
    shows last use as unknown instead of estimating it.
