# VS3–VS7 Execution Plan

> **Status: delivered and superseded (2026-12-06).** All slices are implemented
> and verified; see [VERIFICATION.md](VERIFICATION.md) §2–§3 for the evidence and
> [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) §10 for the per-slice status.
> Route names in §9 were adjusted during implementation — `runs?id=` lists a
> task's runs while `run?id=` returns one run in detail, and approvals are read
> through `/queries/approvals?status=` — the live list is in the README. The
> plan for the current refactor is [REFACTOR_PLAN.md](REFACTOR_PLAN.md); this
> document is history.
>
> **Later updates:** grants now store a policy snapshot and content-hash version (0.2.7), project policies narrow the workspace policy (0.2.7), network `web-read` / `web-full` have distinct tool tiers and stage budgets are enforced (0.2.8). See [RELEASE.md](RELEASE.md) for the current behavior.

Scope: everything still open after VS0–VS2. Written against the services that
this profile actually exposes (probed via `/queries/services`, see
COMPATIBILITY.md), not against the assumed composition.

Execution order is dependency order: runtime bridge → orchestration →
governance → methodology → UI → release hardening. Each slice ends with tests,
then the UI is verified once at the end against the whole stack.

## 0. What is being finished

| Area | Gap to close |
|---|---|
| VS3 runtime bridge | assignment lifecycle, runtime port + adapters, outbox dispatcher, boot recovery |
| VS4 orchestration | 6 workflow definitions, run/stage persistence, task router with recorded reason |
| VS5 governance | execution grants, approvals bound to an action hash, verification runs, self-approval refusal |
| VS6 methodology | 5 more skills, 24 principles, 22 playbooks (Office pack: package absent, documented) |
| VS7 release | property + chaos tests, backup/restore, integrity check, upgrade notes |
| UI debts | real review page, kanban toggle, project management, run/stage/approval visibility |
| Test debts | property tests, chaos tests |
| Security | loopback-only guard, optional bearer token, POST header check |

## 1. Schema v2 (migration 2)

New column on existing tables (SQLite `ALTER TABLE`):

| Table | Columns |
|---|---|
| `assignment` | `stage_id`, `checkpoint_json`, `report_json`, `error`, `started_at`, `ended_at` |
| `outbox_message` | `last_error`, `completed_at` |
| `workflow_run` | `route_reason`, `source` (`router` \| `manual`) |
| `approval_request` | `requested_by`, `action_type`, `payload_json`, `decided_by`, `decision_note`, `consumed_at` |
| `verification_run` | `verifier`, `created_by` |
| `execution_grant` | `assignment_id`, `revoked_by` |

New table:

```sql
CREATE TABLE workflow_stage_run (
  id             TEXT PRIMARY KEY,
  workflow_run_id TEXT NOT NULL REFERENCES workflow_run(id) ON DELETE CASCADE,
  stage_id       TEXT NOT NULL,
  stage_index    INTEGER NOT NULL,
  status         TEXT NOT NULL,           -- pending|running|completed|failed|skipped
  assignment_id  TEXT REFERENCES assignment(id) ON DELETE SET NULL,
  checkpoint_json TEXT,
  started_at     TEXT,
  ended_at       TEXT,
  UNIQUE (workflow_run_id, stage_index)
);
```

Rationale for a new table instead of more JSON: stage progress is queried by the
UI per run, and a unique `(run, index)` makes "resume must not duplicate a
stage" a database guarantee.

## 2. VS3 — runtime bridge

### Modules

| File | Responsibility |
|---|---|
| `src/runtime/port.js` | `createRuntimeRegistry()`: named adapters, `select(config, services)`, one `startAssignment(input)` contract |
| `src/runtime/local.js` | deterministic in-process worker: emits `progress`, writes a report artifact, completes a stage; no model, no network |
| `src/runtime/dsh.js` | adapter over `ctx.agents` / `ctx.sessions`; enabled only when both resolve **and** an agent factory exists; otherwise `available: false` with the reason |
| `src/application/runs.js` | run lifecycle: route → create run/stages/assignment/grant in one transaction → outbox; advance on assignment completion; fail/block; boot recovery |
| `src/application/dispatcher.js` | claim pending outbox rows, dispatch by `kind`, backoff, attempts, terminal `failed`, `drain()` for tests and the UI button |

### Contract

```js
port.startAssignment({ assignment, workItem, stage, emit }) // -> { sessionId }
// emit(event): assignment.progress | assignment.artifact | assignment.approval_requested
//              assignment.completed | assignment.failed
```

Adapters never touch WorkItem status. Only `runs.js` interprets events.

### Outbox dispatcher

