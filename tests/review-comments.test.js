import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withWorkbench, readyItem } from './fixtures.js'
import { apiJson, makeWorkbench, startApi } from './helpers.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import {
  commentLine,
  commentsInstruction,
  foldCommentsIntoNote,
} from '../src/application/review-comments.js'

/** The workspace manager as a recording stub: these tests are about the review, not about git. */
function fakeWorkspaces(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wb-review-'))
  const calls = []
  const manager = {
    calls,
    pathFor: (runId) => join(root, runId),
    branchFor: (runId) => `workbench/${runId}`,
    async baseFor() {
      return { base: 'HEAD', source: 'head' }
    },
    async prepare({ runId }) {
      const path = manager.pathFor(runId)
      mkdirSync(path, { recursive: true })
      return { path, branch: manager.branchFor(runId), baseCommit: 'b'.repeat(40), reused: false, setup: null }
    },
    async commit(input) {
      calls.push({ method: 'commit', input })
      if (typeof manager.onCommit === 'function') return manager.onCommit(input)
      return { sha: 'c'.repeat(40), message: input.message }
    },
    async cleanup() {
      return { removed: true, script: null }
    },
    async sweep() {
      return { removed: [], pruned: [], strays: [] }
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
    ...overrides,
  }
  return manager
}

function capturingRuntime() {
  const inner = createLocalRuntime({ stepMs: 0 })
  const starts = []
  return {
    starts,
    runtime: {
      ...inner,
      startAssignment(input) {
        starts.push(input)
        return inner.startAssignment(input)
      },
    },
  }
}

/** A task queued and run to its end in a worktree; returns the ids the review works with. */
async function finishedRun(service, drain, drainAsync, dir) {
  mkdirSync(join(dir, '.git'), { recursive: true })
  service.updateWorkspacePolicy({ policy: { writeRoots: [dir] } }, 'human:local')
  const item = readyItem(service)
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  drain()
  const runId = service.listRunsForItem(item.id)[0].id
  await drainAsync()
  drain()
  const detail = service.getWorkItem(item.id)
  const primary = detail.artifacts.find((artifact) => artifact.role === 'primary')
  return { item: detail.workItem, runId, primary }
}

/** Any artifact the comment can hang on; the comment does not care about its role. */
function attached(service, workItemId, name, text) {
  return service.attachFile({
    workItemId,
    name,
    contentBase64: Buffer.from(text, 'utf8').toString('base64'),
  }).attachment
}

const due = (db) => db.prepare("UPDATE outbox_message SET next_attempt_at = NULL WHERE kind = 'workspace.commit'").run()

test('a comment reads the same in the note and in the instruction', () => {
  const comments = [
    { path: 'src/a.js', line: 12, side: 'new', body: '把超时改成 30 秒', status: 'open' },
    { path: 'src/b.js', line: 3, side: 'old', body: '这里删多了', status: 'open' },
    { path: 'src/c.js', line: 0, side: 'new', body: '整个文件不该新建', status: 'open' },
    { path: 'src/d.js', line: 1, side: 'new', body: '已经解决', status: 'resolved' },
  ]
  assert.equal(commentLine(comments[0]), '- src/a.js:12 — 把超时改成 30 秒')
  assert.equal(commentLine(comments[1]), '- src/b.js:3（修改前） — 这里删多了')
  assert.equal(commentLine(comments[2]), '- src/c.js（整份文件） — 整个文件不该新建')

  const instruction = commentsInstruction(comments)
  assert.match(instruction, /^人工要求修改：/)
  assert.ok(instruction.includes('- src/a.js:12 — 把超时改成 30 秒'))
  assert.ok(!instruction.includes('已经解决'), 'a resolved comment is not asked for again')
  assert.equal(commentsInstruction([]), null)
  assert.equal(commentsInstruction(comments.filter((comment) => comment.status === 'resolved')), null)

  // The note keeps what the reviewer typed and adds the list under it.
  assert.equal(foldCommentsIntoNote('  太慢  ', comments), '太慢\n\n人工要求修改：\n- src/a.js:12 — 把超时改成 30 秒\n- src/b.js:3（修改前） — 这里删多了\n- src/c.js（整份文件） — 整个文件不该新建')
  assert.equal(foldCommentsIntoNote('', comments).startsWith('人工要求修改：'), true)
  assert.equal(foldCommentsIntoNote('只有备注', []), '只有备注')
})

test('comments are kept per line, listed in order, and only a person resolves one', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service)
    const artifact = attached(service, item.id, 'notes.md', '# answer')
    const first = service.addReviewComment({ artifactId: artifact.id, path: 'a.js', line: 2, side: 'new', body: '第一处' })
    const second = service.addReviewComment({ artifactId: artifact.id, path: 'a.js', line: 0, body: '整份文件' })
    assert.equal(first.status, 'open')
    assert.equal(first.createdBy, 'human:local')
    assert.equal(second.side, 'new', 'the new side is the default')
    assert.deepEqual(service.listReviewComments({ artifactId: artifact.id }).map((comment) => comment.id), [first.id, second.id])

    assert.throws(() => service.addReviewComment({ artifactId: artifact.id, path: 'a.js', line: -1, body: 'x' }), /non-negative/)
    assert.throws(() => service.addReviewComment({ artifactId: artifact.id, path: 'a.js', line: 1, side: 'both', body: 'x' }), /side must be one of/)
    assert.throws(() => service.addReviewComment({ artifactId: 'art_missing', path: 'a.js', line: 1, body: 'x' }), /not found/)

    assert.throws(() => service.resolveReviewComment({ id: first.id }, 'agent:reviewer'), /only a person/)
    const resolved = service.resolveReviewComment({ id: first.id })
    assert.equal(resolved.status, 'resolved')
    assert.equal(resolved.resolvedBy, 'human:local')
    assert.equal(service.resolveReviewComment({ id: first.id }).resolvedAt, resolved.resolvedAt, 'resolving twice changes nothing')
    const types = service.listEvents(item.id).map((event) => event.type)
    assert.ok(types.includes('review_comment.added'))
    assert.ok(types.includes('review_comment.resolved'))
  })
})

