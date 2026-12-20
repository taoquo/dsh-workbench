import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parseNameStatus, parseNumstat } from '../src/application/diff.js'
import { GitError, createGit } from '../src/application/git.js'
import { tempDir } from './helpers.js'

// Everything here runs real git in a throwaway repository under the temp
// directory; without git there is nothing to test.
const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
const skip = gitAvailable ? false : 'git --version failed'

/** Variables a shell sets for itself; not something the environment handed it. */
const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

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
 * A throwaway repository with a HOME of its own, so the developer's global git
 * configuration — quotePath, hooks, signing, identity — cannot change a result.
 */
async function withRepo(run, { identity = true } = {}) {
  const root = tempDir('wb-git-')
  try {
    const home = join(root, 'home')
    const xdg = join(root, 'xdg')
    const repo = join(root, 'repo')
    for (const dir of [home, xdg, repo]) await mkdir(dir)
    const env = { HOME: home, XDG_CONFIG_HOME: xdg, GIT_CONFIG_NOSYSTEM: '1' }
    const raw = rawGit(repo, env)
    raw('init', '-q')
    raw('symbolic-ref', 'HEAD', 'refs/heads/main')
    if (identity) {
      raw('config', 'user.name', 'Fixture')
      raw('config', 'user.email', 'fixture@localhost')
    }
    raw('config', 'commit.gpgsign', 'false')
    raw('config', 'core.autocrlf', 'false')
    const write = (name, content) => writeFile(join(repo, name), content)
    await write('a.txt', 'one\n')
    await write('keep.txt', 'keep\n')
    raw('add', '-A')
    // An identity passed on the command line leaves the repository without one.
    raw('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-q', '--no-verify', '-m', 'base')
    const git = createGit({ env })
    return await run({ root, home, repo, realRepo: await realpath(repo), raw, write, git, env })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

async function withTempDir(run) {
  const dir = tempDir('wb-git-')
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** A stand-in for git: an executable shell script that answers whatever the test needs. */
async function fakeGit(dir, name, body) {
  const path = join(dir, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

function dumpedEnv(text) {
  const entries = text.split('\n').filter((line) => line !== '').map((line) => {
    const at = line.indexOf('=')
    return [line.slice(0, at), line.slice(at + 1)]
  })
  return Object.fromEntries(entries.filter(([name]) => !SHELL_OWN.has(name)))
}

const isGitError = (code) => (error) => {
  assert.ok(error instanceof GitError, `expected a GitError, got ${error}`)
  assert.equal(error.code, code)
  return true
}

test('version is the first line git prints', { skip }, async () => {
  assert.match(await createGit().version(), /^git version \d/)
})

test('topLevel and isRepoRoot tell a repository root from a directory inside one and from no repository', { skip }, async () => {
  await withRepo(async ({ root, repo, realRepo, git }) => {
    assert.equal(await git.topLevel(repo), realRepo, 'the path is resolved the way git reports it')
    assert.equal(await git.isRepoRoot(repo), true)

    const inner = join(repo, 'src', 'deep')
    await mkdir(inner, { recursive: true })
    assert.equal(await git.topLevel(inner), realRepo)
    assert.equal(await git.isRepoRoot(inner), false, 'a directory inside a repository is not its root')

    const plain = join(root, 'plain')
    await mkdir(plain)
    assert.equal(await git.topLevel(plain), null)
    assert.equal(await git.isRepoRoot(plain), false)
    assert.equal(await git.topLevel(join(plain, 'missing')), null)
    assert.equal(await git.isRepoRoot(join(plain, 'missing')), false)
    assert.equal(await git.topLevel(join(repo, '.git')), null, 'the git directory is not a work tree')
  })
})

test('head is the full sha of HEAD, and nothing for a branch with no commit', { skip }, async () => {
  await withRepo(async ({ root, repo, raw, git, env }) => {
    const sha = await git.head(repo)
    assert.match(sha, /^[0-9a-f]{40}$/)
    assert.equal(sha, raw('rev-parse', 'HEAD').out.trim())

    const unborn = join(root, 'unborn')
    await mkdir(unborn)
    rawGit(unborn, env)('init', '-q')
    assert.equal(await git.head(unborn), null)

    const plain = join(root, 'plain')
    await mkdir(plain)
    assert.equal(await git.head(plain), null)
  })
})

test('revParse answers with the commit a revision names, or with nothing', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    const head = raw('rev-parse', 'HEAD').out.trim()
    raw('tag', 'v1')
    assert.equal(await git.revParse(repo, 'HEAD'), head)
    assert.equal(await git.revParse(repo, 'refs/heads/main'), head)
    assert.equal(await git.revParse(repo, 'v1'), head, 'a tag is peeled to the commit it points at')
    assert.equal(await git.revParse(repo, 'refs/heads/missing'), null)
    assert.equal(await git.revParse(repo, 'HEAD~1'), null, 'the first commit has no parent')
  })
})

test('branchExists is about branches: a tag of the same name does not count', { skip }, async () => {
  await withRepo(async ({ root, repo, raw, git }) => {
    raw('branch', 'feature')
    raw('tag', 'v1')
    assert.equal(await git.branchExists(repo, 'main'), true)
    assert.equal(await git.branchExists(repo, 'feature'), true)
    assert.equal(await git.branchExists(repo, 'v1'), false)
    assert.equal(await git.branchExists(repo, 'missing'), false)
    assert.equal(await git.branchExists(root, 'main'), false, 'no repository, no branch')
  })
})

test('addWorktree starts a new branch from the base and checks out a branch that already exists', { skip }, async () => {
  await withRepo(async ({ root, repo, raw, git }) => {
    const base = await git.head(repo)
    const first = join(root, 'wt-1')
    assert.deepEqual(await git.addWorktree(repo, { path: first, branch: 'workbench/run_1', base }), { created: true })
    assert.equal(await git.head(first), base)
    assert.equal(await git.branchExists(repo, 'workbench/run_1'), true)

    // A path git already has is answered from the registration: nothing is run,
    // so what else was asked for cannot matter.
    const again = await git.addWorktree(repo, { path: first, branch: 'no-such-branch', base: 'no-such-commit' })
    assert.deepEqual(again, { created: false })
    assert.equal(await git.branchExists(repo, 'no-such-branch'), false)

    // The base only says where a new branch starts; an existing branch is
    // checked out where it is, which here is one commit behind.
    raw('branch', 'older', base)
    await writeFile(join(repo, 'a.txt'), 'two\n')
    raw('add', '-A')
    raw('commit', '-q', '--no-verify', '-m', 'second')
    const second = join(root, 'wt-2')
    const added = await git.addWorktree(repo, { path: second, branch: 'older', base: await git.head(repo) })
    assert.deepEqual(added, { created: true })
    assert.equal(await git.head(second), base)
    assert.equal(await readFile(join(second, 'a.txt'), 'utf8'), 'one\n')
  })
})

test('addWorktree throws with git\'s own words when git refuses the path', { skip }, async () => {
  await withRepo(async ({ root, repo, git }) => {
    const taken = join(root, 'taken')
    await mkdir(taken)
    await writeFile(join(taken, 'x.txt'), 'x\n')
    await assert.rejects(git.addWorktree(repo, { path: taken, branch: 'workbench/run_1', base: await git.head(repo) }), (error) => {
      assert.ok(error instanceof GitError)
      assert.equal(error.code, 'EXIT')
      assert.equal(error.exitCode, 128)
      assert.match(error.stderr, /already exists/)
      assert.match(error.message, /already exists/)
      return true
    })
    assert.equal(existsSync(join(taken, 'x.txt')), true, 'the directory was left as it was')
  })
})

test('listWorktrees reads the main worktree, a branch and a detached checkout', { skip }, async () => {
  await withRepo(async ({ root, repo, realRepo, raw, git }) => {
    const head = await git.head(repo)
    const onBranch = join(root, 'wt-branch')
    const detached = join(root, 'wt-detached')
    await git.addWorktree(repo, { path: onBranch, branch: 'workbench/run_1', base: head })
    raw('worktree', 'add', '--detach', detached, head)

    const byPath = (list) => [...list].sort((left, right) => left.path.localeCompare(right.path))
    assert.deepEqual(byPath(await git.listWorktrees(repo)), byPath([
      { path: realRepo, branch: 'main', head },
      { path: await realpath(onBranch), branch: 'workbench/run_1', head },
      { path: await realpath(detached), branch: null, head },
    ]))
    assert.deepEqual(await git.listWorktrees(join(root, 'plain')), [], 'no repository, no worktrees')
  })
})

test('removeWorktree removes a registered worktree, shrugs at a path it does not have, and drops a registration whose directory is gone', { skip }, async () => {
  await withRepo(async ({ root, repo, realRepo, git }) => {
    const head = await git.head(repo)
    const registered = join(root, 'wt-1')
    await git.addWorktree(repo, { path: registered, branch: 'workbench/run_1', base: head })
    assert.deepEqual(await git.removeWorktree(repo, registered), { removed: true })
    assert.equal(existsSync(registered), false)
    assert.deepEqual((await git.listWorktrees(repo)).map((worktree) => worktree.path), [realRepo])
    assert.equal(await git.branchExists(repo, 'workbench/run_1'), true, 'the branch is kept')

    assert.deepEqual(await git.removeWorktree(repo, join(root, 'never')), { removed: false })

    // Registered, but the directory was deleted behind git's back: the
    // registration goes, and there was nothing left to remove.
    const gone = join(root, 'wt-2')
    await git.addWorktree(repo, { path: gone, branch: 'workbench/run_2', base: head })
    await rm(gone, { recursive: true, force: true })
    assert.deepEqual(await git.removeWorktree(repo, gone), { removed: false })
    assert.deepEqual((await git.listWorktrees(repo)).map((worktree) => worktree.path), [realRepo])
  })
})

test('removeWorktree throws for a worktree git will not let go of', { skip }, async () => {
  await withRepo(async ({ root, repo, raw, git }) => {
    const locked = join(root, 'wt-locked')
    await git.addWorktree(repo, { path: locked, branch: 'workbench/run_1', base: await git.head(repo) })
    raw('worktree', 'lock', locked)
    await assert.rejects(git.removeWorktree(repo, locked), (error) => {
      assert.ok(error instanceof GitError)
      assert.equal(error.code, 'EXIT')
      assert.match(error.stderr, /locked/)
      return true
    })
    assert.equal(existsSync(locked), true)

    // The main worktree is not a worktree to remove.
    await assert.rejects(git.removeWorktree(repo, repo), (error) => {
      assert.ok(error instanceof GitError)
      assert.match(error.stderr, /main working tree/)
      return true
    })
    assert.equal(existsSync(join(repo, 'a.txt')), true)
  })
})

test('statusPorcelain lists modified, staged and untracked files one per line, raw', { skip }, async () => {
  await withRepo(async ({ root, repo, raw, git }) => {
    await writeFile(join(repo, 'a.txt'), 'changed\n')
    await writeFile(join(repo, 'staged.txt'), 'staged\n')
    raw('add', 'staged.txt')
    await mkdir(join(repo, 'new', 'dir'), { recursive: true })
    await writeFile(join(repo, 'new', 'dir', 'file.txt'), 'new\n')
    await writeFile(join(repo, '中文.txt'), 'non-ascii\n')
    await writeFile(join(repo, '.gitignore'), 'ignored.txt\n')
    await writeFile(join(repo, 'ignored.txt'), 'ignored\n')

    const lines = await git.statusPorcelain(repo)
    assert.deepEqual([...lines].sort(), [
      ' M a.txt',
      'A  staged.txt',
      '?? .gitignore',
      '?? new/dir/file.txt',
      '?? 中文.txt',
    ].sort(), 'a file inside a new directory is listed, and a non-ASCII name is not quoted')
    assert.equal(lines.some((line) => line.includes('ignored.txt')), false, 'an ignored file is not a change')
    assert.deepEqual(await git.statusPorcelain(join(root, 'plain')), [])
  })
})

test('diffSnapshot is everything since the base, and leaves the real index alone', { skip }, async () => {
  await withRepo(async ({ repo, raw, git, write }) => {
    await write('.gitignore', 'ignored.txt\n')
    await write('delete.txt', 'doomed\n')
    await write('rename-a.txt', 'alpha\nbeta\ngamma\n')
    await write('bin.dat', Buffer.from([0, 1, 2, 3, 0, 255]))
    raw('add', '-A')
    raw('commit', '-q', '--no-verify', '-m', 'more')
    const base = raw('rev-parse', 'HEAD').out.trim()

    // What an agent does: edit, add, delete, rename, stage a part, leave the
    // rest, and commit a piece of it itself.
    await write('a.txt', 'changed\n')
    await write('added.txt', 'added\n')
    await rm(join(repo, 'delete.txt'))
    await write('rename-b.txt', 'alpha\nBETA\ngamma\n')
    await rm(join(repo, 'rename-a.txt'))
    await write('bin.dat', Buffer.from([0, 1, 2, 3, 0, 254, 7]))
    await write('untracked.txt', 'untracked\n')
    await write('ignored.txt', 'ignored\n')
    await write('agent.txt', 'the agent committed this\n')
    raw('add', 'agent.txt')
    raw('commit', '-q', '--no-verify', '-m', 'agent commit')
    // Something is still in the index but not committed, so the real index has
    // a staged state that a snapshot must not disturb.
    await write('staged.txt', 'staged\n')
    raw('add', 'staged.txt')

    const statusBefore = raw('status', '--porcelain').out
    const quietBefore = raw('diff', '--cached', '--quiet').code
    assert.equal(quietBefore, 1, 'something is staged')

    const snapshot = await git.diffSnapshot(repo, base)

    assert.equal(raw('status', '--porcelain').out, statusBefore, 'the staged state is what it was')
    assert.equal(raw('diff', '--cached', '--quiet').code, quietBefore)
    assert.deepEqual((await readdir(join(repo, '.git'))).filter((name) => name.startsWith('wb-index-')), [])

    const rows = new Map(parseNameStatus(snapshot.nameStatus).map((row) => [row.path, row]))
    assert.deepEqual([...rows.keys()].sort(), [
      'a.txt', 'added.txt', 'agent.txt', 'bin.dat', 'delete.txt', 'rename-b.txt', 'staged.txt', 'untracked.txt',
    ])
    assert.equal(rows.get('a.txt').status, 'M')
    assert.equal(rows.get('added.txt').status, 'A')
    assert.equal(rows.get('delete.txt').status, 'D')
    assert.equal(rows.get('staged.txt').status, 'A', 'a staged file is part of the change')
    assert.equal(rows.get('untracked.txt').status, 'A', 'so is an untracked one')
    assert.equal(rows.get('agent.txt').status, 'A', 'and so is a commit the agent made itself')
    assert.deepEqual([rows.get('rename-b.txt').status, rows.get('rename-b.txt').oldPath], ['R', 'rename-a.txt'])

    const counts = new Map(parseNumstat(snapshot.numstat).map((row) => [row.path, row]))
    assert.deepEqual([counts.get('a.txt').additions, counts.get('a.txt').deletions], [1, 1])
    assert.equal(counts.get('bin.dat').binary, true)
    assert.deepEqual([counts.get('bin.dat').additions, counts.get('bin.dat').deletions], [0, 0])
    assert.equal(counts.get('rename-b.txt').oldPath, 'rename-a.txt')

    assert.match(snapshot.patch, /^diff --git a\/a\.txt b\/a\.txt$/m)
    assert.match(snapshot.patch, /^-one$/m)
    assert.match(snapshot.patch, /^\+changed$/m)
    assert.match(snapshot.patch, /^rename from rename-a\.txt$/m)
    assert.match(snapshot.patch, /^Binary files a\/bin\.dat and b\/bin\.dat differ$/m)
    assert.equal(snapshot.patch.includes('ignored.txt'), false, 'an ignored file is not a change')
  })
})

test('diffSnapshot takes its throwaway index inside the git directory and removes it even when a step fails', { skip }, async () => {
  await withTempDir(async (dir) => {
    const gitdir = join(dir, 'gitdir')
    await mkdir(gitdir)
    const indexFile = join(dir, 'index-path')
    const fake = await fakeGit(dir, 'fake-git', [
      'case "$3" in',
      '  rev-parse) echo "$WB_GITDIR" ;;',
      '  read-tree) : > "$GIT_INDEX_FILE"; echo "$GIT_INDEX_FILE" > "$WB_INDEX_FILE"; echo "read-tree refuses" >&2; exit 128 ;;',
      '  *) exit 0 ;;',
      'esac',
    ].join('\n'))
    const git = createGit({ gitPath: fake, env: { WB_GITDIR: gitdir, WB_INDEX_FILE: indexFile } })

    await assert.rejects(git.diffSnapshot(dir, 'base'), (error) => {
      assert.ok(error instanceof GitError)
      assert.equal(error.code, 'EXIT')
      assert.equal(error.exitCode, 128)
      assert.match(error.stderr, /read-tree refuses/)
      return true
    })
    const index = (await readFile(indexFile, 'utf8')).trim()
    assert.equal(dirname(index), gitdir)
    assert.match(basename(index), /^wb-index-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    assert.deepEqual(await readdir(gitdir), [], 'the index git made is gone again')

    // Without a base there is nothing to compare with, and no git is run.
    await assert.rejects(git.diffSnapshot(dir, ''), isGitError('SPAWN'))
  })
})

test('commitAll commits everything with the message it was given', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    const before = raw('rev-parse', 'HEAD').out.trim()
    await writeFile(join(repo, 'a.txt'), 'changed\n')
    await writeFile(join(repo, 'new.txt'), 'new\n')

    const result = await git.commitAll(repo, { message: 'workbench: run_1' })
    assert.match(result.sha, /^[0-9a-f]{40}$/)
    assert.equal(result.sha, raw('rev-parse', 'HEAD').out.trim())
    assert.equal(raw('log', '-1', '--format=%s').out.trim(), 'workbench: run_1')
    assert.equal(raw('rev-parse', 'HEAD~1').out.trim(), before, 'one commit on top of what was there')
    assert.deepEqual(raw('show', '--name-only', '--format=', 'HEAD').out.trim().split('\n').sort(), ['a.txt', 'new.txt'])
    assert.deepEqual(await git.statusPorcelain(repo), [])
  })
})