- Claims rows `status='pending'` with `next_attempt_at` due, `LIMIT 10`.
- `assignment.dispatch` → start the assignment and its stage.
- `workflow.advance` → start the next stage of a run.
- Success: `dispatched` + `completed_at`. Failure: `attempts+1`, backoff
  `1s, 5s, 30s, 2m`, `failed` at 5 attempts with `last_error`.
- The unique `idempotency_key` plus "assignment for (run, stage_index) already
  exists" makes a replayed message a no-op (`skipped`).
- Scheduler: `setInterval` in `apply`, `DSH_WORKBENCH_DISPATCH=off` disables it;
  `POST /commands/dispatch` drains synchronously.

### Recovery

On boot, for each run in `running` with an assignment in `starting|running` and
no live session: mark the assignment `lost`, create attempt N+1 with the last
checkpoint, re-enqueue dispatch with a new idempotency key. Recorded as
`assignment.recovered` event.

## 3. VS4 — orchestration

### Definitions

`packs/core/workflows/<id>/manifest.json`, loaded at boot into
`workflow_definition` with a content hash. Six definitions:

| id | Stages | Protected action |
|---|---|---|
| `investigation` | frame → gather → synthesize → report | — |
| `research` | frame → sources → compare → report | — |
| `feature` | plan → implement → self-check → handoff | — |
| `bug-fix` | reproduce → diagnose → fix → verify | — |
| `document` | outline → draft → review → publish | `publish` |
| `shipping` | preflight → package → publish → announce | `publish`, `announce` |

Each stage: `{ id, title, agentProfile, objective, capabilities[], protectedActions[] }`.

### Router

Deterministic rules over `type` + title/objective keywords, first match wins,
reason recorded on the run:

| Rule | Workflow |
|---|---|
| type `review` | `bug-fix`? no → `investigation` (explicit rule table below) |
| keywords 发布/上线/release/ship | `shipping` |
| keywords 文档/document/README/write-up | `document` |
| keywords 调查/研究/research/survey/compare | `research` |
| type `engineering` / `automation` | `feature` |
| type `analysis` | `investigation` |
| default | `investigation` (reason `default`) |

The router records `routeReason` (rule id or `default`) on the run; the model is
never consulted in VS4, so routing is reproducible.

One exception to first match wins (added 2026-12-06): the words of the three
read-only workflows (`document`, `research`, `investigation`) name an artifact
or a topic, not an action, so they pick a workflow only for a task typed
`general`. A task typed `engineering` that mentions `README.md` because it
edits that file, or `日志分析` because it builds that module, goes to `feature`.
The `shipping` and `bug-fix` words still outrank the type: a release typed as a
document is a release, and a fix typed as engineering is a fix.

### Run lifecycle

`queued` transition already enqueues `assignment.dispatch`; the dispatcher now
starts a run instead of leaving the row pending. Stage completion advances the
run inside one transaction (stage row, artifact, next assignment + outbox).
Final stage → run `completed`, WorkItem `awaiting_review`, verification runs
created as `inconclusive` (agent output is evidence, not approval).

## 4. VS5 — governance

- **Grant** per assignment: policy version `v1`, scope copied from the WorkItem,
  capabilities and budget from the stage, `risk_level` derived from capabilities
  (`publish`/`announce` → `high`, writes → `medium`, else `low`). Revoked when
  the assignment ends or the run is canceled.
- **Approval**: `requestApproval` stores `action_hash = sha256(canonical JSON of
  {type, params})`. Decision:
  - only a `human:` actor may decide (`agent:` → `403 FORBIDDEN`);
  - hash must still match the stored payload (`CONFLICT action_changed`);
  - expired requests cannot be approved (`CONFLICT approval_expired`);
  - one decision per request (`CONFLICT already_decided`).
- **Execution**: `executeApprovedAction` requires approved + unconsumed +
  unexpired + a live grant with the capability; marks `consumed_at`; writes an
  artifact and event. A second call is a conflict, not a second side effect.
- **Verification runs**: `recordVerificationRun`. A non-human verifier asking for
  `passed` is stored as `inconclusive` with the note
  `agent self-verification is recorded as evidence only`. Human `verifyCriterion`
  also writes a verification run with `verifier: human:<actor>`.

## 5. VS6 — methodology

- Skills added: `architect`, `investigation`, `research`, `prove-it-works`,
  `interrogate` (7 total with `workbench-mode`, `task-shaping`). Each SKILL.md has
  frontmatter (`description`, `whenToUse`) and a short, operational body.
- `packs/core/PRINCIPLES.md` — 24 numbered principles (authored for this bundle;
  not copied from any external source).
- `packs/core/playbooks/*.md` — 22 short playbooks (trigger, steps, exit
  criteria), each frontmatter-tagged with the phase it belongs to.
