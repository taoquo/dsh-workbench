# Changelog

The version is written in one place, `package.json`. `tests/version.test.js`
fails when a page or this file names a different one.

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
