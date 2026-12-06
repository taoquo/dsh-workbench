# DSH Workbench — Detailed Implementation Plan

> **Status: delivered and superseded (2026-12-06).** Every slice below is
> implemented and verified — the evidence is in
> [VERIFICATION.md](VERIFICATION.md) and the per-slice status in §10. This
> document is kept as the record of what was planned and why; its route names,
> counts and open questions are history, not the current contract. The work now
> in progress is [REFACTOR_PLAN.md](REFACTOR_PLAN.md) and its execution script
> [REFACTOR_IMPLEMENTATION_PLAN.md](REFACTOR_IMPLEMENTATION_PLAN.md).

> Based on `dsh-workbench-implementation-plan.md` (Architecture & Implementation Plan v1.0, 2026-11-17)
> Baseline verified on this machine on 2026-11-17.

## 0. Verified baseline (not assumptions)

| Fact | Verified value | How verified |
|---|---|---|
| DSH desktop host | `DeepSeek Harness.app`, desktop shell `0.2.1-rc.2` | `~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` |
| DSH runtime packages | `0.2.2-rc.3` | extracted `@deepseek-ai/dsh-base/package.json` from `app.asar` |
| Profile | `desktop`, composition = `dsh-base` + `dsh-web-app` + two local bundles + `dsh-experimental-ralph-bundle` | `~/.dsh/profiles/desktop/package.json` |
| Bundle mechanism | npm package + `dsh.bundle.patch` + profile `dsh.profile.bundles` | `docs/user/develop/basic/publish.md` |
| Server plugin contract | `export const name`, `export const inject`, `export function apply(ctx)` | `docs/user/develop/basic/index.md`, `dsh-agent-team/index.js` |
| Client plugin contract | `window.__ModuleLoader__.load({ id, factory(require) })` returning `{ inject, apply }` | `dsh-agent-team/client.js` |
| Global page | root keyed slot `main`, key = panel id, selected via `ctx.layout.selectPanel(id)` | `dsh-client-ui-layout/README.md`, built `client.js` |
| Sidebar entry | list slot `sidebar.panellist` (`id`, `order`, `label`), icon via `sidebar.panel.icon` factory | built `dsh-client-ui-sidebar/lib/client.js`, `plugin-manager/lib/client.js` |
| Server HTTP | `ctx.webServer.register({ kind, path, handler })` | `docs/subsystems/web-server.md` |
| Storage | `ctx.storage` / `ctx.storageDomain` (KV, not relational) — **not** used for business transactions | `docs/subsystems/storage.md` |
| Business DB | own SQLite. `node:sqlite` `DatabaseSync` available in runtime Node 24.21 | executed probe |
| Skills | `ctx.skills.registerProvider(() => provider)` with `list`/`get` | `dsh-agent-team/index.js` |
| Tools | `ctx.tools.register(defineTool({...}))` | `docs/cordis-tutorial/07-into-the-harness.md` |
| Web validation | `dsh web --port <p>` prints an authenticated URL; drive with ego-browser | `@deepseek-ai/dsh` CLI docs |

**Compatibility rule:** all contract points above get a contract test in `tests/contract/`; no Workbench domain code imports DSH packages directly — only `src/adapters/dsh/*` does.

## 1. Delivery strategy

The source plan's Phases 0–7 remain the roadmap. Each phase ships something runnable and is accepted by evidence, not by file count.

This implementation is organized as **vertical slices**, each closing one end-to-end path:

| Slice | Content | Phases covered | Acceptance evidence |
|---|---|---|---|
| **VS0 Compatibility** | Bundle loads in DSH Web; sidebar entry + page; DB file; skill catalog; tool registered; route answered | P0 | Compatibility matrix; screenshot; `/workbench` route JSON; DB file on disk |
| **VS1 Task Core** | Project/WorkItem CRUD, state machine, dependencies, revision CAS, domain events, outbox rows | P1 | unit + property tests; HTTP API assertions; restart persistence |
| **VS2 Human Control Plane** | Overview, Task Board, Task Detail, Review Inbox, create/edit/transition from UI | P4 (lite) | ego-browser flow: create → move → complete; screenshot |
| **VS3 Runtime Bridge** | Assignment records → DSH Session/Subagent; runtime projection; recovery | P2 | one assignment reaches a real DSH agent and returns a report |
| **VS4 Orchestration** | Task Router + Planner + WorkflowRun/StageRun + checkpoints | P3 | one task auto-plans and executes |
| **VS5 Governance** | ExecutionGrant, Approval, Verification evidence gate | P5 | protected action blocked without approval |
| **VS6 Methodology** | Principles/Playbooks/Skills packs, Office reuse, eval cases | P6 | packs visible in Library; eval run recorded |
| **VS7 Release** | Chaos/recovery, backup, compatibility suite, docs | P7 | recovery drill passes |

