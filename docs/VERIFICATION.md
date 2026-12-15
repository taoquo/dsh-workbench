# Verification Record

> **Status (2026-12-14):** delivered. The entries below are the runs of their
> day and are kept as history; the current version, schema and test count are
> in [RELEASE.md](RELEASE.md).
>
> **2026-12-06 update (refactor):** this checkout is at schema **v12**, and the
> suite ran **540/540** after the refactor recorded in
> [`REFACTOR_IMPLEMENTATION_PLAN.md`](REFACTOR_IMPLEMENTATION_PLAN.md); the
> per-file counts in §1 are the ones that run produced. The real-host
> walkthrough of the same day is in
> [`evidence/refactor-e2e.md`](evidence/refactor-e2e.md).
> **2026-11-22 update (R233):** the suite ran **162/162** on schema **v7** that
> day.
> R233 completes the second wave: per-profile model routing and a cross-model
> independent reviewer, principles injected into stage prompts, stage-level
> fan-out, retry of a blocked run, queued commands / live steer, the wakeup
> rule table with the 48-hour sweep, external triggers (`manual` / `webhook` /
> `interval`, with dedupe), per-run timeline plus context receipts, and the
> `verify-project` skill (Launch / Doctor / Drive / Evidence / Cleanup).
> R232 makes waiting visible and the next step single-sourced: every read model
> returns `waiting` (typed reason code, actor, since, age, 48 h overdue) and a
> server-owned `nextStep`; the room shows a waiting chip and Focus rows use the
> same text. It also wires the 22 method playbooks into stage prompts, shows the
> checklist name in the plan, and adds six recipes to the create composer.
> R231 implemented the execution contract — artifact roles (one primary
> delivery per run), dependency gates with `dispatch_held`, chain authoring
> through `patch.chain`, and a workspace policy with read-only task mounts,
> plus a pre-run `workspace_scope` stop for brief-named paths outside the
> readable roots. R229 added auto-drafted criteria, auto-dispatch of `ready`
> tasks, and stage agents that mount the profile preset and receive the
> read-only file tools; R230 added `workbench_file_info`. Live evidence is in
> §1.1 and §10.3. The
> round-by-round record is in
> [`ux-audit/REDESIGN_ROUND_LOG.md`](ux-audit/REDESIGN_ROUND_LOG.md); the full
> re-run matrix (gates, store audit, all live surfaces, scope probe) is in
> [`ux-audit/R231_ACCEPTANCE.md`](ux-audit/R231_ACCEPTANCE.md).

> **2026-11-19 update:** the suite ran **82/82** that day (added dependency graph,
> duplicate-edge, deliverable review and board-order coverage). The UX
> acceptance evidence for the redesign lives in
> [`~/.dsh/workbench/evidence/ux/INDEX.md`](~/.dsh/workbench/evidence/ux/INDEX.md): numbered flows, a
> 390/768/1024/1440/1920 viewport matrix, dark theme, and the DOM assertions
> made before each screenshot. The record below is the older 2026-11-17
> baseline and is kept for history.

Every claim here was produced on this machine on 2026-11-21 against the running
bundle, through the three surfaces the plan requires: `node --test`, real HTTP
requests, and the actual DSH Web app driven by ego-browser.

Screenshots are in [`evidence/`](evidence/).

## 1. Automated suite

```bash
npm test
```

```
ℹ tests 540
ℹ pass 540
ℹ fail 0
```

