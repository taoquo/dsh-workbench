import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The default workspace, made ready to hold work.
 *
 * A run that changes files works in a git worktree of its own, and a worktree
 * needs a repository with a commit to start from. The workbench's own
 * workspace — `~/.dsh/workspace` unless an operator named another directory —
 * is where a task runs when it has no worktree, so on a fresh install it does
 * not exist yet and every such run would degrade to read-only.
 *
 * This creates it and gives it an empty first commit. It is deliberately
 * narrow: only a directory that is missing or empty is initialised. Anything
 * a person put there — files without git, a repository of their own — is left
 * exactly as it is, and a run that cannot use it says why.
 *
 * It runs synchronously at boot, before the service exists, so no run can be
 * started against a workspace that is still being prepared. Git runs with
 * three environment variables and nothing else, the same rule as `git.js`.
 */

const INIT_MESSAGE = 'workbench: 初始化工作区'

function git(cwd, args, { gitPath, timeoutMs }) {
  const env = {}
  for (const name of ['PATH', 'HOME', 'LANG']) {
    if (process.env[name] !== undefined) env[name] = process.env[name]
  }
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_EDITOR = 'true'
  return execFileSync(gitPath, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

/**
 * @param {object} options
 * @param {string} options.path the default workspace directory
 * @param {string} [options.gitPath]
 * @param {number} [options.timeoutMs] per git command
 * @returns {{status: 'created' | 'ready' | 'skipped' | 'failed', reason?: string, detail?: string}}
 *   `created` — this call made the repository; `ready` — it was one already;
 *   `skipped` — it exists but is not ours to initialise (`reason` says why);
 *   `failed` — git could not do it (`detail` says how).
 */
export function ensureDefaultWorkspace({ path, gitPath = 'git', timeoutMs = 30_000 } = {}) {
  if (typeof path !== 'string' || path === '') return { status: 'skipped', reason: 'no_path' }
  const run = (args) => git(path, args, { gitPath, timeoutMs })
  try {
    if (!existsSync(path)) mkdirSync(path, { recursive: true })
    else if (!statSync(path).isDirectory()) return { status: 'skipped', reason: 'not_a_directory' }

    if (existsSync(join(path, '.git'))) {
      // A repository somebody made is theirs. It is usable when it has a
      // commit; one without commits is reported, not completed for them.
      try {
        return run(['rev-parse', '--verify', '--quiet', 'HEAD']).trim() === ''
          ? { status: 'skipped', reason: 'no_commits' }
          : { status: 'ready' }
      } catch (error) {
        // A git that ran and answered "no HEAD" is a repository without
        // commits. A git that could not run at all is a failure.
        if (typeof error?.status !== 'number') throw error
        return { status: 'skipped', reason: 'no_commits' }
      }
    }
    if (readdirSync(path).length > 0) return { status: 'skipped', reason: 'not_empty' }

    run(['-c', 'init.defaultBranch=main', 'init'])
    // The workbench's own first commit: its identity, no hooks, no signing —
    // a global signing or hook configuration must not decide whether the
    // workspace exists.
    run([
      '-c', 'user.name=workbench',
      '-c', 'user.email=workbench@localhost',
      '-c', 'commit.gpgsign=false',
      'commit', '--allow-empty', '--no-verify', '-m', INIT_MESSAGE,
    ])
    return { status: 'created' }
  } catch (error) {
    return { status: 'failed', reason: String(error?.code ?? 'error'), detail: error?.message ?? String(error) }
  }
}