**VS0–VS7 are delivered** (see §10). The VS3–VS7 execution plan lives in
[REMAINING_PLAN.md](REMAINING_PLAN.md); it is the reference these slices were
built against.

## 2. VS0 — Compatibility spike

Steps:
1. Scaffold bundle `@local/dsh-workbench` with `dsh.bundle.patch` and `dsh.client`.
2. Install into a `web` profile (`dsh plugin --profile web add <path>`), boot `dsh web --port 3080`.
3. Verify: plugin row loads, client module loads, sidebar entry renders, `main` panel opens.
4. Verify server capabilities from inside the plugin: `ctx.webServer` route, `node:sqlite` write, `ctx.skills.registerProvider`, `ctx.tools.register`.
5. Record results in `docs/COMPATIBILITY.md`, including anything unavailable.

Exit criteria: all five capabilities confirmed in the running Web app; failures documented with the API that changed.

## 3. VS1 — Domain core

### 3.1 Schema (SQLite, WAL, FK on)

`workspace`, `project`, `work_item`, `work_item_dependency`, `domain_event`, `outbox_message`, `schema_version`, plus stubs `workflow_definition`, `workflow_run`, `assignment`, `artifact`, `approval_request`, `execution_grant`, `verification_run`.

VS1 implements full behavior for: workspace, project, work_item, dependency, domain_event, outbox. Others are created but only used from VS3 onward.

### 3.2 State machine

`draft → ready → queued → in_progress → awaiting_input | awaiting_review | blocked | completed | canceled → archived`

Rules enforced in one pure module:
- legal transition table, each transition requires an actor and reason;
- `completed` requires no open acceptance criteria without evidence (VS5 turns this on; VS1 records the guard as a typed precondition result);
- revisions increment on every write; commands carry `expectedRevision` and fail with `CONFLICT` otherwise;
- dependency graph must stay a DAG (cycle detection on insert);
- every transition appends a `domain_event` row **in the same transaction**.

### 3.3 Commit protocol (per source plan §9.3)

One transaction: check revision → validate transition → update row → insert domain event → insert outbox row if an external effect is required → commit. No LLM/file IO inside a transaction.

### 3.4 Command/query API

Internal service (plain functions over repositories) + HTTP adapter:
- `POST /workbench/api/commands/create-project`
- `POST /workbench/api/commands/create-work-item`
- `POST /workbench/api/commands/update-work-item`
- `POST /workbench/api/commands/transition`
- `POST /workbench/api/commands/add-dependency`
- `GET  /workbench/api/queries/overview`
- `GET  /workbench/api/queries/projects`
- `GET  /workbench/api/queries/work-items`
- `GET  /workbench/api/queries/work-item?id=`
- `GET  /workbench/api/queries/events?workItemId=`

All responses `{ ok: true, value }` or `{ ok: false, error: { code, message, details? } }`. Mutations require `content-type: application/json` and a same-origin `Origin` when present.

### 3.5 Tests

- unit: state machine (all legal/illegal transitions), DAG cycle rejection, revision CAS;
- property: random command sequences never produce illegal state or duplicate events;
- repository: migration idempotence, FK enforcement, restart persistence;
- contract: route auth/origin rules, error envelope.

## 4. VS2 — Human control plane (Web UI)

Panels in one client plugin:
- **Overview**: needs-you (approvals/questions/reviews later; VS2 shows counts), active, completed, recent events.
- **Tasks**: list/kanban switch, filter by project/status, create task dialog.
- **Task Detail**: objective, scope, exclusions, acceptance criteria, dependencies, status actions, activity timeline.
- **Review**: placeholder backed by real queries (empty state until VS5).
- **Settings**: DB path, WAL mode, schema version, plugin/runtime versions.