| File | Tests | Coverage |
|---|---|---|
| `tests/state-machine.test.js` | 7 | every legal and illegal transition; unknown target status is a validation error, not a transition error; completion gate requires all required criteria, and only a human verdict opens it; zero-criteria tasks cannot complete |
| `tests/service.test.js` | 29 | revision CAS, typed errors, criterion evidence preserved on edit, dependency DAG cycle rejection, outbox idempotency key, event per state change; the public surface is a snapshot (method table and routes); a command states its transaction, loads the task its CAS names and settles who may act before anything is read; a task list runs the same number of queries however many rows it has; a closed task refuses a new verdict until it is reopened |
| `tests/persistence.test.js` | 13 | schema version and migration idempotence, WAL, foreign keys, outbox unique constraint, outbox status filter; a store built from migration 1's own SQL migrates up to `SCHEMA_VERSION` with its rows intact and ends up with the same tables and indexes as a fresh store; a store one version newer is refused with `ERR_WORKBENCH_STORE_TOO_NEW` and nothing is written; a nested transaction is a savepoint; two connections never claim the same outbox message; the hot queries search an index instead of scanning; a lost `user_version` is migrated again without moving data a second time; a failing step rolls back whole |
| `tests/http.test.js` | 14 | success/error envelope, 404/405/403/400 paths, JSON-only POST, 1 MB body cap, malformed JSON, origin guard; triggers and wakeups over HTTP, and a webhook that fires one task; a bad page size or id is a client error; with the host connection service only an admitted owner reaches the API, a peer, a fence failure and a broken host are each refused, and the webhook is the one write an unadmitted caller may make, only with the trigger secret; without a connection service the fence is the loopback interface and the same-origin rule |
| `tests/http-routes.test.js` | 6 | every route in the adapter's switch answers a JSON envelope and never 5xx; a query route that needs an identifier names it; a parameter-free query route answers 200 on an empty store; without the host's browser session only `/health` and `/hooks/trigger` answer, and a forged `human:*` header is not a credential; the README route table and the adapter agree in both directions |
| `tests/workflow-routing.test.js` | 10 | every bundled manifest is valid and router-reachable; protected actions always carry a covering capability; rule order; the words of the read-only workflows never overrule a declared type; invalid manifests refused; risk derived from capabilities; `edit` is a capability a stage may declare and it raises the risk level; a stage that fans out may not edit or execute; only the implementation stages of the bundled workflows may change files; exact stage lookup |
| `tests/runs.test.js` | 18 | a queued task runs every stage and stops at `awaiting_review`; completion still needs human verdicts; an agent may not certify a criterion; `startRun` preconditions and manual overrides; cancel blocks and releases grants; publish pauses for approval; a second protected stage pauses again under its own approval; boot recovery replaces a lost assignment; recovery leaves a human wait alone; pausing and canceling write the ledger first and call the host outside the transaction, and a host that refuses to stop a stage does not undo the cancel; a canceled run takes no artifact; an unavailable configured runtime refuses the run, its resume and its retry instead of quietly using the simulator, and a stage whose adapter went away fails with that reason |
| `tests/governance.test.js` | 13 | approval bound to the action hash, single use, expiry; agent decision refused; grant revocation; verification downgrade for agent verdicts; an approval can only be requested for a protected action its workflow declares; a read never expires an approval, the dispatch tick does; canceling a work item expires its pending approvals, and an archived item's pending approvals are hidden |
| `tests/chaos.test.js` | 12 | backoff and attempt limit; a message whose next attempt is in the future is not claimed, and the claim limit is a limit; exceptions retried; each lane claims only the kinds it handles and a dangling assignment is skipped; runtime crash consumes its message and blocks the task; redelivery is a no-op; a superseded dispatch is skipped, not failed; a work-item dispatch that already started the run skips the stage it started; a real run never dispatches the same stage twice; two drains that overlap take different rows and one repository runs in order; a worker whose lease ran out does not finish the row another one took |
| `tests/property.test.js` | 2 | seeded random walk over the command surface, now with an accept-deliverable action and a scripted close so the walk actually reaches `completed`; after every step the invariants (revision monotonicity, the active run pointer names a live run of this task, statuses inside the machine, no entry into `completed` without human-verified criteria and an accepted primary deliverable) hold; the completion gate needs both halves whichever command lands last |
| `tests/release.test.js` | 6 | a backup is a complete, readable database at `SCHEMA_VERSION`, and the store survives close/reopen with the same rows; backups never collide and only the newest ten are kept; a restore is staged (a name outside the backups directory, a missing file, a file that is not a store and an agent actor are each refused) and the next open of the store is the backup, with the replaced store kept beside it; a store that is not a database still loads the plugin and only recovery answers; `pruneOutbox` forgets delivered and skipped rows after 30 days and keeps pending and failed ones |
| `tests/http-orchestration.test.js` | 3 | run + publish approval over HTTP (agent decision 403, human decision resumes and finishes the run); read-only orchestration routes (runtime, workflows, outbox, integrity, backup); recovering lost work needs a threshold and leaves what was just updated alone |
| `tests/dsh-runtime.test.js` | 51 | the DSH adapter creates one agent per stage, mounts the profile preset before computing the allowlist, drops tools this host does not load instead of failing, falls back to denying every tool when the allowlist is unknown, maps stage text to `deliverable.md`, records model/tool calls, and cancels live agents; the tools a stage gets are the deployment lists narrowed by capability, isolation, policy and network, and the write and command lists never reach a stage without a worktree; the session becomes an activity stream (subscribed, polled when there is no feed, unknown event types dropped, a tool result without a name paired with its call); an interrupt aborts the running turn and the stage delivers the next turn's answer, is refused when nothing is running, leaves the turn alone when the host refuses the abort, and reaches every slice of a fan-out; the registry hands out the configured adapter or refuses, and never substitutes one, and an adapter missing a method is refused at registration; a stage granted write or command tools does not run when the host refuses its sandbox mode, a read-only stage asks for none, and a writable stage records the mode it was given; each session event is recorded once whichever of feed or log saw it first; an agent that cannot be aborted is not asked to, an instruction the host rejects once is sent again, one it keeps rejecting fails the stage, and an abort that never settles fails the stage with no truncated deliverable; a fan-out does not finish on the slices that heard the instruction when one did not |
| `tests/autostart.test.js` | 7 | a brief drafts its own criteria (deterministic and model paths), a ready task is queued without a drag, a failed drafting model falls back, auto-dispatch can be turned off, and drafted criteria still gate completion |
| `tests/tools.test.js` | 17 | all ten model tools register with a schema and a renderer, and a tool the host refuses is reported rather than fatal; `workbench_create_task` declares `status`, forwards only the fields it declares and acts as an agent; `workbench_list_tasks` filters and clamps its limit; `workbench_update_status` offers only the statuses an agent may set, needs the revision, and cannot queue, cancel or archive; an agent verdict of `passed` is stored as `inconclusive`; `workbench_start_run` starts the routed workflow and refuses a second run; `workbench_run_status` writes nothing; `workbench_record_verification` records evidence without deciding the criterion; `workbench_file_info` returns kind/size/mtime for files and directories, reports a missing path per entry, and never returns content; the web tools normalize results, stay inside their documented bounds, refuse an address that is not the public web, and explain why they cannot run when the host has no web seam |
| `tests/skills.test.js` | 7 | the bundled pack registers one provider with eight skills; a skill body is read without its frontmatter; an aborted load rejects instead of returning a partial skill; a missing directory is an empty catalogue, not a boot failure; a broken skill is skipped with a warning and the rest still load; folded and literal blocks are read as one line; the catalogue is re-read on every listing |
| `tests/auto-review.test.js` | 11 | the simulator reviews honestly (inconclusive, nothing applied, apply refused); an assisted task keeps the recommendation until a human applies it; an explicit apply turns a recommendation into verdicts; an assisted run is reviewed on its own but nothing is applied; a `bounded_auto` run is reviewed without a click and the review stays evidence until a person applies it; a task with no completed run is refused; the reviewer prompt carries the clock and the task's dates as its fact base; a review is not applied once the task left review, an applied review on a task that is not in review is refused before the reviewer is asked, and a review that finishes after the task closed is kept as evidence, not applied |
| `tests/experience.test.js` | 12 | board ordering, dependency edits, plan revisions, readable stage deliverables, accept/request-changes, pause/resume, notifications, project context/knowledge/decisions, saved views |
| `tests/client-build.test.js` | 4 | `client.js` is exactly what `client/src` generates, every fragment is part of the bundle, the generator is deterministic, and `npm run check:client` passes and fails on a stale bundle |
| `tests/client-defects.test.js` | 23 | the client defects found in review, each as its own assertion: one placeholder per language, a warning list that renders names, a diff comment button reachable from the keyboard, the scroll-edge cleanup, no poll overwriting a newer answer, list queries that carry a limit and say when they are cut off, a refused submit that keeps what was typed, labels in both languages, dark overrides that follow the system, the dictionaries in step with nothing dead, no stylesheet class without an element, the main landmark, board lanes keyed by id, a batch move that reports what failed, the roster read only where it is shown, reduced motion, the `commit_failed` row with retry and abandon, the method library by phase, an unauthenticated session that says so, a trigger secret that is set and never read back, the palette built once per change, the three shared hooks, every room tab its own component |
| `tests/client-hooks.test.js` | 11 | the shared hooks on their own: only the newest request ticket is current, a slow poll cannot overwrite a newer answer, no tick while hidden and a failed tick that keeps the last value, timers cleared on unmount and while disabled, a refresh that lands after a poll never repaints it, a failed refresh that keeps the old data, Escape closing a dialog and focus returning to the opener, an IME composition and a covered layer left alone, a confirmed dialog whose opener is gone falling back, Tab staying inside the dialog; the room renders one tab and every tab builds from the context it is given |
| `tests/client-bundle.test.js` | 2 | the client bundle evaluates the way the host loads it and exports `{ inject, apply }`; the diff review's test ids exist in the bundle and each of its labels is defined in both languages |
| `tests/reload.test.js` | 5 | a re-applied plugin keeps answering from the live service instead of a closed database; the dispatcher starts only after the boot sweep has finished and never after disposal; unloading stops what the runtime holds and releases the workspace manager |
| `tests/isolation.test.js` | 5 | by default the store, database and stage working directory resolve under the DSH home, never inside the package; `DSH_HOME` moves them together; a linked install keeps the package read-only; an explicit `rootPath` or `workspaceRoot` decides where a stage starts, and a stage works in the workspace root with the store off limits |
| `tests/execution-chain.test.js` | 11 | one primary delivery per run and non-primary artifacts are not reviewable; an `accepted` gate holds a queued dependent until the upstream primary is accepted, then releases it; an `artifact` gate releases as soon as the delivery lands; `patch.chain` creates child nodes, gates and `inputs` in one revision; workspace policy and read-only mounts are validated and resolved; a brief naming an existing path outside the roots stops before a run, and adding the mount requeues it; paths inside the workspace do not need a mount; a path-looking fragment inside a URL is ignored; the last required verdict closes a task whose primary is already accepted, and a passing rubric alone does not; a new task starts at the workspace default autonomy while an explicit choice wins |
| `tests/waiting-next-step.test.js` | 8 | review waiting reports the missing half (`review_criteria` then `review_deliverable`) and its actions; a dependency hold names the prerequisites and offers the plan; `workspace_scope` exposes paths and the mount action; input and blocked are different waits; the feed and overview carry the same model; a review older than 48 h is `overdue`; an edit does not reset `waiting_since`; a task moved back for rework says no run has started, not that the team is working |
| `tests/config.test.js` | 12 | model refs parse as `provider/model[/effort]`, a slash inside a model id is not mistaken for an effort, and an unusable ref or stage route is ignored rather than silently falling back; a tool list is names only and each once, from an array or a comma-separated string; a tool the workbench itself registers is never a stage write or command tool; an attachment is capped at ten megabytes unless the deployment says otherwise; every dropped tool name is named; a path that is not absolute is refused and the refusal names the key; a blank `workspaceRoot` stays the default and says so; a number has a ceiling and an unusable number is the default, each with a warning; a configuration used as written warns about nothing, and the plugin logs every warning when it starts |
| `tests/playbook.test.js` | 13 | a named playbook is read from the pack; a missing or malformed name adds nothing and does not throw; `promptFor` includes the checklist and names it; stages without one get no section; every manifest stage's playbook file exists and every stage names one; workflow data and the team roster expose playbooks; every writable playbook tells the stage to stay inside its worktree; every stage with a protected action says the run pauses for approval; no pack text names a criterion status the service would refuse; every playbook declares its phase, title and summary; a playbook a pack text points at exists; the completion gate in the pack names both halves; the method library returns every playbook with the stages that reference it |
| `tests/commands-automation.test.js` | 19 | a queued command travels with the next stage and is consumed; a steer reaches the live assignment and a steer the runtime cannot deliver stays queued with the reason; a blocked run retries from its failed stage; a trigger creates an ordinary task and dedupes the same upstream event, its ledger records fired and deduped attempts, and repeated failures pause the rule with a system notice; an interval trigger fires once per interval; the review-overdue sweep writes one wakeup per revision, a paused rule does not fire and resuming lets the next sweep through; dependency release records `wakeup.fired`; a completion can be undone without losing its rubric verdicts; notification read and snooze can be undone; a transition preview reports the gate, side effects and warnings; run detail carries the timeline, the context receipt of each stage and the run's attribution; team presence distinguishes a busy role from an idle one; a command that fails after its first write leaves nothing behind; a trigger that fails while creating its task records the failure and no task |
| `tests/team-roster.test.js` | 1 | the roster lists a task by its own status, not its last stage run |
| `tests/activity.test.js` | 11 | the stream keeps one vocabulary in order and pages by cursor; long text is clipped and marked, never stored whole; a run keeps its newest 10,000 entries; named tasks' streams can be forgotten and closed tasks lose theirs at boot; a finished run leaves one ordered stream of what each stage was given, did and how it ended; a queued instruction is recorded once, when a stage takes it, and a steered one where it was delivered; failure, pause, cancel and a protected stage's approval are all in the stream; the query is cursor-paged over HTTP |
| `tests/interrupt.test.js` | 9 | a delivered interrupt is consumed, recorded and never repeated; a refused one becomes a queued instruction with the reason; a runtime with no interrupt, or a task with nothing running, queues it and says why; a runtime error during the abort is a refusal, not a lost instruction; the runtime reports what it can do and the client is told; an interrupt travels over HTTP like any other instruction; an interrupt that was aborted but not delivered stays an instruction and the stage it gave up on fails; with the real adapter an abort that never settles fails the stage and leaves no deliverable |
| `tests/stage-tools.test.js` | 20 | the tool matrix: the deployment lists in order and each name once, a workspace policy that names tools as an allowlist, `edit` / `execute` capabilities, a worktree, the network switch and what the host exposes; the first rule that removes a name is the recorded reason; a name in both lists is a write tool; a wrong shape is a type error rather than a guessed policy; a write or command tool misfiled in the read list is refused as a class error; a workbench tool is read-class only when the read allowlist names it |
| `tests/attachments.test.js` | 15 | a file name is taken as it is or refused with the reason; the media type comes from the sender, then the extension, then the bytes; a second file of the same name gets a number; the brief inlines text up to a budget and lists everything else with its path, and a binary file is never inlined; attaching stores the file, copies it under its own name and records the event; the same file twice is one attachment; a file the task cannot take is refused with nothing stored; the limits are twenty files and fifty megabytes; taking a file back deletes the copy and the row; a stage is handed the attachments; a task with none gets no directory in its readable roots; a closed task loses its copies at boot; the HTTP route carries the file while other routes keep the small body limit |
| `tests/diff.test.js` | 27 | patch text becomes the diff document: statuses, renames, binary files, omitted content, hunk and line numbers, stats; the size limits (bytes per file, files, lines per file) mark what they cut instead of failing |
| `tests/git.test.js` | 27 | arguments are passed as an array; a non-zero exit is a result and a missing, timed-out or killed git is an error; oversized output is refused; worktree add / remove / prune and porcelain status; the diff snapshot uses a temporary index and leaves the real one alone; a commit runs the repository's hooks, honours its signing configuration and only supplies an identity when the repository has none |
| `tests/run-workspace.test.js` | 30 | branch and path naming, a rejected run id, base selection, setup and cleanup scripts, the commit, removal, summary and diff; preparations for one repository are serialised and different repositories do not wait for each other; the sweep removes a clean orphan, keeps one with uncommitted changes and keeps a working tree no run claims, reporting both as strays; a released manager refuses new work and waits for what is running |
| `tests/scripts.test.js` | 21 | the limits are the documented ones; the environment is the run, the three variables a program needs and nothing else, with passthrough copying only the named variables that exist; output arrives in pieces that add up to what was printed, never split a character and separate stdout from stderr; a non-zero exit, a timeout, a process that ignores SIGTERM and a process left behind are all results, never rejections; a timeout stops what the script started, not only the shell; `stopAllScripts` ends a running script and what it started; a shell that cannot be spawned, or a script with no directory to run in, is code 127 with one line on stderr |
| `tests/workspace-runs.test.js` | 20 | the pre-check names the reason (policy first, then not a repository); a writable run prepares its worktree before its first stage and the stage runs inside it; a failed setup script blocks the run and the task and the retry is the preparation; a repository that cannot be prepared degrades at once; a preparation that keeps failing is retried with backoff and then degrades; pausing keeps the worktree and resuming continues; closing a task removes its worktree and a live run keeps its own; the boot sweep re-queues what the last process left unfinished and cleans up a preparation abandoned with its run; the routes answer over HTTP and refuse a live run; the workspace lifecycle is a table and a removed worktree is final; a stale workspace message is closed with its reason; without a workspace manager a workflow that changes files runs read-only and says why; a rework run starts from the newest committed run; a commit that keeps failing leaves the accepted work in place until a person decides; the commit is checked against the tree the reviewed diff recorded; a person can give an uncommitted worktree up; a cleanup never runs ahead of a commit that has not happened yet |
| `tests/review-comments.test.js` | 7 | comment formatting (line, whole file, the old side); comment CRUD and only a human resolves; 退回 folds the open comments into the note and the next run's first stage receives them; accepting resolves them and commits, and the completion gate still holds; a run sent back after its commit was queued is skipped, not committed; a failing commit is retried and then retried by hand; the HTTP routes and their actor rules |
| `tests/writable-git-integration.test.js` | 1 | one run against a real repository, end to end: no stage starts before the worktree exists and every stage's cwd is the worktree; the session is appended `workspace-write` and `never`; the main tree stays clean and its HEAD unmoved; the primary deliverable is the diff; a rework run starts from the accepted commit and the first worktree keeps the unaccepted changes; the comment reaches the rework brief; accepting commits on the run's branch with the run's message and never moves the first run's branch; archiving removes both worktrees and keeps both branches; the final sweep reports nothing left to do |

