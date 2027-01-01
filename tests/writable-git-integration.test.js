import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withWorkbench, readyItem } from './fixtures.js'
import { createDshRuntime } from '../src/runtime/dsh.js'
import { createGit } from '../src/application/git.js'
import { createWorkspaceManager } from '../src/application/run-workspace.js'
import { tempDir } from './helpers.js'

// The whole writable path against real git: a run that may change files gets
// its own worktree, the stages write and run commands in it, the last stage
// hands the diff to the review, accepting commits to the run's branch, and
// closing the task removes the worktree and keeps the branch. Without git
// there is nothing to test.
const gitAvailable = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
const skip = gitAvailable ? false : 'git --version failed'

const HOST_TOOLS = ['read', 'glob', 'grep', 'write', 'edit', 'bash']
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

/**
 * A host whose agent does what a real one does in a writable stage: it writes
 * files and runs a command in the directory its session was created in. Every
 * host call the DSH runtime makes is answered the way the real host answers.
 */
function writingHost({ holdFirstTurn = false } = {}) {
  const seen = { prompts: [], appended: [], cwds: [], restricted: [] }
  const turns = new Map()
  // With `holdFirstTurn` the first turn stays open until it is canceled: a run
  // that can be canceled in the middle of its work.
  let held = false
  let release = () => {}
  const gate = new Promise((resolve) => { release = resolve })
  const agents = {
    factory: {},
    async create(options) {
      const cwd = options.meta?.cwd
      seen.cwds.push(cwd)
      const messages = []
      const events = []
      const listeners = new Map()
      let lastReply = ''
      const session = {
        get seq() { return events.length },
        eventAt: (seq) => events[seq],
        deriveMessages: () => [
          ...messages,
          { role: 'assistant', content: [{ type: 'text', text: lastReply }] },
        ],
        append(type, data) { seen.appended.push({ type, data, cwd }) },
      }
      const append = (type, data) => {
        const event = { seq: events.length, type, data }
        events.push(event)
        for (const listener of [...(listeners.get('session/event') ?? [])]) listener(session, event)
      }
      const ctx = {
        tools: {
          schemas: () => HOST_TOOLS.map((name) => ({ name })),
          restrict(filter) { seen.restricted.push(filter) },
        },
      }
      await options.setup?.(ctx, { id: 'fake-agent' })
      return {
        agent: {
          followup(message) {
            messages.push(message)
            seen.prompts.push(message)
            const turn = (turns.get(cwd) ?? 0) + 1
            turns.set(cwd, turn)
            if (holdFirstTurn && turn === 1 && !held) held = true
            append('turn/start', { turn })
            // The work of the stage, in the session's own directory.
            writeFileSync(join(cwd, `stage-${turn}.txt`), `written by turn ${turn}\n`)
            if (turn === 2) {
              appendFileSync(join(cwd, 'README.md'), 'changed by the agent\n')
              mkdirSync(join(cwd, 'src'), { recursive: true })
              writeFileSync(join(cwd, 'src', 'added.js'), 'export const added = true\n')
            }
            if (turn === 3) {
              const command = 'echo made-by-shell > shell-made.txt'
              spawnSync('sh', ['-c', command], { cwd })
              append('tool/call', { turn, step: 1, callId: `call_${turn}`, name: 'bash', arguments: JSON.stringify({ command }) })
              append('tool/result', {
                turn, step: 1, callId: `call_${turn}`,
                message: { role: 'tool', name: 'bash', callId: `call_${turn}`, content: [{ type: 'text', text: '' }] },
              })
            }
            // A gate stage's answer has to end with a verdict line, or the run stops there.
            const isGate = JSON.stringify(message).includes('本阶段是把关阶段')
            lastReply = `第 ${turn} 阶段完成${isGate ? '\n判定：通过' : ''}`
            append('assistant/message', { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: lastReply }] } })
            append('turn/end', { turn, reason: 'end_turn' })
          },
          whenIdle: () => (held ? gate.then(() => { held = false }) : Promise.resolve()),
          cancel() { release() },
          model: { current: () => ({ provider: 'fake', model: 'fake-model' }) },
          session,
          ctx: {
            on(type, listener) {
              const ofType = listeners.get(type) ?? new Set()
              ofType.add(listener)
              listeners.set(type, ofType)
              return () => ofType.delete(listener)
            },
          },
        },
        async dispose() {},
      }
    },
  }
  return {
    seen,
    getService(name) {
      if (name === 'agents') return agents
      if (name === 'sessions') return { create() {}, list() {} }
      return undefined
    },
  }
}