test('commitAll has nothing to do when nothing is staged', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    const before = raw('rev-parse', 'HEAD').out.trim()
    assert.deepEqual(await git.commitAll(repo, { message: 'nothing to say' }), { sha: null, reason: 'no_changes' })
    assert.equal(raw('rev-parse', 'HEAD').out.trim(), before)
    assert.equal(raw('log', '--format=%s').out.trim(), 'base', 'no empty commit was made')
  })
})

test('commitAll runs the repository hooks: one that passes lets the commit through', { skip }, async () => {
  await withRepo(async ({ root, repo, git, env }) => {
    const marker = join(root, 'hook-ran')
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\necho ran > "$WB_HOOK_MARKER"\n')
    await chmod(hook, 0o755)
    const hooked = createGit({ env: { ...env, WB_HOOK_MARKER: marker } })

    await writeFile(join(repo, 'a.txt'), 'changed\n')
    const result = await hooked.commitAll(repo, { message: 'with a hook' })
    assert.match(result.sha, /^[0-9a-f]{40}$/)
    assert.equal(await readFile(marker, 'utf8'), 'ran\n')
  })
})

test('commitAll fails with the hook\'s own words, and commits nothing', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    const before = raw('rev-parse', 'HEAD').out.trim()
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\necho "hook says no" >&2\nexit 1\n')
    await chmod(hook, 0o755)
    await writeFile(join(repo, 'a.txt'), 'changed\n')

    await assert.rejects(git.commitAll(repo, { message: 'refused' }), (error) => {
      assert.ok(error instanceof GitError)
      assert.equal(error.code, 'EXIT')
      assert.match(error.stderr, /hook says no/)
      assert.match(error.message, /hook says no/)
      return true
    })
    assert.equal(raw('rev-parse', 'HEAD').out.trim(), before, 'nothing was committed')
    assert.equal(raw('diff', '--cached', '--quiet').code, 1, 'the change is still staged, ready to retry')
  })
})

