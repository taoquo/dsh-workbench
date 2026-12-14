import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { minimalEnv, runScript, stopAllScripts, SCRIPT_LIMITS } from '../src/application/scripts.js'
import { tempDir,  makeWorkbench } from './helpers.js'

// The shell, the signals and `env` are POSIX; the workbench only guarantees
// macOS and Linux for this path.
const posix = { skip: process.platform === 'win32' ? 'POSIX only' : false }

/** Variables the shell sets for itself; not something the environment handed it. */
const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

const WIDE = '中'.repeat(12000)
const MIXED = '😀a中'.repeat(5000)
const LINES = `${'x'.repeat(2999)}\n`.repeat(12)
/** What a decoder leaves where a character was cut in half. */
const REPLACEMENT = '�'

async function withEnv(values, run) {
  const saved = Object.keys(values).map((name) => [name, process.env[name]])
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  try {
    return await run()
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

async function inTempDir(run) {
  const dir = tempDir('wb-scripts-')
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function run(options) {
  const chunks = []
  const result = await runScript({ ...options, onChunk: (chunk) => chunks.push(chunk) })
  const text = (stream) => chunks.filter((chunk) => chunk.stream === stream).map((chunk) => chunk.text).join('')
  return { result, chunks, stdout: text('stdout'), stderr: text('stderr') }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function pidIn(dir) {
  return Number((await readFile(join(dir, 'pid'), 'utf8')).trim())
}

/** Poll until `check` holds, so a process is given the moment it needs to finish dying. */
async function waitFor(check, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise((resolve) => { setTimeout(resolve, 25) })
  }
  return check()
}

/** Fail instead of hanging the suite when a promise never settles. */
async function within(promise, ms) {
  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`did not settle within ${ms}ms`)), ms)
  })
  try {
    return await Promise.race([promise, guard])
  } finally {
    clearTimeout(timer)
  }
}

function bytes(text) {
  return Buffer.byteLength(text, 'utf8')
}

test('the limits are the documented ones and cannot be changed', { skip: posix.skip }, () => {
  assert.deepEqual(SCRIPT_LIMITS, { timeoutMs: 10 * 60 * 1000, chunkBytes: 4096, killGraceMs: 5000 })
  assert.throws(() => { SCRIPT_LIMITS.chunkBytes = 1 }, TypeError)
})

test('the minimal environment is the run, the three variables a program needs, and nothing else', { skip: posix.skip }, async () => {
  await withEnv({
    WORKBENCH_TEST_SECRET: 'do-not-leak',
    WORKBENCH_TEST_TOKEN: 'tok',
    WORKBENCH_TEST_UNSET: undefined,
    NODE_OPTIONS: '--no-warnings',
    TERM: 'xterm-256color',
  }, () => {
    const env = minimalEnv({
      taskId: 'task-1',
      runId: 'run-1',
      worktree: '/tmp/wb-worktrees/run-1',
      branch: 'workbench/run-1',
    })
    assert.deepEqual(env, {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG || 'C.UTF-8',
      TERM: 'dumb',
      WORKBENCH_TASK_ID: 'task-1',
      WORKBENCH_RUN_ID: 'run-1',
      WORKBENCH_WORKTREE: '/tmp/wb-worktrees/run-1',
      WORKBENCH_BRANCH: 'workbench/run-1',
    })
    assert.deepEqual(Object.keys(minimalEnv({})).sort(), ['HOME', 'LANG', 'PATH', 'TERM'])
  })
})

test('a fact of the run that is null or undefined is left out of the environment', { skip: posix.skip }, () => {
  const env = minimalEnv({ taskId: 'task-1', runId: null, worktree: undefined, branch: 'workbench/run-1' })
  assert.equal(env.WORKBENCH_TASK_ID, 'task-1')
  assert.equal(env.WORKBENCH_BRANCH, 'workbench/run-1')
  assert.equal('WORKBENCH_RUN_ID' in env, false)
  assert.equal('WORKBENCH_WORKTREE' in env, false)
})

