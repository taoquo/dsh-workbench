import { spawn } from 'node:child_process'
import { homedir } from 'node:os'

/**
 * Workspace setup / cleanup scripts.
 *
 * A script runs in a worktree the workbench has just created, before any
 * stage has looked at it. Two things follow. The environment is built from a
 * handful of names and nothing else, because the workbench process carries
 * API keys and tokens that a setup script has no business inheriting. And the
 * output is cut into small pieces as it arrives, because it goes straight
 * into the activity stream and a ten-minute build log is not one entry.
 *
 * `runScript` never rejects: a script that fails is a fact to report — an
 * exit code, a signal, a timeout — not an exception to unwind.
 */

export const SCRIPT_LIMITS = Object.freeze({ timeoutMs: 10 * 60 * 1000, chunkBytes: 4096, killGraceMs: 5000 })

/**
 * How long the pipes get to deliver what the child wrote once the child
 * itself is gone. Anything still holding them a second later is a process the
 * script left behind, not the script.
 */
const PIPE_DRAIN_MS = 1000

/**
 * What the script is told about itself and its terminal. A passthrough name
 * may add to the environment but never replace these: the workbench process
 * can be running inside another run's worktree, and the identity a script
 * sees must be the run it belongs to.
 */
const RESERVED = new Set([
  'PATH', 'HOME', 'LANG', 'TERM',
  'WORKBENCH_TASK_ID', 'WORKBENCH_RUN_ID', 'WORKBENCH_WORKTREE', 'WORKBENCH_BRANCH',
])

const EMPTY = Buffer.alloc(0)

/** Every running script's `stop`, so the plugin can end them when it unloads. */
const running = new Set()

/**
 * Stop every script that is still running, with whatever it started. Called
 * when the plugin unloads: a script runs in its own process group, so it
 * would otherwise outlive the workbench that started it.
 */
export function stopAllScripts() {
  for (const stop of [...running]) {
    stop('SIGTERM')
    const timer = setTimeout(() => stop('SIGKILL'), SCRIPT_LIMITS.killGraceMs)
    timer.unref?.()
  }
}

/**
 * The environment a script runs in: the three variables a program needs to
 * find anything, a terminal that does not colour its output, the facts of
 * this run, and whatever the workspace policy asked to pass through.
 */