test('commitAll honours the repository\'s signing configuration', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    const before = raw('rev-parse', 'HEAD').out.trim()
    raw('config', 'commit.gpgsign', 'true')
    raw('config', 'gpg.program', join(repo, 'no-such-gpg'))
    await writeFile(join(repo, 'a.txt'), 'changed\n')

    await assert.rejects(git.commitAll(repo, { message: 'signed' }), isGitError('EXIT'))
    assert.equal(raw('rev-parse', 'HEAD').out.trim(), before)
  })
})

test('commitAll falls back to a workbench identity only when the repository has none', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    await writeFile(join(repo, 'a.txt'), 'changed\n')
    const result = await git.commitAll(repo, { message: 'no identity here' })
    assert.match(result.sha, /^[0-9a-f]{40}$/)
    assert.equal(raw('log', '-1', '--format=%an <%ae>').out.trim(), 'workbench <workbench@localhost>')
    assert.equal(raw('log', '-1', '--format=%cn <%ce>').out.trim(), 'workbench <workbench@localhost>')

    // Half an identity is not one: the repository could not commit at all, so
    // the whole identity is the fallback's.
    raw('config', 'user.name', 'Ada Lovelace')
    await writeFile(join(repo, 'a.txt'), 'changed again\n')
    await git.commitAll(repo, { message: 'still no email' })
    assert.equal(raw('log', '-1', '--format=%an <%ae>').out.trim(), 'workbench <workbench@localhost>')
  }, { identity: false })
})

