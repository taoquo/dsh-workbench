# DSH Compatibility Probe (VS0)

What was actually executed against DeepSeek Harness on this machine, and what it
returned. Everything below is an observation, not an assumption; the command or
route that produced it is listed next to it.

Probe date: 2026-11-17.

## 1. Environment

| Item | Value | Source |
|---|---|---|
| DSH desktop host | `DeepSeek Harness.app` 0.2.1-rc.2 | `~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` |
| Runtime packages | `0.2.2-rc.3` | CLI `dsh --version` |
| CLI used for the probe | `dsh` | local install used to run the web profile headless |
| Node.js | `v24.13.0` | `node -v` |
| Host OS | macOS (Darwin 27.2.0) | uname |
| Profile | `web` at `~/.dsh/profiles/web` | created by `dsh plugin` |
| Bundle package | `@local/dsh-workbench` 0.1.0, linked from this checkout | `~/.dsh/profiles/web/package.json` |

## 2. Probe results

| # | Capability | What the bundle does | Observed result | Verdict |
|---|---|---|---|---|
| 1 | Bundle installation | `dsh plugin --profile web add <checkout>` | pnpm links the checkout (`link:` dependency) and appends `@local/dsh-workbench` to `dsh.profile.bundles`; no manual profile edit needed | works |
| 2 | Server entry | `cordis.patch.yml` inserts plugin `workbench`; `index.js` exports `name`, `inject`, `apply` | server boots with the bundle; `GET /workbench/api/health` returns `{"ok":true,"value":{"ok":true,"name":"workbench","version":"0.1.0"}}` | works |
| 3 | Optional service injection | `export const inject = []`, capabilities attached via `ctx.inject(['webServer'], cb)` | `apply()` runs without any DSH service; each capability attaches only when its service exists | works |
| 4 | HTTP route registration | `scoped.webServer.register({kind:'prefix', path:'/workbench/api', handler})` | all query/command routes reachable under `http://127.0.0.1:3080/workbench/api/...` | works |
| 5 | Skill provider | `skills.registerProvider` with two bundled skills | `GET /queries/skills` → `registered: true`, `task-shaping` and `workbench-mode`, provider `dsh-workbench`, `source: bundled`, `invocation: {modelInvocable:true,userInvocable:true}` | works |
| 6 | Model tools | `tools.register` for four commands | `GET /queries/tools` → `workbench_create_task`, `workbench_list_tasks`, `workbench_update_status`, `workbench_verify_criterion` (read back from `ctx.tools.schemas()`, not from our own registry) | works |
| 7 | Client module loading | `package.json` `dsh.client = {platform:'web', immediately:true, inject:[...]}`, `client.js` calls `window.__ModuleLoader__.load({id, factory})` | panel renders; `require('react')` resolves to the host React 18 instance | works |
| 8 | Panel slot | `ctx.slots.register({name:'main', key:'workbench', locale}, WorkbenchPage)` | full-page panel renders in the main slot | works |
| 9 | Sidebar entry | `ctx.slots.register({name:'sidebar.panellist', id:'workbench', order:5, label, locale}, WorkbenchGlyph)` | "工作台" entry appears in the sidebar list and opens the panel | works |
| 10 | Locale | `ctx.locale.register('workbench', {zh, en})`, `ctx.locale.bind('workbench')` | panel and sidebar render Chinese labels under the host's Chinese locale; no key fallback observed | works |
| 11 | Persistence | `node:sqlite` `DatabaseSync`, WAL, `PRAGMA user_version` migrations | store at `~/.dsh/workbench/workbench.sqlite`, `journalMode: wal`, `schemaVersion: 1`; identical data after a full process restart (see VERIFICATION.md §5) | works |
| 12 | Runtime warning | — | Node prints `ExperimentalWarning: SQLite is an experimental feature` at boot | harmless, expected on Node 24 |

## 3. Behaviours worth knowing before writing more bundles

These were discovered while making the probe pass; each one changed the code.

1. **Panel selection is not restored after a page reload.** The sidebar entry
   reappears, but the main slot stays on whatever the host selected by default.
   Automation must click the sidebar entry after every reload; a user sees the
   same thing. Do not treat a missing panel as a failed registration. Once the
   panel is reopened, the workbench restores the view named by the URL
   fragment (since 0.2.4).
2. **`ctx.logger` lines are not visible in the CLI's stdout at the default log
   level.** Startup logs only show the token URL, the SQLite warning, and the
   model listing. Registration is therefore proven through the live
   introspection routes (`/queries/skills`, `/queries/tools`) instead of log
   lines. Measured again on 2026-12-20 (host 0.2.2-rc.3, `--profile web`):
   `ctx.logger` is the framework's logger — callable for a named logger, with
   `warn` / `info` / `error` / `debug` on it, and not reachable through
   `ctx.get('logger')`. Lines reach it and nothing shows them: it keeps its
   last lines in memory for a start that fails, and that profile registers no
   sink that prints or files them. The workbench's own `warn` therefore writes
   each warning to the host process's stderr as well, so a config warning or a
   stage that was given no tool is seen by whoever started the host.
