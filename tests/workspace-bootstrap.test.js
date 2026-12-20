// A run that changes files works in a git worktree, and a worktree needs a
// repository with a commit. The workbench's own workspace is where a task runs
// when it has no worktree, so on a fresh install it is created here — and
// nowhere else: a directory a person put something in is left alone.

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'
import { resolveConfig } from '../src/config.js'
import { ensureDefaultWorkspace } from '../src/application/workspace-bootstrap.js'
import { withWorkbench } from './fixtures.js'
import { collectStderr, tempDir } from './helpers.js'

// The plugin writes its warnings to the error stream; this file collects them.
collectStderr()

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const scratch = () => tempDir('dsh-workbench-bootstrap-')

test('a missing default workspace becomes a repository with one empty commit', () => {
  const dir = scratch()
  const path = join(dir, 'workspace')
  try {
    assert.deepEqual(ensureDefaultWorkspace({ path }), { status: 'created' })
    assert.ok(existsSync(join(path, '.git')))
    assert.equal(git(path, 'rev-list', '--count', 'HEAD').trim(), '1')
    assert.match(git(path, 'log', '--format=%s'), /workbench: 初始化工作区/)
    assert.equal(git(path, 'status', '--porcelain').trim(), '', 'nothing is staged or untracked')
    assert.equal(git(path, 'branch', '--show-current').trim(), 'main')

    // The next boot has nothing to do.
    assert.deepEqual(ensureDefaultWorkspace({ path }), { status: 'ready' })
    assert.equal(git(path, 'rev-list', '--count', 'HEAD').trim(), '1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an empty directory is initialised; a directory with files in it is left alone', () => {
  const dir = scratch()
  const empty = join(dir, 'empty')
  const used = join(dir, 'used')
  try {
    mkdirSync(empty)
    assert.deepEqual(ensureDefaultWorkspace({ path: empty }), { status: 'created' })

    mkdirSync(used)
    writeFileSync(join(used, 'notes.md'), 'mine')
    assert.deepEqual(ensureDefaultWorkspace({ path: used }), { status: 'skipped', reason: 'not_empty' })
    assert.equal(existsSync(join(used, '.git')), false)
    assert.deepEqual(readdirSync(used), ['notes.md'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a repository somebody made is left alone: ready with commits, reported without', () => {
  const dir = scratch()
  const path = join(dir, 'workspace')
  try {
    mkdirSync(path)
    git(path, 'init')
    assert.deepEqual(ensureDefaultWorkspace({ path }), { status: 'skipped', reason: 'no_commits' })
    assert.throws(() => git(path, 'rev-parse', '--verify', 'HEAD'), 'still no commit')

    git(path, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '--allow-empty', '-m', 'first')
    assert.deepEqual(ensureDefaultWorkspace({ path }), { status: 'ready' })
    assert.equal(git(path, 'rev-list', '--count', 'HEAD').trim(), '1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a path that is a file is skipped, and a git that cannot run is a failure rather than a throw', () => {
  const dir = scratch()
  try {
    const file = join(dir, 'workspace')
    writeFileSync(file, 'not a directory')
    assert.deepEqual(ensureDefaultWorkspace({ path: file }), { status: 'skipped', reason: 'not_a_directory' })

    const failed = ensureDefaultWorkspace({ path: join(dir, 'other'), gitPath: 'dsh-workbench-no-such-git' })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.reason, 'ENOENT')
    assert.deepEqual(ensureDefaultWorkspace({}), { status: 'skipped', reason: 'no_path' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('only the default location is the workbench\'s own', () => {
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-bootstrap-home'
  try {
    assert.equal(resolveConfig({}).workspaceRootIsDefault, true)
    assert.equal(resolveConfig({ workspaceRoot: '' }).workspaceRootIsDefault, true)
    assert.equal(resolveConfig({ rootPath: '/tmp/dsh-bootstrap-root' }).workspaceRootIsDefault, false)
    assert.equal(resolveConfig({ workspaceRoot: '/tmp/dsh-bootstrap-workspace' }).workspaceRootIsDefault, false)
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('the plugin creates its default workspace at boot, and the settings name it', async () => {
  const home = tempDir('dsh-workbench-home-')
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const logs = []
  const ctx = {
    effect: () => {},
    inject: () => {},
    get: () => undefined,
    logger: { info: (message) => logs.push(message), warn: (message) => logs.push(message) },
  }
  let applied = null
  try {
    applied = apply(ctx, { dispatcherIntervalMs: 60_000 })
    const workspace = join(home, 'workspace')
    assert.ok(existsSync(join(workspace, '.git')), 'the workspace exists and is a repository')
    assert.equal(applied.config.workspaceRoot, workspace)
    assert.equal(applied.service.settings().workspaceRoot, workspace)
    assert.ok(logs.some((line) => /initialised the default workspace/.test(line)))
    // Let the boot sweep settle before the store is closed under it.
    await new Promise((resolve) => setTimeout(resolve, 50))
  } finally {
    try { applied?.service.stopDispatcher() } catch { /* already stopped */ }
    try { applied?.db.close() } catch { /* already closed */ }
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
    rmSync(home, { recursive: true, force: true })
  }
})

test('settings name the directory a run works in, not the store home', () => {
  const dir = scratch()
  const workspace = join(dir, 'workspace')
  mkdirSync(workspace)
  try {
    withWorkbench(({ service }) => {
      assert.equal(service.settings().workspaceRoot, workspace)
    }, { dir, service: { workspaceRoot: workspace } })
    withWorkbench(({ service }) => {
      assert.equal(service.settings().workspaceRoot, dir, 'a caller with no workspace of its own gets the store home')
    }, { dir })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
