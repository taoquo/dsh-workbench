// The type of a task used to be a field nobody filled in: it defaulted to
// `general`, nothing ever decided it, and the router then matched the artifact
// a brief names instead of the work it asks for — 「修复 README 里的错别字」
// became a document, and a document cannot change files.
//
// These tests pin the two answers (the rules, and the drafting agent) and the
// one rule that outranks both: a type somebody chose is never inferred over.

import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench } from './fixtures.js'
import { registryOf } from './helpers.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { DECIDABLE_TYPES, TASK_TYPES, TYPE_RULES, inferTaskType } from '../src/domain/task-type.js'
import { routeWorkItem } from '../src/domain/workflow.js'
import { TYPES } from '../src/application/validators.js'

const README_FIX = {
  title: '修复 README 里的一个拼写错误',
  objective: 'README 第 3 行的 "recieve" 改成 "receive"，其余内容不动。',
}
const RUBRIC = [{ description: 'README 第 3 行是 receive', required: true }]

/** A drafting agent that answers with `result` (or throws it) and records the brief it was given. */
function planner(result) {
  const seen = []
  return {
    seen,
    adapter: {
      name: 'planner',
      available: true,
      reason: null,
      startAssignment() { throw new Error('not used in this test') },
      cancel: () => false,
      pending: () => [],
      async draftCriteria({ brief }) {
        seen.push(brief)
        if (result instanceof Error) throw result
        return result
      },
    },
  }
}

const drafting = (adapter) => ({
  service: { autoCriteria: true, registry: registryOf(adapter, createLocalRuntime({ stepMs: 0 })) },
})

test('the rules read the action a task performs, not the artifact it names', () => {
  const cases = [
    ['修复 README 里的一个拼写错误', 'engineering', 'fix'],
    ['Fix the typo in README.md', 'engineering', 'fix'],
    ['撰写一份 README 文档', 'document', 'document'],
    ['Write a README for the project', 'document', 'document'],
    ['调研三个向量数据库并给出选型建议', 'research', 'research'],
    ['实现一个方案对比页面', 'engineering', 'build'],
    ['分析上周的报错日志，找出根因', 'analysis', 'investigate'],
    ['优化登录接口的响应时间', 'engineering', 'improve'],
    ['发布 0.2.0 版本', 'automation', 'release'],
    ['定时每天早上生成日报', 'automation', 'automate'],
    ['评审这个 PR 的代码质量', 'review', 'review'],
  ]
  for (const [brief, type, rule] of cases) {
    assert.deepEqual(inferTaskType({ title: brief, objective: '' }), {
      type, rule, reason: TYPE_RULES.find((entry) => entry.id === rule).reason,
    }, brief)
  }
  // Title and objective are one text: either can carry the action.
  assert.equal(inferTaskType({ title: 'README', objective: '把里面的错别字修复掉' }).type, 'engineering')
  // Nothing says what the task does, so nothing is decided.
  assert.deepEqual(inferTaskType({ title: '随便看看', objective: '' }), { type: 'general', rule: null, reason: null })
  assert.deepEqual(inferTaskType(), { type: 'general', rule: null, reason: null })
})

test('every rule answers with a type a task can carry', () => {
  assert.deepEqual([...TYPES], [...TASK_TYPES], 'commands and the domain share one list')
  for (const rule of TYPE_RULES) assert.ok(DECIDABLE_TYPES.includes(rule.type), rule.id)
  assert.equal(new Set(TYPE_RULES.map((rule) => rule.id)).size, TYPE_RULES.length)
})

test('a brief with no type is typed by the rules when it is created', () => {
  withWorkbench(({ service }) => {
    const item = service.createWorkItem({
      ...README_FIX,
      acceptanceCriteria: ['README 第 3 行是 receive'],
    }, 'human:test')
    assert.equal(item.type, 'engineering')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.typeSource, 'heuristic')
    assert.equal(detail.typeReason, '任务要求修复或改动现有内容')
    const created = detail.events.find((event) => event.type === 'work_item.created')
    assert.equal(created.payload.typeSource, 'heuristic')
    assert.deepEqual(
      detail.events.find((event) => event.type === 'work_item.type_inferred').payload,
      { type: 'engineering', source: 'heuristic', reason: '任务要求修复或改动现有内容', by: 'system:heuristic' },
    )
  })
})

