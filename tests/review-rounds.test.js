// A review that goes back and forth leaves a record of every decision. The
// artifact carries the one current verdict; the rounds are the history: what
// was decided, by whom, when, and which run's work was judged.

import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'
import { createLocalRuntime } from '../src/runtime/local.js'

/** A task run to the end of its first run, awaiting review. */
function runToReview(service, drain) {
  const item = readyItem(service)
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  drain()
  const detail = service.getWorkItem(item.id)
  assert.equal(detail.workItem.status, 'awaiting_review')
  return detail
}

const revisionOf = (service, id) => service.getWorkItem(id).workItem.revision
const primaryOf = (detail) => detail.artifacts.find((artifact) => artifact.role === 'primary')
const brief = (rounds) => rounds.map((round) => [round.round, round.decision, round.note, round.runId])

test('every review decision is a round: sent back, run again, sent back, accepted', async () => {
  await withWorkbench(async ({ service, drain, drainAsync }) => {
    const first = runToReview(service, drain)
    const item = first.workItem
    const run1 = service.listRunsForItem(item.id)[0].id
    const primary1 = primaryOf(first)
    assert.equal(service.getWorkItem(item.id).reviewRounds.length, 0, 'nothing has been decided yet')

    service.requestChanges({ id: item.id, expectedRevision: item.revision, note: '第一轮：例子太少' }, 'human:local')
    const afterFirst = service.getWorkItem(item.id).reviewRounds
    assert.deepEqual(brief(afterFirst), [[1, 'changes_requested', '第一轮：例子太少', run1]])
    assert.equal(afterFirst[0].artifactId, primary1.id)
    assert.equal(afterFirst[0].reviewer, 'human:local')
    assert.match(afterFirst[0].createdAt, /^\d{4}-\d{2}-\d{2}T/)

    // The second decision judges the work of the next run, not of the first.
    const run2 = service.startRun({ workItemId: item.id }).run
    await drainAsync()
    drain()
    const second = service.getWorkItem(item.id)
    assert.equal(second.workItem.status, 'awaiting_review')
    const primary2 = primaryOf(second)
    assert.notEqual(primary2.id, primary1.id, 'the next run brings its own delivery')

    service.requestChanges({ id: item.id, expectedRevision: second.workItem.revision, note: '第二轮：还是太快' }, 'human:local')
    const accepted = service.acceptDeliverable({ id: primary2.id, note: '可以了' }, 'human:local')
    assert.equal(accepted.artifact.reviewStatus, 'accepted')

    const detail = service.getWorkItem(item.id)
    assert.deepEqual(brief(detail.reviewRounds), [
      [1, 'changes_requested', '第一轮：例子太少', run1],
      [2, 'changes_requested', '第二轮：还是太快', run2.id],
      [3, 'accepted', '可以了', run2.id],
    ])
    assert.equal(detail.reviewRounds[1].artifactId, primary2.id)
    // The artifact still carries the one current verdict; the rounds keep the rest.
    assert.equal(primaryOf(detail).reviewStatus, 'accepted')
  })
})

test('accepting again with the same note is the same decision, not a new round', () => {
  withWorkbench(({ service, drain }) => {
    const detail = runToReview(service, drain)
    const { id } = detail.workItem
    const primary = primaryOf(detail)

    service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
    service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
    assert.equal(service.getWorkItem(id).reviewRounds.length, 1)

    service.acceptDeliverable({ id: primary.id, note: '补充：发布说明也确认过了' }, 'human:local')
    assert.deepEqual(brief(service.getWorkItem(id).reviewRounds), [
      [1, 'accepted', '可以', service.listRunsForItem(id)[0].id],
      [2, 'accepted', '补充：发布说明也确认过了', service.listRunsForItem(id)[0].id],
    ])
  })
})

test('sending a delivery back after it was accepted supersedes the verdict and keeps both notes', () => {
  withWorkbench(({ service, drain }) => {
    const detail = runToReview(service, drain)
    const { id } = detail.workItem
    const primary = primaryOf(detail)

    service.acceptDeliverable({ id: primary.id, note: '可以' }, 'human:local')
    service.addReviewComment({ artifactId: primary.id, path: 'README.md', line: 3, body: '这行换个说法' })
    const sentBack = service.requestChanges({ id, expectedRevision: revisionOf(service, id), note: '等一下' }, 'human:local')
    assert.equal(sentBack.reviewed, 1)

    const after = service.getWorkItem(id)
    const artifact = after.artifacts.find((entry) => entry.id === primary.id)
    const folded = '等一下\n\n人工要求修改：\n- README.md:3 — 这行换个说法'
    assert.equal(artifact.reviewStatus, 'changes_requested')
    assert.equal(artifact.reviewNote, folded, 'the delivery now carries the latest instruction')
    assert.deepEqual(brief(after.reviewRounds), [
      [1, 'accepted', '可以', service.listRunsForItem(id)[0].id],
      [2, 'changes_requested', folded, service.listRunsForItem(id)[0].id],
    ])
  })
})