test('commitAll leaves an identity the repository already has alone', { skip }, async () => {
  await withRepo(async ({ repo, raw, git }) => {
    raw('config', 'user.name', 'Ada Lovelace')
    raw('config', 'user.email', 'ada@example.com')
    await writeFile(join(repo, 'a.txt'), 'changed\n')
    await git.commitAll(repo, { message: 'by Ada' })
    assert.equal(raw('log', '-1', '--format=%an <%ae>').out.trim(), 'Ada Lovelace <ada@example.com>')
    assert.equal(raw('log', '-1', '--format=%cn <%ce>').out.trim(), 'Ada Lovelace <ada@example.com>')
  })
})

test('no command in the module can reach a network', () => {
  // An `Array.prototype.push` is not a git push: a verb only counts when it is
  // not the tail of a property access.
  const verb = (name) => new RegExp(`(?<![\\w.])(${name})(?![\\w-])`)
  for (const file of ['../src/application/git.js', '../src/application/run-workspace.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    for (const name of ['push', 'fetch', 'pull', 'clone', 'remote', 'submodule', 'ls-remote']) {
      assert.equal(verb(name).test(code), false, `${file} must not run git ${name}`)
    }
  }
})

test('git runs with three variables and nothing else from the workbench process', { skip }, async () => {
  await withTempDir(async (dir) => {
    const argsFile = join(dir, 'args')
    const envFile = join(dir, 'env')
    const fake = await fakeGit(dir, 'recording-git', [
      'printf \'%s\\n\' "$@" > "$WB_ARGS"',
      'env > "$WB_ENV"',
      'if [ "$3" = "show-ref" ]; then exit 1; fi',
      'echo "git version 9.9.9"',
    ].join('\n'))
    const names = (readOnly) => [
      // NODE_V8_COVERAGE is the test runner's own: Node adds it to every child
      // when coverage is on, whatever env the caller passes.
      ...['PATH', 'HOME', 'LANG', 'NODE_V8_COVERAGE'].filter((name) => process.env[name] !== undefined),
      'GIT_TERMINAL_PROMPT', 'GIT_EDITOR', ...(readOnly ? ['GIT_OPTIONAL_LOCKS'] : []), 'WB_ARGS', 'WB_ENV',
    ].sort()
    const args = async () => (await readFile(argsFile, 'utf8')).split('\n').slice(0, -1)

    process.env.WB_TEST_FAKE_KEY = 'do-not-leak'
    try {
      const git = createGit({ gitPath: fake, env: { WB_ARGS: argsFile, WB_ENV: envFile } })
      assert.equal(await git.version(), 'git version 9.9.9')

      await git.statusPorcelain(dir)
      assert.deepEqual(await args(), ['-C', dir, '-c', 'core.quotePath=false', 'status', '--porcelain', '-uall'])
      const readOnly = dumpedEnv(await readFile(envFile, 'utf8'))
      assert.deepEqual(Object.keys(readOnly).sort(), names(true))
      assert.equal(readOnly.GIT_TERMINAL_PROMPT, '0')
      assert.equal(readOnly.GIT_EDITOR, 'true')
      assert.equal(readOnly.GIT_OPTIONAL_LOCKS, '0')
      assert.equal(readOnly.WB_TEST_FAKE_KEY, undefined, 'the marker must not reach git')

      await git.pruneWorktrees(dir)
      assert.deepEqual(await args(), ['-C', dir, 'worktree', 'prune', '--expire=now'])
      const writing = dumpedEnv(await readFile(envFile, 'utf8'))
      assert.deepEqual(Object.keys(writing).sort(), names(false), 'a command that writes takes no optional lock')

      // An argument is one argument however it is spelled: nothing here is a shell.
      assert.equal(await git.branchExists(dir, 'a b; touch pwned'), false)
      assert.deepEqual(await args(), ['-C', dir, 'show-ref', '--verify', '--quiet', 'refs/heads/a b; touch pwned'])
      assert.equal(existsSync(join(dir, 'pwned')), false)
    } finally {
      delete process.env.WB_TEST_FAKE_KEY
    }
  })
})

