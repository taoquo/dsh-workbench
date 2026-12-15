import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import {
  ROUTER_RULES,
  contentHash,
  loadDefinitions,
  routeWorkItem,
  stageById,
  validateManifest,
  riskLevelFor,
} from '../src/domain/workflow.js'

const WORKFLOWS_DIR = fileURLToPath(new URL('../packs/core/workflows/', import.meta.url))

test('every bundled workflow definition is valid and reachable by the router', () => {
  const definitions = loadDefinitions(WORKFLOWS_DIR)
  assert.deepEqual(
    definitions.map((definition) => definition.id),
    ['bug-fix', 'document', 'feature', 'investigation', 'research', 'review', 'shipping'],
  )
  const routable = new Set([
    ...ROUTER_RULES.map((rule) => rule.workflow),
    // `feature` has no keyword: it is the engineering/automation type route,
    // and `review` is reached by its type alone.
    ...['engineering', 'automation', 'review'].map((type) => routeWorkItem({ title: 't', objective: 'o', type }).workflowId),
  ])
  for (const definition of definitions) {
    assert.ok(definition.manifest.stages.length >= 3, `${definition.id} needs a real pipeline`)
    for (const stage of definition.manifest.stages) assert.ok(stage.objective.length > 10)
    assert.ok(routable.has(definition.id), `${definition.id} is never selected by the router`)
    assert.match(definition.hash, /^[0-9a-f]{64}$/)
    assert.equal(definition.hash, contentHash(definition.manifest))
  }
})

test('protected actions always come with the capability that covers them', () => {
  const definitions = loadDefinitions(WORKFLOWS_DIR)
  for (const { manifest } of definitions) {
    for (const stage of manifest.stages) {
      for (const action of stage.protectedActions ?? []) {
        assert.ok(
          (stage.capabilities ?? []).includes(action),
          `${manifest.id}/${stage.id} protects ${action} without the capability`,
        )
      }
    }
  }
})

test('router rules are ordered and first-match wins', () => {
  const route = (title, type = 'general') => routeWorkItem({ title, objective: title, type })
  assert.equal(route('发布 0.2.0').workflowId, 'shipping')
  assert.equal(route('公告停机窗口').workflowId, 'shipping')
  assert.equal(route('写一份 README').workflowId, 'document')
  assert.equal(route('调研三个向量库').workflowId, 'research')
  assert.equal(route('修复登录 crash').workflowId, 'bug-fix')
  assert.equal(route('排查构建变慢').workflowId, 'investigation')

  // Shipping outranks document: "发布说明文档" is a release, not a doc.
  assert.equal(route('发布说明文档').workflowId, 'shipping')

  assert.deepEqual(route('整理周报', 'document'), {
    workflowId: 'document', reason: 'type:document', source: 'type',
  })
  assert.deepEqual(route('随便看看', 'general'), {
    workflowId: 'investigation', reason: 'type:general', source: 'type',
  })
  assert.deepEqual(route('随便看看', 'mystery'), {
    workflowId: 'investigation', reason: 'default', source: 'default',
  })
  assert.equal(route('随便看看', 'engineering').workflowId, 'feature')
})

test('review is reached by its declared type alone and never edits the workspace', () => {
  assert.deepEqual(routeWorkItem({ title: '评审这份实现', objective: 'o', type: 'review' }), {
    workflowId: 'review', reason: 'type:review', source: 'type',
  })
  // The word alone is not a route: a bug that mentions review stays a bug fix.
  assert.equal(routeWorkItem({ title: '修复评审页面的滚动', objective: 'o', type: 'general' }).workflowId !== 'review', true)

  const review = loadDefinitions(WORKFLOWS_DIR).find((definition) => definition.id === 'review')
  assert.equal(review.manifest.stages.length, 3)
  assert.equal(review.manifest.stages[1].playbook, 'review-artifact')
  for (const stage of review.manifest.stages) {
    for (const capability of stage.capabilities ?? []) {
      assert.ok(!['edit', 'execute'].includes(capability), `${stage.id} must not write the workspace`)
    }
  }
})