3. **Client `dsh.client.inject` lists package rows, not services.** The server
   half's `inject` is a service list; the client half's is the set of client
   packages whose slots/locale APIs the bundle calls
   (`@deepseek-ai/dsh-client-locale`, `@deepseek-ai/dsh-client-ui-sidebar`).
4. **`ctx.locale.bind(NS)` is the reliable way to translate inside components.**
   A React context provider owned by the plugin leaves the page component
   outside its own provider (the panel is rendered by the host), so the first
   version silently rendered English. The client now binds the live `t` in
   `apply` and reads it from a module-level reference.
5. **`dsh plugin add` mutates the profile.** It forwards to pnpm and rewrites
   `dsh.profile.bundles`; re-running it is idempotent, but hand-editing the
   array afterwards is unnecessary and easy to get wrong.

## 4. Orchestration surfaces (VS3–VS7)

| Area | What was built | Observed result |
|---|---|---|
| Runtime port | `src/runtime/port.js` registry + `local` and `dsh` adapters | 设置 reads back both: `local — available`, `dsh — disabled: set runtime="dsh" in the bundle config to enable it` |
| Outbox dispatcher | `setInterval` (1.5 s) inside `apply`, `POST /commands/dispatch` for a synchronous drain | a task moved to `排队` is picked up and started by `system:dispatcher` without further UI action; delivery history is queryable at `/queries/outbox` |
| Agent runtime bridge (`ctx.agents` / `ctx.sessions`) | one real agent per stage | **exercised 2026-11-21**: the host exposes `agents.create`/`factory` and `sessions`; a 4-stage investigation produced 4 markdown deliverables and 4 JSON receipts with `runtime:dsh` actors. **Superseded 2026-12-05**: the agents are not tool-less any more — see §6. The local adapter remains the offline path |
| Workflow engine hand-off | manifests loaded at boot, router on `queued` | `shipping` chosen for a title containing 发布 with reason `keyword-ship`; stage sequence and approvals visible in the panel |
| Approval / execution-grant enforcement | service-level, not tool-level | an `agent:*` actor is refused with `403 FORBIDDEN` on `decide-approval`; UI and HTTP share the same check |
| Client slot APIs beyond `main` and `sidebar.panellist` | still unused | — |

One client behaviour matters for automation and is not a bundle bug: the host
advances runs asynchronously, so the panel polls the selected task every 2 s.
A screenshot taken within that window can show the previous stage.

## 5. Writable execution on the host (2026-12-05)

Host `0.2.2-rc.5`, profile `web`, bundle 0.2.0. The run used a `--patch`
overlay that points the bundle at a throwaway store and a temporary git
repository, so the live database was never opened. Full record:
`docs/evidence/writable-e2e.md`.

| # | Capability | Observed result | Verdict |
|---|---|---|---|
| 1 | Write tools reach a stage agent | `write`, `edit`, `apply_patch`, `str_replace_editor` and `bash` were granted to the writable stage and used inside its worktree | works |
| 2 | Tool convergence | `session_created` lists the granted tools and the reason for every refusal: `network` for the web tools under `network: none`, `capability` for write and shell on read-only stages | works |
| 3 | Stage working directory | every stage of a writable run ran with its cwd inside `$DSH_HOME/workbench/worktrees/<run-id>`; the main working tree stayed clean and its HEAD did not move | works |
| 4 | Run activity stream | one stream per run with `system`, `progress`, `brief`, `tool`, `assistant`, `human` and `diff` entries; the stream of an archived task is dropped at boot | works |
| 5 | Interrupt with a follow-up instruction | `send-command {interrupt: true}` returned `deliveryState: delivered`, `interruptMode: turn_abort`; the stream shows `interrupted` → `turn_ended {aborted}` → `turn_started` → the instruction | works (path 1 only) |
| 6 | Accepting a diff | committed to `workbench/<run-id>` with the repository's git identity; no push, no merge; open review comments were resolved by the acceptance | works |
| 7 | Archive | worktrees removed, branches kept, outbox messages delivered on the first attempt | works |
| 8 | Boot sweep | a clean unclaimed worktree was removed, one with uncommitted changes was kept as a stray | works |
| 9 | OS-level sandbox | not implemented, by design | — |

Behaviours worth knowing:

1. **A patch config replaces the whole plugin config.** `- id: workbench` with
   a `config:` block in `--patch` is a wholesale replacement, so an overlay has
   to repeat every key it needs.
2. **`rootPath` is the store home, not the workspace.** Artifacts, attachments
   and backups live under it. Pointing it at a repository leaves an untracked
   `workbench/` directory in that repository.
3. **The workspace root is seeded at creation**, from `workspaceRoot` (or
   `rootPath`) when the store is first created. Since 0.2.3 it is a stored
   setting that a person can change in 设置 or with `POST
   /commands/set-workspace-root` (schema v15); a chosen root is not replaced by
   the configured default on the next boot.
4. **A commit made on a person's behalf carries their git identity** when the
   repository or the machine has one; `workbench <workbench@localhost>` is only
   the fallback.