export function minimalEnv({ taskId, runId, worktree, branch, passthrough = [] } = {}) {
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || homedir(),
    LANG: process.env.LANG || 'C.UTF-8',
    // Colour and cursor escapes would reach the activity stream as noise.
    TERM: 'dumb',
  }
  const identity = {
    WORKBENCH_TASK_ID: taskId,
    WORKBENCH_RUN_ID: runId,
    WORKBENCH_WORKTREE: worktree,
    WORKBENCH_BRANCH: branch,
  }
  for (const [name, value] of Object.entries(identity)) {
    if (value !== null && value !== undefined) env[name] = String(value)
  }
  for (const name of Array.isArray(passthrough) ? passthrough : []) {
    if (typeof name !== 'string' || RESERVED.has(name)) continue
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

/**
 * The bytes at the end of a read that are the head of a character whose tail
 * has not arrived yet. A pipe read can end anywhere, so this is what keeps a
 * multi-byte character from being reported as two broken ones.
 */
function incompleteTail(data) {
  const from = Math.max(0, data.length - 3)
  for (let index = data.length - 1; index >= from; index -= 1) {
    const byte = data[index]
    if ((byte & 0xC0) === 0x80) continue
    if (byte < 0x80) return EMPTY
    const length = byte < 0xE0 ? 2 : byte < 0xF0 ? 3 : 4
    return data.length - index < length ? data.subarray(index) : EMPTY
  }
  return EMPTY
}

/** Where a full piece ends: at its last newline, or failing that at a character boundary. */
function cutAt(data, start, end) {
  const newline = data.lastIndexOf(0x0A, end - 1)
  if (newline >= start) return newline + 1
  let cut = end
  while (cut > start && (data[cut] & 0xC0) === 0x80) cut -= 1
  // A window of nothing but continuation bytes is not a character to protect;
  // cut where the window ends rather than pass on an empty piece forever.
  return cut > start ? cut : end
}

/**
 * Report a stream as pieces of at most `SCRIPT_LIMITS.chunkBytes` bytes.
 *
 * A full piece stops at its last newline, so a chunk in the activity stream
 * is whole lines whenever the output allows it; a full piece without a
 * newline stops at the last character boundary instead. A read that ends
 * inside a character leaves that head for the next read, which starts with
 * it: the character is then cut by a read and not by a piece.
 */
function createChunker(emit) {
  const limit = SCRIPT_LIMITS.chunkBytes
  let head = EMPTY
  return {
    push(buffer) {
      const data = head.length === 0 ? buffer : Buffer.concat([head, buffer])
      const tail = incompleteTail(data)
      const complete = data.length - tail.length
      let start = 0
      while (start < complete) {
        const end = Math.min(start + limit, complete)
        const cut = end < complete ? cutAt(data, start, end) : end
        const text = data.subarray(start, cut).toString('utf8')
        if (text !== '') emit(text)
        start = cut
      }
      head = tail
    },
    /** A character cut off by the end of the stream is still output the script produced. */
    end() {
      if (head.length > 0) emit(head.toString('utf8'))
      head = EMPTY
    },
  }
}

/**
 * Run `command` through `shell` in `cwd` and report what it wrote.
 *
 * @param {object} options
 * @param {string} options.command
 * @param {string} options.cwd       the directory to run in (required)
 * @param {Record<string, string>} options.env the whole environment; never inherited
 * @param {string} [options.shell]
 * @param {number} [options.timeoutMs] not a positive number means no timeout
 * @param {(chunk: { stream: 'stdout' | 'stderr', text: string }) => void} [options.onChunk]
 * @returns {Promise<{ code: number | null, signal: string | null, timedOut: boolean, durationMs: number }>}
 */
export async function runScript({
  command, cwd, env, shell = '/bin/sh', timeoutMs = SCRIPT_LIMITS.timeoutMs, onChunk,
}) {
  const startedAt = Date.now()
  const report = typeof onChunk === 'function' ? onChunk : () => {}
  const chunks = {
    stdout: createChunker((text) => report({ stream: 'stdout', text })),
    stderr: createChunker((text) => report({ stream: 'stderr', text })),
  }

  return new Promise((resolve) => {
    let child = null
    let settled = false
    let exit = null
    let timedOut = false
    let timeoutTimer = null
    let killTimer = null
    let drainTimer = null

    function settle(code, signal) {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      clearTimeout(killTimer)
      clearTimeout(drainTimer)
      if (child !== null) running.delete(stop)
      resolve({ code, signal, timedOut, durationMs: Date.now() - startedAt })
    }

    /** The script never ran: say why on stderr, the way a shell reports a command it cannot start. */
    function fail(error) {
      if (settled) return
      chunks.stderr.push(Buffer.from(`${error?.message ?? error}\n`))
      settle(127, null)
    }

    /**
     * The child is gone, so its exit is the result. If something it started
     * still holds the pipes, `close` may never come: wait a moment for what
     * the child wrote, then stop reading instead of hanging for as long as
     * that other process lives.
     *
     * The deadline starts when the child exits and is never extended. A
     * process the script left behind that keeps writing must not be able to
     * postpone the result for as long as it lives.
     */
    function waitForPipes() {
      if (drainTimer !== null || settled) return
      drainTimer = setTimeout(() => {
        chunks.stdout.end()
        chunks.stderr.end()
        child.stdout.destroy()
        child.stderr.destroy()
        settle(exit.code, exit.signal)
      }, PIPE_DRAIN_MS)
    }

    /**
     * Signal the script and everything it started. The script leads its own
     * process group, so one signal reaches the whole group; a platform where
     * that is not available falls back to the shell alone.
     */
    function stop(signal) {
      if (child?.pid === undefined) return
      try {
        process.kill(-child.pid, signal)
      } catch {
        try {
          child.kill(signal)
        } catch {
          // Already gone.
        }
      }
    }

    // A script must run where the caller says. Inheriting the workbench's own
    // directory would point a cleanup script at the wrong tree.
    if (typeof cwd !== 'string' || cwd === '') {
      fail(new Error('runScript needs the directory to run in (cwd)'))
      return
    }
    try {
      // An omitted environment is empty, not the workbench's: the whole point
      // of the minimal environment is that nothing else is inherited.
      child = spawn(shell, ['-c', command], {
        cwd, env: env ?? {}, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      })
    } catch (error) {
      fail(error)
      return
    }
    running.add(stop)

    for (const stream of ['stdout', 'stderr']) {
      child[stream].on('data', (buffer) => chunks[stream].push(buffer))
      child[stream].on('end', () => chunks[stream].end())
    }

    // A shell that cannot be spawned arrives here (its streams then close
    // without an exit); so does a signal that could not be delivered.
    child.on('error', fail)
    child.once('exit', (code, signal) => {
      exit = { code, signal }
      waitForPipes()
    })
    child.once('close', (code, signal) => settle(code, signal))

    // A timeout that is not a positive number means "no timeout" rather than
    // "kill the script at once".
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        // An exited child cannot time out; only its pipes are still open.
        if (exit !== null) return
        timedOut = true
        stop('SIGTERM')
        killTimer = setTimeout(() => stop('SIGKILL'), SCRIPT_LIMITS.killGraceMs)
      }, timeoutMs)
    }
  })
}
