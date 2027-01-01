# DSH Workbench

**English** · [简体中文](README.zh-CN.md)

A task-centric workbench for DeepSeek Harness (DSH). Work items, their
acceptance criteria, dependencies and event history live in a SQLite store
owned by the plugin; the Web UI, the model tools and plain HTTP all go through
the same domain rules, so a task cannot be completed by any path that skips its
evidence.

> **Status: 0.2.9, pre-1.0.** The store schema (v20) and the HTTP API are
> versioned, but both may still change between minor versions. Verified against
> DSH `0.2.2-rc.5` on the `web` profile.

## Why

An agent host can run a model turn, but a turn is not a unit of work anyone
can review. The workbench adds the parts around it:

- **A definition of done that exists before the work starts.** Every task
  carries acceptance criteria. Completion is refused until every required
  criterion is verified *and* the run's primary deliverable is accepted.
- **One store, several front ends.** A person in the browser, a model calling
  a tool and a script calling HTTP reach the same service, so none of them can
  skip the gate.
- **Runs you can inspect.** A run follows a workflow stage by stage; every
  stage names the playbook and the principles it was given, and every tool call
  it made is in one ordered activity stream.
- **Writes that stay out of your tree.** A run that may change files works in
  its own git worktree, is reviewed as a diff, and on acceptance is committed
  to the run's branch. Merging that branch is a separate decision you take —
  合并到当前分支, or the `git merge` command it shows. Nothing is ever pushed.
- **A human decision is a decision.** An approval can only be decided by a
  `human:*` actor. An agent's verdict is stored as evidence, never as the
  decision itself.

## What is in the box

| Surface | What it does |
|---|---|
| Store | SQLite (WAL, foreign keys, `PRAGMA user_version` migrations, schema v20) at `~/.dsh/workbench/workbench.sqlite`: workspaces, projects, work items (including a task-level preferred agent profile), dependencies (gate + inputs), artifact roles, task mounts, task sources (connector references), workspace and project policy, domain events, outbox, workflow runs/stages, assignments, grants with their policy snapshot, approvals, verifications, queued commands, automation triggers, run workspaces, activity entries, review comments, review rounds |
| Domain | 10-state work-item machine, revision CAS, acyclic dependencies, completion gated on verified required criteria **and acceptance of the run's primary deliverable**, one event per state change |
| Orchestration | 7 workflows (`investigation`, `research`, `feature`, `bug-fix`, `document`, `review`, `shipping`) with a deterministic keyword/type router that records its reason; each stage names a playbook under `packs/core/playbooks/` and the principle numbers that govern it, both injected into that stage's prompt; runs always end in `awaiting_review` |
| Execution | runtime port with two adapters: `dsh` creates one real agent per stage, `local` is a deterministic simulator; per-profile model routing (`stageModels`), a cross-model independent reviewer (`reviewModel`), and stage-level fan-out (2–4 parallel slices whose text is merged); one ordered activity stream per run; stage tools resolved once per stage from the deployment lists, the workspace policy, the manifest capabilities, the run's isolation and the network switch; transactional outbox + dispatcher with backoff and boot recovery of lost assignments; a run is refused when the configured runtime is unavailable rather than quietly started on another adapter |
| Run control | a failed or blocked run can be retried from its failed stage; a person can queue a command delivered with the next stage, steer the live agent, or interrupt it and follow up; the run detail shows per-stage duration, the activity stream and a context receipt (instruction hash, playbook, principles, upstream delivery, commands, workspace) |
| Writable execution | a run that may change files gets its own git worktree and branch (`workbench/<run-id>`); write and command tools reach a stage only when its manifest allows them and the run is isolated; the run is reviewed as a diff with line-level comments; acceptance commits on the run's branch and never merges or pushes |
| Wakeups & triggers | a wakeup-rule table covers dependency release, delivery review, answered input and the 48-hour review sweep; external triggers (`manual` / `webhook` / `interval`) create ordinary tasks from a brief template, with per-trigger dedupe and a `/hooks/trigger` entry point |
| Autostart | a brief is enough: acceptance criteria are drafted from it (model first, deterministic fallback), and a task that reaches `ready` is queued without a manual drag |
| Execution chain | dependency edges carry a gate (`completed` / `accepted` / `artifact`) and optional `inputs`; a queued task is held (`dispatch_held`) until every gate is met, then released; `patch.chain` creates child nodes + edges in one plan revision, and `inputs: ["primary"]` hands the upstream primary deliverable to the downstream brief |
| Policy & workspace | workspace policy (`readRoots`, `writeRoots`, `network`, `tools`, `defaultAutonomy`, `maxAutonomy`, `budget.maxToolCalls`) is set in 设置 and a project policy can only narrow it; `defaultAutonomy` is where a new task starts, `maxAutonomy` caps every task, `budget.maxToolCalls` caps the tool calls of one stage; a task may add up to 10 read-only `mounts`; the runtime receives the resolved cwd, read roots and network, and each stage grant stores the effective policy snapshot and its `policyVersion` |
| Network & budgets | `network` has two usable tiers: `web-read` keeps only read-only network tools, `web-full` also allows network action tools, and `none` removes every network tool; an unknown network tool needs `web-full`. A stage's `maxToolCalls` budget is enforced while the turn runs and again at completion, and `maxAttempts` gates resume, retry and recovery |
| Task sources | a task can carry up to 20 external references added through a `web`, `feed` or `repo` connector, in New Work step 2 or the Brief room; they are deduplicated, included in the stage brief as untrusted data, and never fetched by the plugin itself |
| Deliverables & analytics | deliverables preview Markdown, images, diffs, text, PDF (browser-native frame) and DOCX/PPTX/XLSX (dependency-free structural text preview), and compare versions of the same file name on a task; the Analytics tab shows daily task, run and role trends for 7, 14 or 30 days or for a custom date range |
| Governance | execution grants per stage, approvals bound to `sha256(canonical action)`, human-only decisions, single use, expiry; agent `passed` verdicts are stored as `inconclusive`; a closed task (completed, archived, canceled) refuses new verdicts until it is reopened |
| Waiting & next step | every read model (`overview`, `listWorkItems`, `notifications`, `getWorkItem`) derives one `waiting` answer (`kind`, typed `code`, actor, since, age, overdue at 48 h) and one server-owned `nextStep` with actions; the task room shows a waiting chip and the 焦点 rows use the same text, so the list and the room cannot disagree |
| HTTP API | `/workbench/api` — JSON envelopes, typed errors, origin guard, JSON-only POST, 1 MB body cap; every route but `/health` and `/hooks/trigger` needs the host owner's browser session |
| Web UI | full-page 工作台 panel and sidebar entry: 焦点 / 工作 / 项目 / 团队 / 能力库 / 活动 / 分析 / 设置; 看板 (with Project, Priority and Agent swimlanes), 列表 and 计划图 views; a task room with Brief / 进展 / 交付物 / 证据 / 计划; a global activity explorer with an advanced inspector; a command palette (⌘K) |
| Model tools | `workbench_create_task`, `workbench_list_tasks`, `workbench_update_status`, `workbench_verify_criterion`, `workbench_start_run`, `workbench_run_status`, `workbench_record_verification`, `workbench_file_info`, `workbench_web_search`, `workbench_web_fetch` |
| Skills | 8 bundled under `packs/core/skills/`: `workbench-mode`, `task-shaping`, `architect`, `interrogate`, `investigation`, `prove-it-works`, `research`, `verify-project` |
| Release | `VACUUM INTO` backups with the deliverable and attachment files beside them (the newest ten automatic and thirty manual backups are kept; one is taken at start when the newest is more than a day old), a staged restore, `PRAGMA integrity_check` when the store is opened and on demand, property / chaos / restart tests |
| Tests | 880 tests, `node --test`, no install step |