test('without PATH, HOME or LANG on the host the environment falls back', { skip: posix.skip }, async () => {
  await withEnv({ PATH: undefined, HOME: undefined, LANG: undefined }, () => {
    assert.deepEqual(minimalEnv({}), {
      PATH: '/usr/bin:/bin',
      HOME: homedir(),
      LANG: 'C.UTF-8',
      TERM: 'dumb',
    })
  })
})

test('passthrough copies the named variables and only those that exist', { skip: posix.skip }, async () => {
  await withEnv({
    WORKBENCH_TEST_SECRET: 'do-not-leak',
    WORKBENCH_TEST_TOKEN: 'tok',
    WORKBENCH_TEST_UNSET: undefined,
    NODE_OPTIONS: '--no-warnings',
    TERM: 'xterm-256color',
    WORKBENCH_TASK_ID: 'another-run',
  }, () => {
    const env = minimalEnv({
      taskId: 'task-1',
      passthrough: ['WORKBENCH_TEST_TOKEN', 'WORKBENCH_TEST_UNSET', 'WORKBENCH_TEST_SECRET'],
    })
    assert.deepEqual(env, {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG || 'C.UTF-8',
      TERM: 'dumb',
      WORKBENCH_TASK_ID: 'task-1',
      WORKBENCH_TEST_TOKEN: 'tok',
      WORKBENCH_TEST_SECRET: 'do-not-leak',
    })

    // What the script is told about itself is not up for negotiation.
    const reserved = minimalEnv({
      taskId: 'task-1',
      runId: 'run-1',
      worktree: '/tmp/wt',
      branch: 'workbench/run-1',
      passthrough: ['TERM', 'WORKBENCH_TASK_ID', 'WORKBENCH_RUN_ID', 'WORKBENCH_WORKTREE', 'WORKBENCH_BRANCH'],
    })
    assert.equal(reserved.TERM, 'dumb')
    assert.deepEqual(
      [reserved.WORKBENCH_TASK_ID, reserved.WORKBENCH_RUN_ID, reserved.WORKBENCH_WORKTREE, reserved.WORKBENCH_BRANCH],
      ['task-1', 'run-1', '/tmp/wt', 'workbench/run-1'],
    )
  })
})

test('a script sees the run and the passthrough names, and nothing else from the workbench process', { skip: posix.skip }, async () => {
  await withEnv({
    WORKBENCH_TEST_SECRET: 'do-not-leak',
    WORKBENCH_TEST_TOKEN: 'tok',
    WORKBENCH_TEST_UNSET: undefined,
  }, async () => {
    await inTempDir(async (dir) => {
      const env = minimalEnv({
        taskId: 'task-1',
        runId: 'run-1',
        worktree: dir,
        branch: 'workbench/run-1',
        passthrough: ['WORKBENCH_TEST_TOKEN', 'WORKBENCH_TEST_UNSET'],
      })
      const { result, stdout, stderr } = await run({ command: 'env', cwd: dir, env })
      assert.deepEqual(result, { code: 0, signal: null, timedOut: false, durationMs: result.durationMs })
      assert.equal(stderr, '')

      const lines = stdout.split('\n').filter((line) => line !== '')
      const value = (name) => lines.find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1)
      assert.equal(value('WORKBENCH_TEST_SECRET'), undefined, 'the marker must not reach the script')
      assert.equal(value('WORKBENCH_TEST_UNSET'), undefined)
      assert.equal(value('WORKBENCH_TEST_TOKEN'), 'tok')
      assert.equal(value('TERM'), 'dumb')
      assert.equal(value('PATH'), env.PATH)
      assert.equal(value('HOME'), env.HOME)
      assert.equal(value('LANG'), env.LANG)
      assert.equal(value('WORKBENCH_TASK_ID'), 'task-1')
      assert.equal(value('WORKBENCH_RUN_ID'), 'run-1')
      assert.equal(value('WORKBENCH_WORKTREE'), dir)
      assert.equal(value('WORKBENCH_BRANCH'), 'workbench/run-1')

      const names = lines.map((line) => line.slice(0, line.indexOf('=')))
      assert.deepEqual(names.filter((name) => !SHELL_OWN.has(name)).sort(), Object.keys(env).sort())
    })
  })
})