- Office pack: `@deepseek-ai/dsh-skill-office` is **not installed** in either
  profile, so the reuse item is documented as blocked instead of faked.

## 6. UI

| Panel | Addition |
|---|---|
| 待审查 | pending approvals with approve/reject + note; runs awaiting review; verification runs with `inconclusive`; links to the task |
| 任务 | kanban / list toggle (columns by status group), cards show run stage |
| 详情 | run panel (route reason, stage list, status), assignments, grants, verification runs, approval actions |
| 设置 | runtime adapter + availability, outbox counters, 立即派发, projects list + create, backup button, integrity result |

All new interactive elements get `data-testid` attributes so the ego-browser
verification stays assertion-based.

## 7. VS7 — release hardening

- Property test: seeded random command sequences over 200 iterations; asserts
  legal statuses only, revision monotonic, no duplicate outbox keys, no cycle.
- Chaos tests: crash between assignment creation and dispatch; duplicate
  dispatch; recovery after lost session; approval replay; backup/restore.
- `POST /commands/backup` → `VACUUM INTO <workbenchDir>/backups/<ts>.sqlite`,
  returns path/size; `GET /queries/integrity` → `PRAGMA quick_check`.
- `docs/RELEASE.md`: backup/restore, upgrade (migrations are additive), rollback
  (restore the file), compatibility matrix, known limits.

## 8. Security

- Reject requests whose peer is not loopback **unless** a token is configured
  and presented. Prevents LAN exposure by accident.
- Optional bearer token (`DSH_WORKBENCH_TOKEN` or `config.apiToken`); when set,
  every request needs `authorization: Bearer <token>` or `x-workbench-token`.
- POST requires `x-workbench-client: dsh-workbench` (the client sends it); plain
  form posts are rejected. This is CSRF hardening, not authentication.
- Documented residual risk: any local process can call the loopback API.

## 9. API and tools

New queries: `runs?id=`, `approvals`, `verifications?id=`, `grants?id=`,
`workflows`, `runtime`, `outbox`, `integrity`, `services` (already added).

New commands: `start-run`, `cancel-run`, `dispatch`, `request-approval`,
`decide-approval`, `execute-approved`, `record-verification`, `backup`.

New tools (7 total): `workbench_start_run`, `workbench_decide_approval`,
`workbench_record_verification` join the existing four.

## 10. Test plan

| Suite | Tests |
|---|---|
| `workflows.test.js` | manifest load/hash, router rules, unknown type default, stage order |
| `runs.test.js` | queued→run→stages→awaiting_review; verification rows inconclusive; failure blocks; cancel revokes grant; recovery creates attempt 2 |
| `dispatcher.test.js` | dispatch success, retry backoff, terminal failure, duplicate replay skipped, drain |
| `governance.test.js` | approval hash, agent decision forbidden, expiry, double decision, execute-once, grant capability |
| `property.test.js` | 200 seeded random sequences |
| `chaos.test.js` | crash windows, replay, lost session |
| `release.test.js` | backup file, quick_check, restore into a fresh DB |
| existing 27 | unchanged and green |

## 11. Verification (real app)

1. Restart the web profile; `/queries/runtime` reports the local adapter
   available and the DSH adapter unavailable with a reason.
2. Create a task with two criteria, move to `queued`; the dispatcher starts the
   run; stages advance; task lands in `awaiting_review` with two `inconclusive`
   verification runs; 待审查 shows them.
3. Human verifies both criteria; 已完成 unlocks; complete the task.
4. Create a task that routes to `shipping`; the run pauses on the `publish`
   approval; approve it in 待审查; the run resumes and finishes.
5. Kanban toggle, settings (outbox 0 pending, backup), restart persistence.
6. Screenshots for each step; assertions read from the DOM, not the images.

## 12. Risks

| Risk | Handling |
|---|---|
| `ctx.agents.create` has no documented signature; the chat plugin owns the factory | adapter ships feature-detected, disabled unless a factory exists; the local adapter is the verified path |
| Timer-driven dispatcher is non-deterministic in tests | `drain()` is synchronous; the interval only calls it |
| Approval flow can deadlock a run | cancel-run and manual approve/reject are always available; expiry is enforced |
| Migration on an existing DB with data | additive only; verified against the current store before the UI run |
| Content volume (22 playbooks) delays code | playbooks are short and written in parallel with the code by a subagent |

## 13. Definition of done

- All suites green (`npm test`), including the new property/chaos/release tests.
- The four VS3–VS5 flows above verified in the real Web app, with screenshots.
- README / COMPATIBILITY / VERIFICATION / RELEASE / IMPLEMENTATION_PLAN updated
  with observed values.
- Remaining gaps listed explicitly, not implied away.