test('output past the ceiling is a failure, and the diff commands get the bigger ceiling', { skip }, async () => {
  await withTempDir(async (dir) => {
    const gitdir = join(dir, 'gitdir')
    await mkdir(gitdir)
    const fake = await fakeGit(dir, 'chatty-git', [
      'case "$3" in',
      '  rev-parse) echo "$WB_GITDIR" ;;',
      '  read-tree|add) exit 0 ;;',
      '  write-tree) echo 1111111111111111111111111111111111111111 ;;',
      '  *) head -c 9000000 /dev/zero | tr \'\\000\' \'x\' ;;',
      'esac',
    ].join('\n'))
    const git = createGit({ gitPath: fake, env: { WB_GITDIR: gitdir } })

    await assert.rejects(git.statusPorcelain(dir), (error) => {
      assert.ok(error instanceof GitError)
      assert.equal(error.code, 'EXIT')
      assert.match(error.message, /output was too large/)
      return true
    })

    const snapshot = await git.diffSnapshot(dir, 'base')
    assert.equal(snapshot.patch.length, 9000000)
    assert.equal(snapshot.nameStatus.length, 9000000)
    assert.equal(snapshot.numstat.length, 9000000)
    assert.equal(snapshot.tree, '1'.repeat(40))
  })
})

