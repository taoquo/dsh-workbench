import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { parseVerdict } from '../src/domain/verdict.js'
import { loadDefinitions, stageById, validateManifest } from '../src/domain/workflow.js'

const WORKFLOWS_DIR = fileURLToPath(new URL('../packs/core/workflows/', import.meta.url))

test('the fixed verdict line is read as it is written', () => {
  assert.deepEqual(parseVerdict('评审意见\n\n判定：通过'), { passed: true, reason: null, line: '判定：通过' })
  assert.deepEqual(parseVerdict('评审意见\n判定：不通过\n原因：草稿缺少引用'), {
    passed: false, reason: '草稿缺少引用', line: '判定：不通过',
  })
  // Half-width colon, a full stop, a parenthetical, list markers, emphasis and
  // a quote are all what a model writes around the same line.
  assert.equal(parseVerdict('判定: 通过。')?.passed, true)
  assert.equal(parseVerdict('- **判定：不通过（需返工）**\n  原因：第二节没有来源。')?.passed, false)
  assert.equal(parseVerdict('> 判定结果：未通过\n> 原因：测试没有跑')?.reason, '测试没有跑')
  assert.equal(parseVerdict('判定：需返工')?.passed, false)
})

test('the last verdict line is the verdict', () => {
  const text = '初判：\n判定：不通过\n\n复核后：\n判定：通过'
  assert.equal(parseVerdict(text)?.passed, true)
})

test('a line that is not exactly a verdict decides nothing', () => {
  // A sentence that contains the word is not a decision.
  assert.equal(parseVerdict('我判定：通过率 95% 的条目都满足'), null)
  assert.equal(parseVerdict('判定：不通过的理由是缺少来源'), null)
  assert.equal(parseVerdict('结论：不通过'), null)
  assert.equal(parseVerdict('判定'), null)
  assert.equal(parseVerdict('判定：待定'), null)
  // And neither is an answer without one.
  assert.equal(parseVerdict('整体可用，建议发布。'), null)
  assert.equal(parseVerdict(''), null)
  assert.equal(parseVerdict(undefined), null)
  assert.equal(parseVerdict(42), null)
})

test('a failing verdict without a reason line is still a failing verdict', () => {
  assert.deepEqual(parseVerdict('判定：不通过\n\n（详见上文）'), {
    passed: false, reason: null, line: '判定：不通过',
  })
})

test('the bundled workflows gate on the stage that reviews the work', () => {
  const definitions = loadDefinitions(WORKFLOWS_DIR)
  const gates = definitions.flatMap((definition) => definition.manifest.stages
    .filter((stage) => stage.gate === true)
    .map((stage) => `${definition.id}.${stage.id}`))
  assert.deepEqual(gates.sort(), ['document.review', 'shipping.preflight'])
})

test('a gate that is not true or false is refused when the manifest loads', () => {
  assert.throws(() => validateManifest({
    id: 'ok', version: '1', title: 't',
    stages: [{ id: 'a', title: 'A', agentProfile: 'x', gate: 'yes' }],
  }), /gate must be true or false/)
  const manifest = validateManifest({
    id: 'ok', version: '1', title: 't',
    stages: [
      { id: 'a', title: 'A', agentProfile: 'x', gate: true },
      { id: 'b', title: 'B', agentProfile: 'x' },
    ],
  })
  assert.equal(stageById(manifest, 'a').gate, true)
  assert.equal(stageById(manifest, 'b').gate, undefined)
})