test('sending a deliverable back folds the open comments into the note and into the next run', async () => {
  const workspaces = fakeWorkspaces()
  const capturing = capturingRuntime()
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      const { item, primary } = await finishedRun(service, drain, drainAsync, dir)
      assert.equal(service.getWorkItem(item.id).workItem.status, 'awaiting_review')
      service.addReviewComment({ artifactId: primary.id, path: 'src/a.js', line: 12, side: 'new', body: '把超时改成 30 秒' })
      service.addReviewComment({ artifactId: primary.id, path: 'src/b.js', line: 3, side: 'old', body: '这里删多了' })
      const settled = service.addReviewComment({ artifactId: primary.id, path: 'src/c.js', line: 1, body: '已解决' })
      service.resolveReviewComment({ id: settled.id })

      const result = service.requestChanges({ id: item.id, expectedRevision: item.revision, note: '整体太快了' })
      assert.equal(result.comments, 2)
      assert.ok(result.commandId !== null)
      assert.equal(service.getWorkItem(item.id).workItem.status, 'in_progress')
      const reviewed = service.getWorkItem(item.id).artifacts.find((artifact) => artifact.id === primary.id)
      assert.equal(reviewed.reviewStatus, 'changes_requested')
      assert.match(reviewed.reviewNote, /整体太快了\n\n人工要求修改：/)
      assert.ok(reviewed.reviewNote.includes('- src/a.js:12 — 把超时改成 30 秒'))
      assert.ok(!reviewed.reviewNote.includes('已解决'))
      const comments = service.listReviewComments({ artifactId: primary.id })
      assert.ok(comments.filter((comment) => comment.status === 'open').every((comment) => comment.deliveredAt !== null))

      // The next run's first stage is handed the instruction in its brief.
      const startsBefore = capturing.starts.length
      service.startRun({ workItemId: item.id })
      await drainAsync()
      drain()
      const next = capturing.starts[startsBefore]
      assert.ok(capturing.starts.length > startsBefore)
      const bodies = (next.commands ?? []).map((command) => command.body).join('\n')
      assert.match(bodies, /人工要求修改：/)
      assert.ok(bodies.includes('- src/a.js:12 — 把超时改成 30 秒'))
      assert.ok(bodies.includes('- src/b.js:3（修改前） — 这里删多了'))
      assert.ok(!bodies.includes('已解决'))
    }, { service: { workspaces }, runtime: capturing.runtime })
  } finally {
    workspaces.dispose()
  }
})

