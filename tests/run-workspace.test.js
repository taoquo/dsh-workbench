import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GitError, createGit } from '../src/application/git.js'
import { WorkspaceError, createWorkspaceManager } from '../src/application/run-workspace.js'
import { tempDir } from './helpers.js'

// Everything here runs real git in throwaway repositories under the temp
// directory; without git there is nothing to test.
const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
const skip = gitAvailable ? false : 'git --version failed'

/** git run straight, for building fixtures and for asking git what it says. */
function rawGit(cwd, env) {
  return (...args) => {
    const result = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: result.status, out: result.stdout ?? '', err: result.stderr ?? '' }
  }
}

/**
 * A repository with a first commit, a `worktrees` directory beside it and a
 * manager wired to both. HOME is its own, so the developer's global git
 * configuration cannot change a result.
 */
async function withWorkspace(run, { manager: overrides = {} } = {}) {
  const root = tempDir('wb-git-')
  try {
    const home = join(root, 'home')
    const xdg = join(root, 'xdg')
    const repo = join(root, 'repo')
    const worktreesDir = join(root, 'worktrees')
    for (const dir of [home, xdg, repo, worktreesDir]) await mkdir(dir)
    const env = { HOME: home, XDG_CONFIG_HOME: xdg, GIT_CONFIG_NOSYSTEM: '1' }
    const raw = rawGit(repo, env)
    raw('init', '-q')
    raw('symbolic-ref', 'HEAD', 'refs/heads/main')
    raw('config', 'user.name', 'Fixture')
    raw('config', 'user.email', 'fixture@localhost')
    raw('config', 'commit.gpgsign', 'false')
    raw('config', 'core.autocrlf', 'false')
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await writeFile(join(repo, 'keep.txt'), 'keep\n')
    raw('add', '-A')
    raw('commit', '-q', '--no-verify', '-m', 'base')
    const git = createGit({ env })
    const warnings = []
    const manager = createWorkspaceManager({
      worktreesDir,
      git,
      warn: (message) => warnings.push(message),
      ...overrides,
    })
    return await run({
      root,
      home,
      repo,
      worktreesDir,
      env,
      raw,
      rawAt: (dir) => rawGit(dir, env),
      git,
      manager,
      warnings,
      head: raw('rev-parse', 'HEAD').out.trim(),
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const isWorkspaceError = (code) => (error) => {
  assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error}`)
  assert.equal(error.code, code)
  return true
}

const isPlainTypeError = (error) => error instanceof TypeError && !(error instanceof WorkspaceError)

test('a run id becomes a directory and a branch, and nothing else gets that far', { skip }, async () => {
  await withWorkspace(async ({ repo, worktreesDir, manager }) => {
    assert.equal(manager.pathFor('run_1'), join(worktreesDir, 'run_1'))
    assert.equal(manager.branchFor('run_1'), 'workbench/run_1')
    for (const runId of ['a', 'A-Z_0-9', 'x'.repeat(100)]) {
      assert.equal(manager.pathFor(runId), join(worktreesDir, runId))
      assert.equal(manager.branchFor(runId), `workbench/${runId}`)
    }
    for (const runId of ['', '.', '..', '../escape', 'a/b', 'a b', 'a.b', 'x'.repeat(101), null, undefined, 42, {}]) {
      assert.throws(() => manager.pathFor(runId), isPlainTypeError, String(runId))
      assert.throws(() => manager.branchFor(runId), isPlainTypeError, String(runId))
    }
    await assert.rejects(manager.prepare({ repoRoot: repo, runId: '../escape' }), isPlainTypeError)
    await assert.rejects(manager.cleanup({ repoRoot: repo, path: join(worktreesDir, 'x'), runId: '../escape' }), isPlainTypeError)
  })
  assert.throws(() => createWorkspaceManager(), isPlainTypeError)
  assert.throws(() => createWorkspaceManager({ worktreesDir: 'relative/path' }), isPlainTypeError)
})

test('baseFor starts from HEAD until an earlier run has commits on its branch', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, head }) => {
    assert.deepEqual(await manager.baseFor({ repoRoot: repo }), { base: head, source: 'head' })

    const first = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    const same = { repoRoot: repo, previousBranch: 'workbench/run_1', previousBaseCommit: first.baseCommit }
    assert.deepEqual(await manager.baseFor(same), { base: head, source: 'head' }, 'the branch is where it started')

    await writeFile(join(first.path, 'a.txt'), 'accepted\n')
    const accepted = await manager.commit({ repoRoot: repo, path: first.path, message: 'accepted' })
    assert.deepEqual(await manager.baseFor(same), { base: accepted.sha, source: 'previous' })

    assert.deepEqual(
      await manager.baseFor({ repoRoot: repo, previousBranch: 'workbench/gone', previousBaseCommit: head }),
      { base: head, source: 'head' },
      'a branch that is not there',
    )
    assert.deepEqual(
      await manager.baseFor({ repoRoot: repo, previousBranch: null, previousBaseCommit: head }),
      { base: head, source: 'head' },
      'no earlier run at all',
    )
  })
})

test('prepare makes a worktree on the run branch at HEAD and leaves the working tree clean', { skip }, async () => {
  await withWorkspace(async ({ repo, worktreesDir, manager, head, raw, git }) => {
    const result = await manager.prepare({ repoRoot: repo, runId: 'run_1', taskId: 'task-1' })
    assert.deepEqual(result, {
      path: join(worktreesDir, 'run_1'),
      branch: 'workbench/run_1',
      baseCommit: head,
      reused: false,
      setup: null,
    })
    assert.equal(await git.head(result.path), head)
    assert.equal(await readFile(join(result.path, 'a.txt'), 'utf8'), 'one\n')
    assert.equal(await git.branchExists(repo, 'workbench/run_1'), true)
    assert.deepEqual((await git.listWorktrees(repo)).map((worktree) => worktree.branch).sort(), ['main', 'workbench/run_1'])
    assert.equal(raw('status', '--porcelain').out, '', 'the main working tree is untouched')
  })
})

test('prepare starts from the tip of the earlier run when it is given one', { skip }, async () => {
  await withWorkspace(async ({ repo, manager }) => {
    const first = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await writeFile(join(first.path, 'from-run-1.txt'), 'carried over\n')
    const accepted = await manager.commit({ repoRoot: repo, path: first.path, message: 'accepted' })
    const { base } = await manager.baseFor({
      repoRoot: repo,
      previousBranch: 'workbench/run_1',
      previousBaseCommit: first.baseCommit,
    })
    assert.equal(base, accepted.sha)

    const second = await manager.prepare({ repoRoot: repo, runId: 'run_2', base })
    assert.equal(second.baseCommit, accepted.sha)
    assert.equal(await readFile(join(second.path, 'from-run-1.txt'), 'utf8'), 'carried over\n')
  })
})

test('prepare is idempotent: a second call reuses the worktree and does not run setup again', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager }) => {
    const marker = join(root, 'setup-runs')
    process.env.WB_TEST_SETUP_MARKER = marker
    try {
      const setup = 'echo setup >> "$WB_TEST_SETUP_MARKER"'
      const input = { repoRoot: repo, runId: 'run_1', setup, envPassthrough: ['WB_TEST_SETUP_MARKER'] }
      const first = await manager.prepare(input)
      await writeFile(join(first.path, 'work-in-progress.txt'), 'still here\n')

      const second = await manager.prepare(input)
      assert.equal(second.path, first.path)
      assert.equal(second.branch, first.branch)
      assert.equal(second.baseCommit, first.baseCommit)
      assert.equal(second.reused, true)
      assert.equal(second.setup, null, 'the script that set this worktree up is not run over it again')
      assert.equal(await readFile(marker, 'utf8'), 'setup\n')
      assert.equal(await readFile(join(first.path, 'work-in-progress.txt'), 'utf8'), 'still here\n', 'nothing was checked out over the work')

      // A caller that knows the script never finished asks for it again.
      const again = await manager.prepare({ ...input, setupAgain: true })
      assert.deepEqual(again.setup, { ok: true, code: 0, durationMs: again.setup.durationMs })
      assert.equal(await readFile(marker, 'utf8'), 'setup\nsetup\n')

      // A worktree that is gone is created from the top, and that runs the script.
      await rm(first.path, { recursive: true, force: true })
      const fresh = await manager.prepare(input)
      assert.equal(fresh.reused, false)
      assert.deepEqual(fresh.setup, { ok: true, code: 0, durationMs: fresh.setup.durationMs })
      assert.equal(await readFile(marker, 'utf8'), 'setup\nsetup\nsetup\n')
    } finally {
      delete process.env.WB_TEST_SETUP_MARKER
    }
  })
})

test('prepare recovers from a create that died before git registered anything', { skip }, async () => {
  await withWorkspace(async ({ repo, worktreesDir, manager, head, git }) => {
    const path = join(worktreesDir, 'run_1')
    await mkdir(join(path, 'half'), { recursive: true })
    await writeFile(join(path, 'half', 'made.txt'), 'left behind\n')

    const result = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    assert.equal(result.reused, false)
    assert.equal(result.baseCommit, head)
    assert.equal(existsSync(join(path, 'half')), false, 'the leftover directory was deleted')
    assert.equal(await readFile(join(path, 'a.txt'), 'utf8'), 'one\n')
    assert.equal((await git.listWorktrees(repo)).some((worktree) => worktree.branch === 'workbench/run_1'), true)
  })
})

test('prepare recovers from a registration whose directory is gone', { skip }, async () => {
  await withWorkspace(async ({ repo, worktreesDir, manager, head, git }) => {
    const first = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await rm(first.path, { recursive: true, force: true })

    const second = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    assert.equal(second.reused, false)
    assert.equal(second.baseCommit, head)
    assert.equal(await git.head(second.path), head)
    assert.equal(existsSync(join(worktreesDir, 'run_1')), true)
  })
})

test('prepare refuses what is not a repository root with at least one commit', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, rawAt }) => {
    const plain = join(root, 'plain')
    await mkdir(plain)
    await mkdir(join(repo, 'src'))
    const unborn = join(root, 'unborn')
    await mkdir(unborn)
    rawAt(unborn)('init', '-q')

    await assert.rejects(manager.prepare({ repoRoot: plain, runId: 'run_1' }), isWorkspaceError('NOT_A_REPO'))
    await assert.rejects(manager.prepare({ repoRoot: join(repo, 'src'), runId: 'run_1' }), isWorkspaceError('NOT_A_REPO'))
    await assert.rejects(manager.prepare({ repoRoot: join(root, 'missing'), runId: 'run_1' }), isWorkspaceError('NOT_A_REPO'))
    await assert.rejects(manager.prepare({ repoRoot: unborn, runId: 'run_1' }), isWorkspaceError('NO_COMMITS'))
    await assert.rejects(manager.baseFor({ repoRoot: plain }), isWorkspaceError('NOT_A_REPO'))
    await assert.rejects(manager.baseFor({ repoRoot: unborn }), isWorkspaceError('NO_COMMITS'))
  })
})

test('a git failure while preparing is a WorkspaceError that carries the GitError', { skip }, async () => {
  await withWorkspace(async ({ repo, manager }) => {
    await assert.rejects(manager.prepare({ repoRoot: repo, runId: 'run_1' }), (error) => {
      assert.ok(error instanceof WorkspaceError)
      assert.equal(error.code, 'GIT')
      assert.ok(error.cause instanceof GitError)
      assert.equal(error.cause.code, 'ENOENT')
      return true
    })
  }, { manager: { git: createGit({ gitPath: '/no/such/git' }) } })
})

test('a setup script sees the run, not the workbench process, and writes into the worktree', { skip }, async () => {
  await withWorkspace(async ({ repo, worktreesDir, manager, raw }) => {
    process.env.WB_TEST_FAKE_KEY = 'x'
    try {
      const setup = [
        'sh -c \'echo "[${WB_TEST_FAKE_KEY:-}]" > secret.txt\'',
        'printf "%s\\n%s\\n%s\\n%s\\n" "$WORKBENCH_TASK_ID" "$WORKBENCH_RUN_ID" "$WORKBENCH_WORKTREE" "$WORKBENCH_BRANCH" > run.txt',
        'echo made > made.txt',
        'echo hello from setup',
        'echo and a warning >&2',
      ].join('\n')
      const chunks = []
      const result = await manager.prepare({
        repoRoot: repo,
        runId: 'run_1',
        taskId: 'task-1',
        setup,
        onOutput: (chunk) => chunks.push(chunk),
      })
      assert.deepEqual(result.setup, { ok: true, code: 0, durationMs: result.setup.durationMs })
      assert.equal(await readFile(join(result.path, 'secret.txt'), 'utf8'), '[]\n', 'the marker must not reach the script')
      assert.equal(
        await readFile(join(result.path, 'run.txt'), 'utf8'),
        `task-1\nrun_1\n${join(worktreesDir, 'run_1')}\nworkbench/run_1\n`,
      )
      assert.equal(await readFile(join(result.path, 'made.txt'), 'utf8'), 'made\n')
      const text = chunks.map((chunk) => chunk.text).join('')
      assert.match(text, /hello from setup/)
      assert.match(text, /and a warning/)
      assert.ok(chunks.every((chunk) => chunk.stream === 'stdout' || chunk.stream === 'stderr'))
      assert.equal(raw('status', '--porcelain').out, '', 'the main working tree is still clean')
    } finally {
      delete process.env.WB_TEST_FAKE_KEY
    }
  })
})

test('a setup script that fails is reported and leaves the worktree in place', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, git, raw }) => {
    const result = await manager.prepare({ repoRoot: repo, runId: 'run_1', setup: 'echo "cannot install" >&2; exit 3' })
    assert.deepEqual(result.setup, {
      ok: false,
      code: 3,
      signal: null,
      timedOut: false,
      durationMs: result.setup.durationMs,
    })
    assert.equal(existsSync(result.path), true)
    assert.equal(await git.head(result.path), result.baseCommit)
    assert.equal(raw('status', '--porcelain').out, '')
  })
})

test('a setup script that outruns its timeout is reported as timed out', { skip }, async () => {
  await withWorkspace(async ({ repo, manager }) => {
    const result = await manager.prepare({ repoRoot: repo, runId: 'run_1', setup: 'exec sleep 30' })
    assert.equal(result.setup.ok, false)
    assert.equal(result.setup.timedOut, true)
    assert.equal(result.setup.signal, 'SIGTERM')
    assert.equal(existsSync(result.path), true)
  }, { manager: { scriptTimeoutMs: 300 } })
})

test('commit puts one commit on the run branch and leaves the worktree clean', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, raw, git, head }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await writeFile(join(workspace.path, 'a.txt'), 'changed\n')
    await writeFile(join(workspace.path, 'new.txt'), 'new\n')

    const committed = await manager.commit({ repoRoot: repo, path: workspace.path, message: 'workbench: run_1' })
    assert.deepEqual(committed, { sha: committed.sha, message: 'workbench: run_1' })
    assert.match(committed.sha, /^[0-9a-f]{40}$/)
    assert.equal(raw('log', '-1', '--format=%s', 'workbench/run_1').out.trim(), 'workbench: run_1')
    assert.equal(raw('rev-parse', 'workbench/run_1~1').out.trim(), head, 'one commit on top of the base')
    assert.equal(raw('log', '--format=%H', 'workbench/run_1').out.trim().split('\n').length, 2)
    assert.deepEqual(await manager.summarize(workspace.path), { changedFiles: 0, files: [] })
    assert.equal(raw('status', '--porcelain').out, '', 'the main working tree is clean')
    assert.equal(await git.head(repo), head, 'the main branch did not move')

    const again = await manager.commit({ repoRoot: repo, path: workspace.path, message: 'nothing left to say' })
    assert.deepEqual(again, { sha: null, reason: 'no_changes' })
  })
})

test('a commit a hook refuses is a retryable failure, and nothing is committed', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, raw }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\necho "hook says no" >&2\nexit 1\n')
    await chmod(hook, 0o755)
    await writeFile(join(workspace.path, 'a.txt'), 'changed\n')

    await assert.rejects(manager.commit({ repoRoot: repo, path: workspace.path, message: 'refused' }), (error) => {
      assert.ok(error instanceof WorkspaceError)
      assert.equal(error.code, 'GIT')
      assert.match(error.message, /hook says no/, 'the words git said are in the message')
      assert.ok(error.cause instanceof GitError)
      return true
    })
    assert.equal(raw('log', '--format=%s', 'workbench/run_1').out.trim(), 'base')
    assert.equal((await manager.summarize(workspace.path)).changedFiles, 1, 'the change is still there to retry')
  })
})

test('a commit is refused when the worktree is no longer the reviewed tree', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, raw, git, head }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await writeFile(join(workspace.path, 'a.txt'), 'reviewed\n')
    const reviewed = await manager.diff({ path: workspace.path, base: workspace.baseCommit, branch: workspace.branch })
    assert.match(reviewed.tree, /^[0-9a-f]{40}$/)

    // The same files are the same tree, whatever the worktree's own index says.
    const committed = await manager.commit({
      repoRoot: repo, path: workspace.path, message: 'reviewed', expectedTree: reviewed.tree,
    })
    assert.match(committed.sha, /^[0-9a-f]{40}$/)
    assert.equal(raw('rev-parse', `${committed.sha}^{tree}`).out.trim(), reviewed.tree)

    // A second run: the diff is taken, then something changes the worktree
    // behind the review's back.
    const other = await manager.prepare({ repoRoot: repo, runId: 'run_2' })
    await writeFile(join(other.path, 'a.txt'), 'reviewed\n')
    const snapshot = await manager.diff({ path: other.path, base: other.baseCommit, branch: other.branch })
    await writeFile(join(other.path, 'sneaked-in.txt'), 'not reviewed\n')

    await assert.rejects(
      manager.commit({ repoRoot: repo, path: other.path, message: 'refused', expectedTree: snapshot.tree }),
      (error) => {
        assert.ok(error instanceof WorkspaceError)
        assert.equal(error.code, 'TREE_CHANGED')
        assert.match(error.message, /changed after the review/)
        return true
      },
    )
    assert.equal(raw('log', '--format=%s', 'workbench/run_2').out.trim(), 'base', 'nothing was committed')
    assert.equal(raw('status', '--porcelain').out, '', 'the main working tree is clean')
    assert.deepEqual([...(await manager.summarize(other.path)).files].sort(), [' M a.txt', '?? sneaked-in.txt'].sort())
    assert.equal(await git.head(repo), head, 'the main branch did not move')

    // Putting the worktree back to what was reviewed makes the commit go through.
    await rm(join(other.path, 'sneaked-in.txt'))
    const fixed = await manager.commit({
      repoRoot: repo, path: other.path, message: 'reviewed', expectedTree: snapshot.tree,
    })
    assert.match(fixed.sha, /^[0-9a-f]{40}$/)
    assert.equal(raw('rev-parse', `${fixed.sha}^{tree}`).out.trim(), snapshot.tree)
  })
})

test('cleanup removes the worktree, keeps the branch and runs the cleanup script', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, git }) => {
    const marker = join(root, 'cleanup-ran')
    process.env.WB_TEST_CLEANUP_MARKER = marker
    try {
      const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
      await writeFile(join(workspace.path, 'a.txt'), 'changed\n')
      const chunks = []
      const result = await manager.cleanup({
        repoRoot: repo,
        path: workspace.path,
        taskId: 'task-1',
        runId: 'run_1',
        cleanupScript: 'echo "$WORKBENCH_RUN_ID" > "$WB_TEST_CLEANUP_MARKER"; echo cleaning up',
        envPassthrough: ['WB_TEST_CLEANUP_MARKER'],
        onOutput: (chunk) => chunks.push(chunk),
      })
      assert.deepEqual(result, { removed: true, script: { ok: true, code: 0, durationMs: result.script.durationMs } })
      assert.equal(existsSync(workspace.path), false)
      assert.equal(await git.branchExists(repo, 'workbench/run_1'), true, 'the branch is kept')
      assert.deepEqual((await git.listWorktrees(repo)).map((worktree) => worktree.branch), ['main'])
      assert.equal(await readFile(marker, 'utf8'), 'run_1\n')
      assert.match(chunks.map((chunk) => chunk.text).join(''), /cleaning up/)
    } finally {
      delete process.env.WB_TEST_CLEANUP_MARKER
    }
  })
})

test('a cleanup script that fails is recorded and does not stop the removal', { skip }, async () => {
  await withWorkspace(async ({ repo, manager }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    const result = await manager.cleanup({
      repoRoot: repo,
      path: workspace.path,
      taskId: 'task-1',
      runId: 'run_1',
      cleanupScript: 'echo "could not clean" >&2; exit 7',
    })
    assert.deepEqual(result.script, {
      ok: false,
      code: 7,
      signal: null,
      timedOut: false,
      durationMs: result.script.durationMs,
    })
    assert.equal(result.removed, true)
    assert.equal(existsSync(workspace.path), false)
  })
})

test('cleanup of something that is already gone removes nothing and runs nothing', { skip }, async () => {
  await withWorkspace(async ({ repo, manager }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    const input = { repoRoot: repo, path: workspace.path, taskId: 'task-1', runId: 'run_1', cleanupScript: 'echo never' }
    await manager.cleanup(input)
    assert.deepEqual(await manager.cleanup(input), { removed: false, script: null })
  })
})

test('cleanup deletes a leftover directory under worktreesDir that git never registered', { skip }, async () => {
  await withWorkspace(async ({ repo, worktreesDir, manager }) => {
    const leftover = join(worktreesDir, 'run_1')
    await mkdir(leftover)
    await writeFile(join(leftover, 'half-made.txt'), 'no registration\n')
    const result = await manager.cleanup({ repoRoot: repo, path: leftover, taskId: 'task-1', runId: 'run_1' })
    assert.deepEqual(result, { removed: true, script: null })
    assert.equal(existsSync(leftover), false)
  })
})

test('cleanup leaves a directory that is not under worktreesDir alone', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager }) => {
    const outside = join(root, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'not-ours.txt'), 'keep me\n')
    const result = await manager.cleanup({ repoRoot: repo, path: outside, taskId: 'task-1', runId: 'run_1' })
    assert.deepEqual(result, { removed: false, script: null })
    assert.equal(await readFile(join(outside, 'not-ours.txt'), 'utf8'), 'keep me\n')
  })
})

test('summarize counts what changed, one entry per status line', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, rawAt }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    assert.deepEqual(await manager.summarize(workspace.path), { changedFiles: 0, files: [] })

    await writeFile(join(workspace.path, 'a.txt'), 'changed\n')
    await writeFile(join(workspace.path, 'staged.txt'), 'staged\n')
    rawAt(workspace.path)('add', 'staged.txt')
    await mkdir(join(workspace.path, 'new'), { recursive: true })
    await writeFile(join(workspace.path, 'new', 'file.txt'), 'new\n')

    const summary = await manager.summarize(workspace.path)
    assert.equal(summary.changedFiles, 3)
    assert.deepEqual([...summary.files].sort(), [' M a.txt', 'A  staged.txt', '?? new/file.txt'].sort())
  })
})

test('diff is the review document plus the raw patch', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, head }) => {
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await writeFile(join(workspace.path, 'a.txt'), 'changed\n')
    await writeFile(join(workspace.path, 'added.txt'), 'added\n')
    await rm(join(workspace.path, 'keep.txt'))

    const { document, patch, tree } = await manager.diff({
      path: workspace.path,
      base: workspace.baseCommit,
      branch: workspace.branch,
    })
    assert.equal(document.base, workspace.baseCommit)
    assert.equal(document.branch, 'workbench/run_1')
    assert.match(tree, /^[0-9a-f]{40}$/)
    assert.equal(document.tree, tree, 'the document names the tree a commit of it would have')
    assert.match(document.generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.deepEqual(document.files.map((file) => [file.path, file.status, file.additions, file.deletions]), [
      ['a.txt', 'M', 1, 1],
      ['added.txt', 'A', 1, 0],
      ['keep.txt', 'D', 0, 1],
    ])
    assert.deepEqual(document.stats, { files: 3, additions: 2, deletions: 2 })
    assert.match(patch, /^diff --git a\/a\.txt b\/a\.txt$/m)
    assert.match(patch, /^\+added$/m)

    // Nothing changed is an empty document, not a missing one.
    const untouched = await manager.prepare({ repoRoot: repo, runId: 'run_2' })
    const empty = await manager.diff({ path: untouched.path, base: untouched.baseCommit, branch: untouched.branch })
    assert.deepEqual(empty.document.files, [])
    assert.deepEqual(empty.document.stats, { files: 0, additions: 0, deletions: 0 })
    assert.equal(empty.patch, '')
    assert.equal(empty.tree, empty.document.tree)

    // A snapshot that cannot be taken is the caller's to record, so the GitError
    // is not dressed up as anything else.
    const plain = join(root, 'plain')
    await mkdir(plain)
    await assert.rejects(manager.diff({ path: plain, base: head, branch: 'workbench/run_1' }), (error) => {
      assert.ok(error instanceof GitError)
      return true
    })
  })
})

test('carry puts what another worktree left uncommitted into this one, and nothing at all when it does not fit', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, head, raw, rawAt }) => {
    const first = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await writeFile(join(first.path, 'a.txt'), 'changed\n')
    await writeFile(join(first.path, 'added.txt'), 'added\n')
    await rm(join(first.path, 'keep.txt'))

    // A worktree with nothing of its own takes all of it — as changes of its
    // own, none of them staged and none of them committed.
    const second = await manager.prepare({ repoRoot: repo, runId: 'run_2' })
    assert.deepEqual(
      await manager.carry({ repoRoot: repo, from: first.path, fromBase: first.baseCommit, to: second.path }),
      { carried: true, files: 3, reason: null, detail: null },
    )
    assert.equal(await readFile(join(second.path, 'a.txt'), 'utf8'), 'changed\n')
    assert.equal(await readFile(join(second.path, 'added.txt'), 'utf8'), 'added\n')
    assert.equal(existsSync(join(second.path, 'keep.txt')), false)
    assert.deepEqual(
      rawAt(second.path)('status', '--porcelain', '-uall').out.split('\n').filter((line) => line !== '').sort(),
      [' M a.txt', ' D keep.txt', '?? added.txt'].sort(),
    )
    assert.equal(rawAt(second.path)('diff', '--cached', '--name-only').out, '', 'nothing is staged')
    assert.equal(rawAt(second.path)('rev-parse', 'HEAD').out.trim(), head, 'nothing is committed')

    // The worktree it came from keeps what it had.
    assert.equal(await readFile(join(first.path, 'a.txt'), 'utf8'), 'changed\n')
    assert.equal(existsSync(join(first.path, 'added.txt')), true)
    assert.equal(existsSync(join(first.path, 'keep.txt')), false)

    // What a worktree took over is its own: a carry out of it carries that too.
    const third = await manager.prepare({ repoRoot: repo, runId: 'run_3' })
    assert.deepEqual(
      await manager.carry({ repoRoot: repo, from: second.path, fromBase: second.baseCommit, to: third.path }),
      { carried: true, files: 3, reason: null, detail: null },
    )
    assert.equal(await readFile(join(third.path, 'a.txt'), 'utf8'), 'changed\n')

    // Nothing to carry is an answer, not a failure.
    const clean = await manager.prepare({ repoRoot: repo, runId: 'run_4' })
    assert.deepEqual(
      await manager.carry({ repoRoot: repo, from: clean.path, fromBase: clean.baseCommit, to: third.path }),
      { carried: false, files: 0, reason: 'nothing', detail: null },
    )

    // A base that has moved under the changes: none of it is applied, and the
    // worktree is the clean base.
    await writeFile(join(repo, 'a.txt'), 'moved on\n')
    raw('add', '-A')
    raw('commit', '-q', '--no-verify', '-m', 'moved on')
    const moved = raw('rev-parse', 'HEAD').out.trim()
    const later = await manager.prepare({ repoRoot: repo, runId: 'run_5', base: moved })
    const conflict = await manager.carry({ repoRoot: repo, from: first.path, fromBase: first.baseCommit, to: later.path })
    assert.equal(conflict.carried, false)
    assert.equal(conflict.files, 3)
    assert.equal(conflict.reason, 'conflict')
    assert.equal(typeof conflict.detail, 'string')
    assert.notEqual(conflict.detail, '')
    assert.equal(await readFile(join(later.path, 'a.txt'), 'utf8'), 'moved on\n')
    assert.equal(existsSync(join(later.path, 'added.txt')), false)
    assert.equal(existsSync(join(later.path, 'keep.txt')), true)
    assert.equal(rawAt(later.path)('status', '--porcelain').out, '')

    // A worktree that cannot be read is reported, not thrown.
    const plain = join(root, 'plain')
    await mkdir(plain)
    const unreadable = await manager.carry({ repoRoot: repo, from: plain, fromBase: head, to: later.path })
    assert.equal(unreadable.carried, false)
    assert.equal(unreadable.files, 0)
    assert.equal(unreadable.reason, 'unreadable')
    assert.equal(typeof unreadable.detail, 'string')
    assert.equal(rawAt(later.path)('status', '--porcelain').out, '')
  })
})

test('sweep removes what no row knows about, reports what a row still claims, and touches nothing else', { skip }, async () => {
  await withWorkspace(async ({ root, repo, worktreesDir, manager, git, head, warnings }) => {
    const kept = await manager.prepare({ repoRoot: repo, runId: 'kept' })
    const orphan = await manager.prepare({ repoRoot: repo, runId: 'orphan' })
    const outside = join(root, 'outside')
    await git.addWorktree(repo, { path: outside, branch: 'workbench/outside', base: head })

    const stray = join(worktreesDir, 'stray')
    await mkdir(stray)
    await writeFile(join(stray, 'accepted-but-uncommitted.txt'), 'do not delete\n')
    const leftover = join(worktreesDir, 'leftover')
    await mkdir(leftover)
    await writeFile(join(leftover, 'half-made.txt'), 'no row was ever written\n')

    const result = await manager.sweep({
      repoRoots: [repo, repo],
      registered: [{ repoRoot: repo, path: kept.path }, { repoRoot: repo, path: stray }],
    })
    assert.deepEqual(result.removed, [orphan.path])
    assert.deepEqual(result.pruned, [repo], 'the root is swept once however often it is named')
    assert.deepEqual([...result.strays].sort(), [stray, leftover].sort())
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /no run claims it and git has no worktree registered for it/)

    assert.equal(existsSync(orphan.path), false)
    // No row and no registration: it could be a worktree in the middle of
    // being created, so it is reported and left where it is.
    assert.equal(existsSync(leftover), true)
    assert.equal(await readFile(join(leftover, 'half-made.txt'), 'utf8'), 'no row was ever written\n')
    assert.equal(await readFile(join(stray, 'accepted-but-uncommitted.txt'), 'utf8'), 'do not delete\n')
    assert.equal(existsSync(kept.path), true)
    assert.equal(await git.head(kept.path), head)
    assert.equal(existsSync(outside), true, 'a worktree outside worktreesDir is not the workbench\'s')
    assert.deepEqual(
      (await git.listWorktrees(repo)).map((worktree) => worktree.branch).sort(),
      ['main', 'workbench/kept', 'workbench/outside'],
    )
  })
})

test('sweep keeps an orphan with uncommitted changes and a working tree no row claims', { skip }, async () => {
  await withWorkspace(async ({ root, repo, worktreesDir, manager, git, warnings, rawAt }) => {
    const dirty = await manager.prepare({ repoRoot: repo, runId: 'dirty' })
    await writeFile(join(dirty.path, 'a.txt'), 'changed\n')
    const clean = await manager.prepare({ repoRoot: repo, runId: 'clean' })

    // A worktree of a repository the sweep was not asked about: nothing to ask
    // whether it is clean, and no row to say whose it is.
    const other = join(root, 'other')
    await mkdir(other)
    const otherGit = rawAt(other)
    otherGit('init', '-q')
    otherGit('config', 'user.name', 'Fixture')
    otherGit('config', 'user.email', 'fixture@localhost')
    await writeFile(join(other, 'a.txt'), 'one\n')
    otherGit('add', '-A')
    otherGit('commit', '-q', '--no-verify', '-m', 'base')
    const elsewhere = join(worktreesDir, 'elsewhere')
    await git.addWorktree(other, { path: elsewhere, branch: 'workbench/elsewhere', base: await git.head(other) })

    const leftover = join(worktreesDir, 'leftover')
    await mkdir(leftover)
    await writeFile(join(leftover, 'half-made.txt'), 'no row was ever written\n')

    const result = await manager.sweep({ repoRoots: [repo], registered: [] })
    assert.deepEqual(result.removed, [clean.path])
    assert.deepEqual([...result.strays].sort(), [dirty.path, elsewhere, leftover].sort())
    assert.equal(existsSync(clean.path), false)
    assert.equal(existsSync(leftover), true, 'no row and no registration: reported, never deleted')
    assert.equal(await readFile(join(dirty.path, 'a.txt'), 'utf8'), 'changed\n')
    assert.equal(existsSync(elsewhere), true)
    assert.equal(warnings.length, 3)
    assert.match(warnings[0], /uncommitted changes/)
    assert.ok(warnings.some((warning) => /working tree that no run claims/.test(warning)))
    assert.ok(warnings.some((warning) => /no run claims it and git has no worktree registered for it/.test(warning)))
    // The branch a dirty orphan was on is untouched too.
    assert.ok((await git.listWorktrees(repo)).some((worktree) => worktree.branch === 'workbench/dirty'))
  })
})

test('sweep prunes a registration whose directory is gone', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, git, head }) => {
    const stale = join(root, 'stale')
    await git.addWorktree(repo, { path: stale, branch: 'workbench/stale', base: head })
    await rm(stale, { recursive: true, force: true })
    assert.equal((await git.listWorktrees(repo)).length, 2)

    assert.deepEqual(await manager.sweep({ repoRoots: [repo], registered: [] }), { removed: [], pruned: [repo], strays: [] })
    assert.deepEqual((await git.listWorktrees(repo)).map((worktree) => worktree.branch), ['main'])
  })
})

test('sweep warns about a root it cannot sweep and carries on with the others', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, warnings }) => {
    const orphan = await manager.prepare({ repoRoot: repo, runId: 'orphan' })
    const broken = join(root, 'not-a-repo')
    await mkdir(broken)

    const result = await manager.sweep({ repoRoots: [broken, repo], registered: [] })
    assert.deepEqual(result.removed, [orphan.path])
    assert.deepEqual(result.pruned, [repo])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /not-a-repo/)
  })
})

test('sweep on an install that has never made a worktree does nothing', { skip }, async () => {
  await withWorkspace(async ({ root, repo, git }) => {
    const manager = createWorkspaceManager({ worktreesDir: join(root, 'never-created'), git })
    const result = await manager.sweep({ repoRoots: [repo], registered: [] })
    assert.deepEqual(result, { removed: [], pruned: [repo], strays: [] })
  })
})

test('a released manager refuses new work and waits for what is running', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, git, head }) => {
    const gate = join(root, 'gate')
    process.env.WB_TEST_GATE = gate
    try {
      const slow = manager.prepare({
        repoRoot: repo,
        runId: 'slow',
        setup: 'while [ ! -e "$WB_TEST_GATE" ]; do sleep 0.02; done',
        envPassthrough: ['WB_TEST_GATE'],
      })
      // Released while the first prepare is still running its setup script.
      const releasing = manager.dispose()
      await assert.rejects(manager.prepare({ repoRoot: repo, runId: 'next' }), (error) => {
        assert.equal(error.code, 'RELEASED')
        assert.match(error.message, /prepare is refused/)
        return true
      })

      await writeFile(gate, 'open\n')
      const prepared = await slow
      assert.equal(prepared.baseCommit, head)
      await releasing
      assert.ok((await git.listWorktrees(repo)).some((worktree) => worktree.branch === 'workbench/slow'))

      await assert.rejects(manager.sweep({ repoRoots: [repo], registered: [] }), { code: 'RELEASED' })
      await manager.dispose()
    } finally {
      delete process.env.WB_TEST_GATE
    }
  })
})

test('two prepares for one repository take turns and both succeed', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, raw, git, head }) => {
    const [first, second] = await Promise.all([
      manager.prepare({ repoRoot: repo, runId: 'run_a' }),
      manager.prepare({ repoRoot: repo, runId: 'run_b' }),
    ])
    assert.notEqual(first.path, second.path)
    assert.equal(first.baseCommit, head)
    assert.equal(second.baseCommit, head)
    assert.deepEqual(
      (await git.listWorktrees(repo)).map((worktree) => worktree.branch).sort(),
      ['main', 'workbench/run_a', 'workbench/run_b'],
    )
    assert.equal(raw('status', '--porcelain').out, '')

    // The same run id twice at once: one creates the worktree, the other finds it.
    const [created, found] = await Promise.all([
      manager.prepare({ repoRoot: repo, runId: 'run_c' }),
      manager.prepare({ repoRoot: repo, runId: 'run_c' }),
    ])
    assert.deepEqual([created.reused, found.reused].sort(), [false, true])
    assert.equal(created.path, found.path)
  })
})

test('prepares for different repositories do not wait for each other', { skip }, async () => {
  await withWorkspace(async ({ root, repo, manager, rawAt }) => {
    const other = join(root, 'other')
    await mkdir(other)
    const otherGit = rawAt(other)
    otherGit('init', '-q')
    otherGit('config', 'user.name', 'Fixture')
    otherGit('config', 'user.email', 'fixture@localhost')
    await writeFile(join(other, 'a.txt'), 'one\n')
    otherGit('add', '-A')
    otherGit('commit', '-q', '--no-verify', '-m', 'base')

    // The slow run's setup script does not end until the test opens the gate,
    // and the test only opens the gate once the quick run is done. So the quick
    // run finishing is proof on its own that it was not held behind the slow
    // one; with one queue for every repository this line would never return.
    // The gate decides the order, not a clock, so how fast the machine is does
    // not matter. The watchdog only opens the gate when the quick run is still
    // stuck after 30 s: a regression then fails on the log below instead of
    // hanging the suite.
    const log = join(root, 'setup.log')
    const gate = join(root, 'gate')
    process.env.WB_TEST_SETUP_LOG = log
    process.env.WB_TEST_GATE = gate
    try {
      const watchdog = setTimeout(() => { writeFile(gate, '').catch(() => {}) }, 30_000)
      watchdog.unref()
      const slow = manager.prepare({
        repoRoot: repo,
        runId: 'slow',
        setup: 'echo "slow start" >> "$WB_TEST_SETUP_LOG"; while [ ! -e "$WB_TEST_GATE" ]; do sleep 0.02; done; echo "slow end" >> "$WB_TEST_SETUP_LOG"',
        envPassthrough: ['WB_TEST_SETUP_LOG', 'WB_TEST_GATE'],
      })
      const quick = manager.prepare({
        repoRoot: other,
        runId: 'quick',
        setup: 'echo "quick end" >> "$WB_TEST_SETUP_LOG"',
        envPassthrough: ['WB_TEST_SETUP_LOG'],
      })
      let failure = null
      try {
        const finished = await quick
        assert.equal(finished.setup.ok, true)
      } catch (error) {
        failure = error
      } finally {
        // The slow script is released whatever happened to the quick one: a
        // gated setup script left polling would keep the process alive.
        clearTimeout(watchdog)
        await writeFile(gate, '')
      }
      await slow.catch(() => {})
      if (failure !== null) throw failure
      const lines = (await readFile(log, 'utf8')).trim().split('\n')
      assert.ok(lines.indexOf('quick end') < lines.indexOf('slow end'), `the quick run finished first: ${lines.join(', ')}`)
    } finally {
      delete process.env.WB_TEST_SETUP_LOG
      delete process.env.WB_TEST_GATE
    }
  })
})

test('merge brings a run branch into the checked-out branch, and only when nothing can be lost', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, raw }) => {
    const command = `git -C ${repo} merge workbench/run_1`
    const workspace = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    await writeFile(join(workspace.path, 'a.txt'), 'two\n')
    const first = await manager.commit({ repoRoot: repo, path: workspace.path, message: 'workbench: run 1' })
    assert.match(first.sha, /^[0-9a-f]{40}$/)

    // A tree with changes of its own is refused: a merge could overwrite them.
    await writeFile(join(repo, 'keep.txt'), 'mine\n')
    assert.deepEqual(await manager.merge({ repoRoot: repo, runId: 'run_1', title: 'A change' }), {
      merged: false, reason: 'dirty', into: 'main', files: 1, branch: 'workbench/run_1', command,
    })
    await writeFile(join(repo, 'keep.txt'), 'keep\n')

    // A detached HEAD names no branch to move, and a run with no branch has nothing to merge.
    raw('checkout', '-q', '--detach', 'HEAD')
    assert.equal((await manager.merge({ repoRoot: repo, runId: 'run_1' })).reason, 'detached')
    raw('checkout', '-q', 'main')
    assert.equal((await manager.merge({ repoRoot: repo, runId: 'run_9' })).reason, 'no_branch')

    // The branch is a descendant of main: a fast-forward, and nothing else moves.
    assert.deepEqual(await manager.merge({ repoRoot: repo, runId: 'run_1', title: 'A change' }), {
      merged: true, into: 'main', strategy: 'fast-forward', sha: first.sha, branch: 'workbench/run_1', command,
    })
    assert.equal(raw('rev-parse', 'HEAD').out.trim(), first.sha)
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'two\n')
    assert.equal(raw('status', '--porcelain').out, '')
    assert.equal((await manager.merge({ repoRoot: repo, runId: 'run_1' })).reason, 'already_merged')

    // Main has moved on, in a file the next run did not touch: a merge commit.
    const second = await manager.prepare({ repoRoot: repo, runId: 'run_2' })
    await writeFile(join(second.path, 'b.txt'), 'new\n')
    await manager.commit({ repoRoot: repo, path: second.path, message: 'workbench: run 2' })
    await writeFile(join(repo, 'keep.txt'), 'keep, changed on main\n')
    raw('add', '-A')
    raw('commit', '-q', '--no-verify', '-m', 'on main')
    const merged = await manager.merge({ repoRoot: repo, runId: 'run_2', title: 'A change' })
    assert.equal(merged.merged, true)
    assert.equal(merged.strategy, 'merge-commit')
    assert.equal(raw('rev-parse', 'HEAD').out.trim(), merged.sha)
    assert.equal(raw('rev-list', '--parents', '-n', '1', 'HEAD').out.trim().split(' ').length, 3)
    assert.equal(raw('log', '-1', '--format=%s').out.trim(), 'workbench: merge A change (run run_2)')
    assert.equal(await readFile(join(repo, 'b.txt'), 'utf8'), 'new\n')
    assert.equal(await readFile(join(repo, 'keep.txt'), 'utf8'), 'keep, changed on main\n')

    // A merge somebody started by hand is not interrupted.
    const third = await manager.prepare({ repoRoot: repo, runId: 'run_3' })
    await writeFile(join(third.path, 'a.txt'), 'three\n')
    await manager.commit({ repoRoot: repo, path: third.path, message: 'workbench: run 3' })
    await writeFile(join(repo, 'a.txt'), 'main\n')
    raw('add', '-A')
    raw('commit', '-q', '--no-verify', '-m', 'main edits a.txt')
    assert.notEqual(raw('merge', 'workbench/run_3').code, 0, 'the two sides conflict')
    assert.equal((await manager.merge({ repoRoot: repo, runId: 'run_2' })).reason, 'in_progress')
    raw('merge', '--abort')

    // A conflict is refused, and the tree is left exactly as it was.
    const before = raw('rev-parse', 'HEAD').out.trim()
    const conflict = await manager.merge({ repoRoot: repo, runId: 'run_3' })
    assert.equal(conflict.merged, false)
    assert.equal(conflict.reason, 'refused')
    assert.equal(conflict.midMerge, false)
    assert.match(conflict.detail, /conflict/i)
    assert.equal(raw('rev-parse', 'HEAD').out.trim(), before)
    assert.equal(raw('status', '--porcelain').out, '')
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'main\n')
  })
})

test('a sweep whose listing failed still answers for the rows it was given', async () => {
  // The pass over the rows asks git again for a root's worktrees, with that
  // root's lane already held. Asking through the queue there put the listing
  // behind the task that was waiting for it: the sweep never finished, and
  // the dispatcher behind it never started.
  const root = tempDir('wb-sweep-')
  try {
    const repo = join(root, 'repo')
    const worktreesDir = join(root, 'worktrees')
    const claimed = join(worktreesDir, 'run_1')
    await mkdir(repo)
    await mkdir(claimed, { recursive: true })
    const warnings = []
    const manager = createWorkspaceManager({
      worktreesDir,
      warn: (message) => warnings.push(message),
      git: {
        async listWorktrees() { throw new GitError('not a git repository', { code: 'EXIT' }) },
        async pruneWorktrees() { throw new Error('a root that cannot be listed is not pruned') },
      },
    })
    const swept = await Promise.race([
      manager.sweep({ repoRoots: [repo], registered: [{ repoRoot: repo, path: claimed }] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('the sweep did not finish')), 5000)),
    ])
    assert.deepEqual(swept, { removed: [], pruned: [], strays: [] })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /sweeping .*repo failed/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a sweep tells a row\'s directory from a stray for a root it was not asked to sweep', async () => {
  const root = tempDir('wb-sweep-')
  try {
    const repo = join(root, 'repo')
    const worktreesDir = join(root, 'worktrees')
    const claimed = join(worktreesDir, 'run_1')
    const stray = join(worktreesDir, 'run_2')
    await mkdir(repo)
    await mkdir(claimed, { recursive: true })
    await mkdir(stray)
    // Git answers with the paths it has, which are the resolved ones.
    const claimedReal = await realpath(claimed)
    const strayReal = await realpath(stray)
    let listings = 0
    const manager = createWorkspaceManager({
      worktreesDir,
      git: {
        async listWorktrees() {
          listings += 1
          return [{ path: claimedReal, branch: 'workbench/run_1' }, { path: strayReal, branch: 'workbench/run_2' }]
        },
      },
    })
    const swept = await Promise.race([
      manager.sweep({ repoRoots: [], registered: [{ repoRoot: repo, path: claimed }] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('the sweep did not finish')), 5000)),
    ])
    assert.deepEqual(swept, { removed: [], pruned: [], strays: [stray] })
    assert.equal(listings, 1, 'the root is listed once, for the row that claims a directory')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a sweep that reads the rows when it asks does not remove a worktree prepared since it began', { skip }, async () => {
  await withWorkspace(async ({ repo, manager, git }) => {
    const prepared = await manager.prepare({ repoRoot: repo, runId: 'run_1' })
    let asked = 0
    const registered = () => {
      asked += 1
      // What the sweep was started with, and what the database says once it
      // is at work: the row of a worktree prepared in between.
      return asked === 1 ? [] : [{ repoRoot: repo, path: prepared.path }]
    }
    const result = await manager.sweep({ repoRoots: [repo], registered })
    assert.deepEqual(result, { removed: [], pruned: [repo], strays: [] })
    assert.ok(asked >= 2, 'the rows are read again with the repository locked')
    assert.equal(existsSync(prepared.path), true)
    assert.ok((await git.listWorktrees(repo)).some((worktree) => worktree.branch === 'workbench/run_1'))
  })
})