test('the words of the read-only workflows never overrule a declared type', () => {
  const route = (title, objective, type) => routeWorkItem({ title, objective, type })
  const DECLARED = ['research', 'engineering', 'automation', 'document', 'analysis', 'review']

  // The case from the live run: an engineering task that names README.md
  // because it must not touch that file. It is feature work, not a document.
  const objective = '在仓库根目录创建 hello.txt，内容只有一行：hello from workbench。'
    + '在 src/app.js 末尾追加一行：export const greeting = "hello"。不要改动 README.md。'
  assert.deepEqual(route('Add a greeting file to the demo repo', objective, 'engineering'), {
    workflowId: 'feature', reason: 'type:engineering', source: 'type',
  })

  // The topic words of `research` and `investigation` are no different: a task
  // that builds a log-analysis module, a comparison page or a locator is not a
  // research report or an investigation, and those workflows cannot change
  // the workspace.
  for (const title of ['实现日志分析模块', '实现方案对比页面', '实现定位功能', '排查构建变慢']) {
    assert.deepEqual(route(title, `${title}，并补上测试`, 'engineering'), {
      workflowId: 'feature', reason: 'type:engineering', source: 'type',
    })
  }

  // Whatever the declared type, its own workflow is the route — even when the
  // words would have picked a different read-only one.
  for (const type of DECLARED) {
    for (const [title, text] of [['写一份 README', '把 README 补全'], ['调研三个向量库', ''], ['排查构建变慢', '']]) {
      assert.deepEqual(route(title, text, type), {
        workflowId: route('t', 'o', type).workflowId, reason: `type:${type}`, source: 'type',
      })
    }
  }

  // Undecided, or no type at all: the words decide.
  assert.deepEqual(route('写一份 README', '', 'general'), {
    workflowId: 'document', reason: 'keyword-document', source: 'keyword',
  })
  assert.equal(route('调研三个向量库', '', 'general').workflowId, 'research')
  assert.equal(route('排查构建变慢', '', 'general').workflowId, 'investigation')
  assert.equal(route('写一份 README', '', undefined).workflowId, 'document')

  // The action words still outrank a declared type: a release typed as a
  // document is a release, and a fix typed as engineering is a fix.
  assert.equal(route('发布 0.2.0', '', 'document').workflowId, 'shipping')
  assert.equal(route('公告停机窗口', '', 'engineering').workflowId, 'shipping')
  assert.equal(route('修复登录 crash', '', 'engineering').workflowId, 'bug-fix')
  assert.equal(route('修复 README 里的错别字', '', 'engineering').workflowId, 'bug-fix')
})

test('invalid manifests are refused with a reason, not silently loaded', () => {
  assert.throws(
    () => validateManifest({ stages: [{ id: 'a', title: 'A', agentProfile: 'x' }] }),
    /manifest\.id/,
  )
  assert.throws(
    () => validateManifest({ id: 'Bad Id', version: '1', title: 't', stages: [{ id: 'a', title: 'A', agentProfile: 'x' }] }),
    /kebab/,
  )
  assert.throws(
    () => validateManifest({ id: 'ok', version: '1', title: 't', stages: [] }),
    /no stages/,
  )
  assert.throws(() => validateManifest({
    id: 'ok', version: '1', title: 't',
    stages: [
      { id: 'a', title: 'A', agentProfile: 'x' },
      { id: 'a', title: 'B', agentProfile: 'x' },
    ],
  }), /repeats stage id/)
  assert.throws(() => validateManifest({
    id: 'ok', version: '1', title: 't',
    stages: [{ id: 'a', title: 'A', agentProfile: 'x', capabilities: ['root'] }],
  }), /unknown capability/)
})

test('risk level is derived from capabilities', () => {
  assert.equal(riskLevelFor([]), 'low')
  assert.equal(riskLevelFor(['read', 'analyze']), 'low')
  assert.equal(riskLevelFor(['write']), 'medium')
  assert.equal(riskLevelFor(['execute', 'read']), 'medium')
  assert.equal(riskLevelFor(['publish']), 'high')
  assert.equal(riskLevelFor(['announce']), 'high')
})

test('edit is a capability a stage may declare, and it raises the risk level', () => {
  const manifest = validateManifest({
    id: 'ok', version: '1', title: 't',
    stages: [{
      id: 'a', title: 'A', agentProfile: 'x', capabilities: ['read', 'write', 'edit', 'execute'],
    }],
  })
  assert.deepEqual(manifest.stages[0].capabilities, ['read', 'write', 'edit', 'execute'])
  assert.equal(riskLevelFor(['edit']), 'medium')
})

test('a stage that fans out may not edit or execute: its slices share one workspace', () => {
  const withFanout = (capabilities) => ({
    id: 'ok', version: '1', title: 't',
    stages: [{ id: 'a', title: 'A', agentProfile: 'x', capabilities, fanout: { count: 2 } }],
  })
  assert.doesNotThrow(() => validateManifest(withFanout(['read', 'analyze', 'write'])))
  assert.throws(() => validateManifest(withFanout(['read', 'edit'])), /fans out but may edit or execute/)
  assert.throws(() => validateManifest(withFanout(['execute'])), /fans out but may edit or execute/)
})

test('only the stages that build or draft a change may change files', () => {
  const definitions = loadDefinitions(WORKFLOWS_DIR)
  const editing = definitions.flatMap(({ manifest }) => manifest.stages
    .filter((stage) => (stage.capabilities ?? []).includes('edit'))
    .map((stage) => `${manifest.id}/${stage.id}`))
  assert.deepEqual(editing.sort(), ['bug-fix/fix', 'document/draft', 'feature/implement', 'shipping/package'])
  // Running commands is allowed to more stages (reproduce, verify, preflight
  // run the project's own checks), but never to one that fans out.
  for (const { manifest } of definitions) {
    for (const stage of manifest.stages) {
      if (stage.fanout === undefined) continue
      const capabilities = stage.capabilities ?? []
      assert.ok(!capabilities.includes('edit') && !capabilities.includes('execute'),
        `${manifest.id}/${stage.id} fans out and may edit or execute`)
    }
  }
})

test('stage lookup is exact and returns null for unknown ids', () => {
  const [first] = loadDefinitions(WORKFLOWS_DIR)
  assert.equal(stageById(first.manifest, first.manifest.stages[0].id).id, first.manifest.stages[0].id)
  assert.equal(stageById(first.manifest, '../etc'), null)
})