test('accepting resolves the open comments and commits to the run branch — not past the gate, not a merge', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      const { item, runId, primary } = await finishedRun(service, drain, drainAsync, dir)
      service.addReviewComment({ artifactId: primary.id, path: 'src/a.js', line: 12, body: '小问题' })
      const accepted = service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
      assert.equal(accepted.comments, 1)
      assert.equal(accepted.commitQueued, true)
      assert.equal(accepted.completed, false, 'the required criterion is still unverified: the gate keeps its veto')
      assert.equal(service.getWorkItem(item.id).workItem.status, 'awaiting_review')
      assert.equal(service.listReviewComments({ artifactId: primary.id })[0].status, 'resolved')

      const [summary] = await drainAsync()
      assert.equal(summary.dispatched, 1)
      const workspace = service.getRun(runId).workspace
      assert.equal(workspace.status, 'committed')
      assert.equal(workspace.commit.sha, 'c'.repeat(40))
      assert.match(workspace.commit.message, new RegExp(`workbench: .* \\(run ${runId}\\)`))
      const commit = workspaces.calls.find((call) => call.method === 'commit')
      assert.equal(commit.input.path, workspaces.pathFor(runId))
      assert.ok(typesOf(service, item.id).includes('run.workspace_committed'))
      // A second accept does not commit twice.
      service.acceptDeliverable({ id: primary.id }, 'human:local')
      const [again] = await drainAsync()
      assert.equal(again.claimed, 0)
      assert.equal(workspaces.calls.filter((call) => call.method === 'commit').length, 1)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a deliverable that was sent back after the commit was queued is not committed', async () => {
  const workspaces = fakeWorkspaces()
  try {
    await withWorkbench(async ({ service, drain, drainAsync, dir }) => {
      const { item, runId, primary } = await finishedRun(service, drain, drainAsync, dir)
      service.acceptDeliverable({ id: primary.id }, 'human:local')
      const current = service.getWorkItem(item.id).workItem
      service.requestChanges({ id: item.id, expectedRevision: current.revision, note: '等一下' })
      const [summary] = await drainAsync()
      assert.equal(summary.skipped, 1)
      assert.equal(service.getRun(runId).workspace.status, 'ready')
      assert.equal(workspaces.calls.filter((call) => call.method === 'commit').length, 0)
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('a commit that fails is retried, stays visible when it gives up, and can be retried by hand', async () => {
  let failing = true
  const workspaces = fakeWorkspaces({
    onCommit: (input) => {
      if (failing) throw new Error('a hook refused the commit')
      return { sha: 'd'.repeat(40), message: input.message }
    },
  })
  try {
    await withWorkbench(async ({ service, db, drain, drainAsync, dir }) => {
      const { primary, runId } = await finishedRun(service, drain, drainAsync, dir)
      service.acceptDeliverable({ id: primary.id }, 'human:local')
      for (let round = 0; round < 5; round += 1) {
        const [summary] = await drainAsync()
        assert.equal(summary.claimed, 1)
        if (round < 4) {
          assert.equal(summary.retried, 1)
          due(db)
        } else {
          assert.equal(summary.failed, 1)
        }
      }
      const gaveUp = service.getRun(runId).workspace
      assert.equal(gaveUp.status, 'commit_failed', 'the work is still there: nothing was thrown away')
      assert.match(gaveUp.error, /hook refused/)
      const failed = service.listOutbox(50, 'failed').find((row) => row.kind === 'workspace.commit')
      assert.match(failed.lastError, /hook refused/)

      failing = false
      // The generic retry knows a failed commit row needs a fresh request.
      service.retryOutbox({ id: failed.id }, 'human:local')
      const [retried] = await drainAsync()
      assert.equal(retried.dispatched, 1)
      assert.equal(service.getRun(runId).workspace.status, 'committed')
    }, { service: { workspaces } })
  } finally {
    workspaces.dispose()
  }
})

test('the review comment routes answer over HTTP', async () => {
  const wb = makeWorkbench()
  const api = await startApi(wb.service)
  try {
    const item = readyItem(wb.service)
    const artifact = attached(wb.service, item.id, 'notes.md', '# answer')
    const added = await apiJson(api.base, '/commands/add-review-comment', {
      method: 'POST',
      body: { artifactId: artifact.id, path: 'a.js', line: 4, side: 'old', body: '这里不对' },
    })
    assert.equal(added.status, 200)
    assert.equal(added.body.value.side, 'old')

    const listed = await apiJson(api.base, `/queries/review-comments?artifactId=${artifact.id}`)
    assert.equal(listed.status, 200)
    assert.equal(listed.body.value.length, 1)

    const byAgent = await apiJson(api.base, '/commands/resolve-review-comment', {
      method: 'POST',
      body: { id: added.body.value.id },
      headers: { 'x-workbench-actor': 'agent:reviewer' },
    })
    assert.equal(byAgent.status, 409)

    const resolved = await apiJson(api.base, '/commands/resolve-review-comment', {
      method: 'POST', body: { id: added.body.value.id },
    })
    assert.equal(resolved.status, 200)
    assert.equal(resolved.body.value.status, 'resolved')

    const missing = await apiJson(api.base, '/queries/review-comments')
    assert.equal(missing.status, 400)
  } finally {
    await api.close()
    wb.close()
  }
})

function typesOf(service, itemId) {
  return service.listEvents(itemId).map((event) => event.type)
}
