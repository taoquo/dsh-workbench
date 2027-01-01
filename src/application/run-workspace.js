import { lstat, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { buildDiffDocument, parseNameStatus, parseNumstat } from './diff.js'
import { createGit } from './git.js'
import { canonicalPath, strictlyInside } from './paths.js'
import { minimalEnv, runScript } from './scripts.js'

/**
 * The lifecycle of one run's isolated workspace.
 *
 * A run that may change files works in its own git worktree under
 * `worktreesDir`, on a branch of its own: the user's working tree is never the
 * thing an agent writes to, and accepting a run means committing to that
 * branch, not merging anything. This module owns the worktree — create it,
 * run the setup script in it, summarize and diff what changed, commit, remove
 * it — and, when a person asks for it afterwards, merge the run's branch into
 * the branch checked out in the main working tree. It knows nothing about
 * runs, tasks or the database.
 *
 * Everything that touches one repository takes its turn in a FIFO keyed by
 * where that repository really is, because git refuses to check a branch out
 * twice and a worktree add that races a worktree remove leaves a half
 * registered worktree behind. Different repositories do not wait for each
 * other.
 */

export class WorkspaceError extends Error {
  constructor(message, { code, cause } = {}) {
    super(message, { cause })
    this.name = 'WorkspaceError'
    this.code = code
  }
}

const RUN_ID = /^[A-Za-z0-9_-]{1,100}$/
const BRANCH_PREFIX = 'workbench/'

/** One FIFO per repository, shared by every manager in the process. */
const queues = new Map()

function enqueue(key, task) {
  const previous = queues.get(key) ?? Promise.resolve()
  const running = previous.then(() => task())
  const settled = running.then(() => {}, () => {})
  queues.set(key, settled)
  // Nothing is queued behind this one any more, so the chain can be forgotten.
  settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return running
}

/** `'directory'`, `'other'` for anything else that is there, `null` for nothing. */
async function entryKind(path) {
  try {
    return (await lstat(path)).isDirectory() ? 'directory' : 'other'
  } catch {
    return null
  }
}

/**
 * A run id becomes a directory name and part of a branch name, so it is
 * checked before it is used: nothing that could climb out of `worktreesDir` or
 * mean something to git gets that far.
 */
function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) {
    throw new TypeError(`workspace: ${JSON.stringify(runId)} is not a usable run id`)
  }
  return runId
}

function describe(error) {
  return error?.message ?? String(error)
}

/**
 * @param {object} options
 * @param {string} options.worktreesDir absolute path; created on demand
 * @param {number} [options.scriptTimeoutMs]
 * @param {object} [options.git] a `createGit()` instance
 * @param {(message: string) => void} [options.warn]
 */