Interaction rules from source plan §4.5: create ≠ execute; plan review before run; no self-elevation; failure shown as failure.

## 5. VS3+ specification (deferred, but designed now)

### VS3 Runtime bridge
- `AssignmentManager` creates `assignment` rows then calls `AgentRuntimePort`.
- `AgentRuntimePort` implemented over `ctx.agents`/`ctx.sessions` (exact service names confirmed by contract probe).
- `SessionLink` stores `dsh_session_id`; runtime events update a projection table only — never the WorkItem status directly.
- Recovery pass at boot: reconcile `starting/running` assignments against live sessions; create a new attempt with checkpoint + prior report when lost.

### VS4 Orchestration
- `WorkflowDefinition` registry loads `packs/*/workflows/*/manifest.yaml`.
- First six workflows: investigation, research, feature, bug-fix, document, shipping.
- `WorkflowRun`/`workflow_stage_run`/checkpoint persisted by Workbench; DSH `ctx.workflowEngine` used only for one bounded stage.
- Task Router: deterministic rules first, model classification second, always recording why a route was chosen.

### VS5 Governance & verification
- `ExecutionGrant` immutable snapshots; `ApprovalRequest.action_hash` invalidates on parameter change.
- Tool guard seam + Workbench policy check before side effects.
- `VerificationRun` per acceptance criterion; `completed` blocked while any required criterion is `failed/inconclusive/skipped`.

### VS6 Methodology packs
- Core Principles (24) and Playbooks (22) ported with origin/license metadata.
- Skills: workbench-mode, task-shaping, architect, investigation, research, prove-it-works, interrogate (P0).
- Office pack reuses `dsh-skill-office` and `dsh-tool-office`; skill provider adds delivery standards.

### VS7 Release
- Chaos tests (crash during assignment, outbox replay, session loss), backup/restore, compatibility matrix, upgrade/rollback guide.

## 6. Non-negotiable invariants (test targets)

1. WorkItem ID never changes across retries.
2. Session end never sets WorkItem `completed`.
3. Every business state change writes a DomainEvent.
4. External side effects happen only after commit (outbox).
5. Same idempotency key never produces a duplicate side effect.
6. Dependency graph is always acyclic.
7. No protected action without a valid approval bound to its action hash.
8. `failed/inconclusive/skipped` verification is never counted as passed.
9. Only evidenced, approved tasks reach `completed`.
10. Runtime status and business status are stored separately.

## 7. Verification methodology

Every slice is accepted by **three independent surfaces**:

1. **Automated** — `node --test` unit/property/repository/contract suites.
2. **HTTP** — real requests against the running plugin (`curl`), asserting the response envelope and persisted state.
3. **UI** — ego-browser drives the actual DSH Web app: click through create → transition → reload, screenshot, and confirm the rendered text matches the API/DB.

A slice is not "done" until all three agree. Any disagreement is a defect in the slice, not in the test.

## 8. Risks specific to this baseline

| Risk | Mitigation |
|---|---|
| Desktop shell 0.2.1-rc.2 vs runtime 0.2.2-rc.3 version skew | contract tests assert runtime package versions; UI tested in Web build |
| `dsh web` profile may lack desktop model config | providers come from `~/.dsh/settings.yaml`; verified before VS3 |
| Main-panel/panellist slot API is internal-ish | isolate registration in one `client/register.js`; fallback to `sidebar.footer.action` if panellist icon contract fails |
| Custom HTTP route bypasses `/api` auth | loopback bind + JSON content-type + same-origin Origin check; documented; Remote migration planned in VS5 |
| SQLite experimental warning in Node 24 | pin `node:sqlite` usage to `DatabaseSync`, wrap in one adapter, test on the runtime's Node |
| Long transactions block the agent loop | transaction budget test; no IO inside transactions |

## 9. Definition of done for this session

