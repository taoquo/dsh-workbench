// A brief is enough to start. These tests pin the three things that used to
// be the person's job: writing the rubric, moving the task to the queue, and
// (for a model stage) guessing what it was allowed to read.

import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench } from './fixtures.js'
import { draftCriteria } from '../src/domain/criteria.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { registryOf } from './helpers.js'

test('the deterministic draft derives checkable criteria from the brief', () => {
  const criteria = draftCriteria({
    title: 'Assess today’s gold quote',
    objective: '判断今天的黄金报价是否异常，并给出原因。附上数据来源。',
    type: 'research',
    scope: ['报价', '成交量'],
  })
  assert.ok(criteria.length >= 3 && criteria.length <= 4)
  assert.ok(criteria.every((criterion) => criterion.required === true))
  assert.ok(criteria.every((criterion) => criterion.source === 'auto'))
  assert.match(criteria[0].description, /判断今天的黄金报价是否异常/)
  assert.ok(criteria.some((criterion) => /来源/.test(criterion.description)))
  assert.ok(criteria.some((criterion) => /报价、成交量/.test(criterion.description)))
})

test('creating a ready task drafts its criteria and dispatches it', () => {
  withWorkbench(({ service, drain }) => {
    const item = service.createWorkItem({
      title: 'Compare three migration tools',
      objective: 'A reader can pick one tool and knows why',
      type: 'research',
      status: 'ready',
    }, 'human:test')

    assert.equal(item.status, 'queued', 'ready is the dispatch trigger')
    assert.ok(item.acceptanceCriteria.length >= 3, 'the rubric was written for the caller')
    assert.ok(item.acceptanceCriteria.every((criterion) => criterion.source === 'auto'))

    const detail = service.getWorkItem(item.id)
    assert.ok(detail.events.some((event) => event.type === 'work_item.criteria_drafted'
      && event.payload?.draftedBy === 'system:heuristic'))

    drain()
    const finished = service.getWorkItem(item.id)
    assert.equal(finished.workItem.status, 'awaiting_review', 'the run started without a second click')
    assert.equal(finished.runs.length, 1)
  }, { service: { autoCriteria: true, autoDispatch: true } })
})

test('the drafting agent writes the criteria when the runtime has one', async () => {
  const seen = []
  const planner = {
    name: 'planner',
    available: true,
    reason: null,
    startAssignment() { throw new Error('not used in this test') },
    cancel: () => false,
    pending: () => [],
    async draftCriteria({ brief }) {
      seen.push(brief)
      return {
        criteria: [
          { description: 'Deliverable states the price and the source', required: true },
          { description: 'Deliverable says what would change the conclusion', required: true },
        ],
        model: 'fake-model',
        runtime: 'dsh',
      }
    },
  }
  await withWorkbench(async ({ service }) => {
    const item = await service.createWorkItemDrafting({
      title: 'Check today’s gold quote',
      objective: 'Say whether the quote is unusual',
      type: 'research',
    }, 'human:test')

    assert.equal(seen.length, 1)
    assert.equal(seen[0].title, 'Check today’s gold quote')
    assert.deepEqual(item.acceptanceCriteria.map((criterion) => criterion.description), [
      'Deliverable states the price and the source',
      'Deliverable says what would change the conclusion',
    ])
    assert.ok(item.acceptanceCriteria.every((criterion) => criterion.source === 'agent'))
    const detail = service.getWorkItem(item.id)
    assert.ok(detail.events.some((event) => event.type === 'work_item.criteria_drafted'
      && event.payload?.draftedBy === 'fake-model'))
  }, { service: { autoCriteria: true, registry: registryOf(planner, createLocalRuntime({ stepMs: 0 })) } })
})

test('a drafting agent that fails falls back to the deterministic draft', async () => {
  const planner = {
    name: 'planner',
    available: true,
    reason: null,
    startAssignment() { throw new Error('not used in this test') },
    cancel: () => false,
    pending: () => [],
    async draftCriteria() { throw new Error('model unavailable') },
  }
  await withWorkbench(async ({ service, warnings }) => {
    const item = await service.createWorkItemDrafting({
      title: 'Summarise the incident',
      objective: 'A reader understands the cause and the fix',
      type: 'analysis',
    }, 'human:test')
    assert.ok(item.acceptanceCriteria.length >= 3)
    assert.ok(item.acceptanceCriteria.every((criterion) => criterion.source === 'auto'))
    assert.ok(warnings.some((warning) => /criteria drafting failed/.test(warning)))
  }, { service: { autoCriteria: true, registry: registryOf(planner, createLocalRuntime({ stepMs: 0 })) } })
})

test('moving to ready drafts criteria and queues the task in one step', () => {
  withWorkbench(({ service }) => {
    const draft = service.createWorkItem({
      title: 'Compare three search APIs',
      objective: 'Recommend one API with a cost estimate',
      type: 'analysis',
    }, 'human:test')
    assert.equal(draft.status, 'draft')

    const moved = service.transition({ id: draft.id, to: 'ready', expectedRevision: draft.revision }, 'human:test')
    assert.equal(moved.status, 'queued')
    assert.ok(moved.acceptanceCriteria.length >= 3)
    assert.ok(moved.acceptanceCriteria.every((criterion) => criterion.source === 'auto'))
  }, { service: { autoCriteria: true, autoDispatch: true } })
})

test('auto-dispatch off keeps ready a holding state', () => {
  withWorkbench(({ service }) => {
    const draft = service.createWorkItem({
      title: 'Compare three search APIs',
      objective: 'Recommend one API with a cost estimate',
      acceptanceCriteria: ['A recommendation with a cost table'],
    }, 'human:test')
    const moved = service.transition({ id: draft.id, to: 'ready', expectedRevision: draft.revision }, 'human:test')
    assert.equal(moved.status, 'ready')
  }, { service: { autoDispatch: false } })
})

test('drafted criteria still gate completion', () => {
  withWorkbench(({ service, drain }) => {
    const item = service.createWorkItem({
      title: 'Compare three migration checklists',
      objective: 'An operator can migrate without data loss',
      type: 'analysis',
      status: 'ready',
    }, 'human:test')
    drain()
    const finished = service.getWorkItem(item.id)
    assert.equal(finished.workItem.status, 'awaiting_review')
    assert.throws(() => service.transition({
      id: item.id, to: 'completed', expectedRevision: finished.workItem.revision,
    }), /acceptance criteria/)
  }, { service: { autoCriteria: true, autoDispatch: true } })
})