test('an omitted environment is empty, not the workbench process environment', { skip: posix.skip }, async () => {
  await withEnv({ WORKBENCH_TEST_SECRET: 'do-not-leak' }, async () => {
    await inTempDir(async (dir) => {
      const { result, stdout } = await run({ command: 'env', cwd: dir })
      assert.equal(result.code, 0)
      assert.equal(stdout.includes('WORKBENCH_TEST_SECRET'), false)
      assert.equal(stdout.includes('do-not-leak'), false)
    })
  })
})

test('output arrives in pieces of at most chunkBytes bytes that add up to what was printed', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    await writeFile(join(dir, 'wide.txt'), WIDE)
    await writeFile(join(dir, 'mixed.txt'), MIXED)
    const env = minimalEnv({ worktree: dir })

    for (const [file, original] of [['wide.txt', WIDE], ['mixed.txt', MIXED]]) {
      const { result, chunks, stdout } = await run({ command: `cat ${file}`, cwd: dir, env })
      assert.equal(result.code, 0, file)
      assert.ok(chunks.length >= 9, `${file}: ${chunks.length} pieces`)
      for (const chunk of chunks) {
        assert.equal(chunk.stream, 'stdout', file)
        assert.ok(bytes(chunk.text) <= SCRIPT_LIMITS.chunkBytes, `${file}: piece of ${bytes(chunk.text)} bytes`)
        assert.equal(chunk.text.includes(REPLACEMENT), false, `${file}: a character was split`)
      }
      assert.equal(stdout, original, file)
    }
  })
})

test('a full piece stops at its last newline', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    await writeFile(join(dir, 'lines.txt'), LINES)
    const { result, chunks, stdout } = await run({ command: 'cat lines.txt', cwd: dir, env: minimalEnv({ worktree: dir }) })
    assert.equal(result.code, 0)
    assert.ok(chunks.length >= 12, `${chunks.length} pieces`)
    for (const chunk of chunks) {
      assert.ok(bytes(chunk.text) <= 3000, `a piece of ${bytes(chunk.text)} bytes ran past the line it started in`)
      if (bytes(chunk.text) === 3000) assert.ok(chunk.text.endsWith('\n'))
    }
    assert.equal(stdout, LINES)
  })
})

test('a character is never split, even when a read ends in the middle of it', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    await writeFile(join(dir, 'wide.txt'), WIDE)
    const env = minimalEnv({ worktree: dir })

    const single = await run({ command: "printf '\\344'; sleep 0.2; printf '\\270\\255\\n'", cwd: dir, env })
    assert.deepEqual(single.chunks, [{ stream: 'stdout', text: '中\n' }])
    assert.equal(single.result.code, 0)

    // The head of the character goes out with the first piece of the next
    // read, which must still fit inside the limit.
    const followed = await run({ command: "printf '\\344'; sleep 0.2; printf '\\270\\255'; cat wide.txt", cwd: dir, env })
    assert.ok(bytes(followed.chunks[0].text) <= SCRIPT_LIMITS.chunkBytes)
    assert.equal(followed.stdout, `中${WIDE}`)
    for (const chunk of followed.chunks) assert.equal(chunk.text.includes(REPLACEMENT), false)

    // A head that the next read does not continue is not a character: the script
    // wrote a broken byte, and it is reported as one.
    const broken = await run({ command: "printf '\\344'; sleep 0.2; cat wide.txt", cwd: dir, env })
    assert.equal(broken.stdout, `${REPLACEMENT}${WIDE}`)

    // The same bytes in one read are reported the same way.
    const together = await run({ command: "printf '\\344'; cat wide.txt", cwd: dir, env })
    assert.equal(together.stdout, `${REPLACEMENT}${WIDE}`)
  })
})