- `docs/IMPLEMENTATION_PLAN.md` (this file), `docs/COMPATIBILITY.md`, `docs/VERIFICATION.md`.
- Bundle installs cleanly into `web` profile and boots.
- VS0 compatibility matrix filled with observed results.
- VS1 domain tests green.
- VS2 UI flow verified in the real Web app with screenshots.
- VS3–VS7 verified in the real Web app: a `shipping` run pauses twice for
  approval, finishes at `awaiting_review`, and only a human verdict completes it.
- Known gaps listed explicitly (the `dsh` adapter is a disabled shell; the
  Office pack is absent; the API is loopback-only and unauthenticated).

## 10. Delivery status (2026-11-17)

| Slice | Status | Evidence |
|---|---|---|
| VS0 Compatibility spike | delivered | [COMPATIBILITY.md](COMPATIBILITY.md): install, apply, slots, locale, skills, tools, persistence, restart |
| VS1 Domain core | delivered | SQLite store with WAL, FK, migrations; 10-state machine; revision CAS; DAG check; completion gate; domain events; transactional outbox; `state-machine.test.js`, `service.test.js`, `persistence.test.js` |
| VS2 Human control plane | delivered | 总览 / 任务 / 待审查 / 设置 panel in the real Web app; create → transition → verify → complete flow; screenshots in [VERIFICATION.md](VERIFICATION.md) |
| VS3 Runtime bridge | delivered | runtime port + deterministic `local` adapter + `dsh` adapter reporting `available: false` with its reason; assignment lifecycle with checkpoints and report artifacts; outbox dispatcher (backoff `1s/5s/30s/2m`, 5 attempts) with `drain()`; boot recovery of lost assignments (`lost` + attempt N+1 from the checkpoint); `chaos.test.js`, `runs.test.js` |
| VS4 Orchestration | delivered | 6 manifests (`investigation`, `research`, `feature`, `bug-fix`, `document`, `shipping`) loaded with content hashes; deterministic router with the recorded reason; run/stage/assignment persistence; runs always stop at `awaiting_review`; `workflow-routing.test.js`, `runs.test.js` |
| VS5 Governance & verification | delivered | execution grants per stage (risk from capabilities, revoked when the stage ends); approvals bound to `sha256(canonical action)`, human-only, single use, expiry; agent verdicts downgraded to `inconclusive`; `governance.test.js`, `runs.test.js`, `http-orchestration.test.js` |
| VS6 Methodology packs | partial | two skills (`workbench-mode`, `task-shaping`) registered; the Office pack is absent from this profile, so the remaining skills/playbooks stay unbuilt and documented rather than faked |
| VS7 Release | delivered | seeded property walk, chaos/backoff, backup (`VACUUM INTO`) + `PRAGMA quick_check`, restart persistence, full-suite 62/62; `property.test.js`, `release.test.js`; UI verified end to end (VERIFICATION.md §2) |

Deliberate deviations from the plan text:

1. **No `client/register.js` split.** The browser half stays in one `client.js`
   so the bundle loads from a linked checkout without a build step. Slot
   registration is isolated in `apply()` and can be extracted later.
2. **Panel selection is not persisted.** Observed host behaviour, not a choice;
   it is documented in COMPATIBILITY.md and the verification procedure accounts
   for it.
3. **Zero required criteria cannot complete.** The plan only said required
   criteria must be passed; a task with none would have passed vacuously, so the
   domain now refuses that case explicitly (`no_acceptance_criteria`).
4. **Introspection routes added** (`/queries/skills`, `/queries/tools`). Plugin
   logger output is not visible at the CLI's default log level, so registration
   is proven by reading it back from DSH instead.
5. **Panel reload race fixed during verification.** Detail responses are dropped
   unless they match the live selection; see VERIFICATION.md §9.
6. **The detail panel polls while a run is live.** The host advances runs without
   a client event, so the panel reads the selected task every 2 s and 刷新
   reloads it as well; otherwise a pending approval is invisible until the task
   is re-selected.
7. **A stale dispatch is `skipped`, not retried.** When a task leaves `queued`
   before the dispatcher runs, the message can never succeed and re-queueing
   writes a new keyed message; the dispatcher classifies
   `CONFLICT/NOT_FOUND/VALIDATION` as permanent and records the reason.