### R233, live (2026-11-22)

- `GET /queries/settings` reports `schemaVersion: 7, expectedSchemaVersion: 7`,
  runtime `dsh`; the store migrated from v6 in place.
- `GET /queries/wakeups` returns the four rules (`dependency-released`,
  `delivery-review`, `input-answered`, `review-overdue`) with no fired rows yet.
- 能力库 renders 外部触发器: the empty state, the create form (名称 / 触发方式 /
  任务标题模板 / 任务目标), and the 唤醒规则 list with Chinese rule labels.
  No trigger was created on the live workspace.
- A task room's 进展 tab renders 时间去哪了 with per-stage wall-clock
  (`界定 7s`, `收集 50s · 10 次工具调用`, `综合 7s`, `报告 5s`). Its
  context receipt says `(0)` because that run predates the
  `assignment.context` event; the new-run path is covered by
  `tests/commands-automation.test.js`.
- The server log after restart shows only the SQLite experimental warning and
  the model listing; no workbench errors.

### Autostart, live (R229)

`POST /commands/create-work-item` with only a title, objective and
`"status": "ready"` — no acceptance criteria:

- the response already carried 3–4 criteria with `source: "agent"` (model
  draft, ~1.7 s; the deterministic fallback is covered by
  `tests/autostart.test.js`), and the item's status was `queued`, not `ready`;