test('the inferred type is what the drafted rubric is written for', () => {
  withWorkbench(({ service }) => {
    const item = service.createWorkItem(README_FIX, 'human:test')
    assert.equal(item.type, 'engineering')
    assert.ok(item.acceptanceCriteria.some((criterion) => /改动点、验证方式与回滚方式/.test(criterion.description)),
      'the rubric ends with the criterion for the type the task was given')
  }, { service: { autoCriteria: true } })
})

test('a type somebody chose is never inferred over', () => {
  withWorkbench(({ service }) => {
    const item = service.createWorkItem({
      ...README_FIX,
      type: 'document',
      acceptanceCriteria: ['README 第 3 行是 receive'],
    }, 'human:test')
    assert.equal(item.type, 'document')
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.typeSource, null)
    assert.equal(detail.typeReason, null)
    assert.equal(detail.events.some((event) => event.type === 'work_item.type_inferred'), false)
  })
})

test('the drafting agent types the task when nobody did', async () => {
  const { seen, adapter } = planner({
    criteria: RUBRIC,
    type: 'engineering',
    typeReason: '要改的是 README 里的错别字',
    model: 'fake-model',
  })
  await withWorkbench(async ({ service }) => {
    const item = await service.createWorkItemDrafting(README_FIX, 'human:test')
    assert.equal(item.type, 'engineering')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].type, 'general', 'the brief tells the agent nobody chose')

    const detail = service.getWorkItem(item.id)
    assert.equal(detail.typeSource, 'agent')
    assert.equal(detail.typeReason, '要改的是 README 里的错别字')
    assert.deepEqual(
      detail.events.find((event) => event.type === 'work_item.type_inferred').payload,
      { type: 'engineering', source: 'agent', reason: '要改的是 README 里的错别字', by: 'fake-model' },
    )
  }, drafting(adapter))
})

test('an agent is not asked for a type the caller already chose, and its answer is not used', async () => {
  const { seen, adapter } = planner({ criteria: RUBRIC, type: 'document', typeReason: '提到了 README', model: 'fake-model' })
  await withWorkbench(async ({ service }) => {
    const item = await service.createWorkItemDrafting({ ...README_FIX, type: 'engineering' }, 'human:test')
    assert.equal(item.type, 'engineering')
    assert.equal(seen[0].type, 'engineering')
    assert.equal(service.getWorkItem(item.id).typeSource, null)
  }, drafting(adapter))
})

test('an agent that names no type, or one that is not a type, leaves the rules to decide', async () => {
  for (const answer of [{ criteria: RUBRIC, model: 'fake-model' }, { criteria: RUBRIC, type: 'mystery' }, { criteria: RUBRIC, type: 'general' }]) {
    const { adapter } = planner(answer)
    await withWorkbench(async ({ service }) => {
      const item = await service.createWorkItemDrafting(README_FIX, 'human:test')
      assert.equal(item.type, 'engineering')
      assert.equal(service.getWorkItem(item.id).typeSource, 'heuristic')
    }, drafting(adapter))
  }
})

test('an agent that cannot be reached leaves both answers to the rules', async () => {
  const { adapter } = planner(new Error('model unavailable'))
  await withWorkbench(async ({ service, warnings }) => {
    const item = await service.createWorkItemDrafting(README_FIX, 'human:test')
    assert.equal(item.type, 'engineering')
    assert.ok(item.acceptanceCriteria.every((criterion) => criterion.source === 'auto'))
    assert.equal(service.getWorkItem(item.id).typeSource, 'heuristic')
    assert.ok(warnings.some((warning) => /criteria drafting failed/.test(warning)))
  }, drafting(adapter))
})