export function createWorkspaceManager({
  worktreesDir,
  scriptTimeoutMs = 600 * 1000,
  git = createGit(),
  warn = () => {},
} = {}) {
  if (typeof worktreesDir !== 'string' || !isAbsolute(worktreesDir)) {
    throw new TypeError('workspace: worktreesDir must be an absolute path')
  }

  const pathFor = (runId) => join(worktreesDir, assertRunId(runId))
  const branchFor = (runId) => `${BRANCH_PREFIX}${assertRunId(runId)}`

  function inRepository(repoRoot, task) {
    return canonicalPath(repoRoot).then((key) => enqueue(key, task))
  }

  function gitFailure(error, what) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    return new WorkspaceError(`${what}: ${stderr === '' ? describe(error) : stderr}`, { code: 'GIT', cause: error })
  }

  /** The repository's HEAD, once it is known to be a repository root with a commit. */
  async function requireRepository(repoRoot) {
    let isRoot = false
    let headSha = null
    try {
      isRoot = await git.isRepoRoot(repoRoot)
      headSha = isRoot ? await git.head(repoRoot) : null
    } catch (error) {
      throw gitFailure(error, `reading the repository at ${repoRoot} failed`)
    }
    if (!isRoot) throw new WorkspaceError(`${repoRoot} is not the root of a git repository`, { code: 'NOT_A_REPO' })
    if (headSha === null) throw new WorkspaceError(`${repoRoot} has no commit to start from`, { code: 'NO_COMMITS' })
    return headSha
  }

  /**
   * A setup or cleanup script, reported the way the caller needs it: a script
   * that failed is a fact to show — an exit code, a signal, a timeout — never
   * an exception, and never a reason to throw the worktree away.
   */
  async function runWorkspaceScript({ command, path, branch, runId, taskId, envPassthrough, onOutput }) {
    if (typeof command !== 'string' || command === '') return null
    const result = await runScript({
      command,
      cwd: path,
      env: minimalEnv({ taskId, runId, worktree: path, branch, passthrough: envPassthrough }),
      timeoutMs: scriptTimeoutMs,
      onChunk: (chunk) => onOutput?.(chunk),
    })
    return result.code === 0 && !result.timedOut
      ? { ok: true, code: 0, durationMs: result.durationMs }
      : { ok: false, code: result.code, signal: result.signal, timedOut: result.timedOut, durationMs: result.durationMs }
  }

  /**
   * The commit a new run starts from: the tip of the earlier run's branch when
   * that branch has moved on (its work was accepted), and the repository's HEAD
   * otherwise — a first run, a branch nobody committed to, a branch that is
   * gone.
   */
  async function baseFor({ repoRoot, previousBranch, previousBaseCommit } = {}) {
    const headSha = await requireRepository(repoRoot)
    if (typeof previousBranch === 'string' && previousBranch !== '') {
      const tip = await git.revParse(repoRoot, `refs/heads/${previousBranch}`)
      if (tip !== null && tip !== previousBaseCommit) return { base: tip, source: 'previous' }
    }
    return { base: headSha, source: 'head' }
  }

  /**
   * The worktree a run works in. `detach` makes a snapshot instead: the
   * repository as it is at `base`, on no branch, with no script run in it.
   */
  async function prepare({
    repoRoot, runId, taskId, base, setup, setupAgain = false, envPassthrough, onOutput, detach = false,
  } = {}) {
    const id = assertRunId(runId)
    const path = pathFor(id)
    const branch = detach ? null : branchFor(id)
    return inRepository(repoRoot, async () => {
      const headSha = await requireRepository(repoRoot)
      // An explicit base is the tip of an earlier run's branch; without one the
      // run starts where the repository is.
      const baseRef = typeof base === 'string' && base !== '' ? base : headSha
      let reused = false
      let baseCommit = null
      try {
        const target = await canonicalPath(path)
        const registered = (await git.listWorktrees(repoRoot)).some((worktree) => worktree.path === target)
        const kind = await entryKind(path)
        // The caller retries after a failure, so whatever state an interrupted
        // create left behind has to be recoverable from here.
        reused = registered && kind === 'directory'
        if (!reused) {
          if (registered) {
            // Git still holds the name but the directory is gone: `worktree add`
            // would refuse it, so the registration goes first.
            await git.removeWorktree(repoRoot, path)
          } else if (kind !== null) {
            // A create that died between making the directory and checking it out.
            await rm(path, { recursive: true, force: true })
            await git.pruneWorktrees(repoRoot)
          }
          await git.addWorktree(repoRoot, { path, branch, base: baseRef, detach })
        }
        baseCommit = await git.head(path)
      } catch (error) {
        if (error instanceof WorkspaceError) throw error
        throw gitFailure(error, `preparing the worktree at ${path} failed`)
      }
      if (baseCommit === null) {
        throw new WorkspaceError(`${path} has no commit to start from`, { code: 'GIT' })
      }
      // The setup script belongs to the creation of the worktree. One that is
      // already there is reused as it is: a script that is not idempotent
      // would otherwise run a second time over work in progress. A caller
      // that knows the script never finished asks for it again.
      const script = detach || (reused && !setupAgain)
        ? null
        : await runWorkspaceScript({ command: setup, path, branch, runId: id, taskId, envPassthrough, onOutput })
      return { path, branch, baseCommit, reused, setup: script }
    })
  }

  /**
   * Commit the worktree on the run's branch. `expectedTree` is the tree of the
   * diff a person reviewed; a worktree that no longer holds it is refused, and
   * nothing is staged or committed.
   */
  async function commit({ repoRoot, path, message, expectedTree = null } = {}) {
    return inRepository(repoRoot, async () => {
      let result
      try {
        result = await git.commitAll(path, { message, expectedTree })
      } catch (error) {
        if (error?.code === 'TREE_CHANGED') {
          throw new WorkspaceError(error.message, { code: 'TREE_CHANGED', cause: error })
        }
        throw gitFailure(error, `committing in ${path} failed`)
      }
      return result.sha === null ? { sha: null, reason: 'no_changes' } : { sha: result.sha, message }
    })
  }

  /**
   * Merge a run's branch into the branch checked out in the main working tree.
   * Accepting a run commits to its branch; this is the separate step that
   * brings that commit into the user's checkout, and it only happens when git
   * can do it without touching anything else (see `git.mergeBranch`).
   */
  async function merge({ repoRoot, runId, title } = {}) {
    const id = assertRunId(runId)
    const branch = branchFor(id)
    const label = typeof title === 'string' && title.trim() !== '' ? title.trim() : id
    return inRepository(repoRoot, async () => {
      try {
        const result = await git.mergeBranch(repoRoot, {
          branch,
          message: `workbench: merge ${label} (run ${id})`,
        })
        return { ...result, branch, command: `git -C ${repoRoot} merge ${branch}` }
      } catch (error) {
        throw gitFailure(error, `merging ${branch} into ${repoRoot} failed`)
      }
    })
  }

  async function cleanup({ repoRoot, path, taskId, runId, cleanupScript, envPassthrough, onOutput } = {}) {
    const id = assertRunId(runId)
    const branch = branchFor(id)
    return inRepository(repoRoot, async () => {
      // A worktree that is already gone has nothing left for a script to clean.
      const script = await entryKind(path) === 'directory'
        ? await runWorkspaceScript({ command: cleanupScript, path, branch, runId: id, taskId, envPassthrough, onOutput })
        : null
      let removed
      try {
        removed = (await git.removeWorktree(repoRoot, path)).removed
      } catch (error) {
        throw gitFailure(error, `removing the worktree at ${path} failed`)
      }
      // Git left the directory behind, or never knew it: it is ours to delete,
      // but only when it really is a path under `worktreesDir` — a symlink out
      // of it resolves somewhere else and is left alone.
      if (await entryKind(path) !== null && strictlyInside(await canonicalPath(worktreesDir), await canonicalPath(path))) {
        await rm(path, { recursive: true, force: true })
        removed = true
      }
      return { removed, script }
    })
  }

  /**
   * Put what an earlier run's worktree holds — everything its review looked
   * at, compared with the commit that run started from — into this run's
   * worktree, as a patch. The earlier worktree is not touched, and nothing is
   * committed here: what comes over is uncommitted changes of this run.
   *
   * A patch that does not apply is not forced. The caller starts from its
   * base without it and records that, which is why this answers with a
   * result instead of throwing for a conflict.
   */
  async function carry({ repoRoot, from, fromBase, to } = {}) {
    return inRepository(repoRoot, async () => {
      let snapshot
      try {
        snapshot = await git.diffSnapshot(from, fromBase, { binary: true })
      } catch (error) {
        return { carried: false, files: 0, reason: 'unreadable', detail: error?.message ?? String(error) }
      }
      const files = parseNameStatus(snapshot.nameStatus).length
      if (files === 0) return { carried: false, files: 0, reason: 'nothing', detail: null }
      try {
        await git.applyPatch(to, snapshot.patch)
      } catch (error) {
        return { carried: false, files, reason: 'conflict', detail: error?.message ?? String(error) }
      }
      return { carried: true, files, reason: null, detail: null }
    })
  }

  async function summarize(path) {
    let files
    try {
      files = await git.statusPorcelain(path)
    } catch (error) {
      throw gitFailure(error, `reading the status of ${path} failed`)
    }
    return { changedFiles: files.length, files }
  }

  /**
   * Whether the worktree holds anything a commit would take. A worktree whose
   * status cannot be read is an error, not a clean worktree: nothing is
   * deleted on the strength of a question git could not answer.
   */
  async function isDirty(path) {
    try {
      return await git.isDirty(path)
    } catch (error) {
      throw gitFailure(error, `reading the status of ${path} failed`)
    }
  }

  /**
   * The reviewable change set. A `GitError` from here means the snapshot could
   * not be taken — a diff that cannot be computed is something the caller
   * records, not something that fails a run.
   */
  async function diff({ path, base, branch } = {}) {
    const snapshot = await git.diffSnapshot(path, base)
    const document = buildDiffDocument({
      base,
      branch,
      generatedAt: new Date().toISOString(),
      patch: snapshot.patch,
      nameStatus: parseNameStatus(snapshot.nameStatus),
      numstat: parseNumstat(snapshot.numstat),
      tree: snapshot.tree,
    })
    return { document, patch: snapshot.patch, tree: snapshot.tree }
  }

  /**
   * What runs that crashed or were deleted left behind: worktrees git still
   * has registered but the database has no row for, and directories under
   * `worktreesDir` nothing knows about. Deleting is limited to what is known
   * to hold no work and to belong to nobody: a registered worktree with no
   * row and no uncommitted changes. Everything else is reported in `strays`
   * and left for a person — a directory the database has a row for, an orphan
   * with uncommitted changes, a working tree no row claims, and a directory
   * that is neither a row's nor a registered worktree. That last one may be a
   * worktree in the middle of being created by another process, so the sweep
   * never deletes it; the next sweep, with the row in view, knows what it is.
   * A root that cannot be swept is a warning, not the end of the sweep: one
   * broken repository must not keep the others dirty.
   */
  async function sweep({ repoRoots = [], registered = [] } = {}) {
    const rootReal = await canonicalPath(worktreesDir)
    // `registered` is the rows that claim a worktree: an array, or a function
    // that reads them when it is called. A function is asked again with each
    // repository's lane held, so a worktree prepared since the sweep began is
    // not taken for an orphan.
    const readRows = async () => {
      const rows = new Map()
      const current = typeof registered === 'function' ? await registered() : registered
      for (const row of Array.isArray(current) ? current : []) {
        if (row === null || typeof row !== 'object' || typeof row.path !== 'string' || row.path === '') continue
        rows.set(await canonicalPath(row.path), row)
      }
      return rows
    }
    const live = typeof registered === 'function'
    let rows = await readRows()

    const seen = new Set()
    const roots = []
    for (const root of Array.isArray(repoRoots) ? repoRoots : []) {
      if (typeof root !== 'string' || root === '') continue
      const key = await canonicalPath(root)
      if (seen.has(key)) continue
      seen.add(key)
      roots.push(root)
    }

    const removed = []
    const pruned = []
    const strays = []
    // What the pass over the registered worktrees already decided to keep, so
    // the pass over the directories does not report it a second time.
    const kept = new Set()
    const listings = new Map()

    /** The worktrees of a root the caller did not ask to sweep, so a row can still be told from a stray. */
    async function worktreesOf(root) {
      if (typeof root !== 'string' || root === '') return null
      const key = await canonicalPath(root)
      if (listings.has(key)) return listings.get(key)
      // The caller already holds this root's lane. Asking through
      // `inRepository` here would queue the listing behind the very task that
      // is waiting for it, and neither would ever run.
      let worktrees = null
      try {
        worktrees = await git.listWorktrees(root)
      } catch (error) {
        warn(`workbench: listing the worktrees of ${root} failed: ${describe(error)}`)
      }
      listings.set(key, worktrees)
      return worktrees
    }

    await Promise.all(roots.map((root) => inRepository(root, async () => {
      let key = null
      try {
        key = await canonicalPath(root)
        // No preparation of this repository is in flight while its lane is
        // held here, and a worktree is written down before it is made: what
        // exists on disk is claimed by a row read now.
        if (live) rows = await readRows()
        const worktrees = await git.listWorktrees(root)
        listings.set(key, worktrees)
        for (const worktree of worktrees) {
          // The main worktree is the user's, and a worktree anywhere else was
          // not made by the workbench.
          if (worktree.path === key || !strictlyInside(rootReal, worktree.path) || rows.has(worktree.path)) continue
          const spelled = join(worktreesDir, relative(rootReal, worktree.path))
          // No row claims it, but a worktree with changes nobody committed is
          // not garbage: a database that was reset leaves work behind, and the
          // sweep is not allowed to be the thing that throws it away. It is
          // reported for a person to decide. One whose status cannot be read
          // is kept for the same reason: it cannot be told from one that
          // holds work.
          let dirty
          try {
            dirty = await git.isDirty(worktree.path)
          } catch (error) {
            dirty = null
            warn(`workbench: keeping the orphaned worktree ${spelled}: its status could not be read (${describe(error)})`)
          }
          if (dirty !== false) {
            strays.push(spelled)
            kept.add(worktree.path)
            if (dirty === true) warn(`workbench: keeping the orphaned worktree ${spelled}: it has uncommitted changes and no run claims it`)
            continue
          }
          try {
            await git.removeWorktree(root, worktree.path)
            removed.push(spelled)
          } catch (error) {
            warn(`workbench: removing the orphaned worktree ${worktree.path} failed: ${describe(error)}`)
          }
        }
        await git.pruneWorktrees(root)
        pruned.push(root)
      } catch (error) {
        // A root whose worktrees could not be listed is remembered as
        // unanswerable, so the pass below does not ask it again.
        if (key !== null && !listings.has(key)) listings.set(key, null)
        warn(`workbench: sweeping ${root} failed: ${describe(error)}`)
      }
    })))

    if (live) rows = await readRows()
    let entries = []
    try {
      entries = await readdir(worktreesDir, { withFileTypes: true })
    } catch (error) {
      // Nothing has ever been created here, which is the state of a fresh install.
      if (error.code !== 'ENOENT') warn(`workbench: listing ${worktreesDir} failed: ${describe(error)}`)
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(worktreesDir, entry.name)
      const real = await canonicalPath(dir)
      if (kept.has(real)) continue
      const row = rows.get(real)
      if (row === undefined) {
        // No row, and the pass above found no registration for it either (a
        // registered one was removed there, or kept and is in `kept`). Whatever
        // it is, it is not deleted: it may hold changes nobody committed, and
        // it may be a worktree another process is creating right now. A person
        // decides.
        strays.push(dir)
        warn(`workbench: keeping ${dir}: ${await entryKind(join(dir, '.git')) !== null
          ? 'it is a git working tree that no run claims'
          : 'no run claims it and git has no worktree registered for it'}`)
        continue
      }
      // A row claims it. Whether git still has it is asked with the row's
      // repository locked, so the answer cannot change between the question
      // and the decision.
      await inRepository(row.repoRoot, async () => {
        let worktrees = await worktreesOf(row.repoRoot)
        if (live && worktrees !== null && !worktrees.some((worktree) => worktree.path === real)) {
          // The listing is the one the first pass took. A worktree prepared
          // since then is not in it, so the question is asked again, with the
          // lane held, before the directory is reported as a stray.
          try {
            worktrees = await git.listWorktrees(row.repoRoot)
          } catch {
            worktrees = null
          }
        }
        if (worktrees !== null && !worktrees.some((worktree) => worktree.path === real)) strays.push(dir)
      })
    }
    return { removed, pruned, strays }
  }

  // ── release ──────────────────────────────────────────────────────────────
  // A manager belongs to the plugin instance that made it. When that instance
  // is unloaded the manager is released: new work is refused, and work that is
  // already running is awaited, so a dispose never lands in the middle of a
  // worktree being created or removed.
  let released = false
  let active = 0
  const quiet = []

  function operation(label, task) {
    if (released) {
      return Promise.reject(new WorkspaceError(
        `workspace: the manager has been released; ${label} is refused`,
        { code: 'RELEASED' },
      ))
    }
    active += 1
    let result
    try {
      result = Promise.resolve(task())
    } catch (error) {
      result = Promise.reject(error)
    }
    return result.finally(() => {
      active -= 1
      if (active === 0) quiet.splice(0).forEach((resolve) => resolve())
    })
  }

  /** Refuse new work from now on, and resolve when nothing is running any more. */
  async function dispose() {
    released = true
    while (active > 0) await new Promise((resolve) => { quiet.push(resolve) })
  }

  return {
    pathFor,
    branchFor,
    baseFor: (input) => operation('baseFor', () => baseFor(input)),
    prepare: (input) => operation('prepare', () => prepare(input)),
    commit: (input) => operation('commit', () => commit(input)),
    carry: (input) => operation('carry', () => carry(input)),
    merge: (input) => operation('merge', () => merge(input)),
    cleanup: (input) => operation('cleanup', () => cleanup(input)),
    summarize: (path) => operation('summarize', () => summarize(path)),
    isDirty: (path) => operation('isDirty', () => isDirty(path)),
    diff: (input) => operation('diff', () => diff(input)),
    sweep: (input) => operation('sweep', () => sweep(input)),
    dispose,
  }
}
