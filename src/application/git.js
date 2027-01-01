import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalPath } from './paths.js'

/**
 * The git half of a run's isolated workspace.
 *
 * Every command is one `execFile` with an argument array — never a shell, so a
 * branch name or a path that came from the database cannot turn into a command
 * — and git runs with three environment variables and nothing else, because
 * the hooks and filters it starts have no business inheriting the workbench's
 * API keys. Nothing in this module can reach a network: a run's branch stays
 * local until a human merges it.
 *
 * A negative answer — `null`, `false`, `[]`, `{ created: false }` — is how
 * "not a repository", "no such branch" and "nothing registered" are reported.
 * `GitError` is for what the caller has to act on: a worktree add that was
 * refused, a commit that failed, a git that is missing or too slow.
 */

export class GitError extends Error {
  constructor(message, { code = 'EXIT', exitCode = null, stderr = '' } = {}) {
    super(message)
    this.name = 'GitError'
    this.code = code
    this.exitCode = exitCode
    this.stderr = stderr
  }
}

const DEFAULT_TIMEOUT_MS = 120 * 1000
const MAX_BUFFER = 8 * 1024 * 1024
const DIFF_MAX_BUFFER = 64 * 1024 * 1024
/** Long enough for git to drop its lock files on the way out, short enough not to hold a run up. */
const KILL_GRACE_MS = 5000
/** How long the pipes get to deliver what git wrote once git itself is gone. */
const PIPE_DRAIN_MS = 1000
/** A sha-1 repository answers with 40 hex digits, a sha-256 one with 64; both are a full commit name. */
const COMMIT_SHA = /^[0-9a-f]{40,64}$/
const NOT_A_WORKING_TREE = /is not a working tree/i
const INDEX_PREFIX = 'wb-index-'

/**
 * The environment git runs in. `PATH`, `HOME` and `LANG` are what a program
 * needs to find anything; the rest of the workbench process is deliberately
 * left out.
 */
function baseEnv(readOnly) {
  const env = {}
  for (const name of ['PATH', 'HOME', 'LANG']) {
    if (process.env[name] !== undefined) env[name] = process.env[name]
  }
  // A hook or a credential helper must never stop to ask a human.
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_EDITOR = 'true'
  // A command that only reads has no reason to take the index lock on its way out.
  if (readOnly) env.GIT_OPTIONAL_LOCKS = '0'
  return env
}