- the event log recorded `work_item.criteria_drafted` with
  `payload.draftedBy` naming the model;
- the dispatcher started the run with no further UI action; the task reached
  `awaiting_review` with 8 artifacts;
- repeating the call on two other tasks produced the same sequence, so this is
  not a one-off.

The stage agent in that run received the read-only file tools through the
preset (see §10.3), and `glob` was actually called.

### Execution contract, live (R231)

Read back from the running bundle (main profile, port 3080) after migrating the
live store from v2 to v4:

- `GET /queries/settings` reports `schemaVersion 4 / 4`, `journalMode wal`,
  `foreignKeys true`; `GET /queries/workspace` returns the workspace root and an
  empty policy (`{}`) before any edit.
- A temporary task whose brief named `~/Downloads` auto-queued, then
  the dispatcher stopped it in `awaiting_input` with
  `waitingReason = workspace_scope::{"paths":["~/Downloads"],…}`,
  `runs: 0`, and a `work_item.workspace_scope_blocked` event. The room's next
  step read 需要工作区之外的读取权限 with the path and a 添加只读挂载 button;
  the button opened the edit dialog with focus on 只读挂载. `POST
  /commands/update-work-item` with that path as a read-only mount returned
  `queued`, wrote `workspace_scope_cleared`, and the dispatcher started the run
  on the next tick. The probe was then canceled and archived.