5. **The API has no token of its own.** The token in the printed URL is the
   host's own gate for the page. `/workbench/api/...` answered without it on
   this host; with a `connection` service it needs the owner's browser session
   instead — see §7.

### 5.1 Refactor acceptance on the host (2026-12-06)

The same host and the same kind of overlay, after the refactor recorded in
`docs/REFACTOR_IMPLEMENTATION_PLAN.md` (phases 0–4, the track B front end and
the track C method pack). Full record: `docs/evidence/refactor-e2e.md`.

| # | Capability | Observed result | Verdict |
|---|---|---|---|
| 1 | Five rooms, mouse and keyboard | Brief / 进展 / 交付物 / 证据 / 计划 by click and by arrow keys; `⌘K` palette and `⌘J` quick create | works |
| 2 | Method library | the 22 playbooks listed by phase, each readable in place | works |
| 3 | Diff review | line and file comments, resolve, 要求修改; the rework run receives them | works |
| 4 | A commit that must not happen | a worktree changed after the review is not committed; the run shows `commit_failed` with 重试提交 and 放弃并删除; the retry commits | works |
| 5 | Interrupt | delivered as `turn_abort` in a live stage | works |
| 6 | Lifecycle | criteria pass → the task completes itself → archive behind a confirm; the cleanup script ran for all three runs; worktrees removed, branches kept | works |
| 7 | Restart | schema v12; the clean orphan removed and the dirty stray kept; the activity of archived tasks dropped; integrity ok | works |

Two behaviours worth knowing:

1. **要求修改 does not start a run.** It moves the task to `in_progress`; the
   run starts from 启动运行 in the 进展 room.
2. **A recommendation never settles a criterion.** The independent reviewer
   recommended 未通过 for a criterion the person then marked 通过; the task
   completed on the person's verdict.

## 6. Reproducing the probe

```bash
dsh plugin --profile web add <checkout>
```

```bash
dsh --profile web --port 3080 --no-open
```

The CLI prints the token URL to open. The API's own credential is the host's
browser session (§7); the security notes are in VERIFICATION.md §10.

```bash
curl -s http://127.0.0.1:3080/workbench/api/health
```

```bash
curl -s http://127.0.0.1:3080/workbench/api/queries/skills
```

```bash
curl -s http://127.0.0.1:3080/workbench/api/queries/tools
```

## 7. Host-credential boundary

Where a human decision comes from is a host fact, not a workbench one. The
workbench issues no credential of its own: it asks the host who is calling.
Probed against `@deepseek-ai/dsh@0.2.2-rc.5`.

| Fact | Source |
|---|---|
| `ctx.connection.admit({ headers })` answers `{ peer }` or `{ rejection: 401 \| 403 }`; 403 is the Host/Origin fence, 401 is "no valid credential" | `dsh-client-connection/src/rpc-host.ts:123-138` |
| The browser credential is a signed cookie `dsh-auth-<hash(authority)>`, `Path=/; HttpOnly; SameSite=Strict` | `dsh-client-connection/src/browser-auth.ts:116-138` |
| `Path=/` means the browser sends that cookie to a same-origin `/workbench/api/…` by itself; `curl` has no way to obtain one | same |
| A Peer's `principal` is `{ kind: 'owner' }` for the owner of this host | `dsh-typert-protocol/src/types.ts:455-461` |
| The start token appears only in the printed URL line; `DSH_WEB_URL` is the clean URL without a token | `dsh-web-app/README.md:43,119` |

What the adapter requires because of that:

1. **Every `/workbench/api` route, read or write, needs a Peer that
   `ctx.connection.admit({ headers })` admits with `principal.kind === 'owner'`.**
   The actor is then `human:local`; `x-workbench-actor` is not read at all.
2. **A refusal is answered as the host decided:** 401 `UNAUTHORIZED` when there
   is no valid credential, 403 `FORBIDDEN` when the host refuses for any other
   reason (the Host/Origin fence) or when the admitted Peer is not the owner,
   and 503 `UNAVAILABLE` when `admit` itself throws.
3. **Two routes are exempt:** `GET /health` (liveness, no data) and
   `POST /hooks/trigger` (the webhook entry point).
4. **`/hooks/trigger`** — without a browser session the trigger's own secret is
   the credential: `x-workbench-trigger-secret` must match it (sha256,
   constant-time comparison) and the actor is `system:webhook`. A trigger
   without a secret can only be fired from the panel.
5. **`x-workbench-actor` is not a human credential on such a host.** A caller
   with no browser session is refused before the header is looked at, and a
   header that claims anything else changes nothing for the owner.

In practice: `curl` from a terminal has no cookie, so on such a host it reaches
only `/health` and `/hooks/trigger`. The panel's own buttons are the supported
way to run the operations commands.

**A host without `ctx.connection`.** `index.js` warns at startup and the
adapter falls back to the older fence: the `Host` header must be a loopback
literal and `Origin` must be absent or same-origin, and the actor header is
taken at its word (`human:local` by default). The boundary above therefore only
holds on a host that has the `connection` service; anywhere else the actor
header is still a claim a local process can forge.