/** Git's line-oriented output as lines, without the empty one a trailing newline leaves. */
function splitLines(text) {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Whether something is at `path` — a dangling symlink counts, an absent path does not. */
async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/** A value git would read as one of its own options rather than as the name it is meant to be. */
function assertName(what, value) {
  if (typeof value !== 'string' || value === '' || value.startsWith('-')) {
    throw new TypeError(`git: ${what} must be a non-empty value that does not start with "-": ${JSON.stringify(value)}`)
  }
}

/**
 * @param {object} [options]
 * @param {string} [options.gitPath]
 * @param {number} [options.timeoutMs] per command
 * @param {Record<string, string>} [options.env] merged over the base environment
 */
export function createGit({ gitPath = 'git', timeoutMs = DEFAULT_TIMEOUT_MS, env: extraEnv = {} } = {}) {
  /**
   * Run one git command in `dir` and report how it went. A non-zero exit is a
   * result, not a failure — `show-ref`, `diff --quiet` and `worktree remove`
   * all answer with their exit code — so only a git that could not be run at
   * all rejects: missing, timed out, or writing more than it is allowed to.
   */
  function attempt(dir, args, { readOnly = true, maxBuffer = MAX_BUFFER, env = {} } = {}) {
    const argv = ['-C', dir, ...args]
    const environment = { ...baseEnv(readOnly), ...extraEnv, ...env }

    return new Promise((done, fail) => {
      let settled = false
      let timedOut = false
      let timeoutTimer = null
      let killTimer = null
      let drainTimer = null

      const child = execFile(gitPath, argv, {
        // `-C` names the directory git works in, so the process's own working
        // directory — which may be another run's worktree, or gone — is
        // deliberately not the one git starts in.
        cwd: tmpdir(),
        env: environment,
        encoding: 'utf8',
        maxBuffer,
        windowsHide: true,
      }, (error, stdout, stderr) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        clearTimeout(killTimer)
        clearTimeout(drainTimer)
        const text = typeof stderr === 'string' ? stderr : ''
        if (error === null) {
          done({ code: 0, stdout, stderr: text })
          return
        }
        // A git that ran and said no is a result; only a git that could not be
        // run at all — or was killed for taking too long — is an exception.
        if (!timedOut && typeof error.code === 'number') {
          done({ code: error.code, stdout, stderr: text })
          return
        }
        fail(failure(argv, error, { stderr: text, timedOut, maxBuffer }))
      })

      // A pipe nobody reads any more is closed by hand below; that must not
      // become an unhandled error event.
      child.stdout?.on('error', () => {})
      child.stderr?.on('error', () => {})

      child.once('exit', () => {
        clearTimeout(killTimer)
        // Git is gone; whatever still holds its pipes is a process it left
        // behind (a hook that started a server), not git. Give the pipes a
        // moment to deliver, then stop reading instead of waiting for as long
        // as that process lives.
        drainTimer = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
        }, PIPE_DRAIN_MS)
      })

      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          timedOut = true
          // SIGTERM first: git removes its lock files on the way out, and a
          // leftover index.lock would block every later command here.
          child.kill('SIGTERM')
          killTimer = setTimeout(() => {
            child.stdout?.destroy()
            child.stderr?.destroy()
            child.kill('SIGKILL')
          }, KILL_GRACE_MS)
        }, timeoutMs)
      }
    })
  }

  function exitFailure(argv, { code, stderr }) {
    const detail = stderr.trim() === '' ? '' : `: ${stderr.trim()}`
    return new GitError(`git ${argv.join(' ')} failed with exit code ${code}${detail}`, {
      code: 'EXIT',
      exitCode: code,
      stderr,
    })
  }

  /** Why a git that could not be run at all is an exception rather than a result. */
  function failure(argv, error, { stderr, timedOut, maxBuffer }) {
    const label = `git ${argv.join(' ')}`
    if (timedOut) {
      return new GitError(`${label} did not finish within ${timeoutMs} ms`, { code: 'TIMEOUT', stderr })
    }
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return new GitError(`${label} failed: the output was too large (over ${maxBuffer} bytes)`, { code: 'EXIT', stderr })
    }
    if (error.code === 'ENOENT') {
      return new GitError(`${gitPath} could not be run: ${error.message}`, { code: 'ENOENT', stderr })
    }
    if (error.signal) {
      return new GitError(`${label} was killed by ${error.signal}`, { code: 'EXIT', stderr })
    }
    return new GitError(`${label} could not be started: ${error.message}`, { code: 'SPAWN', stderr })
  }

  /** One git command that has to succeed; its stdout is the answer. */
  async function run(dir, args, options) {
    const result = await attempt(dir, args, options)
    if (result.code !== 0) throw exitFailure(['-C', dir, ...args], result)
    return result.stdout
  }

  async function version() {
    try {
      const first = splitLines(await run(tmpdir(), ['--version']))[0]?.trim()
      return first === undefined || first === '' ? null : first
    } catch {
      // No git, a git that cannot run, a git that hangs: one answer.
      return null
    }
  }

  async function topLevel(dir) {
    const result = await attempt(dir, ['rev-parse', '--show-toplevel'])
    if (result.code !== 0) return null
    const top = result.stdout.trim()
    return top === '' ? null : canonicalPath(top)
  }

  async function isRepoRoot(dir) {
    const top = await topLevel(dir)
    return top !== null && top === await canonicalPath(dir)
  }

  async function head(dir) {
    const result = await attempt(dir, ['rev-parse', '--verify', 'HEAD'])
    if (result.code !== 0) return null
    const sha = result.stdout.trim()
    return COMMIT_SHA.test(sha) ? sha : null
  }

  /**
   * The commit a revision names, or `null` when there is none. Added for the
   * workspace manager: none of the other functions can say where a branch that
   * is not checked out anywhere points.
   */
  async function revParse(dir, rev) {
    // A name that starts with "-" would be read as an option by git.
    if (typeof rev !== 'string' || rev === '' || rev.startsWith('-')) return null
    const result = await attempt(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
    if (result.code !== 0) return null
    const sha = result.stdout.trim()
    return COMMIT_SHA.test(sha) ? sha : null
  }

  async function branchExists(repo, branch) {
    if (typeof branch !== 'string' || branch === '') return false
    const result = await attempt(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
    return result.code === 0
  }

  async function listWorktrees(repo) {
    const result = await attempt(repo, ['worktree', 'list', '--porcelain'])
    if (result.code !== 0) return []
    const entries = []
    let current = null
    for (const line of splitLines(result.stdout)) {
      if (line.startsWith('worktree ')) {
        current = { path: line.slice('worktree '.length), branch: null, head: null }
        entries.push(current)
      } else if (current === null) {
        continue
      } else if (line.startsWith('HEAD ')) {
        const sha = line.slice('HEAD '.length).trim()
        current.head = COMMIT_SHA.test(sha) ? sha : null
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim()
        current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
      }
      // `detached`, `bare`, `locked` and `prunable` say nothing this module acts on.
    }
    return Promise.all(entries.map(async (entry) => ({ ...entry, path: await canonicalPath(entry.path) })))
  }

  async function isRegistered(repo, path) {
    const target = await canonicalPath(path)
    return (await listWorktrees(repo)).some((worktree) => worktree.path === target)
  }

  async function addWorktree(repo, { path, branch, base, detach = false } = {}) {
    assertName('path', path)
    if (await isRegistered(repo, path)) return { created: false }
    if (detach) {
      // A snapshot is checked out at a commit with no branch: nothing is
      // committed to it, nothing is merged from it, and nothing is left
      // behind when the worktree goes.
      assertName('base', base)
      await run(repo, ['worktree', 'add', '--detach', path, base], { readOnly: false })
      return { created: true }
    }
    assertName('branch', branch)
    // A branch that is already there is checked out as it is; the base only
    // says where a new branch starts.
    const existing = await branchExists(repo, branch)
    const args = existing ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path]
    if (!existing && base !== undefined && base !== null) {
      assertName('base', base)
      args.push(base)
    }
    await run(repo, args, { readOnly: false })
    return { created: true }
  }

  async function removeWorktree(repo, path) {
    assertName('path', path)
    const argv = ['worktree', 'remove', '--force', path]
    const existed = await exists(path)
    const result = await attempt(repo, argv, { readOnly: false })
    // Git refuses a path it does not have (or no longer has) with "is not a
    // working tree"; anything else it refuses while still holding the path is
    // a real failure — a lock, the main worktree — and the caller has to see it.
    if (result.code !== 0 && !NOT_A_WORKING_TREE.test(result.stderr) && await isRegistered(repo, path)) {
      throw exitFailure(['-C', repo, ...argv], result)
    }
    await pruneWorktrees(repo)
    // A worktree whose directory had already gone is still deregistered by
    // that call, and there was nothing left to remove.
    return { removed: result.code === 0 && existed }
  }

  async function pruneWorktrees(repo) {
    // `--expire=now`: a registration whose directory is gone is in the way of
    // the next `worktree add` for the same path, and the default expiry would
    // leave it for months.
    await run(repo, ['worktree', 'prune', '--expire=now'], { readOnly: false })
  }

  async function statusPorcelain(dir) {
    const result = await attempt(dir, ['-c', 'core.quotePath=false', 'status', '--porcelain', '-uall'])
    return result.code === 0 ? splitLines(result.stdout) : []
  }

  /**
   * Whether a commit of `dir` would take anything: tracked changes, staged or
   * not, and untracked files that are not ignored.
   *
   * Unlike `statusPorcelain`, a git that cannot answer is an error and not
   * "nothing changed". `statusPorcelain` reads a directory it does not know as
   * an empty one, which is what a caller wants when it is only describing a
   * worktree; a caller that is about to delete the directory has to know the
   * difference between "clean" and "could not be read".
   */
  async function isDirty(dir) {
    const args = ['-c', 'core.quotePath=false', 'status', '--porcelain', '-uall']
    const result = await attempt(dir, args)
    if (result.code !== 0) throw exitFailure(['-C', dir, ...args], result)
    return splitLines(result.stdout).length > 0
  }

  /**
   * Run `fn` against a throwaway index that holds the worktree as a commit
   * would have it: HEAD, plus everything the working tree adds, changes or
   * deletes. The worktree's own index is never touched, so this can be asked
   * for as often as the caller likes without disturbing what the agent is
   * doing.
   */
  async function withStagedIndex(dir, fn) {
    const gitdir = (await run(dir, ['rev-parse', '--absolute-git-dir'])).trim()
    const index = join(gitdir, `${INDEX_PREFIX}${randomUUID()}`)
    const env = { GIT_INDEX_FILE: index }
    try {
      await run(dir, ['read-tree', 'HEAD'], { env })
      await run(dir, ['add', '-A'], { env })
      return await fn(env)
    } finally {
      // Also when a step failed: an index left in the git directory is garbage
      // nothing would ever collect.
      await rm(index, { force: true })
      await rm(`${index}.lock`, { force: true })
    }
  }

  /** The tree a commit made now would contain: the same content always names the same tree. */
  async function writeTree(dir, env) {
    const tree = (await run(dir, ['write-tree'], { env })).trim()
    if (!COMMIT_SHA.test(tree)) {
      throw new GitError(`git -C ${dir} write-tree did not answer with a tree`, { code: 'EXIT' })
    }
    return tree
  }

  /** The tree the worktree holds right now. */
  async function stagedTree(dir) {
    return withStagedIndex(dir, (env) => writeTree(dir, env))
  }

  /**
   * What the worktree looks like now compared with `base`, without touching
   * the worktree's own index (see `withStagedIndex`). Staged, unstaged and
   * untracked changes — and commits the agent made itself — are then one
   * reviewable diff. `tree` is the tree that diff describes: a commit made
   * from this state has exactly that tree, which is what lets a commit be
   * checked against the diff a person reviewed.
   *
   * `binary` puts the content of binary files in the patch, which is what a
   * patch that will be applied needs and a patch a person reads does not.
   */
  async function diffSnapshot(dir, base, { binary = false } = {}) {
    if (typeof base !== 'string' || base === '' || base.startsWith('-')) {
      throw new GitError('git diffSnapshot needs the commit to compare with', { code: 'SPAWN' })
    }
    return withStagedIndex(dir, async (env) => {
      const diff = (flags) => run(dir, [
        '-c', 'core.quotePath=false', 'diff', '--cached', '-M', ...flags, base,
      ], { env, maxBuffer: DIFF_MAX_BUFFER })
      const patch = await diff(binary ? ['--no-color', '-U3', '--binary'] : ['--no-color', '-U3'])
      const nameStatus = await diff(['--name-status', '-z'])
      const numstat = await diff(['--numstat', '-z'])
      const tree = await writeTree(dir, env)
      return { nameStatus, numstat, patch, tree }
    })
  }

  /**
   * Apply a patch to the working tree of `dir`, and nothing else: the index
   * is not touched and nothing is committed. A patch that does not apply is
   * refused as a whole — git applies none of it — so a caller can start again
   * from a clean tree.
   *
   * The patch is written to a file because `git apply` takes a path and this
   * module runs git without a standard input to pipe it through.
   */
  async function applyPatch(dir, patch) {
    if (typeof patch !== 'string' || patch === '') {
      throw new GitError('git applyPatch needs a patch', { code: 'SPAWN' })
    }
    const holding = await mkdtemp(join(tmpdir(), 'wb-apply-'))
    const file = join(holding, 'patch.diff')
    try {
      await writeFile(file, patch)
      await run(dir, ['apply', '--whitespace=nowarn', file], { readOnly: false })
    } finally {
      await rm(holding, { recursive: true, force: true })
    }
  }

  /**
   * Stage everything in the worktree and commit it. The repository's hooks run
   * and its signing configuration is honoured: a commit the workbench makes on
   * a human's behalf has to pass the same gates as the human's own commits, and
   * a hook or a signature that refuses is a failure the caller can retry.
   *
   * `expectedTree` is the tree of the diff a person reviewed. A worktree that
   * is no longer that tree is refused before anything is staged: what gets
   * committed is what was reviewed. (A hook that rewrites files while the
   * commit runs is the repository's own doing and is not seen here.)
   */
  async function commitAll(dir, { message, expectedTree = null } = {}) {
    if (expectedTree !== null) {
      const tree = await stagedTree(dir)
      if (tree !== expectedTree) {
        throw new GitError(
          `the worktree changed after the review: it holds tree ${tree}, the reviewed tree is ${expectedTree}`,
          { code: 'TREE_CHANGED' },
        )
      }
    }
    await run(dir, ['add', '-A'], { readOnly: false })
    const staged = await attempt(dir, ['diff', '--cached', '--quiet'])
    if (staged.code === 0) return { sha: null, reason: 'no_changes' }
    if (staged.code !== 1) throw exitFailure(['-C', dir, 'diff', '--cached', '--quiet'], staged)
    // A repository with no identity of its own gets one for this command only;
    // an identity it does have is never replaced.
    const identity = await hasIdentity(dir) ? [] : ['-c', 'user.name=workbench', '-c', 'user.email=workbench@localhost']
    await run(dir, [...identity, 'commit', '-m', message], { readOnly: false })
    const sha = (await run(dir, ['rev-parse', '--verify', 'HEAD'])).trim()
    if (!COMMIT_SHA.test(sha)) {
      throw new GitError(`git -C ${dir} rev-parse HEAD did not answer with a commit`, { code: 'EXIT' })
    }
    return { sha }
  }

  async function hasIdentity(dir) {
    for (const name of ['user.name', 'user.email']) {
      const result = await attempt(dir, ['config', name])
      if (result.code !== 0 || result.stdout.trim() === '') return false
    }
    return true
  }

  /** The branch checked out in `dir`; null when HEAD is detached. */
  async function currentBranch(dir) {
    const result = await attempt(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (result.code !== 0) return null
    const name = result.stdout.trim()
    return name === '' ? null : name
  }

  /** Whether `ancestor` is reachable from `descendant`. A name git does not know is not. */
  async function isAncestor(dir, ancestor, descendant) {
    assertName('ancestor', ancestor)
    assertName('descendant', descendant)
    const result = await attempt(dir, ['merge-base', '--is-ancestor', ancestor, descendant])
    return result.code === 0
  }

  /** Whether a merge, cherry-pick, revert or rebase was started in `dir` and not finished. */
  async function operationInProgress(dir) {
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
      const path = (await run(dir, ['rev-parse', '--git-path', name])).trim()
      if (path !== '' && await exists(join(dir, path))) return true
    }
    return false
  }

  /**
   * Merge `branch` into the branch checked out in `repo`, the main working
   * tree. Only what cannot lose anything is done: a fast-forward, or a merge
   * commit git can make without a conflict. Anything else is refused before
   * git starts, and a merge that stops is taken back, so the tree is never
   * left half-merged. Nothing is pushed.
   */
  async function mergeBranch(repo, { branch, message }) {
    assertName('branch', branch)
    const into = await currentBranch(repo)
    if (into === null) return { merged: false, reason: 'detached' }
    if (await operationInProgress(repo)) return { merged: false, reason: 'in_progress', into }
    const status = await attempt(repo, ['-c', 'core.quotePath=false', 'status', '--porcelain', '-uall'])
    if (status.code !== 0) throw exitFailure(['-C', repo, 'status', '--porcelain'], status)
    const dirty = splitLines(status.stdout)
    if (dirty.length > 0) return { merged: false, reason: 'dirty', into, files: dirty.length }
    if (!(await branchExists(repo, branch))) return { merged: false, reason: 'no_branch', into }
    const tip = `refs/heads/${branch}`
    if (await isAncestor(repo, tip, 'HEAD')) return { merged: false, reason: 'already_merged', into }
    const fastForward = await isAncestor(repo, 'HEAD', tip)
    const identity = await hasIdentity(repo) ? [] : ['-c', 'user.name=workbench', '-c', 'user.email=workbench@localhost']
    const args = fastForward ? ['merge', '--ff-only', branch] : ['merge', '--no-ff', '-m', message, branch]
    const result = await attempt(repo, [...identity, ...args], { readOnly: false })
    if (result.code !== 0) {
      // A merge that stopped on a conflict, or was refused by a hook, left the
      // tree mid-merge. Taking it back is what leaves the tree as it was; if
      // even that fails the caller is told, so a half-merge is not a surprise.
      await attempt(repo, ['merge', '--abort'], { readOnly: false })
      return {
        merged: false,
        reason: 'refused',
        into,
        // Git reports a conflict on stdout and a hook's refusal on stderr.
        detail: result.stderr.trim() === '' ? result.stdout.trim() : result.stderr.trim(),
        midMerge: await operationInProgress(repo),
      }
    }
    return { merged: true, into, strategy: fastForward ? 'fast-forward' : 'merge-commit', sha: await head(repo) }
  }

  return {
    version,
    topLevel,
    isRepoRoot,
    head,
    revParse,
    branchExists,
    listWorktrees,
    addWorktree,
    removeWorktree,
    pruneWorktrees,
    statusPorcelain,
    isDirty,
    diffSnapshot,
    applyPatch,
    commitAll,
    currentBranch,
    isAncestor,
    mergeBranch,
  }
}