- The v4 backfill gave every pre-existing task exactly one `primary` artifact;
  all other artifacts became `support` or `receipt`. The 交付物 tab of a live
  task showed 主交付物 (one row, 已接受), 过程材料 · 7 and 阶段回执 · 8, with no
  per-file review buttons on the folded groups.
- 计划图 → 依赖表 rendered the existing edge as
  `检查本地 download 目录… → 调查今天的黄金价格`, with a 解锁条件 select whose
  options are 前置完成 / 前置验收通过 / 前置产出交付物 (value `completed`).
- 修订计划 rendered the 后续节点 chain editor: 添加节点 adds a row with a 节点标题
  input and the same gate select; the dialog was closed with 取消, so nothing was
  written.
- The task detail 计划 tab showed the same gate select per dependency and a
  未满足 chip on the held edge.
- 设置 → 工作区与权限 rendered readable/writable roots, network and autonomy
  selects and a save button. Saving was not clicked, so the live policy stayed
  `{}`.
- Screenshots: `r231-planmap-gate.png`, `r231-chain-editor.png`,
  `r231-workspace-policy.png`, `r231-deliverable-roles.png` under
  `~/.dsh/workbench/evidence/ux/`.

### Waiting and next step, live (R232)

Read back from the running bundle (port 3080) after migrating the live store
from v4 to v5:

- `PRAGMA user_version` → `5`; five existing waiting tasks have
  `waiting_since` set to the moment they entered their waiting status.
- `GET /queries/work-items` returned `waiting` on every row. The five
  `awaiting_review` tasks split into `review_ready` (`look…交通情况`, every
  criterion decided) and `review_criteria` (the other four), with
  `params.count` matching the unmet required criteria and
  `waiting.since = 2026-11-21T15:49:34.033Z` for the download task — 19 h at
  read time, not its last edit.
- The room of that task rendered `data-testid="detail-waiting"` with
  「还有 2 项验收标准待判定」and the age; the Focus row printed the same string,
  and `nextStep` rendered 「团队已提交，等你验收」with a
  `next-step-evidence` button that reads 去证据页判定.
- `+ 新建任务` rendered `create-recipes` with six chips. Clicking 调研一个主题
  filled 标题 / 目标 and set 类型 to `research`; the dirty-close guard appeared
  (放弃并关闭), so the draft was discarded and nothing was created.
- 整理成 Brief called `previewPlan` only; the plan rendered stage metas
  `清单：verify-behavior`, `清单：ship-release`, `清单：request-approval`
  (twice), proving the manifest → prompt wiring is also visible before
  creation.
