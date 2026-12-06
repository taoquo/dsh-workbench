import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'

test('the roster lists a task by its own status, not its last stage run', () => {
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Roster status' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.workItem.status, 'awaiting_review')

    // The stage assignment finished, but the task has not: a reader who
    // clicks this row lands on a review, so the row must not say "completed".
    const roster = service.teamRoster()
    const row = roster
      .flatMap((role) => role.recent ?? [])
      .find((entry) => entry.workItemId === item.id)
    assert.ok(row, 'the finished stage shows on the roster')
    assert.equal(row.status, detail.workItem.status)
  })
})