test('stdout and stderr are reported on their own streams', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const env = minimalEnv({ worktree: dir })
    const small = await run({ command: 'printf out; printf err >&2; printf out-again', cwd: dir, env })
    assert.equal(small.stdout, 'outout-again')
    assert.equal(small.stderr, 'err')
    // How many pieces the three writes arrive in depends on how the reads
    // race with them; which stream each one belongs to does not.
    assert.ok(small.chunks.length >= 2)
    for (const chunk of small.chunks) assert.ok(['stdout', 'stderr'].includes(chunk.stream))

    const large = await run({
      command: `head -c 20000 /dev/zero | tr '\\000' 'o'; head -c 20000 /dev/zero | tr '\\000' 'e' >&2`,
      cwd: dir,
      env,
    })
    assert.equal(large.result.code, 0)
    assert.equal(large.stdout, 'o'.repeat(20000))
    assert.equal(large.stderr, 'e'.repeat(20000))
    for (const chunk of large.chunks) {
      assert.ok(bytes(chunk.text) <= SCRIPT_LIMITS.chunkBytes)
      assert.equal(chunk.text, chunk.text[0].repeat(chunk.text.length), 'one stream per piece')
    }
    assert.ok(large.chunks.filter((chunk) => chunk.stream === 'stdout').length >= 5)
    assert.ok(large.chunks.filter((chunk) => chunk.stream === 'stderr').length >= 5)
  })
})

test('a non-zero exit code is the result, and the output before it is still reported', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const { result, stdout, stderr } = await run({
      command: 'echo before; echo problem >&2; exit 3',
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
    })
    assert.deepEqual(result, { code: 3, signal: null, timedOut: false, durationMs: result.durationMs })
    assert.equal(stdout, 'before\n')
    assert.equal(stderr, 'problem\n')
  })
})

test('a script that sleeps past its timeout is stopped and reported as timed out', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const startedAt = Date.now()
    const { result, chunks } = await run({
      command: 'echo $$ > pid; echo started; exec sleep 30',
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
      timeoutMs: 300,
    })
    const elapsed = Date.now() - startedAt
    const pid = await pidIn(dir)
    assert.deepEqual(result, { code: null, signal: 'SIGTERM', timedOut: true, durationMs: result.durationMs })
    assert.ok(elapsed < 3000, `took ${elapsed}ms`)
    assert.ok(result.durationMs >= 300)
    assert.equal(alive(pid), false, 'the script is still running')
    assert.equal(chunks.map((chunk) => chunk.text).join(''), 'started\n')
  })
})

test('a script that ignores SIGTERM is killed after the grace period', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const startedAt = Date.now()
    const { result } = await run({
      command: "trap '' TERM; echo $$ > pid; exec sleep 60",
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
      timeoutMs: 300,
    })
    const elapsed = Date.now() - startedAt
    const pid = await pidIn(dir)
    assert.deepEqual(result, { code: null, signal: 'SIGKILL', timedOut: true, durationMs: result.durationMs })
    assert.ok(elapsed >= SCRIPT_LIMITS.killGraceMs, `took ${elapsed}ms`)
    assert.ok(elapsed < SCRIPT_LIMITS.killGraceMs + 4000, `took ${elapsed}ms`)
    assert.equal(alive(pid), false, 'the script is still running')
  })
})

test('a process the script leaves behind does not hold the result', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const startedAt = Date.now()
    const { result, stdout } = await run({
      command: 'sleep 10 & echo $! > pid; echo started',
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
      timeoutMs: 300,
    })
    const elapsed = Date.now() - startedAt
    const orphan = await pidIn(dir)
    try {
      assert.deepEqual(result, { code: 0, signal: null, timedOut: false, durationMs: result.durationMs })
      assert.equal(stdout, 'started\n')
      assert.ok(elapsed < 4000, `took ${elapsed}ms`)
      assert.equal(alive(orphan), true, 'the background process should still be running')
    } finally {
      process.kill(orphan, 'SIGKILL')
    }
  })
})

test('a process the script leaves behind cannot postpone the result by writing', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const startedAt = Date.now()
    let orphan = null
    try {
      const { result, stdout } = await within(run({
        command: 'while true; do echo tick; sleep 0.1; done & echo $! > pid; echo started',
        cwd: dir,
        env: minimalEnv({ worktree: dir }),
        timeoutMs: 30_000,
      }), 8000)
      const elapsed = Date.now() - startedAt
      orphan = await pidIn(dir)
      assert.deepEqual(result, { code: 0, signal: null, timedOut: false, durationMs: result.durationMs })
      assert.equal(stdout.includes('started\n'), true)
      assert.ok(elapsed < 4000, `took ${elapsed}ms`)
      assert.equal(alive(orphan), true, 'the background process should still be running')
    } finally {
      orphan ??= await pidIn(dir).catch(() => null)
      if (orphan !== null && alive(orphan)) process.kill(orphan, 'SIGKILL')
    }
  })
})

