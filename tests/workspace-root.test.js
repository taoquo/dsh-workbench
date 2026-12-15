import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../src/persistence/db.js'
import { createWorkbenchService } from '../src/application/service.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { tempDir, registryOf, makeTask } from './helpers.js'

const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
const skip = gitAvailable ? false : 'git --version failed'

/** A throwaway git repository; `commit: false` leaves it with no HEAD. */
function makeRepo({ commit = true } = {}) {
  const dir = tempDir('wb-wsroot-repo-')
  const git = (...args) => execFileSync('git', [
    '-C', dir,
    '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@localhost',
    '-c', 'commit.gpgsign=false',
    ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  if (commit) {
    writeFileSync(join(dir, 'README.md'), 'fixture\n')
    git('add', 'README.md')
    git('commit', '-q', '-m', 'first')
  }
  return dir
}

function codeOf(fn) {
  try {
    const value = fn()
    if (value && typeof value.then === 'function') {
      return value.then(() => null, (error) => error.code)
    }
    return null
  } catch (error) {
    return error.code
  }
}

function openWorkbench(dir, dbPath, extra = {}) {
  const db = openDatabase(dbPath)
  const service = createWorkbenchService({
    db,
    dbPath,
    rootPath: dir,
    pluginVersion: 'test',
    registry: registryOf(createLocalRuntime({ stepMs: 0 })),
    ...extra,
  })
  return { db, service }
}

test('setWorkspaceRoot is a person-only command with a checked path', { skip }, async () => {
  const dir = tempDir('wb-wsroot-store-')
  const dbPath = join(dir, 'workbench.sqlite')
  const { db, service } = openWorkbench(dir, dbPath)
  try {
    const repo = makeRepo()

    assert.equal(await codeOf(() => service.setWorkspaceRoot({ path: repo }, 'agent:model')), 'FORBIDDEN')
    assert.equal(await codeOf(() => service.setWorkspaceRoot({ path: repo }, 'system:http')), 'FORBIDDEN')

    const reasonOf = async (input) => {
      try {
        await service.setWorkspaceRoot(input, 'human:local')
        return null
      } catch (error) {
        assert.equal(error.code, 'VALIDATION', error.message)
        return error.details?.reason
      }
    }
    assert.equal(await reasonOf({}), 'required')
    assert.equal(await reasonOf({ path: '   ' }), 'required')
    assert.equal(await reasonOf({ path: 'relative/repo' }), 'not_absolute')
    assert.equal(await reasonOf({ path: join(dir, 'missing') }), 'not_a_directory')
    assert.equal(await reasonOf({ path: dir }), 'not_a_repo')
    assert.equal(await reasonOf({ path: makeRepo({ commit: false }) }), 'no_commits')

    // A subdirectory of a repository is not its root either.
    const nested = join(repo, 'sub')
    mkdirSync(nested)
    assert.equal(await reasonOf({ path: nested }), 'not_a_repo')

    assert.equal(service.settings().workspaceRoot, dir, 'no refusal changed the stored root')
  } finally {
    service.stopDispatcher()
    db.close()
  }
})

test('setWorkspaceRoot stores the root, events it and moves a writable switch with it', { skip }, async () => {
  const dir = tempDir('wb-wsroot-store-')
  const dbPath = join(dir, 'workbench.sqlite')
  const { db, service } = openWorkbench(dir, dbPath)
  try {
    const repo = makeRepo()
    service.updateWorkspacePolicy({ policy: { writeRoots: [dir, '/elsewhere'] } }, 'human:local')

    const before = service.settings().workspace
    assert.equal(before.rootPath, dir)
    assert.equal(before.rootChangedAt, null)

    const saved = await service.setWorkspaceRoot({ path: repo }, 'human:local')
    assert.equal(saved.changed, true)
    assert.equal(saved.rootPath, repo)
    assert.ok(saved.rootChangedAt, 'a chosen root is stamped so no boot adopts over it')
    assert.deepEqual(saved.policy.writeRoots, [repo, '/elsewhere'])

    const settings = service.settings()
    assert.equal(settings.workspaceRoot, repo)
    assert.equal(settings.workspace.rootPath, repo)

    const events = service.listEvents(saved.id)
      .filter((event) => event.type === 'workspace.root_changed')
    assert.equal(events.length, 1)
    assert.equal(events[0].payload.previous, dir)
    assert.equal(events[0].payload.rootPath, repo)

    // Asking for the root it already has is a no-op, not a second event.
    const again = await service.setWorkspaceRoot({ path: repo }, 'human:local')
    assert.equal(again.changed, false)
    assert.equal(
      service.listEvents(saved.id).filter((event) => event.type === 'workspace.root_changed').length,
      1,
    )
  } finally {
    service.stopDispatcher()
    db.close()
  }
})

test('a chosen workspace root survives restarts and a configured default overrides it', { skip }, async () => {
  const dir = tempDir('wb-wsroot-store-')
  const dbPath = join(dir, 'workbench.sqlite')
  const repoA = makeRepo()
  const repoB = makeRepo()
  const repoC = makeRepo()

  // A store created before the root was a setting holds the store home.
  let open = openWorkbench(dir, dbPath)
  try {
    assert.equal(open.service.settings().workspace.rootPath, dir)
    assert.equal(open.service.settings().workspace.rootChangedAt, null)
  } finally {
    open.service.stopDispatcher()
    open.db.close()
  }

  // A configured workspaceRoot is adopted once while the row still has no
  // chosen value.
  open = openWorkbench(dir, dbPath, { workspaceRoot: repoA })
  try {
    assert.equal(open.service.settings().workspaceRoot, repoA)
    assert.equal(open.service.settings().workspace.rootChangedAt, null)
  } finally {
    open.service.stopDispatcher()
    open.db.close()
  }

  // A root a person picked outranks the configured default from then on.
  open = openWorkbench(dir, dbPath, { workspaceRoot: repoA })
  try {
    await open.service.setWorkspaceRoot({ path: repoB }, 'human:local')
  } finally {
    open.service.stopDispatcher()
    open.db.close()
  }
  open = openWorkbench(dir, dbPath, { workspaceRoot: repoC })
  try {
    assert.equal(open.service.settings().workspaceRoot, repoB)
    assert.equal(open.service.settings().workspace.rootPath, repoB)
    assert.ok(open.service.settings().workspace.rootChangedAt)
  } finally {
    open.service.stopDispatcher()
    open.db.close()
  }
})

test('setWorkspaceRoot refuses while a run is unfinished or a worktree is dirty', { skip }, async () => {
  const dir = tempDir('wb-wsroot-store-')
  const dbPath = join(dir, 'workbench.sqlite')
  const { db, service } = openWorkbench(dir, dbPath)
  try {
    const repo = makeRepo()
    const now = new Date().toISOString()
    const item = makeTask(service)
    db.prepare(`INSERT INTO workflow_run
      (id, work_item_id, definition_id, definition_ver, status, created_at, updated_at)
      VALUES ('run_busy', ?, 'feature', '1', 'paused', ?, ?)`).run(item.id, now, now)

    await assert.rejects(() => service.setWorkspaceRoot({ path: repo }, 'human:local'), (error) => {
      assert.equal(error.code, 'CONFLICT')
      assert.equal(error.details?.reason, 'unfinished_runs')
      assert.deepEqual(error.details?.runs, [{ runId: 'run_busy', status: 'paused' }])
      return true
    })

    // Finishing it lifts the refusal; a dirty worktree holds the same gate.
    db.prepare("UPDATE workflow_run SET status = 'completed' WHERE id = 'run_busy'").run()
    const worktree = makeRepo()
    writeFileSync(join(worktree, 'dirty.txt'), 'uncommitted\n')
    db.prepare(`INSERT INTO run_workspace (run_id, repo_root, path, branch, status, created_at)
      VALUES ('run_busy', ?, ?, 'wb/run_busy', 'ready', ?)`).run(repo, worktree, now)

    await assert.rejects(() => service.setWorkspaceRoot({ path: repo }, 'human:local'), (error) => {
      assert.equal(error.code, 'CONFLICT')
      assert.equal(error.details?.reason, 'dirty_worktrees')
      assert.equal(error.details?.worktrees?.length, 1)
      assert.equal(error.details.worktrees[0].runId, 'run_busy')
      assert.equal(error.details.worktrees[0].files, 1)
      return true
    })
    assert.equal(service.settings().workspace.rootPath, dir, 'a refusal leaves the root alone')

    // A clean worktree no longer blocks the move.
    execFileSync('git', ['-C', worktree, 'clean', '-fd'], { stdio: 'ignore' })
    const saved = await service.setWorkspaceRoot({ path: repo }, 'human:local')
    assert.equal(saved.changed, true)
    assert.equal(saved.rootPath, repo)
  } finally {
    service.stopDispatcher()
    db.close()
  }
})