/** A repository with one commit, a worktrees directory and the real manager. */
function withRepo(run) {
  const root = tempDir('wb-e2e-')
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  const worktreesDir = join(root, 'worktrees')
  for (const dir of [repo, home, worktreesDir]) mkdirSync(dir, { recursive: true })
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(root, 'xdg'), GIT_CONFIG_NOSYSTEM: '1' }
  const raw = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env })
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
    return result.stdout
  }
  raw('init', '-q')
  raw('symbolic-ref', 'HEAD', 'refs/heads/main')
  raw('config', 'user.name', 'Fixture')
  raw('config', 'user.email', 'fixture@localhost')
  raw('config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, 'README.md'), '# fixture\n')
  raw('add', '-A')
  raw('commit', '-q', '--no-verify', '-m', 'base')
  const workspaces = createWorkspaceManager({ worktreesDir, git: createGit({ env }) })
  const rawAt = (dir) => (...args) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env })
    assert.equal(result.status, 0, `git ${args.join(' ')} in ${dir}: ${result.stderr}`)
    return result.stdout
  }
  return run({ root, repo, worktreesDir, workspaces, raw, rawAt }).finally(() => {
    rmSync(root, { recursive: true, force: true })
  })
}

/** Drive the outbox and the agents until the run has stopped moving. */
async function settle(service, drain, drainAsync, runId, until = ['completed', 'awaiting_review', 'failed', 'blocked', 'canceled']) {
  for (let round = 0; round < 200; round += 1) {
    drain()
    await drainAsync()
    await tick()
    const run = service.getRun(runId).run
    if (until.includes(run.status)) return run
  }
  const last = service.getRun(runId).run
  throw new Error(`run ${runId} did not settle: ${JSON.stringify({
    status: last.status, waiting: last.waitingReason,
    stages: last.stages?.map((entry) => [entry.stageId, entry.status]),
    outbox: service.listOutbox(20).map((row) => [row.kind, row.status, row.attempts, row.lastError]),
    activity: service.listActivity({ runId, limit: 40 }).entries.map((entry) => [entry.kind, JSON.stringify(entry.payload).slice(0, 160)]),
  })}`)
}

const CHANGED = ['README.md', 'shell-made.txt', 'src/added.js', 'stage-1.txt', 'stage-2.txt', 'stage-3.txt', 'stage-4.txt']