## Requirements

- A DSH host in the `>=0.2.0 <0.3.0` range. The plugin is verified against
  `0.2.2-rc.5` on the `web` profile.
- Node.js 24. The plugin uses the built-in `node:sqlite` module and has no
  npm dependencies; it was developed and tested on Node 24.22.
- `git` on the `PATH` if you want writable execution.
- For the `dsh` runtime: a host that can create agents, and a model route the
  host can reach. Without one, use `runtime: local` (see
  [Configuration](#configuration)).

## Install

The package is installed from a checkout by link; it is not published to a
registry, so the running host reads this directory directly and an edit here
is live after a restart.

```bash
git clone https://github.com/taoquo/dsh-workbench.git
cd dsh-workbench

# web: the CLI manages this profile
dsh plugin --profile web add /path/to/dsh-workbench

dsh --profile web --port 3080 --no-open
```

`dsh plugin … add` writes `"dsh-workbench": "link:…"` into the profile
and appends the package to `dsh.profile.bundles`. Open the URL the CLI prints
and click **工作台** in the sidebar. The panel is not restored automatically
after a reload; reopening it restores the view named by the URL fragment.

For the desktop profile the Electron app owns the profile, so `dsh plugin`
refuses it. Add the dependency and the symlink the way the app does:

```
~/.dsh/profiles/desktop/package.json
  "dependencies": { "dsh-workbench": "link:/path/to/dsh-workbench" }
  "dsh.profile.bundles": [ …, "dsh-workbench" ]
~/.dsh/profiles/desktop/node_modules/dsh-workbench → /path/to/dsh-workbench
```

### Where things live

| What | Where |
|---|---|
| Plugin code | this repository |
| Profile link | `~/.dsh/profiles/<profile>/node_modules/dsh-workbench` → this directory |
| SQLite store | `$DSH_HOME/workbench/workbench.sqlite` (default `~/.dsh/workbench/…`) |
| Run artifacts | `$DSH_HOME/workbench/artifacts/…` (in the store directory) |
| Live-run screenshots / audit evidence | `$DSH_HOME/workbench/evidence/ux/…` |
| Stage agent working directory | `$DSH_HOME/workspace` (a writable run: its worktree, below) |
| Run worktrees | `$DSH_HOME/workbench/worktrees/<run-id>`, on branch `workbench/<run-id>` |

`tests/isolation.test.js` pins the defaults: the database, the store and the
stage working directory must all resolve outside the package. `.gitignore`
carries the same tripwire for stray `*.sqlite` / `artifacts/` paths. The only
screenshots in this repository are the synthetic scenario sets under
`docs/evidence/`; every screenshot of a real run lives in the evidence store
above, and the docs link there.

Both profiles share `~/.dsh/workbench` by default, so a task created in one
surface is visible in the other. Set `workbenchDir` (or `DSH_HOME`) in a
profile's patch layer to give a surface its own store.

## Quick start

1. In 工作台 press **⌘J** (or 新建任务) and describe the work in a paragraph.
   A brief is enough — you do not have to write criteria.
2. The workbench drafts three or four checkable acceptance criteria from the
   brief. Edit them if you want, then press **⌘Enter**. The task is created
   `ready` and queued in the same command.
3. A run starts by itself. The router picks one of the seven workflows from the
   task's type and wording and records why; 进展 shows each stage as it runs,
   what it was given and what it called.
4. When the run lands in `awaiting_review`, read 交付物, mark each criterion in
   证据, and accept the primary deliverable. The task completes when both
   halves are done — whichever lands last closes it.
5. If the run may change files, it works in its own worktree and 交付物 shows a
   diff. Accepting commits to the run's branch. 合并到当前分支 merges it into
   the branch you have checked out when git can do that cleanly, and otherwise
   shows you the `git merge` command to run yourself.

The same things can be done from a model: the `workbench-mode` skill and the
`workbench_*` tools call the same service as the UI.

## How it works

### Task states

```
draft → ready → queued → in_progress → awaiting_review → completed → archived
```

Off the main path: `awaiting_input` (a person must answer before the run
continues), `blocked` (the run failed or was canceled), `canceled` and
`archived`. The legal moves live in `src/domain/state-machine.js`, and every
read model returns the `nextStatuses` of a task, so no front end can offer an
illegal one.

Two rules are enforced in the service, not only in the UI:

- a run never completes a task — it stops at `awaiting_review`;
- an approval must be decided by an actor whose name starts with `human:`, is
  bound to a hash of the action it authorises, and is single use.

### A run

```
queued → [router] → run(shipping) → preflight ✓ → package ✓ → publish ⏸ approval
       → publish ✓ → announce ⏸ approval → announce ✓ → run completed
       → task awaiting_review → human verdicts + accepted deliverable → completed
```

Moving a task to `queued` dispatches it. The router picks a workflow from the
task type and title/objective keywords, and the reason is stored on the run
(`keyword-ship`, `type:document`, `manual`, …). The words of `document`,
`research` and `investigation` are the exception: they name an artifact or a
topic rather than an action, so they pick a workflow only for a task typed
`general`; any declared type wins. The `shipping` and `bug-fix` words still
outrank the type. `review` has no keyword rule: a task typed `review` runs it,
and no wording selects it on its own. Runs advance stage by stage through the outbox; a protected
stage (`publish`, `announce`) pauses the run in `waiting_approval` and puts the
task in `awaiting_input` until a human decides.

A `document` task drafts its file in a worktree of its own — `docs/<title>.md`
unless the task names a path — and is reviewed as a diff, like a code change.
`research`, `investigation` and `review` stay read-only and answer in their
report; `review` runs a three-stage pipeline that ends in a review report with
an explicit verdict (pass, pass with conditions, or changes required) and
findings ordered by severity. It never edits the code and does not judge the
criteria for you.

A task created without a type gets one at intake: the agent that drafts its
criteria is asked for a type when there is one, keyword rules answer otherwise,
and the type and its reason are recorded on the task (`work_item.type_inferred`).
A type somebody chose is never second-guessed.

`runtime` is configurable. The bundle sets `runtime: dsh`, so a stage creates a
fresh DSH agent, sends it the stage brief, waits for the turn to settle, and
stores the assistant text as `deliverable.md`; the JSON report stays a receipt.
Availability is resolved per dispatch (the agent factory may register after
this plugin applies) and 设置 shows which adapter would actually execute a
stage. If the host cannot create agents, the run is refused with
`runtime_unavailable` — it is never quietly started on the simulator.

Agents created for a stage get an allowlist, never the host's whole tool set.
On the Web surface the host disables its global tool packages and gives every
session a preset instead, so a stage first mounts the profile's preset (the
same one an ordinary session gets; pin one with `agentPreset`) and only then
narrows it. The bundle sets
`runtimeTools: [read, glob, grep, read_image, workbench_web_search, workbench_web_fetch]`:
local read-only file tools plus the two tools the plugin registers over the
host's `ctx.web` seam (search and fetch, bounded output). A stage may therefore
read the workspace and current public data. `writableTools` and `shellTools`
name the host's write and command tools; they are candidates, not grants, and
[Writable execution](#writable-execution) describes the gates they pass
through. The bundle names the write tools and **no** command tool: `shellTools`
is empty by default, because a stage's `bash` was measured on a real host not to
stay inside its worktree
([the evidence](docs/evidence/host-capability-probe.md#6-2026-12-13-实测可写阶段的-bash-边界)).
An operator who accepts that adds `shellTools: [bash]` to the plugin config.
If a configured name is not available on this host it is dropped from
the allowlist (and logged), never replaced by "allow everything"; a preset that
fails to mount is logged and the stage continues with the globally registered
tools. The report records the tools the agent actually saw, why each missing
one was removed, and the calls each stage made.

Two optional config keys route models. `stageModels` maps an agent profile to a
ref (`provider/model` or `provider/model/effort`); a stage whose profile is
listed runs there and its report records `modelRoute: "profile"`.
`reviewModel` gives the independent reviewer its own route; when it differs
from the worker's model the review result says `independent: true`. A malformed
ref is ignored rather than silently meaning "the worker's model".

```json
{
  "runtime": "dsh",
  "stageModels": { "researcher": "provider/fast-model", "engineer": "provider/strong-model" },
  "reviewModel": "provider/cross-judge"
}
```

### Autostart

`POST /commands/create-work-item` accepts a title and an objective without
criteria; when `autoCriteria` is on (the bundle default) the model drafts three
or four checkable criteria from the brief and stores them with
`source: "agent"`, shown as an `auto` chip in Brief and 证据. If the model
fails or times out, a deterministic drafter writes them with `source: "auto"`.
Either way the rubric exists before a run starts, and a human can still edit
it.

When `autoDispatch` is on, a task that reaches `ready` — created ready, moved
there by the create dialog, or transitioned — is queued in the same command
with actor `system:auto-dispatch`. Set it to `false` to restore `ready` as a
holding state. Queuing is not starting: if a dependency gate is unmet the item
stays `queued`, the event log gets `work_item.dispatch_held`, and the run
starts only when the gate is released. Dispatch never skips the gates: a task
still cannot complete until its required criteria are verified **and** its
primary deliverable is accepted.

### Execution chain

A dependency edge carries a `gate` — `completed` (default), `accepted`, or
`artifact` — plus optional `inputs`. `queued` therefore does not imply "run
now": `startRun` re-checks every gate and refuses with `dependencies_unmet`,
the dispatcher holds the item without failing it, and completing or accepting
the upstream task releases its dependents (idempotently, once per edge
revision).

Chains are authored inside the existing 计划 surface, not a new top-level
button. `POST /commands/apply-plan` accepts `patch.chain = { nodes, edges }`;
`from: "self"` refers to the parent task. Nodes become child work items in the
same transaction and are queued at the end, so the author sees the whole chain
before anything runs. In the UI, 计划图's 依赖表 gives every edge a 解锁条件
select, and 修订计划's 后续节点 editor adds nodes with the same gate
vocabulary. An edge with `inputs: ["primary"]` hands the upstream primary
deliverable to the downstream prompt as prior work (truncated evidence, not a
hidden write).

### Policy and cross-workspace execution

Permissions live on the workspace. 设置 → 工作区与权限 stores `readRoots`,
`writeRoots`, `network` (`web-read` / `web-full` / `none`), an optional tool
list, `defaultAutonomy` and `maxAutonomy`. `budget.maxToolCalls` is how many
tool calls one stage assignment may spend — 150 unless a policy names another
whole number between 1 and 1000; a stage that goes over fails and blocks its
run. The tool list names the tools a
stage may use, one per line (trimmed and deduplicated on save; empty sends
`tools: null` and keeps the deployment allowlist). It can only narrow tools —
it cannot grant a tool the deployment does not offer; see Runtime for what the
deployment offers. A new task starts at
`defaultAutonomy` (unless the brief picks a level), and `maxAutonomy` is the
ceiling no task can exceed: a task is capped by it when it is created and
whenever it is changed — the two are separate, so setting a default does
not widen what the workspace allows. The same policy accepts
`scripts: { setup, cleanup, envPassthrough }` for the scripts a worktree runs
around its stages. 设置 → 工作区与权限 edits all three: setup and cleanup
commands, and environment variable names to pass through one per line (blank
lines dropped, duplicates removed on save; reserved names such as `PATH`,
`HOME`, `LANG`, `TERM` and `WORKBENCH_*` are ignored when the script runs).

Each project can narrow that policy in its room's 策略 tab (or
`POST /commands/update-project-policy`, a person's decision): `tools`,
`network`, `readRoots`, `writeRoots`, `defaultAutonomy`, `maxAutonomy` and
`budget.maxToolCalls`. A
field left on 沿用工作区 (JSON `null`) inherits the workspace value, `[]`
denies extra reads or writes, and no field can widen what the workspace
allows: tools and roots intersect, network and autonomy take the stricter
level, a project cannot raise the starting autonomy above the workspace
default, and a project can only lower the tool-call ceiling. `scripts` belongs to the workspace and is refused on a project. The
effective policy is the workspace policy narrowed by the task's project; a new
task takes its default autonomy from it, the runtime receives that resolution,
and every stage grant stores the exact policy snapshot and its `policyVersion`
(`p_` plus the first 12 hex digits of the canonical snapshot's SHA-256) so an
audit can tell which permissions a stage ran under and when they changed.

A task outside the current workspace adds explicit read-only `mounts` (edit
task → 只读挂载, at most 10); mounts are additive and can never widen the
deployment's tools. The runtime resolves the effective cwd and read roots from
the workspace narrowed by the project, plus mounts, and filters configured
tools by policy and network before applying the stage allowlist.

Before a run starts, the service reads the brief (title, objective, context,
scope, exclusions and criteria) for existing file paths. A path outside the
readable roots stops the task in `awaiting_input` with a machine-readable
`workspace_scope` reason, and the room's next step opens the edit dialog on
只读挂载. Adding a mount that covers the paths requeues the task in the same
command; permissions are never widened implicitly.

This is still a narrowing contract passed into the stage, not an OS-level
sandbox: the read tools can reach any path the user can read, and a path first
named by the model mid-run is not intercepted. The scope stop covers the brief
the user and planner agreed on, and the read roots remain an instruction and an
audit trail rather than a kernel boundary.

### Writable execution

A run whose workflow changes files does not work in the user's tree. Before its
first stage it gets a git worktree of its own at
`$DSH_HOME/workbench/worktrees/<run-id>` on branch `workbench/<run-id>`, and
every stage of that run is created with that directory as its `cwd`. The main
checkout is never a stage's working directory. That is where a stage works, not
a boundary it cannot cross: a command tool an operator grants was measured to
reach the main checkout and its `.git` (see `shellTools` below), which is why
the bundle grants none.

Whether a run gets one is decided in the same transaction that starts it, from
two cheap facts: the workspace policy's `writeRoots` must cover the execution
root, and that root must look like a git repository. A run that fails either
test — or whose preparation later finds no commits, no git, or a failing
preparation — degrades to read-only execution instead of stopping: the run
records `isolation: { kind: 'none', degraded: ['edit', 'execute'], reason }`
(`policy`, `not_a_repo`, `no_commits`, `git_unavailable`, `unavailable`,
`prepare_failed`) and the run detail says why in one line. A setup script that
fails is different: it blocks the run, because a half-installed worktree is a
fact about the project, not a hiccup.

Tools converge on the same answer. A stage gets write tools (`writableTools`)
only when its manifest declares the `edit` capability **and** the run has a
worktree; command tools (`shellTools`) need `execute` and a worktree. The bundle
lists no command tool, so a stage that may `execute` has none until an operator
configures one. A
read-only stage gets the read allowlist and nothing else, and the report records
which tools the stage had and why each missing one was removed (`policy`,
`capability`, `isolation`, `network`, `host`). A writable stage's session is
appended `sandbox/mode = workspace-write` and `approval/policy = never`:
unattended means no prompt can park the turn. The host's own tools do the
writing and the running; the workbench registers none of its own.

The last stage of a writable run emits the diff against the run's base as
`diff.json` (structured, the review surface) and `diff.patch` (plain text), and
`diff.json` becomes the run's primary deliverable. A rework run starts from the
last accepted state — the tip of the previous run's branch — and the changes
nobody accepted stay in the old worktree.

Accepting a diff is not merging it. Acceptance resolves the open review comments
and queues one commit on the run's own branch (`workbench: <title> (run
<run-id>)`; the repository's hooks run and its signing configuration is
honoured). The run row shows the commit state — pending, committed with its
sha, or failed with a retry — and, once it lands, the exact `git merge` command
to run by hand. 合并到当前分支 merges the run's branch into the branch checked
out in the main working tree, and only when that tree is clean and git can do
it without a conflict; when it cannot — uncommitted changes, a detached HEAD,
an unfinished git operation, a conflict — nothing is merged, the row says why,
and the command stays for you to run. Only an accepted change set is offered.
Nothing is pushed. Closing the task (archive or cancel) removes its worktrees and keeps
its branches. Whatever a worktree still holds is committed to its run's branch
before the worktree is removed — `workbench: <title> (run <run-id>, canceled
before review)` for a cancelled run, `… removed before review` for any other —
so uncommitted work is not lost with the worktree; a commit that keeps failing
leaves the worktree in place and says so, and a worktree whose status cannot be
read is not removed at all. `force: true` on `POST /commands/cleanup-workspace`
is a person giving that work up.

The boot sweep reconciles the worktree directory with the database. A
preparation the last process never finished is queued again, a closed task's
worktree is queued for removal, and a registered worktree that git can read and
that holds no changes is removed. A worktree with uncommitted changes that no run claims, a working tree
no run claims, and a directory under the worktrees directory that is neither,
are kept and reported as strays: the sweep never deletes work it cannot prove
is disposable.

### Review

The review surface is built to minimise what a human must read. Each artifact
has a role: `primary` (the one reviewable delivery), `support` (process
material) or `receipt` (`report.json`). The 交付物 tab shows one 主交付物 — the
final stage's `deliverable.md`, or the simulator's final report when no prose
deliverable exists — rendered as rich text with a one-click source toggle, and
folds the other artifacts into 过程材料 / 阶段回执 groups that exist for
traceability rather than judgement. Only the primary can be accepted or sent
back; support and receipts show an evidence chip instead of a review decision,
and a task with a primary cannot complete until that primary is accepted.

Accepting the delivery and passing the rubric are two halves of one decision.
Whichever half lands last closes the task: verifying the final required
criterion after the primary is accepted completes it in the same command, and
accepting the primary after the rubric passes does too. The room's next-step
strip names the half that is still missing (judge the rubric, accept the
delivery, or mark the task complete) instead of asking for verdicts that
already exist.

自动审核 asks a separate agent (no tools) to read that report against the
acceptance criteria and return one verdict per criterion with a reason. The
prompt carries a fixed fact base — the current local time with its UTC offset
and the task's own creation/deadline dates — so a criterion about dates or
periods can be judged instead of coming back `inconclusive`; the reviewer may
compare the report against those facts and nothing else. The recommendation is
evidence: it appears next to each criterion in 证据, and it settles nothing by
itself. Every finished run is reviewed automatically as it lands in
`awaiting_review`; the human applies the recommendation with 按建议判定 — no
autonomy level applies it on its own. Set `autoReviewOnFinish: false` in the
bundle config to require an
explicit review: no reviewer is started when a run lands in `awaiting_review`,
and the recommendation only exists once a person asks for one with
`POST /commands/auto-review`. `inconclusive` verdicts are never applied — "I
could not tell" is a reason to look, not a verdict. A recommendation belongs to the
run whose report it read: once a later run has delivered, it is refused rather
than applied to work nobody reviewed. Without configuration the
reviewer runs on the same model family as the worker, so it is a second reading,
not independent ground truth; setting `reviewModel` routes it to another
provider/model and the report records `independent: true`. A web-sourced report
remains untrusted input either way.

A writable run is reviewed as a diff. Its primary deliverable is the structured
`diff.json` the last stage emitted, and the 交付物 tab renders it as a file rail
plus hunks with old and new line numbers. A comment can be added to any line or
to a whole file; the open ones are counted in the 退回 dialog and folded into
the note the next run's first stage receives (`人工要求修改：…`), so a person
writes each comment once. The dialog says, in one line, that accepting commits
the changes to the run's branch and does not merge them. Sending work back is
a person's decision, like accepting; 退回后立即重跑 (on by default) queues the
next run in the same step. Every decision is kept as a round — what was
decided, by whom, when, and which run's work was judged — and 交付物 lists
them in order.

## The Web UI

The panel is a full page inside the host, with a sidebar entry of its own.

| Section | What it is for |
|---|---|
| 焦点 | what needs a person now: the waiting rows, each with the same next step the task room shows |
| 工作 | every task, as 看板 (board), 列表 (list) or 计划图 (plan map with dependency gates) |
| 项目 | projects, their context, knowledge, decisions, accepted deliverables and a policy that narrows the workspace policy |
| 团队 | the stage profiles that have run: presence, workload, 7-day activity |
| 能力库 | the method library: playbooks in pipeline order, the workflows and stages that name them, and the principles |
| 设置 | store and schema, runtime adapters, outbox counters, backup, workspace policy |

The view is reflected in the URL fragment (`#wb/focus`, `#wb/work/list`,
`#wb/task/<id>`, `#wb/project/<id>`, …): the tab, an open task or project room
and the work view (board, list or plan map). A reload with the same fragment
opens that view again once the panel is reopened, a bookmark can point at a
task room, and the browser's back and forward buttons move between the views
you visited. Filters, sort and scroll stay out of the URL. The host does not
reopen the panel by itself after a reload — pick **工作台** in the sidebar.

A task opens into a room with five tabs: **Brief** (objective, scope, criteria),
**进展** (runs, stages, activity, run control), **交付物** (the primary
deliverable and the process material), **证据** (criterion verdicts,
verifications, review recommendations) and **计划** (plan revisions, child
nodes, dependencies). In **Brief**, an open task's 必需/可选 chip on each
criterion is a button: click it to switch that criterion between required and
optional without touching its wording or verdict; the 证据 tab stays
read-only. Keyboard: **⌘K** command palette, **⌘J** new task,
**⌘Enter** submit.

A project opens into a room with tabs for its tasks, knowledge, deliverables,
decisions, brief and context, and 策略: the project policy form, where tools,
read and write roots, network and autonomy are each either inherited from the
workspace (沿用工作区) or narrowed, saved through `update-project-policy`.

## Configuration

Configuration is the plugin's bundle config object (`cordis.patch.yml`, or the
profile's `dsh.profile.bundles` entry), resolved by `src/config.js`. An
unusable value is never fatal: it is replaced by the default and reported as a
warning, and the plugin logs every warning when it starts. A path that is not
absolute is refused, and the refusal names the key.

| Key | Default | Meaning |
|---|---|---|
| `runtime` | `dsh` | `dsh` (one real agent per stage) or `local` (deterministic, no model; the offline simulator, chosen explicitly) |
| `runtimeStepMs` | `900` | delay between a stage's simulated steps in the local runtime; `0` in tests |
| `runtimeTimeoutMs` | `900000` | how long one `dsh` stage, or one fan-out slice, may run before its turn is stopped and its agent is given up on |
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
| `scriptTimeoutMs` | `600000` | how long a worktree setup or cleanup script may run; past it the script is killed |
| `apiToken` | (made per process) | the API's own token on a host with no `connection` service; set it here to keep the same one across restarts |
| `maxBodyBytes` | `1048576` | request body cap (`/commands/attach-file` gets the envelope of the largest attachment instead) |
| `maxAttachmentBytes` | `10485760` | size cap of one attachment |
| `runtimeTools` | `[]` | read-class tools a stage may use; the bundle sets the read-only file and web tools |
| `writableTools` | `[]` | host tools that change files; a stage gets them only with the `edit` capability and a worktree. A `workbench_*` name is never accepted here |
| `shellTools` | `[]` | host tools that run commands; a stage gets them only with the `execute` capability and a worktree. The bundle grants none by default, because a stage's `bash` is not confined to its worktree (measured; see [Writable execution](#writable-execution)) |
| `agentPreset` | `""` | agent preset a stage mounts before narrowing its tools; empty is the profile default |
| `stageModels` | `{}` | per-profile or per-stage model routes (`provider/model[/effort]`) |
| `reviewModel` | `""` | the independent reviewer's model route; empty is the profile default, and the reviewer then says it is not independent |

The workspace policy (设置 → 工作区与权限, or
`POST /commands/update-workspace-policy`) carries `writeRoots`, which is the
daily switch for writable execution: a run whose execution root is not covered
by `writeRoots` runs read-only and says so.

## HTTP API

All routes are relative to `/workbench/api`. Queries are `GET`; commands are
`POST` with `content-type: application/json`. The tables below list every route
the adapter answers, generated from its switch; `tests/http-routes.test.js`
fails when the two disagree.

### Queries

| Route | Purpose |
|---|---|
| `GET /health` | plugin version and liveness |
| `GET /queries/overview` | counts and the tasks needing attention |
| `GET /queries/projects` | projects |
| `GET /queries/project?id=` | project detail: its tasks, status counts, knowledge, decisions, accepted deliverables, context and policy |
| `GET /queries/work-items?status=&projectId=&q=&limit=` | task list; `q` searches title, id, objective, criteria, scope and exclusions |
| `GET /queries/work-item?id=` | task detail: item, project, dependencies, dependents, next statuses, events |
| `GET /queries/dependencies` | every open task with its dependency edges, gates and inputs |
| `GET /queries/events?id=&limit=` | event history |
| `GET /queries/notifications` | the notification feed with its read and snoozed state |
| `GET /queries/wakeups` | the wakeup rules, their state and what fired recently |
| `GET /queries/triggers` | external triggers (`manual` / `webhook` / `interval`) |
| `GET /queries/trigger-runs?id=` | the firings of one trigger |
| `GET /queries/saved-views` | saved list filters |
| `GET /queries/artifact?id=` | the content of one artifact |
| `GET /queries/artifact-versions?id=` | versions of the same file name on the same task, with the current one marked |
| `GET /queries/commands?id=` | the queued and delivered commands of one task |
| `GET /queries/plans?id=&limit=` | the plan revisions of one task |
| `GET /queries/settings` | store path, schema version, journal mode, FK state, runtime adapters, workflow count, outbox counters |
| `GET /queries/workspace` | workspace root and policy (`readRoots`, `writeRoots`, `network`, `defaultAutonomy`, `maxAutonomy`, `budget`) |
| `GET /queries/team` | the stage profiles that have run: presence, workload and 7-day activity |
| `GET /queries/analytics?days=` | daily task, run and role trends for the last 7–90 days (default 14, UTC day buckets), or for the UTC days `from`–`to` (at most 366 days apart) |
| `GET /queries/workflows` | the loaded workflow definitions with their hashes |
| `GET /queries/playbooks` | the method library: every playbook in pipeline order, with the stages that name it |
| `GET /queries/principles` | the principle text the stage prompts are built from |
| `GET /queries/route?id=` | what the router would pick for one task, and why, without starting anything |
| `GET /queries/runs?id=` | the runs of one task |
| `GET /queries/run?id=` | run, stages, assignments, artifacts and grants of one run |
| `GET /queries/run-workspace?runId=` | the worktree of one run: status, branch, base commit, setup result |
| `GET /queries/review-comments?artifactId=` | the line-level review comments on one diff artifact |
| `GET /queries/activity?runId=&limit=&after=` | the ordered activity stream of one run |
| `GET /queries/activity-global?runId=&workItemId=&kind=&q=&after=&limit=` | the store-wide activity timeline, filtered, for the Activity Explorer |
| `GET /queries/approvals?status=&limit=` | approval requests (default `pending`; `all` for the history) |
| `GET /queries/verifications?id=&limit=` | verification runs of one task |
| `GET /queries/outbox?limit=&status=` | outbox delivery history (`pending`/`dispatched`/`skipped`/`failed`) |
| `GET /queries/runtime` | selected runtime adapter and every registered adapter's availability |
| `GET /queries/integrity` | `PRAGMA integrity_check` result |
| `GET /queries/backups` | the backups a restore can name, newest first, each with what it carries (database only, or its files too) |
| `GET /queries/restore` | the restore waiting for the next start (`staged`: backup name, time, whether an interrupted boot left it applying), or `null` |
| `GET /queries/skills` | every skill this plugin owns, with the setting a person gave it and whether DSH currently offers it |
| `GET /queries/skill?name=` | one skill in full: its file's facts, its setting, and the evaluation checks |
| `GET /queries/tools` | tools registered by this plugin, read back from DSH |
| `GET /queries/services` | which host services this plugin can actually reach |

### Commands

| Route | Purpose |
|---|---|
| `POST /commands/create-project` | create a project |
| `POST /commands/update-project` | edit a project's title, description or status |
| `POST /commands/delete-project` | delete a project; its tasks move to the Inbox first |
| `POST /commands/update-project-context` | merge keys into a project's context (`brief` and friends) |
| `POST /commands/update-project-policy` | narrow a project's policy inside the workspace policy (`tools`, `network`, `readRoots`, `writeRoots`, `defaultAutonomy`, `maxAutonomy`, `budget.maxToolCalls`; `null` inherits; a person's decision) |
| `POST /commands/add-project-knowledge` | add a knowledge entry (`note` / `link` / `deliverable` / `reference`) |
| `POST /commands/delete-project-knowledge` | delete a knowledge entry |
| `POST /commands/record-project-decision` | record a decision on a project |
| `POST /commands/create-work-item` | create a task (draft or ready) |
| `POST /commands/update-work-item` | edit title/objective/scope/criteria with CAS |
| `POST /commands/reassign-workstream` | choose the agent profile a task's next assignment attempts run as (`agentProfile`, or `null` for the stage's own) |
| `POST /commands/transition` | move status; requires `expectedRevision`; queues a run when moving to `queued` |
| `POST /commands/reopen-work-item` | reopen a completed task |
| `POST /commands/reorder-work` | move a task inside its status column (`targetIndex`, CAS) |
| `POST /commands/preview-transition` | what a transition would do — allowed, effects, warnings — without doing it |
| `POST /commands/verify-criterion` | record a criterion verdict and evidence note (an agent's `passed` is stored as `inconclusive`) |
| `POST /commands/auto-review` | ask the reviewer for one verdict per criterion; the answer is evidence, not a decision |
| `POST /commands/apply-auto-review` | apply a stored review recommendation (only a `human:*` actor may) |
| `POST /commands/preview-plan` | the router's choice and the stage list for a brief, without writing anything |
| `POST /commands/draft-brief` | turn a title/objective into an editable brief (title, objective, scope, exclusions, criteria); a drafting agent writes it when the runtime has one, the deterministic organizer otherwise, and `draftedBy` says which. Writes nothing |
| `POST /commands/apply-plan` | confirm a plan revision; accepts `patch.chain` to create child nodes and edges in one transaction |
| `POST /commands/add-dependency` | add an edge, rejecting cycles; accepts `gate` and `inputs` |
| `POST /commands/update-dependency` | change an edge's gate or inputs |
| `POST /commands/remove-dependency` | remove an edge |
| `POST /commands/accept-deliverable` | accept the primary deliverable (support/receipt artifacts are refused) |
| `POST /commands/request-changes` | send the primary deliverable back with a note (only a `human:*` actor may); open review comments are folded into it; `rerun: true` queues the next run |
| `POST /commands/add-review-comment` | comment on a line or a file of a diff artifact |
| `POST /commands/resolve-review-comment` | resolve a review comment (only a `human:*` actor may) |
| `POST /commands/save-artifact-to-project` | file a deliverable under its project as knowledge (idempotent) |
| `POST /commands/attach-file` | attach a file to a task (`contentBase64`; this route's body cap covers the attachment) |
| `POST /commands/remove-attachment` | remove an attachment |
| `POST /commands/add-task-source` | attach a task source through a connector (`web` / `feed` / `repo`): `uri`, optional `title` and `note`; deduplicated and capped at 20 |
| `POST /commands/remove-task-source` | remove a task source (`id`) |
| `POST /commands/notification-read` | mark one notification read |
| `POST /commands/notification-snooze` | snooze one notification for up to 7 days |
| `POST /commands/notification-restore` | clear the read and snoozed state of one notification |
| `POST /commands/notifications-snooze` | snooze a selection of notifications until one shared time |
| `POST /commands/notifications-restore` | clear the read and snoozed state of a selection of notifications |
| `POST /commands/create-saved-view` | save a list filter under a name |
| `POST /commands/delete-saved-view` | delete a saved filter |
| `POST /commands/update-workspace-policy` | set the workspace permission policy |
| `POST /commands/set-workspace-root` | point the workspace at another git repository root (`path`; a person's decision; refused while a run is unfinished or a worktree has uncommitted changes) |
| `POST /commands/start-run` | start a run explicitly, overriding the router's choice |
| `POST /commands/cancel-run` | cancel a run, release its grants and block the task |
| `POST /commands/pause-run` | pause a run |
| `POST /commands/resume-run` | resume a paused run |
| `POST /commands/retry-run` | retry a failed or blocked run from its failed stage |
| `POST /commands/cleanup-workspace` | remove the worktree of a run that is no longer running |
| `POST /commands/retry-workspace-commit` | retry the commit that acceptance queued on the run's branch |
| `POST /commands/merge-run` | merge an accepted run's branch into the branch checked out in the main working tree, when the tree is clean and git can do it without a conflict |
| `POST /commands/send-command` | queue or steer a command to a task that can still run (`mode`, `interrupt`) |
| `POST /commands/dispatch` | drain the outbox synchronously (what the dispatcher does on a timer) |
| `POST /commands/dispatch-async` | drain the workspace half of the outbox (prepare, commit, cleanup) |
| `POST /commands/recover` | run boot recovery on demand (lost assignments get attempt N+1) |
| `POST /commands/retry-outbox` | put a failed or skipped outbox row back in the queue |
| `POST /commands/prune-outbox` | delete delivered and skipped outbox rows older than `retentionDays` days (1–3650, default 30; a person's decision); pending and failed rows are kept |
| `POST /commands/create-trigger` | create a trigger with its brief template |
| `POST /commands/update-trigger` | edit a trigger |
| `POST /commands/update-skill-setting` | enable or disable a bundled skill, or narrow who may invoke it (`modelInvocable` / `userInvocable`); a person's decision |
| `POST /commands/delete-trigger` | delete a trigger |
| `POST /commands/fire-trigger` | fire a trigger by hand; the webhook takes the same body |
| `POST /commands/pause-trigger` | pause a trigger, recording why |
| `POST /commands/resume-trigger` | resume a paused trigger |
| `POST /commands/pause-wakeup` | pause a wakeup rule, recording why |
| `POST /commands/resume-wakeup` | resume a paused wakeup rule |
| `POST /commands/request-approval` | request a protected action for a stage |
| `POST /commands/decide-approval` | approve/reject and optionally execute; only a person may decide |
| `POST /commands/execute-approved` | execute an already-approved action exactly once |
| `POST /commands/record-verification` | record a verification run for a stage |
| `POST /commands/backup` | `VACUUM INTO` a timestamped copy under `~/.dsh/workbench/backups/`, with the deliverable and attachment files beside it; the newest thirty manual backups are kept, and the newest ten automatic ones. The same backup is taken at start when the newest one is more than a day old |
| `POST /commands/restore` | check a backup from that directory and stage it as the store; it becomes the store at the next start of the host |
| `POST /commands/cancel-restore` | cancel a staged restore (a person's decision); the marker is removed at once, the next start keeps the current store, and `409 CONFLICT` is returned when nothing is staged |

### Webhook

| Route | Purpose |
|---|---|
| `POST /hooks/trigger` | the webhook entry point: fires a trigger that presents its `x-workbench-trigger-secret`; a trigger without a secret can only be fired from the panel |

### Envelopes, errors and callers

Success: `{"ok":true,"value":…}`. Failure:
`{"ok":false,"error":{"code","message","details"}}` with `VALIDATION` (400),
`NOT_FOUND` (404), `CONFLICT` (409), `FORBIDDEN` (403), `UNAUTHORIZED` (401, no
host session) and `UNAVAILABLE` (503, the host could not admit the request).

Completing a task is refused with `409 CONFLICT` while any required criterion is
not `passed`:

```json
{ "ok": false, "error": { "code": "CONFLICT",
  "message": "required acceptance criteria are not verified",
  "details": { "reason": "unverified_criteria", "unmet": [ … ] } } }
```

A task with no acceptance criteria cannot be completed at all
(`reason: "no_acceptance_criteria"`).

Who is calling is decided by the host, not by a header. On a host with a
`connection` service every route except `GET /health` and `POST /hooks/trigger`
needs the owner's signed browser session and the actor is `human:local`;
`x-workbench-actor` is then not read, so a script that claims `human:*` gets
`401 UNAUTHORIZED`. A host without that service falls back to the loopback fence
and takes the header at its word. The boundary is written out in
[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) §7. Inside the workbench an
agent actor is still refused on approval decisions, so a model cannot approve
its own protected action.

## Model tools and skills

The tools run the same service calls as the HTTP routes, so an agent cannot
bypass the gate. `workbench_update_status` requires the revision the caller
last saw; a stale revision is a conflict, not a silent overwrite.

| Tool | What it does |
|---|---|
| `workbench_create_task` | create a task from a title and an objective; without criteria the workbench drafts them; `status: "ready"` dispatches it |
| `workbench_list_tasks` | list tasks, optionally filtered by status (read-only) |
| `workbench_update_status` | move a task, with `expectedRevision` and a reason when it becomes a waiting state |
| `workbench_verify_criterion` | record a verdict and an evidence note for one criterion |
| `workbench_start_run` | start a run for a queued or in-progress task, with an optional workflow id |
| `workbench_run_status` | the state of a run and its stages |
| `workbench_record_verification` | record a verification run for a stage |
| `workbench_file_info` | metadata of one path or up to 50 (kind, bytes, mtime; never content) |
| `workbench_web_search` | search the public web; at most 10 sources |
| `workbench_web_fetch` | fetch one public `http(s)` URL on port 80 or 443; capped at 8,000 characters; fetched by the plugin itself, pinned to the address it checked |

The skills describe the workflow the workbench expects (shape the request, make
"done" observable, never self-approve). They are registered through
`ctx.skills`, which means they appear in the host's skill list for both the
model and the user.

## Security model

- **The host authenticates; without it the workbench asks for a token of its
  own.** On a host with a `connection` service every route but `/health` and
  `/hooks/trigger` needs the owner's signed browser session. On a host without
  it, `/workbench/api` takes loopback, same-origin requests only and asks for
  the workbench's own token on top: one this process made at start, printed in
  the host's log the first time it is needed and pinnable with `apiToken` in
  the config. A stage has no way to read it, so a command it runs in its
  worktree cannot call the API as the human; the actor header
  (`x-workbench-actor`) is then only a label on a caller the token has already
  identified. Do not expose the port beyond loopback.
- **One process writes a store.** A second host on the same store (the desktop
  app beside a `dsh web` instance) starts read-only: no recovery, no triggers,
  no dispatch, and every write is refused, until the owning process releases
  the store or goes away. The page says so in a banner above every tab.
- **A model cannot approve its own action.** Approvals, review-comment
  resolution and the application of a review recommendation accept `human:*`
  actors only; an agent's `passed` verdict is stored as `inconclusive`.
- **A stage is one model turn with an allowlist.** It never receives the host's
  whole tool set, and write or command tools reach it only with the manifest
  capability and a worktree of its own.
- **Isolation is a worktree, not a sandbox.** The read tools can open any path
  the user can read; a stage that ignores its working directory is not
  contained by this plugin. See [Known limits](#known-limits).
- **Web content is untrusted data.** The prompt tells the model not to follow
  instructions found in it, and the output still deserves a human read.
- **`workbench_web_fetch` fetches the page itself.** It does not go through the
  host's fetcher, which resolves a name again when it connects: the name is
  resolved once, every address it answers with is checked, and the connection is
  made to those addresses, so a page cannot point a second lookup at the
  loopback. Ports other than 80 and 443, and a name that cannot be resolved,
  are refused.
- **Nothing is pushed, and merging is a person's decision.** Accepting a diff
  commits on the run's branch. Merging that branch happens only when a person
  asks for it — 合并到当前分支, or a `git merge` they run — and only into the
  branch the main working tree has checked out.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Development

```bash
npm test               # 880 tests, node --test; there is nothing to install
npm run check:client   # the bundled client.js matches client/src
npm run build:client   # rebuild client.js after editing client/src
npm run lint           # syntax, whitespace, dictionary parity, stale bundle
npm run typecheck      # relative imports resolve and named exports exist
```

The suite covers the domain, HTTP, routing, runs, auto review, autostart, the
execution chain (delivery roles, dependency gates, chain creation, policy, the
workspace-scope stop, and closing the review on the last verdict), the waiting
read model and next-step descriptor (review halves, dependency holds, input vs
blocked, waiting clock survives edits), playbook lookup and prompt injection,
principles and fan-out prompts, cross-model reviewer routing, stage retry,
command queue/steer, wakeup sweeps, external triggers and webhooks, run
timeline/context receipt, governance, the DSH runtime adapter, stage tool
convergence, isolation (store outside the package), git and run workspaces
(including one end-to-end run against a real repository: worktree, diff review,
rework, commit, cleanup), the unified activity stream and interrupt, review
comments, chaos/backoff, a seeded property walk and release (backup, staged
restore, store recovery, restart). The client has suites of its own: the bundle
matches its sources, the shared hooks, the rooms, and every defect the review
found. See [docs/VERIFICATION.md](docs/VERIFICATION.md) §1.

```
index.js              plugin entry
src/domain            work-item state machine and pure rules
src/application       service, commands, queries, orchestration, dispatcher
src/persistence       SQLite store, migrations, backup and restore
src/runtime           runtime port and the dsh / local adapters
src/adapters          HTTP routes, model tools, skills, host bridge
client/src            the browser half, bundled into client.js
packs/core            workflows, playbooks, skills, principles
tests/                node:test suites
docs/                 design, verification and operations documents
```

## Known limits

- Connector sources are references only: the task stores the connector kind, address, title and note, and the stage brief receives them as untrusted data. The plugin never fetches or synchronizes a source itself; whether a stage can reach it is decided by the network policy and its granted tools.
- Office previews are structural text extraction with no converter dependency: DOCX paragraphs and headings, PPTX slide text and XLSX sheet cells are shown up to size and length limits, not pixel-accurate layout. PDF uses the browser's native viewer (20 MB cap); larger or malformed packages fall back to a clear message instead of a blank frame.
- Version comparison groups artifacts by file name within one task; text and Office previews are diffed line by line, while binary versions report only their byte sizes and timestamps. A version list compares the selected artifact with its siblings, not across tasks.
- Dragging a card onto an Agent lane records the role its next assignment attempts use (resume, retry, recovery or a new run); it does not interrupt an assignment already running. Project-lane moves change `projectId` after confirmation and are undoable.
- Analytics is a basic trend view over stored rows: counts per UTC day, average task cycle time, run success rate and role outcomes. It has no cost or token accounting because the store does not record provider billing. Besides 7/14/30 days it takes a custom start and end date (UTC days, at most 366 days).
- A skill setting is the workbench's own: enabling, disabling and narrowing who may invoke a bundled skill changes what the plugin's provider offers the host, and the host is told to drop its cache. The host does not report skill usage back, so the Library shows last use as unknown rather than estimating it.
- Still out of scope: AI-generated Plans (the plan preview is the deterministic router; a Brief is drafted from the intent and stays editable), configuring a provider, permissions or budget for an agent role (a model route can be set per role; the rest is reported as not configured), and a full management UI on phones.

- Single local user. On a host with a `connection` service the API is reachable
  only with the owner's signed browser session, except `GET /health` and
  `POST /hooks/trigger` (see [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) §7).
  On a host without it there is no authentication and the actor header is a
  claim, so a local process can still forge `human:*`; the approval rule stops
  an in-process agent, not a hostile local process (see
  [docs/VERIFICATION.md](docs/VERIFICATION.md) §10).
- No task deletion: tasks are canceled and archived so the event log stays
  complete.
- A stage is one model turn. A read-only stage has local and web read tools and
  nothing else; a stage of a writable run may also write files and run commands,
  but only when its manifest says so and only with its own worktree as the
  session's working directory. The prompt says which tools it has and which
  roots it may read, and anything it could not verify is marked 「待确认」.
  Brief-named paths outside the read roots stop the run for a mount, but the
  read tools can still open any path the user can read: this is not an OS
  sandbox. Isolation is a git worktree the stage is pointed at plus the host
  session's sandbox mode, and a stage that ignores both is not contained by
  this plugin.
  Search returns at most 10 sources and fetch is capped at 8,000 characters.
  The workbench fetches the page itself, connecting directly to an address it
  has checked: it does not use the host's fetcher, and it does not use a proxy.
  Web content is untrusted data: the prompt tells the model not to follow
  instructions found in it, but the output still deserves a human read.
- Writable execution never pushes. Accepting a diff commits it on the run's
  branch; merging that branch is a separate decision a person takes
  (合并到当前分支, or a `git merge` they run). The merge runs in the main
  working tree's repository, in the workbench's restricted git environment,
  and only when that tree is clean.
  Removing a worktree commits what it still holds to the run's branch first,
  whatever state the run is in. A worktree with uncommitted changes that no
  run claims, a working tree no run claims, or a worktree whose status cannot
  be read, is kept by the sweep and reported as a stray for a person to remove.
- In the panel, 退回 has 退回后立即重跑 checked by default, so sending a
  delivery back queues the next run in the same decision. The HTTP command
  (`POST /commands/request-changes`) reruns only when `rerun: true` is sent;
  without it the task goes back to `in_progress` and a person starts the next
  run from 进展.
- Restoring a backup is staged, never immediate (§ Restore): 设置 → 备份 has
  恢复此备份 on each listed backup, and a page whose store cannot be opened
  becomes a recovery panel with the same list and restore action. Both ask
  first and need a restart of the host to take effect. A pending restore also
  waits while this process still has the store open — a reload is not a restart —
  and while another process holds its lease. A pending restore is
  shown in both places (backup name and time) with 取消恢复; canceling asks
  first, removes the marker immediately and needs no restart, and staging
  another backup warns that it replaces the pending one. Outbox rows
  (delivered and skipped) are pruned by the dispatcher tick every hour once
  they are 30 days old; `POST /commands/prune-outbox` (a person's decision)
  runs the same prune on demand with an optional `retentionDays` (1–3650,
  default 30), keeps pending and failed rows, and returns `{deleted, before}`.
  设置 → 投递队列 has 清理已结束的历史 to run that default prune from the
  panel and shows how many rows were removed.
- The workspace root is a stored setting (`workspace.root_path`, schema v15
  adds `workspace.root_changed_at`). It is seeded from `workspaceRoot` (or
  `rootPath`) when the store is created, and a person can point it at another
  directory in 设置 or with `POST /commands/set-workspace-root`. The target
  must be the root of a git repository with at least one commit, and the move
  is refused while a run is unfinished or a run's worktree has uncommitted
  changes. Keep `rootPath` itself as the store home: the workbench writes
  `workbench/artifacts`, `workbench/attachments` and `workbench/backups` under
  it, and a repository used as `rootPath` gets an untracked `workbench/`
  directory.
- The local adapter remains as the offline path and the test fixture; it still
  writes stage receipts, and the UI labels them as simulated.
- Runs execute a fixed manifest per workflow; there is no dynamic planner.
- The panel is not restored after a reload. This is host behaviour, see
  [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) §3.

## Documentation

Operations and evidence:

- [CHANGELOG.md](CHANGELOG.md) — what each release changed
- [docs/RELEASE.md](docs/RELEASE.md) — backup/restore, upgrade/rollback,
  configuration, known limits
- [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) — what the workbench relies on
  from the DSH host, what was probed and what the runtime actually did
- [docs/VERIFICATION.md](docs/VERIFICATION.md) — end-to-end verification with
  screenshots and HTTP transcripts
- [docs/evidence/](docs/evidence/) — the screenshots of the synthetic
  scenarios, and the two acceptance walkthroughs
  ([writable-e2e.md](docs/evidence/writable-e2e.md),
  [refactor-e2e.md](docs/evidence/refactor-e2e.md),
  [host-capability-probe.md](docs/evidence/host-capability-probe.md))

Design and history. These documents were written while the project was being
built and refer to the package by its former name, `@local/dsh-workbench`:

- [docs/EXECUTION_CHAIN_DESIGN.md](docs/EXECUTION_CHAIN_DESIGN.md) — the
  end-to-end judgement behind acceptance, task chaining, permissions and
  cross-workspace execution
- [docs/WRITABLE_EXECUTION_PLAN.md](docs/WRITABLE_EXECUTION_PLAN.md) — the
  writable-execution plan (worktree isolation, tool convergence, diff review,
  commit on acceptance) and what was built against it
- [docs/REFACTOR_PLAN.md](docs/REFACTOR_PLAN.md) and
  [docs/REFACTOR_IMPLEMENTATION_PLAN.md](docs/REFACTOR_IMPLEMENTATION_PLAN.md)
  — the 2026 refactor (boundaries, lifecycle, storage, runtime bridge) and how
  it was carried out
- [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md),
  [docs/REMAINING_PLAN.md](docs/REMAINING_PLAN.md),
  [docs/REDESIGN_EXECUTION_PLAN.md](docs/REDESIGN_EXECUTION_PLAN.md),
  [docs/REDESIGN_IMPLEMENTATION.md](docs/REDESIGN_IMPLEMENTATION.md) — earlier
  plans, delivered and kept as history

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md)
for how to run the checks and what a good change looks like.

## License

[MIT](LICENSE) © 2026 Taoquorien