- Screenshots: `r232-waiting.png`, `r232-recipes.png` under
  `~/.dsh/workbench/evidence/ux/`.

## 2. Scenario E — the whole run, driven through the Web app (VS3–VS7)

Task **发布 0.3.0 版本说明**, type `document`, one required criterion
(`版本说明已发布且可打开`). Every value below was read back from the DOM or the
API after the browser action that produced it; nothing was asserted from a
screenshot.

| # | Action in the panel | Observed |
|---|---|---|
| 1 | `+ 新建任务` → title, objective, type `document`, one criterion → `创建` | detail shows `draft`, revision 1, criterion `PENDING`, transitions `就绪` / `已取消` |
| 2 | `就绪`, then `排队` | the panel is `排队`; the host dispatcher picks the task up within 1.5 s with **no further UI action** |
| 3 | wait | status `待输入`; run `shipping` / reason `keyword-ship` / source `router`; stages `preflight 已完成`, `package 已完成`, `publish 进行中`; approval card `PUBLISH · Publish: publish "发布 0.3.0 版本说明"` with `批准并执行` / `拒绝` — [13-approval-publish.png](evidence/13-approval-publish.png) |
| 4 | `批准并执行` | `publish` completed; the next stage `announce` opens and **pauses under its own approval** (`apv_4eeee23106aa4fd590acd0e3`) — [14-approval-announce.png](evidence/14-approval-announce.png) |
| 5 | `批准并执行` again | run `completed`, 4/4 stages completed; task `待审查` — never `已完成` — [15-awaiting-review.png](evidence/15-awaiting-review.png) |
| 6 | try `已完成` before verifying | button disabled (`请先验证所有必需要素`) |
| 7 | evidence note + `标记通过` | criterion `PASSED`; `已完成` becomes enabled; verification record lists `ac_1 · inconclusive · runtime:local` **and** `ac_1 · passed · human:local` — [16-verified.png](evidence/16-verified.png) |
| 8 | `已完成` | status `completed`, revision 10, full activity timeline — [17-completed-run.png](evidence/17-completed-run.png) |

What the run actually persisted (read back over `/workbench/api` afterwards):

```json
{
  "run": { "id": "run_92f88327b13a4817b4a8803c", "status": "completed",
           "definitionId": "shipping", "routeReason": "keyword-ship", "source": "router" },
  "approvals": [
    { "actionType": "publish",  "status": "approved", "requestedBy": "runtime:local",
      "decidedBy": "human:local", "actionHash": "0ebd9a87bfe73c24…", "consumedAt": "…15:36:09Z" },
    { "actionType": "announce", "status": "approved", "requestedBy": "runtime:local",
      "decidedBy": "human:local", "actionHash": "b2bffea827f8ab4f…", "consumedAt": "…15:36:19Z" }
  ],
  "grants": [ { "riskLevel": "medium" }, { "riskLevel": "medium" },
              { "riskLevel": "high" },   { "riskLevel": "high" } ],
  "verifications": [ { "criterionId": "ac_1", "status": "inconclusive", "verifier": "runtime:local" },
                     { "criterionId": "ac_1", "status": "passed",       "verifier": "human:local" } ]
}
```

Every grant is `revokedAt`-stamped when its assignment ends; there is no live
grant left after the run. The activity timeline records the decisions as
`approval approved: publish · human:local` → `approved action executed: publish`
→ `assignment publish completed`, so an approval and its execution are separate
audited facts.

## 3. Scenario F — board, review inbox, settings, backup

Read back from the same session:

| Surface | Observed |
|---|---|
| 看板 | 8 columns `draft / ready / queued / in_progress / awaiting_input / awaiting_review / blocked / completed` with per-column counts; the run above shows under 已完成 while 编写发布说明文档 sits in 待审查 — [11-board.png](evidence/11-board.png) |
| 待审查 | lists only `待审查` tasks and opens the same detail panel — [18-reviews.png](evidence/18-reviews.png) |
| 设置 | `journalMode wal`, `foreignKeys true`, plugin `0.2.0`, runtime `local`, workflows `6`, outbox `0 待投递 · 8 已投递 · 2 跳过 · 3 失败`; adapters `dsh — disabled: set runtime="dsh" in the bundle config to enable it`, `local — available`. The schema read `2 / 2` on the original capture; the same store now reports `4 / 4` after the R231 migration — [12-settings-orchestration.png](evidence/12-settings-orchestration.png) |
| 总览 | 1 需要你处理 · 0 待审批 · 0 进行中 · 4 已完成 · 1 项目 — [19-overview-orchestration.png](evidence/19-overview-orchestration.png) |

Live HTTP checks against the same process:

```json
GET  /queries/integrity → { "ok": true, "result": "ok" }
GET  /queries/workflows → 6 definitions, each with a content hash and stages
POST /commands/backup   → { "path": "~/.dsh/workbench/backups/workbench-2026-11-17T15-39-58Z.sqlite",
                            "size": 266240 }
```

The backup is a `VACUUM INTO` copy of the live store, not a file copy of a WAL
database: `tests/release.test.js` opens the backup and reads its rows and its `user_version`.

## 4. Scenario A — full lifecycle without a run (VS2 surface, still valid)

Task **验证 Workbench 端到端闭环** (two required criteria), driven entirely in the
panel: create → `ready` → `queued` → `进行中` → `待审查` → verify `ac_1` and
`ac_2` with evidence notes → `已完成`.