test('a type changed afterwards is that decision, and is not inferred again', () => {
  withWorkbench(({ service }) => {
    const item = service.createWorkItem({ ...README_FIX, acceptanceCriteria: ['README 第 3 行是 receive'] }, 'human:test')
    assert.equal(item.type, 'engineering')

    const changed = service.updateWorkItem({
      id: item.id, expectedRevision: item.revision, patch: { type: 'document' },
    }, 'human:test')
    assert.equal(changed.type, 'document')
    const detail = service.getWorkItem(item.id)
    assert.equal(detail.typeSource, 'human')
    assert.equal(detail.typeReason, null)
    assert.deepEqual(
      detail.events.find((event) => event.type === 'work_item.type_changed').payload,
      { from: 'engineering', to: 'document', source: 'human' },
    )

    // Moving the task on re-reads the brief for a rubric, never for a type.
    const moved = service.transition({ id: item.id, to: 'ready', expectedRevision: changed.revision }, 'human:test')
    assert.equal(moved.type, 'document')
  }, { service: { autoCriteria: true } })
})

test('a chain node with no type is typed by the rules; one with a type keeps it', () => {
  withWorkbench(({ service }) => {
    const root = service.createWorkItem({
      title: 'Root', objective: 'The root', acceptanceCriteria: ['done'], status: 'ready',
    }, 'human:local')
    service.applyPlan({
      id: root.id,
      expectedRevision: root.revision,
      summary: 'Two follow-up steps',
      patch: {
        chain: {
          nodes: [
            { key: 'n1', title: '撰写用户手册' },
            { key: 'n2', title: '修复登录崩溃', type: 'research' },
          ],
          edges: [{ from: 'self', to: 'n1' }, { from: 'n1', to: 'n2' }],
        },
      },
    }, 'human:local')

    const children = service.listWorkItems({ limit: 50 }).filter((item) => item.parentId === root.id)
    const n1 = children.find((item) => item.title === '撰写用户手册')
    const n2 = children.find((item) => item.title === '修复登录崩溃')
    assert.equal(n1.type, 'document')
    assert.equal(service.getWorkItem(n1.id).typeSource, 'heuristic')
    assert.equal(n2.type, 'research')
    assert.equal(service.getWorkItem(n2.id).typeSource, null)
  })
})

test('the run is routed as the type the task was given', () => {
  withWorkbench(({ service, drain }) => {
    // What the router does with a brief nobody decides the type of: the
    // artifact it names wins, and the workflow it picks cannot change files.
    const readmeEdit = { title: '把 README 里的安装步骤改成新的命令', objective: '第 2 节的命令换成 npm ci。' }
    assert.equal(routeWorkItem({ ...readmeEdit, type: 'general' }).workflowId, 'document')
    assert.equal(inferTaskType(readmeEdit).type, 'engineering')

    const item = service.createWorkItem({ ...readmeEdit, acceptanceCriteria: ['第 2 节是 npm ci'], status: 'ready' }, 'human:test')
    assert.equal(item.type, 'engineering')
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:test')
    drain()
    const run = service.listRunsForItem(item.id)[0]
    assert.equal(run.definitionId, 'feature')
    assert.equal(run.routeReason, 'type:engineering')
  })
})

test('the preview shows the type the brief will be created with', () => {
  withWorkbench(({ service }) => {
    const preview = service.previewPlan(README_FIX)
    assert.equal(preview.type, 'engineering')
    assert.equal(preview.typeSource, 'heuristic')
    assert.equal(preview.typeReason, '任务要求修复或改动现有内容')
    assert.equal(preview.route.workflowId, 'bug-fix')

    const declared = service.previewPlan({ title: '整理周报', objective: '', type: 'document' })
    assert.equal(declared.type, 'document')
    assert.equal(declared.typeSource, 'human')
    assert.equal(declared.route.reason, 'type:document')

    const undecided = service.previewPlan({ title: '随便看看', objective: '' })
    assert.equal(undecided.type, 'general')
    assert.equal(undecided.typeSource, null)
  })
})