test('a git that will not answer is killed and reported as a timeout', { skip }, async () => {
  await withTempDir(async (dir) => {
    const sleepy = await fakeGit(dir, 'sleepy-git', 'exec sleep 30')
    const git = createGit({ gitPath: sleepy, timeoutMs: 300 })
    const startedAt = Date.now()
    await assert.rejects(git.statusPorcelain(dir), isGitError('TIMEOUT'))
    assert.ok(Date.now() - startedAt < 4000, 'the child was killed rather than waited for')
    assert.equal(await git.version(), null, 'a git that hangs is a git that cannot be run')
  })
})

test('a git that ignores SIGTERM is killed anyway', { skip }, async () => {
  await withTempDir(async (dir) => {
    // The script can only ignore the signal once it has run its trap, and the
    // timeout starts when the process is spawned. On a busy machine a shell
    // can take longer than that to get that far, and the signal then kills it
    // before it is stubborn at all. So the script leaves a marker after its
    // trap: the marker existing proves the signal came after it, and only then
    // does the elapsed time say anything about the kill.
    const stubborn = await fakeGit(dir, 'stubborn-git', "trap '' TERM\n: > \"$WB_READY\"\nexec sleep 60")
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const ready = join(dir, `ready-${attempt}`)
      const git = createGit({ gitPath: stubborn, timeoutMs: 300, env: { WB_READY: ready } })
      const startedAt = Date.now()
      await assert.rejects(git.statusPorcelain(dir), isGitError('TIMEOUT'))
      const elapsed = Date.now() - startedAt
      if (!existsSync(ready)) continue
      assert.ok(elapsed >= 5000, `SIGKILL came too early: ${elapsed}ms`)
      assert.ok(elapsed < 9000, `SIGKILL came too late: ${elapsed}ms`)
      return
    }
    assert.fail('the script never got far enough to ignore the signal')
  })
})

test('a process git leaves behind does not hold the result', { skip }, async () => {
  await withTempDir(async (dir) => {
    const pidFile = join(dir, 'pid')
    const fake = await fakeGit(dir, 'lingering-git', `echo done\nsleep 30 &\necho $! > "${pidFile}"`)
    const git = createGit({ gitPath: fake })
    const startedAt = Date.now()
    try {
      assert.deepEqual(await git.statusPorcelain(dir), ['done'])
      assert.ok(Date.now() - startedAt < 4000, 'the pipes were closed rather than waited for')
    } finally {
      process.kill(Number((await readFile(pidFile, 'utf8')).trim()), 'SIGKILL')
    }
  })
})

test('a git that is not there is a GitError, and version says so with null', { skip }, async () => {
  await withTempDir(async (dir) => {
    const git = createGit({ gitPath: join(dir, 'no-such-git') })
    assert.equal(await git.version(), null)
    await assert.rejects(git.head(dir), isGitError('ENOENT'))
    await assert.rejects(git.listWorktrees(dir), isGitError('ENOENT'))
  })
})