Evidence: [01-overview.png](evidence/01-overview.png),
[02-create-dialog.png](evidence/02-create-dialog.png),
[03-task-detail.png](evidence/03-task-detail.png),
[04-completed.png](evidence/04-completed.png),
[05-overview-after.png](evidence/05-overview-after.png).

## 5. Scenario B — completion is gated by verified criteria

Task **未验证不能完成（门禁）**, one required criterion, in `awaiting_review`:

```json
{ "present": true, "disabled": true, "title": "请先验证所有必需要素",
  "status": "awaiting_review", "criteria": ["pending"] }
```

After marking the criterion passed the same button read
`{ "disabled": false }` and the click completed the task —
[07-completion-gate.png](evidence/07-completion-gate.png),
[08-gate-completed.png](evidence/08-gate-completed.png).

Below the UI the same rule is a domain conflict, not a 500 or a silent success:

```json
{ "http": 409, "error": { "code": "CONFLICT",
  "message": "required acceptance criteria are not verified",
  "details": { "reason": "unverified_criteria", "unmet": [ … ] } } }
```

## 6. Scenario C — state survives a process restart

After several restarts of the same profile (schema v2 at the time; the store has
since migrated to v4 in place, with the same rows plus the new role/gate/policy
columns) the counts and rows were identical, and the panel showed the same
data — [21-overview-history.png](evidence/21-overview-history.png),
[20-run-detail-completed.png](evidence/20-run-detail-completed.png).
`tests/release.test.js` covers the same property without the browser: close the
store, reopen it, same `user_version` and same rows.

## 7. Scenario D — what DSH actually registered

Read back from the live services, not from the bundle's own declarations. The
two lists below are what this checkout registers, pinned by
`tests/skills.test.js` and `tests/tools.test.js`; the live read-back of
2026-11-21 saw two skills and seven tools, before the pack and the tool set
grew.

```json
{ "registered": true, "skills": [
  { "name": "architect", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "interrogate", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "investigation", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "prove-it-works", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "research", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "task-shaping", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "verify-project", "provider": "dsh-workbench", "source": "bundled" },
  { "name": "workbench-mode", "provider": "dsh-workbench", "source": "bundled" } ] }
```

```json
{ "registered": true, "tools": [
  { "name": "workbench_create_task" }, { "name": "workbench_list_tasks" },
  { "name": "workbench_update_status" }, { "name": "workbench_verify_criterion" },
  { "name": "workbench_start_run" }, { "name": "workbench_run_status" },
  { "name": "workbench_record_verification" }, { "name": "workbench_file_info" },
  { "name": "workbench_web_search" }, { "name": "workbench_web_fetch" } ] }
```

Registration is what was proven here. Calling a tool from a chat turn needs a
model session and was not exercised; the tool bodies call the same service
methods the UI and HTTP transcripts above already cover.

## 8. Invariant status

| # | Invariant | Status | Evidence |
|---|---|---|---|
| 1 | WorkItem ID never changes | holds | assigned once; every transition/edit returns the same `wi_…` |
| 2 | Session/run end never sets `completed` | holds | a finished run always leaves the task in `awaiting_review` (`runs.test.js`, scenario E step 5) |
| 3 | Every business state change writes a DomainEvent | holds | event assertions in `service.test.js`; the timeline in the panel shows one event per transition, approval, grant and verification |
| 4 | Side effects only after commit (outbox) | holds | dispatch messages are written in the same transaction and drained by the dispatcher; a replay is `skipped` (`chaos.test.js`) |
| 5 | Same idempotency key never duplicates a side effect | holds | `UNIQUE(idempotency_key)` plus assignment-status no-op; a superseded message is `skipped` with `last_error` |
| 6 | Dependency graph is acyclic | holds | cycle rejection test; UI picker offers only non-dependency candidates |
| 7 | No protected action without approval | holds | `publish`/`announce` pause the run; an agent actor gets `403 FORBIDDEN`; the approval is bound to `sha256(canonical action)` and is single-use |
| 8 | `failed/inconclusive/skipped` never counted as passed | holds | an agent's `passed` is stored as `inconclusive`; the gate only accepts `passed` |
| 9 | Only evidenced, approved tasks reach `completed` | holds | required criteria enforced in the service and mirrored in the UI; a run with a primary deliverable also requires that primary to be accepted (`deliverable_not_accepted`); both halves are checked on whichever command lands last, so a finished review cannot linger in `awaiting_review`; protected actions need a human decision |
| 10 | Runtime status and business status stored separately | holds | `assignment.status` / `stage_run.status` vs `work_item.status`; the runtime never writes the work item |
| 11 | A dependency gate is checked before a run starts, not only drawn | holds | `startRun` refuses `dependencies_unmet`; the dispatcher writes `dispatch_held` and keeps the item queued; completion/acceptance releases dependents once per edge revision (`execution-chain.test.js`) |
| 12 | A brief-named path outside the read roots never starts silently | holds | `startRun` resolves the brief against the workspace roots; an existing outside path moves the item to `awaiting_input` with `workspace_scope`, writes no run, and requeues only after a covering read-only mount (`execution-chain.test.js`, live in §1.1) |

## 9. Defects found and fixed during verification

1. **Stale detail panel after a command race** (VS2): the command path reloaded
   the previous selection and its response landed last. Fixed with a
   `selectedIdRef` guard — a detail response is dropped unless it still matches
   the live selection.
2. **The panel never showed a run advancing.** The host runs the dispatcher and
   runtime asynchronously; the detail panel only loaded on selection and on a
   command, so a pending approval was invisible until the user re-selected the
   task, and the header 刷新 button did not reload the detail at all. Fixed by
   polling the selected task every 2 s and by making 刷新 reload the detail too.
   Re-verified in scenario E: the approval appears without any user action
   between steps 2 and 3.