test('a writable run works in its own worktree, is reviewed as a diff, commits on acceptance, and leaves the main tree alone', { skip }, async () => {
  await withRepo(async ({ repo, worktreesDir, workspaces, raw }) => {
    const host = writingHost()
    const runtime = createDshRuntime({
      getService: host.getService, enabled: true, timeoutMs: 5000, workspace: workspaces,
      // The lists the live plugin configures; the host exposes them all.
      tools: ['read', 'glob', 'grep'],
      writableTools: ['write', 'edit'],
      shellTools: ['bash'],
    })
    const serviceDir = tempDir('wb-e2e-home-')
    try {
      await withWorkbench(async ({ service, db, drain, drainAsync }) => {
        // The workspace is the repository; the workbench's own files live elsewhere.
        db.prepare('UPDATE workspace SET root_path = ?').run(repo)
        service.updateWorkspacePolicy({ policy: { writeRoots: [repo] } }, 'human:local')
        const head = raw('rev-parse', 'HEAD').trim()

        const item = readyItem(service, { title: 'Add the thing' })
        service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
        drain()
        const run1 = service.listRunsForItem(item.id)[0]
        assert.equal(run1.isolation.kind, 'worktree')
        assert.equal(service.getRun(run1.id).workspace.status, 'creating', 'no stage runs before the worktree exists')
        assert.equal(service.getRun(run1.id).stages.length, 0)

        const finished = await settle(service, drain, drainAsync, run1.id)
        assert.equal(finished.status, 'completed', JSON.stringify(finished.waitingReason ?? ''))
        const work1 = service.getRun(run1.id).workspace
        assert.equal(work1.status, 'ready')
        assert.equal(work1.path, join(worktreesDir, run1.id))
        assert.equal(work1.branch, `workbench/${run1.id}`)
        assert.equal(work1.baseCommit, head)
        assert.deepEqual(host.seen.cwds, [work1.path, work1.path, work1.path, work1.path], 'every stage ran inside the worktree')
        assert.ok(host.seen.appended.some((entry) => entry.type === 'sandbox/mode' && entry.data.mode === 'workspace-write'))
        assert.ok(host.seen.appended.some((entry) => entry.type === 'approval/policy' && entry.data.policy === 'never'))

        // The user's working tree was never touched.
        assert.equal(raw('status', '--porcelain'), '')
        assert.equal(raw('rev-parse', 'HEAD').trim(), head)
        assert.equal(readFileSync(join(work1.path, 'src', 'added.js'), 'utf8'), 'export const added = true\n')

        // What the review gets: the diff of the run, as the primary deliverable.
        const detail = service.getWorkItem(item.id)
        assert.equal(detail.workItem.status, 'awaiting_review')
        const primary = detail.artifacts.find((artifact) => artifact.role === 'primary')
        assert.equal(primary.uri, `workbench://run/${run1.id}/diff.json`)
        assert.equal(primary.mime, 'application/json')
        const document = JSON.parse(service.artifactContent({ id: primary.id }).content)
        assert.deepEqual(document.files.map((file) => file.path).sort(), [...CHANGED].sort())
        assert.equal(document.stats.files, CHANGED.length)
        assert.equal(document.base, head)
        assert.equal(document.branch, `workbench/${run1.id}`)
        const patch = detail.artifacts.find((artifact) => artifact.uri.endsWith('/diff.patch'))
        assert.match(service.artifactContent({ id: patch.id }).content, /^diff --git a\/README\.md b\/README\.md$/m)

        // Sent back with a comment: the next run starts from the last accepted
        // state with the unaccepted changes carried over (the test below is
        // about that), and the first worktree keeps what it had.
        service.addReviewComment({ artifactId: primary.id, path: 'README.md', line: 2, body: '这行换个说法' })
        const sentBack = service.requestChanges({ id: item.id, expectedRevision: detail.workItem.revision, note: '重做' }, 'human:local')
        assert.equal(sentBack.comments, 1)
        const run2 = service.startRun({ workItemId: item.id }).run
        assert.notEqual(run2.id, run1.id)
        const again = await settle(service, drain, drainAsync, run2.id)
        assert.equal(again.status, 'completed')
        const work2 = service.getRun(run2.id).workspace
        assert.equal(work2.baseCommit, head, 'not from the unaccepted work of the first run')
        assert.equal(readFileSync(join(work1.path, 'stage-4.txt'), 'utf8'), 'written by turn 4\n', 'the first worktree keeps its changes')
        assert.equal(existsSync(join(work2.path, 'stage-4.txt')), true)
        const brief = host.seen.prompts.at(-4)
        assert.match(brief.content[0].text, /人工要求修改：[\s\S]*- README\.md:2 — 这行换个说法/)
        const primary2 = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
        assert.equal(primary2.uri, `workbench://run/${run2.id}/diff.json`)

        // Accepting commits to the run's branch. It is not a merge.
        const accepted = service.acceptDeliverable({ id: primary2.id, note: '可以' }, 'human:local')
        assert.equal(accepted.commitQueued, true)
        assert.equal(accepted.completed, false, 'the acceptance criterion is still unverified')
        await drainAsync()
        const committed = service.getRun(run2.id).workspace
        assert.equal(committed.status, 'committed')
        assert.equal(raw('rev-parse', `workbench/${run2.id}`).trim(), committed.commit.sha)
        assert.equal(raw('log', '-1', '--format=%s', `workbench/${run2.id}`).trim(), committed.commit.message)
        assert.match(committed.commit.message, new RegExp(`^workbench: Add the thing \\(run ${run2.id}\\)$`))
        assert.deepEqual(raw('show', '--name-only', '--format=', committed.commit.sha).trim().split('\n').sort(), [...CHANGED].sort())
        assert.equal(raw('rev-parse', `workbench/${run1.id}`).trim(), head, 'work that was sent back was never committed')
        assert.equal(raw('status', '--porcelain'), '')
        assert.equal(raw('rev-parse', 'HEAD').trim(), head, 'main did not move')

        // Closing the task removes both worktrees and keeps both branches.
        const criterion = service.getWorkItem(item.id).acceptanceCriteria?.[0]
          ?? detail.workItem.acceptanceCriteria?.[0]
        const current = service.getWorkItem(item.id).workItem
        service.verifyCriterion({
          id: item.id, criterionId: criterion.id, status: 'passed', expectedRevision: current.revision,
        }, 'human:local')
        const completed = service.getWorkItem(item.id).workItem
        assert.equal(completed.status, 'completed')
        service.transition({ id: item.id, to: 'archived', expectedRevision: completed.revision })
        await drainAsync()
        assert.equal(existsSync(work1.path), false)
        assert.equal(existsSync(work2.path), false)
        assert.equal(service.getRun(run1.id).workspace.status, 'removed')
        assert.equal(service.getRun(run2.id).workspace.status, 'removed')
        assert.equal(raw('worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1)
        assert.deepEqual(raw('branch', '--list', '--format=%(refname:short)', 'workbench/*').trim().split('\n').sort(),
          [`workbench/${run1.id}`, `workbench/${run2.id}`].sort())
        assert.equal(raw('status', '--porcelain'), '')

        // And a boot afterwards finds nothing left to do.
        assert.deepEqual(await service.sweepWorkspaces(), { requeued: [], removed: [], orphans: [], pruned: [repo], strays: [] })
      }, { dir: serviceDir, service: { workspaces, autoReviewOnFinish: false }, runtime })
    } finally {
      rmSync(serviceDir, { recursive: true, force: true })
    }
  })
})

test('a run after a send-back starts with what the sent-back run left, uncommitted; when that no longer fits the base it starts from the base and says so', { skip }, async () => {
  await withRepo(async ({ repo, worktreesDir, workspaces, raw, rawAt }) => {
    const host = writingHost()
    const runtime = createDshRuntime({
      getService: host.getService, enabled: true, timeoutMs: 5000, workspace: workspaces,
      tools: ['read', 'glob', 'grep'],
      writableTools: ['write', 'edit'],
      shellTools: ['bash'],
    })
    const serviceDir = tempDir('wb-e2e-home-')
    try {
      await withWorkbench(async ({ service, db, drain, drainAsync }) => {
        db.prepare('UPDATE workspace SET root_path = ?').run(repo)
        service.updateWorkspacePolicy({ policy: { writeRoots: [repo] } }, 'human:local')
        const head = raw('rev-parse', 'HEAD').trim()

        const item = readyItem(service, { title: 'Add the thing' })
        service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
        drain()
        const run1 = service.listRunsForItem(item.id)[0]
        const finished = await settle(service, drain, drainAsync, run1.id)
        assert.equal(finished.status, 'completed', JSON.stringify(finished.waitingReason ?? ''))
        const work1 = service.getRun(run1.id).workspace
        assert.equal(work1.status, 'ready')

        // Sent back: the delivery is marked, and the task is in progress again.
        const before = service.getWorkItem(item.id)
        service.requestChanges({ id: item.id, expectedRevision: before.workItem.revision, note: '重做' }, 'human:local')
        const sentBack = service.getWorkItem(item.id)
        assert.equal(sentBack.workItem.status, 'in_progress')
        assert.equal(sentBack.artifacts.find((artifact) => artifact.role === 'primary').reviewStatus, 'changes_requested')

        // The next run's worktree has all of it before its first stage starts —
        // and none of it is staged or committed.
        const run2 = service.startRun({ workItemId: item.id }).run
        await drainAsync()
        const work2 = service.getRun(run2.id).workspace
        assert.equal(work2.status, 'ready')
        assert.equal(work2.baseCommit, head, 'the base is still the last accepted state')
        assert.equal(readFileSync(join(work2.path, 'README.md'), 'utf8'), '# fixture\nchanged by the agent\n')
        assert.equal(readFileSync(join(work2.path, 'src', 'added.js'), 'utf8'), 'export const added = true\n')
        assert.equal(readFileSync(join(work2.path, 'stage-4.txt'), 'utf8'), 'written by turn 4\n')
        assert.deepEqual(
          rawAt(work2.path)('status', '--porcelain', '-uall').split('\n').filter((line) => line !== '').sort(),
          [' M README.md', '?? shell-made.txt', '?? src/added.js', '?? stage-1.txt', '?? stage-2.txt', '?? stage-3.txt', '?? stage-4.txt'].sort(),
        )
        assert.equal(rawAt(work2.path)('diff', '--cached', '--name-only'), '')
        assert.equal(rawAt(work2.path)('rev-parse', 'HEAD').trim(), head)

        const events = service.listEvents(item.id)
        const carried = events.find((event) => event.type === 'run.workspace_carried')
        const firstStage = events.find((event) => event.type === 'assignment.created' && event.payload.runId === run2.id)
        // Events are listed newest first: the stage's assignment is above the carry.
        assert.ok(firstStage === undefined || events.indexOf(firstStage) < events.indexOf(carried),
          'the carry is recorded before the first stage of the run starts')
        assert.equal(carried.payload.runId, run2.id)
        assert.equal(carried.payload.fromRunId, run1.id)
        assert.equal(carried.payload.fromPath, work1.path)
        assert.equal(carried.payload.carried, true)
        assert.equal(carried.payload.files, CHANGED.length)
        assert.equal(carried.payload.reason, null)
        const said = service.listActivity({ runId: run2.id }).entries
          .find((entry) => entry.kind === 'system' && entry.payload.event === 'workspace_carried')
        assert.equal(said.payload.fromRunId, run1.id)
        assert.equal(said.payload.files, CHANGED.length)
        // The first worktree keeps what it had; the user's tree was never touched.
        assert.equal(readFileSync(join(work1.path, 'stage-4.txt'), 'utf8'), 'written by turn 4\n')
        assert.equal(raw('status', '--porcelain'), '')

        // The run goes on from there, and what it delivers is all of it.
        const again = await settle(service, drain, drainAsync, run2.id)
        assert.equal(again.status, 'completed', JSON.stringify(again.waitingReason ?? ''))
        const second = service.getWorkItem(item.id)
        const primary2 = second.artifacts.find((artifact) => artifact.role === 'primary')
        assert.equal(primary2.uri, `workbench://run/${run2.id}/diff.json`)
        const document = JSON.parse(service.artifactContent({ id: primary2.id }).content)
        assert.deepEqual(document.files.map((file) => file.path).sort(), [...CHANGED].sort())

        // Sent back again, and this time the base has moved under the work.
        service.requestChanges({ id: item.id, expectedRevision: second.workItem.revision, note: '再改' }, 'human:local')
        writeFileSync(join(repo, 'README.md'), 'moved on\n')
        raw('add', 'README.md')
        raw('commit', '-q', '--no-verify', '-m', 'moved on')
        const moved = raw('rev-parse', 'HEAD').trim()

        const run3 = service.startRun({ workItemId: item.id }).run
        await drainAsync()
        const work3 = service.getRun(run3.id).workspace
        assert.equal(work3.status, 'ready')
        assert.equal(work3.baseCommit, moved)
        assert.equal(readFileSync(join(work3.path, 'README.md'), 'utf8'), 'moved on\n')
        assert.equal(existsSync(join(work3.path, 'stage-1.txt')), false, 'none of the sent-back work is in it')
        assert.equal(rawAt(work3.path)('status', '--porcelain'), '', 'the worktree is the clean base')
        const refused = service.listEvents(item.id)
          .find((event) => event.type === 'run.workspace_carried' && event.payload.runId === run3.id)
        assert.equal(refused.payload.fromRunId, run2.id)
        assert.equal(refused.payload.carried, false)
        assert.equal(refused.payload.reason, 'conflict')
        assert.equal(refused.payload.files, CHANGED.length)
        assert.equal(typeof refused.payload.detail, 'string')
        const failed = service.listActivity({ runId: run3.id }).entries
          .find((entry) => entry.kind === 'system' && entry.payload.event === 'workspace_carry_failed')
        assert.equal(failed.payload.reason, 'conflict')

        // The run goes on from the base; the worktrees that held the work still hold it.
        const third = await settle(service, drain, drainAsync, run3.id)
        assert.equal(third.status, 'completed', JSON.stringify(third.waitingReason ?? ''))
        assert.equal(existsSync(join(work1.path, 'stage-4.txt')), true)
        assert.equal(existsSync(join(work2.path, 'stage-4.txt')), true)
      }, { dir: serviceDir, service: { workspaces, autoReviewOnFinish: false }, runtime })
    } finally {
      rmSync(serviceDir, { recursive: true, force: true })
    }
  })
})

test('cancelling a run keeps what it had changed on the run branch; a retry starts from the last accepted state', { skip }, async () => {
  await withRepo(async ({ repo, worktreesDir, workspaces, raw }) => {
    const host = writingHost({ holdFirstTurn: true })
    const runtime = createDshRuntime({
      getService: host.getService, enabled: true, timeoutMs: 5000, workspace: workspaces,
      tools: ['read', 'glob', 'grep'],
      writableTools: ['write', 'edit'],
      shellTools: ['bash'],
    })
    const serviceDir = tempDir('wb-e2e-home-')
    try {
      await withWorkbench(async ({ service, db, drain, drainAsync }) => {
        db.prepare('UPDATE workspace SET root_path = ?').run(repo)
        service.updateWorkspacePolicy({ policy: { writeRoots: [repo] } }, 'human:local')
        const head = raw('rev-parse', 'HEAD').trim()

        const item = readyItem(service, { title: 'Change some files' })
        service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
        drain()
        const run1 = service.listRunsForItem(item.id)[0]
        await drainAsync()
        const work1 = service.getRun(run1.id).workspace
        assert.equal(work1.status, 'ready')

        // The first stage is at work and has already written a file; its turn stays open.
        drain()
        for (let attempt = 0; attempt < 200 && !existsSync(join(work1.path, 'stage-1.txt')); attempt += 1) await tick()
        assert.equal(existsSync(join(work1.path, 'stage-1.txt')), true, 'the stage wrote into the worktree')
        assert.equal(service.getRun(run1.id).run.status, 'running')

        const canceled = service.cancelRun({ runId: run1.id }, 'human:local')
        assert.equal(canceled.run.status, 'canceled')
        await drainAsync()

        // The worktree is gone; what it held is on the run's branch.
        assert.equal(service.getRun(run1.id).workspace.status, 'removed')
        assert.equal(existsSync(work1.path), false)
        const sha = raw('rev-parse', `workbench/${run1.id}`).trim()
        assert.notEqual(sha, head)
        assert.equal(
          raw('log', '-1', '--format=%s', `workbench/${run1.id}`).trim(),
          `workbench: Change some files (run ${run1.id}, canceled before review)`,
        )
        assert.deepEqual(raw('show', '--name-only', '--format=', sha).trim().split('\n'), ['stage-1.txt'])
        assert.equal(raw('status', '--porcelain'), '', 'the main working tree was never touched')
        assert.equal(raw('rev-parse', 'HEAD').trim(), head)
        const events = service.listEvents(item.id)
        const rescued = events.find((event) => event.type === 'run.workspace_rescued')
        assert.equal(rescued.payload.sha, sha)
        assert.equal(rescued.payload.branch, `workbench/${run1.id}`)
        const removed = events.find((event) => event.type === 'run.workspace_removed')
        assert.equal(removed.payload.rescued, sha)

        // The stage that was at work ends with the run; nothing of it is left pending.
        const terminal = () => service.getRun(run1.id).assignments
          .every((assignment) => ['completed', 'failed', 'canceled', 'lost'].includes(assignment.status))
        for (let attempt = 0; attempt < 200 && !terminal(); attempt += 1) await tick()
        assert.equal(terminal(), true)

        // A retry starts from the last accepted state — the repository's HEAD —
        // not from what the canceled run left on its branch.
        const moveTo = (status) => {
          const current = service.getWorkItem(item.id).workItem
          service.transition({ id: item.id, to: status, expectedRevision: current.revision }, 'human:local')
        }
        assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')
        moveTo('ready')
        moveTo('queued')
        assert.equal(service.getWorkItem(item.id).workItem.status, 'queued')
        const run2 = service.startRun({ workItemId: item.id }, 'human:local').run
        assert.notEqual(run2.id, run1.id)
        await drainAsync()
        const work2 = service.getRun(run2.id).workspace
        assert.equal(work2.status, 'ready')
        assert.equal(work2.baseCommit, head, 'not from the rescued work of the canceled run')
        assert.equal(existsSync(join(work2.path, 'stage-1.txt')), false)
        assert.equal(raw('rev-parse', `workbench/${run1.id}`).trim(), sha, 'the rescued commit is still there')

        const finished = await settle(service, drain, drainAsync, run2.id)
        assert.equal(finished.status, 'completed', JSON.stringify(finished.waitingReason ?? ''))
      }, { dir: serviceDir, service: { workspaces, autoReviewOnFinish: false }, runtime })
    } finally {
      rmSync(serviceDir, { recursive: true, force: true })
    }
  })
})

test('accepting is not merging: a person merges the run branch, and only what cannot lose anything is merged', { skip }, async () => {
  await withRepo(async ({ repo, workspaces, raw }) => {
    const host = writingHost()
    const runtime = createDshRuntime({
      getService: host.getService, enabled: true, timeoutMs: 5000, workspace: workspaces,
      tools: ['read', 'glob', 'grep'],
      writableTools: ['write', 'edit'],
      shellTools: ['bash'],
    })
    const serviceDir = tempDir('wb-e2e-home-')
    try {
      await withWorkbench(async ({ service, db, drain, drainAsync }) => {
        db.prepare('UPDATE workspace SET root_path = ?').run(repo)
        service.updateWorkspacePolicy({ policy: { writeRoots: [repo] } }, 'human:local')
        const head = raw('rev-parse', 'HEAD').trim()

        const item = readyItem(service, { title: 'Add the thing' })
        service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
        drain()
        const run = service.listRunsForItem(item.id)[0]
        const finished = await settle(service, drain, drainAsync, run.id)
        assert.equal(finished.status, 'completed', JSON.stringify(finished.waitingReason ?? ''))
        const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
        assert.equal(primary.uri, `workbench://run/${run.id}/diff.json`)
        const command = `git -C ${repo} merge workbench/${run.id}`

        // Only a person merges, and nothing is merged before the work is accepted.
        assert.throws(() => service.mergeRun({ runId: run.id }, 'agent:reviewer'), (error) => {
          assert.equal(error.code, 'FORBIDDEN')
          return true
        })
        await assert.rejects(service.mergeRun({ runId: run.id }, 'human:local'), /not on its branch yet/)

        service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
        await drainAsync()
        const committed = service.getRun(run.id).workspace
        assert.equal(committed.status, 'committed')

        // Sent back after the commit: the branch holds work that is no longer accepted.
        service.requestChanges({
          id: item.id, expectedRevision: service.getWorkItem(item.id).workItem.revision, note: '等一下',
        }, 'human:local')
        await assert.rejects(service.mergeRun({ runId: run.id }, 'human:local'), /only an accepted change set/)
        service.acceptDeliverable({ id: primary.id, note: '可以了' }, 'human:local')

        // The user's own uncommitted work is in the way: the merge does not run.
        writeFileSync(join(repo, 'mine.txt'), 'not committed\n')
        const dirty = await service.mergeRun({ runId: run.id }, 'human:local')
        assert.deepEqual(dirty, { merged: false, reason: 'dirty', into: 'main', files: 1, branch: `workbench/${run.id}`, command })
        rmSync(join(repo, 'mine.txt'))
        assert.equal(raw('rev-parse', 'HEAD').trim(), head, 'main did not move')

        const merged = await service.mergeRun({ runId: run.id }, 'human:local')
        assert.deepEqual(merged, {
          merged: true, into: 'main', strategy: 'fast-forward', sha: committed.commit.sha,
          branch: `workbench/${run.id}`, command,
        })
        assert.equal(raw('rev-parse', 'HEAD').trim(), committed.commit.sha)
        assert.equal(readFileSync(join(repo, 'src', 'added.js'), 'utf8'), 'export const added = true\n')
        assert.equal(raw('status', '--porcelain'), '')
        const event = service.listEvents(item.id).find((entry) => entry.type === 'run.merged')
        assert.deepEqual(event.payload, {
          runId: run.id, branch: `workbench/${run.id}`, into: 'main', strategy: 'fast-forward', sha: committed.commit.sha,
        })

        // Merging again has nothing left to do.
        assert.equal((await service.mergeRun({ runId: run.id }, 'human:local')).reason, 'already_merged')
      }, { dir: serviceDir, service: { workspaces, autoReviewOnFinish: false }, runtime })
    } finally {
      rmSync(serviceDir, { recursive: true, force: true })
    }
  })
})

test('a run whose last stage is an approval gate is still reviewed as its diff, and can be accepted and merged', { skip }, async () => {
  await withRepo(async ({ repo, worktreesDir, workspaces, raw }) => {
    const host = writingHost()
    const runtime = createDshRuntime({
      getService: host.getService, enabled: true, timeoutMs: 5000, workspace: workspaces,
      tools: ['read', 'glob', 'grep'],
      writableTools: ['write', 'edit'],
      shellTools: ['bash'],
    })
    const serviceDir = tempDir('wb-e2e-home-')
    try {
      await withWorkbench(async ({ service, db, drain, drainAsync }) => {
        db.prepare('UPDATE workspace SET root_path = ?').run(repo)
        service.updateWorkspacePolicy({ policy: { writeRoots: [repo] } }, 'human:local')
        const head = raw('rev-parse', 'HEAD').trim()

        // A document: three stages work in the worktree, and the fourth is
        // the publish gate, which runs no agent at all. So the change set is
        // the one four agent stages leave, less the fourth stage's file.
        const documentChanged = CHANGED.filter((name) => name !== 'stage-4.txt')
        const item = readyItem(service, {
          title: 'Write the launch note', type: 'document', acceptanceCriteria: ['note is published'],
        })
        service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
        drain()
        const run = service.listRunsForItem(item.id)[0]
        assert.equal(run.isolation.kind, 'worktree')
        const parked = await settle(service, drain, drainAsync, run.id, ['waiting_approval'])
        assert.equal(parked.status, 'waiting_approval')
        const work = service.getRun(run.id).workspace
        assert.equal(work.path, join(worktreesDir, run.id))
        assert.deepEqual(host.seen.cwds, [work.path, work.path, work.path], 'only the three agent stages ran')

        // While the gate waits there is nothing to accept yet.
        const waiting = service.getWorkItem(item.id)
        assert.equal(waiting.workItem.status, 'awaiting_input')
        assert.equal(waiting.approvals.length, 1)
        assert.equal(waiting.approvals[0].actionType, 'publish')
        assert.equal(waiting.artifacts.some((artifact) => artifact.role === 'primary'), false)

        const decided = await service.decideApproval(
          { id: waiting.approvals[0].id, decision: 'approved', execute: true },
          'human:local',
        )
        assert.equal(decided.resumed, true)

        // The run is over, and what it left in its worktree is the delivery.
        const after = service.getWorkItem(item.id)
        assert.equal(after.workItem.status, 'awaiting_review')
        assert.equal(after.runs[0].status, 'completed')
        const primary = after.artifacts.find((artifact) => artifact.role === 'primary')
        assert.equal(primary.uri, `workbench://run/${run.id}/diff.json`)
        assert.equal(primary.mime, 'application/json')
        const document = JSON.parse(service.artifactContent({ id: primary.id }).content)
        assert.deepEqual(document.files.map((file) => file.path).sort(), [...documentChanged].sort())
        assert.equal(document.stats.files, documentChanged.length)
        assert.equal(document.base, head)
        assert.equal(document.branch, `workbench/${run.id}`)
        const patch = after.artifacts.find((artifact) => artifact.uri.endsWith('/diff.patch'))
        assert.match(service.artifactContent({ id: patch.id }).content, /^diff --git a\/README\.md b\/README\.md$/m)
        assert.equal(after.artifacts.filter((artifact) => artifact.uri.endsWith('/diff.json')).length, 1)
        const publish = service.getRun(run.id).assignments.find((assignment) => assignment.stageId === 'publish')
        assert.equal(publish.status, 'completed')
        assert.equal(publish.report.runtime, 'approval')
        assert.equal(publish.report.diff.files, documentChanged.length)
        assert.equal(publish.report.changedFiles, documentChanged.length)
        assert.ok(service.listActivity({ runId: run.id }).entries.some((entry) => entry.kind === 'diff'))
        // The user's working tree was never touched.
        assert.equal(raw('status', '--porcelain'), '')
        assert.equal(raw('rev-parse', 'HEAD').trim(), head)

        // Accepting commits the reviewed tree to the run's branch, and a
        // person can merge it.
        const accepted = service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
        assert.equal(accepted.commitQueued, true)
        await drainAsync()
        const committed = service.getRun(run.id).workspace
        assert.equal(committed.status, 'committed')
        assert.deepEqual(raw('show', '--name-only', '--format=', committed.commit.sha).trim().split('\n').sort(), [...documentChanged].sort())
        const merged = await service.mergeRun({ runId: run.id }, 'human:local')
        assert.equal(merged.merged, true)
        assert.equal(raw('rev-parse', 'HEAD').trim(), committed.commit.sha)
        assert.equal(readFileSync(join(repo, 'src', 'added.js'), 'utf8'), 'export const added = true\n')

        // A release publishes before it announces: the first gate ends no run,
        // so nothing is captured there; the second one ends it.
        const release = readyItem(service, { title: '0.2.0 release rollout', acceptanceCriteria: ['released and announced'] })
        service.transition({ id: release.id, to: 'queued', expectedRevision: release.revision })
        drain()
        const run2 = service.listRunsForItem(release.id)[0]
        await settle(service, drain, drainAsync, run2.id, ['waiting_approval'])
        const first = service.getWorkItem(release.id)
        assert.equal(first.approvals.filter((approval) => approval.status === 'pending')[0].actionType, 'publish')
        await service.decideApproval({ id: first.approvals[0].id, decision: 'approved', execute: true }, 'human:local')
        await settle(service, drain, drainAsync, run2.id, ['waiting_approval'])
        const second = service.getWorkItem(release.id)
        const pending = second.approvals.filter((approval) => approval.status === 'pending')
        assert.equal(pending.length, 1)
        assert.equal(pending[0].actionType, 'announce')
        assert.equal(second.artifacts.some((artifact) => artifact.uri.endsWith('/diff.json')), false,
          'an earlier gate leaves the delivery to the stage that follows it')
        await service.decideApproval({ id: pending[0].id, decision: 'approved', execute: true }, 'human:local')
        const done = service.getWorkItem(release.id)
        assert.equal(done.runs[0].status, 'completed')
        const primary2 = done.artifacts.find((artifact) => artifact.role === 'primary')
        assert.equal(primary2.uri, `workbench://run/${run2.id}/diff.json`)
        assert.ok(JSON.parse(service.artifactContent({ id: primary2.id }).content).stats.files > 0)
      }, { dir: serviceDir, service: { workspaces, autoReviewOnFinish: false }, runtime })
    } finally {
      rmSync(serviceDir, { recursive: true, force: true })
    }
  })
})

test('a read-only run reads a snapshot of the repository as it was when the run started, and leaves nothing behind', { skip }, async () => {
  await withRepo(async ({ repo, worktreesDir, workspaces, raw }) => {
    // A stage that reads, and says what it read.
    const seen = []
    const runtime = {
      name: 'reading',
      available: true,
      reason: null,
      startAssignment({ assignment, stage, context, emit }) {
        seen.push({
          stage: stage.id,
          cwd: context.cwd,
          isolation: context.isolation,
          writeRoots: context.writeRoots,
          readme: readFileSync(join(context.cwd, 'README.md'), 'utf8'),
        })
        setImmediate(() => {
          emit({
            type: 'assignment.artifact',
            assignmentId: assignment.id,
            payload: {
              artifact: {
                uri: `workbench://assignment/${assignment.id}/deliverable.md`,
                mime: 'text/markdown',
                body: `${stage.id} 的答复`,
              },
            },
          })
          emit({
            type: 'assignment.completed',
            assignmentId: assignment.id,
            payload: {
              report: {
                stageId: stage.id,
                summary: `${stage.id} done`,
                // A gate stage has to end its answer with a verdict, or the run stops there.
                content: `${stage.id} 的答复${stage.gate === true ? '\n判定：通过' : ''}`,
                runtime: 'reading',
              },
            },
          })
        })
        return { sessionId: `s-${assignment.id}` }
      },
      pending: () => [],
      cancel: () => false,
    }
    const serviceDir = tempDir('wb-e2e-home-')
    try {
      await withWorkbench(async ({ service, db, drain, drainAsync }) => {
        db.prepare('UPDATE workspace SET root_path = ?').run(repo)
        const head = raw('rev-parse', 'HEAD').trim()

        const item = readyItem(service, { title: 'Survey the options', type: 'research' })
        service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
        drain()
        const run = service.listRunsForItem(item.id)[0]
        assert.equal(run.isolation.kind, 'snapshot')
        assert.equal(service.getRun(run.id).workspace.status, 'creating')
        assert.equal(service.getRun(run.id).stages.length, 0, 'no stage reads the checkout while the snapshot is taken')

        // Only the snapshot is prepared; the checkout then moves before any
        // stage has read anything.
        await service.dispatchAsync({ limit: 1 })
        const work = service.getRun(run.id).workspace
        assert.equal(work.status, 'ready')
        assert.equal(work.baseCommit, head)
        assert.equal(work.branch, '', 'a snapshot is on no branch')
        writeFileSync(join(repo, 'README.md'), '# edited in the checkout\n')
        writeFileSync(join(repo, 'untracked.md'), 'not committed\n')
        raw('add', 'README.md')
        raw('commit', '-q', '--no-verify', '-m', 'second')
        assert.equal(existsSync(join(work.path, 'untracked.md')), false, 'what was never committed is not in the snapshot')

        const finished = await settle(service, drain, drainAsync, run.id)
        assert.equal(finished.status, 'completed')
        assert.ok(seen.length > 0)
        for (const entry of seen) {
          assert.equal(entry.cwd, join(worktreesDir, run.id), 'every stage read the snapshot')
          assert.equal(entry.readme, '# fixture\n', 'what a stage read is the repository as it was when the run started')
          assert.equal(entry.isolation.kind, 'snapshot')
          assert.equal(entry.isolation.baseCommit, head)
          assert.deepEqual(entry.writeRoots, [], 'nothing in a snapshot is writable')
        }

        // The run is over: the snapshot is gone, and it left no branch behind.
        await drainAsync()
        assert.equal(service.getRun(run.id).workspace.status, 'removed')
        assert.equal(existsSync(join(worktreesDir, run.id)), false)
        assert.equal(raw('branch', '--list', 'workbench/*').trim(), '')
        const worktrees = raw('worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree '))
        assert.equal(worktrees.length, 1, 'only the main working tree is left')

        // What it delivers is its answer; accepting that commits nothing.
        const primary = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.role === 'primary')
        assert.match(primary.uri, /deliverable\.md$/)
        const accepted = service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
        assert.equal(accepted.commitQueued, false)
        await drainAsync()
        assert.equal(service.getRun(run.id).workspace.status, 'removed')
        assert.equal(raw('status', '--porcelain'), '?? untracked.md\n', 'the checkout is as the test left it')
      }, { dir: serviceDir, service: { workspaces, autoReviewOnFinish: false }, runtime })
    } finally {
      rmSync(serviceDir, { recursive: true, force: true })
    }
  })
})