test('a timeout stops what the script started, not only the shell', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const { result } = await within(run({
      command: 'sleep 30 & echo $! > pid; wait',
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
      timeoutMs: 300,
    }), 8000)
    const pid = await pidIn(dir)
    assert.deepEqual(result, { code: null, signal: 'SIGTERM', timedOut: true, durationMs: result.durationMs })
    assert.equal(await waitFor(() => !alive(pid), 3000), true, 'the background process is still running')
  })
})

test('stopAllScripts ends a running script and what it started', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const script = run({
      command: 'sleep 30 & echo $! > pid; echo started; wait',
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
      timeoutMs: 30_000,
    })
    const wrote = await waitFor(() => { try { return existsSync(join(dir, 'pid')) } catch { return false } }, 3000)
    assert.equal(wrote, true, 'the script never started')
    const pid = await pidIn(dir)
    stopAllScripts()
    const { result } = await within(script, 8000)
    assert.deepEqual(result, { code: null, signal: 'SIGTERM', timedOut: false, durationMs: result.durationMs })
    assert.equal(await waitFor(() => !alive(pid), 3000), true, 'the background process is still running')
  })
})

test('unloading the workbench ends a script that is still running', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const workbench = makeWorkbench()
    try {
      const script = run({
        command: 'sleep 30 & echo $! > pid; echo started; wait',
        cwd: dir,
        env: minimalEnv({ worktree: dir }),
        timeoutMs: 30_000,
      })
      const wrote = await waitFor(() => { try { return existsSync(join(dir, 'pid')) } catch { return false } }, 3000)
      assert.equal(wrote, true, 'the script never started')
      const pid = await pidIn(dir)
      await workbench.service.shutdown()
      const { result } = await within(script, 8000)
      assert.deepEqual(result, { code: null, signal: 'SIGTERM', timedOut: false, durationMs: result.durationMs })
      assert.equal(await waitFor(() => !alive(pid), 3000), true, 'the background process is still running')
    } finally {
      workbench.close()
    }
  })
})

test('a timeout that is not a positive number does not kill the script', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    for (const timeoutMs of [0, Infinity]) {
      const result = await runScript({ command: 'echo quick', cwd: dir, env: minimalEnv({ worktree: dir }), timeoutMs })
      assert.deepEqual(result, { code: 0, signal: null, timedOut: false, durationMs: result.durationMs })
    }
  })
})

test('a shell that cannot be spawned is code 127 with one line on stderr', { skip: posix.skip }, async () => {
  await inTempDir(async (dir) => {
    const { result, chunks } = await run({
      command: 'echo never',
      cwd: dir,
      env: minimalEnv({ worktree: dir }),
      shell: '/no/such/shell',
    })
    assert.deepEqual(result, { code: 127, signal: null, timedOut: false, durationMs: result.durationMs })
    assert.equal(chunks.length, 1)
    assert.equal(chunks[0].stream, 'stderr')
    assert.match(chunks[0].text, /\/no\/such\/shell/)
    assert.match(chunks[0].text, /ENOENT/)
    assert.ok(chunks[0].text.endsWith('\n'))
  })
})

test('a script with no directory to run in is code 127, never a rejection', { skip: posix.skip }, async () => {
  const { result, chunks } = await run({ command: 'echo never', env: {} })
  assert.deepEqual(result, { code: 127, signal: null, timedOut: false, durationMs: result.durationMs })
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].stream, 'stderr')
  assert.match(chunks[0].text, /cwd/)

  const badCwd = await run({ command: 'echo never', cwd: 5, env: {} })
  assert.equal(badCwd.result.code, 127)
  assert.equal(badCwd.chunks.length, 1)
  assert.match(badCwd.chunks[0].text, /cwd/)
})