3. **A superseded dispatch was retried to `failed`.** When a task left `queued`
   before the dispatcher ran, `startRun` raised `CONFLICT` and the dispatcher
   burned all five attempts, leaving a misleading `failed` outbox row. The
   dispatcher now classifies `CONFLICT / NOT_FOUND / VALIDATION` as permanent:
   it marks the message `skipped` with the error recorded, because re-queueing
   the task writes a fresh message with a new key. Covered by
   `a dispatch superseded by the task leaving queued is skipped, not retried to
   failure`; the three `failed` rows visible in 设置 predate this fix.
4. **Kanban overflowed the panel** — eight `minmax(150px, 1fr)` columns forced
   the grid wider than the pane with no scroll affordance. Now
   `repeat(8, minmax(0, 1fr))` with `min-width:0` columns; all eight fit.
5. **Settings key/value grid was misaligned**: each `<div>` holding a `<dt>`/`<dd>`
   pair was itself a cell of the two-column grid, so labels and values
   interleaved. Now each pair is its own row with a fixed 150 px label column.
6. **A fully decided review stayed in 待审查.** Accepting the primary while one
   criterion was still unjudged recorded the acceptance but did not complete;
   verifying that last criterion afterwards changed nothing, so the task held
   every decision and still showed 待审查. Completion is now evaluated on both
   halves — whichever command lands last (`accept-deliverable` or
   `verify-criterion`) closes the task. The room's next-step strip also names
   the missing half and carries the closing move (标记为完成), instead of
   repeating "逐条判定" after every criterion had passed. The 标记为完成 button
   is disabled while the primary is unaccepted (it used to call the server and
   get a 409), and the auto-review verdict pills now say 建议 so a historical
   snapshot is not read as the criteria's current state.

## 10. Security notes and limits

1. **The API's credential is the host's browser session, when the host has one.**
   As probed on 2026-11-17 the route was registered on the same web server but
   independent of the host's bearer session, so it was reachable from any local
   process on the loopback interface, and the actor header was a *claim*. Since
   2026-12-06 the adapter asks `ctx.connection.admit({ headers })` and refuses
   every route but `GET /health` and `POST /hooks/trigger` unless the admitted
   Peer is the host owner (`401 UNAUTHORIZED` without a session) — see
   [COMPATIBILITY.md](COMPATIBILITY.md) §7. On a host without a `connection`
   service the older boundary still applies: loopback binding, a same-origin
   `Origin` check, JSON-only POST, a 1 MB body cap, no authentication and no
   per-user authorization, and a header a local process can forge. The store
   assumes a single local user either way.
2. **The origin guard trusts a missing `Origin` header** (curl, same-origin
   fetch). It only blocks a *mismatched* origin; it is not a CSRF token.
3. **The DSH runtime adapter is live.** The bundle sets `runtime: dsh`; each
   stage creates a real agent, sends it the stage brief, and stores the
   assistant text as `deliverable.md` (the JSON report is a receipt). The
   verification runs recorded in this document used the deterministic `local`
   adapter; the real path was exercised end-to-end on 2026-11-21 (R224) against
   an isolated database: a 4-stage investigation reached `awaiting_review` with
   4 markdown deliverables, 4 receipts, and `runtime:dsh` actors throughout.
   Stage agents mount the profile's Agent preset (the Web surface ships its
   file tools there rather than globally) and are then narrowed to
   `read`, `glob`, `grep`, `read_image`, `workbench_web_search` and
   `workbench_web_fetch`; every other inherited tool is restricted away, so a
   run can read but cannot write, run a shell, or park on an approval.
   `workbench_file_info` was in that list until 2026-12-06 and no longer
   reaches a stage (it is still registered for the model). The live proof of
   2026-11-21 (R229) therefore shows the older list — a research task's stage
   report records `tools: ["read", "glob", "grep", "read_image",
   "workbench_file_info", "workbench_web_search", "workbench_web_fetch"]` — and
   in the R230 run the sources stage made 39 calls (`glob`, `grep`,
   `workbench_file_info`), the report stage 21 `glob` calls, and the final
   deliverable listed all 16 MP4 files with byte-accurate sizes and mtimes,
   spot-checked against `stat`.
4. **Archived tasks remain listed** under 全部状态; there is no delete command by
   design (audit trail).
5. **The panel is not auto-selected after a reload**; automation must click
   工作台 after every reload.
6. **`skipped`/`failed` outbox rows are kept**, not deleted, so the delivery
   history is auditable; 设置 shows their counts.
7. **Workspace read roots stop agreed briefs, but are not an OS sandbox.** The
   policy and task mounts decide what the stage prompt claims and which tools
   are mounted; before a run the service also scans the brief for existing
   outside paths and stops for a read-only mount (`workspace_scope`). The
   resolved cwd/readRoots are recorded with the run. The read tools themselves
   are ordinary host tools and can still open any path the user can read, and a
   path first named by the model mid-run is not intercepted. Treat the policy as
   least-privilege guidance and an audit trail, not as a guarantee against a
   misbehaving model. `network: web-read` and `web-full` currently both mean
   "web tools available"; there is no separate write/action tier inside the web
   tools.

## 11. Reproducing

```bash
dsh plugin --profile web add <checkout>
```

```bash
dsh --profile web --port 3080 --no-open
```

```bash
npm test
```

Open the token URL the CLI prints, click 工作台, and follow scenario E: create a
`document` task with a title containing 发布 (the router sends it to `shipping`),
move it to 排队, and watch it stop at the publish approval.