test('sending a delivery back is a person\'s decision, like accepting', () => {
  withWorkbench(({ service, drain }) => {
    const detail = runToReview(service, drain)
    const { id } = detail.workItem
    const input = { id, expectedRevision: detail.workItem.revision, note: '重来' }
    const refused = (error) => {
      assert.equal(error.code, 'FORBIDDEN')
      return true
    }

    assert.throws(() => service.requestChanges(input, 'agent:reviewer'), refused)
    assert.throws(() => service.requestChanges(input, 'system:auto-review'), refused)
    assert.throws(() => service.requestChanges(input), refused, 'the HTTP adapter always names its caller')

    const after = service.getWorkItem(id)
    assert.equal(after.workItem.status, 'awaiting_review', 'a refused decision moves nothing')
    assert.equal(primaryOf(after).reviewStatus, 'pending')
    assert.equal(after.reviewRounds.length, 0)
  })
})

test('a send-back can ask for the next run in the same decision', async () => {
  const local = createLocalRuntime({ stepMs: 0 })
  const starts = []
  const runtime = {
    ...local,
    startAssignment(input) {
      starts.push(input)
      return local.startAssignment(input)
    },
  }
  await withWorkbench(async ({ service, drain, drainAsync }) => {
    const first = runToReview(service, drain)
    const { id } = first.workItem

    const plain = service.requestChanges({ id, expectedRevision: first.workItem.revision, note: '太简略' }, 'human:local')
    assert.equal(plain.rerunQueued, false)
    await drainAsync()
    drain()
    assert.equal(service.listRunsForItem(id).length, 1, 'without the option the task waits for a second click')

    service.startRun({ workItemId: id })
    await drainAsync()
    drain()
    const second = service.getWorkItem(id)
    assert.equal(second.workItem.status, 'awaiting_review')
    service.addReviewComment({ artifactId: primaryOf(second).id, path: 'README.md', line: 1, body: '补一个例子' })

    const asked = service.requestChanges({
      id, expectedRevision: second.workItem.revision, note: '再加例子', rerun: true,
    }, 'human:local')
    assert.equal(asked.rerunQueued, true)
    assert.ok(asked.commandId !== null)
    const events = service.listEvents(id, 100).filter((event) => event.type === 'work_item.changes_requested')
    assert.deepEqual(events.map((event) => event.payload.rerun).toReversed(), [false, true], 'newest first')

    const startsBefore = starts.length
    await drainAsync()
    drain()
    assert.equal(service.listRunsForItem(id).length, 3, 'the dispatcher started the next run')
    const detail = service.getWorkItem(id)
    assert.equal(detail.workItem.status, 'awaiting_review')
    assert.equal(detail.reviewRounds.length, 2, 'starting a run is not a review decision')
    // The run that started by itself was handed the reviewer's instruction.
    const brief = (starts[startsBefore].commands ?? []).map((command) => command.body).join('\n')
    assert.match(brief, /人工要求修改：/)
    assert.ok(brief.includes('- README.md:1 — 补一个例子'))
  }, { runtime })
})

test('the decision stands when the rerun cannot start', async () => {
  let available = true
  const local = createLocalRuntime({ stepMs: 0 })
  const runtime = {
    ...local,
    get available() { return available },
    get reason() { return available ? null : 'no model is configured' },
  }
  await withWorkbench(async ({ service, drain }) => {
    const first = runToReview(service, drain)
    const { id } = first.workItem
    available = false

    const sentBack = service.requestChanges({
      id, expectedRevision: first.workItem.revision, note: '重来', rerun: true,
    }, 'human:local')
    assert.equal(sentBack.rerunQueued, true)
    drain()

    const detail = service.getWorkItem(id)
    assert.equal(detail.workItem.status, 'in_progress')
    assert.equal(primaryOf(detail).reviewStatus, 'changes_requested')
    assert.equal(detail.reviewRounds.length, 1)
    assert.equal(service.listRunsForItem(id).length, 1, 'no second run started')
  }, { runtime })
})
