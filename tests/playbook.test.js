import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { playbookFor, promptFor } from '../src/runtime/dsh.js'
import { withWorkbench } from './fixtures.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PACKS = join(ROOT, 'packs/core')
const PLAYBOOKS = join(PACKS, 'playbooks')
const WORKFLOWS = join(PACKS, 'workflows')
const SKILLS = join(PACKS, 'skills')

const stageWith = (playbook) => ({
  id: 'verify', title: '验证', objective: '确认改动真的生效',
  agentProfile: 'verifier', playbook,
})

const workItem = {
  title: 'T', objective: 'O', scope: [], exclusions: [],
  acceptanceCriteria: [{ id: 'c1', description: 'it works' }],
}

/** The criterion statuses the service accepts (mirrors `CRITERION_STATUSES`). */
const CRITERION_STATUSES = ['pending', 'passed', 'failed', 'inconclusive', 'skipped']

/** The lifecycle phases a playbook may declare in its frontmatter. */
const PHASES = ['shape', 'investigate', 'build', 'verify', 'deliver', 'govern']

/**
 * Every playbook whose stage may change files or run commands in the run's
 * worktree carries this paragraph verbatim. `edit` is changing files and
 * `execute` is running commands (`src/domain/workflow.js`); `write` only means
 * "produces a deliverable" and grants no tool that touches the tree.
 */
const WORKSPACE_PARAGRAPH = '**Workspace** — when the brief says this run has its own worktree, '
  + 'do all of the work inside it and leave the changes uncommitted: do not commit, push, '
  + 'switch branches or rewrite history. The workbench commits to the run\'s branch after a '
  + 'human accepts the deliverable; cleanup removes the worktree and keeps the branch. '
  + 'When the brief says the run is read-only, change no files.'

/** Words that read as a criterion status but are not one. */
const ILLEGAL_STATUS_WORDS = [
  'unverified', 'verified', 'unknown', 'not-verified', 'not_verified',
  'pass', 'fail', 'not-run', 'not_run', 'todo', 'done', 'ok', 'success',
]

const playbookIds = () => readdirSync(PLAYBOOKS)
  .filter((name) => name.endsWith('.md'))
  .map((name) => name.slice(0, -3))
  .sort()

function readPlaybook(id) {
  return readFileSync(join(PLAYBOOKS, `${id}.md`), 'utf8')
}

/** The pack's frontmatter is one `key: value` per line; no YAML dependency. */
function frontmatterOf(raw) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(raw)
  if (match === null) return null
  const fields = {}
  for (const line of match[1].split('\n')) {
    const entry = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line)
    if (entry !== null) fields[entry[1]] = entry[2].trim()
  }
  return { fields, body: raw.slice(match[0].length) }
}

function manifests() {
  return readdirSync(WORKFLOWS).map((id) => ({
    id,
    manifest: JSON.parse(readFileSync(join(WORKFLOWS, id, 'manifest.json'), 'utf8')),
  }))
}

/** `workflowId/stageId -> stage` for every bundled stage. */
function stages() {
  return manifests().flatMap(({ id, manifest }) => (manifest.stages ?? [])
    .map((stage) => ({ workflow: id, stage, label: `${id}/${stage.id}` })))
}

/** A stage may touch the tree when it may be granted an edit or command tool. */
const mayTouchTheTree = (stage) => (stage.capabilities ?? [])
  .some((capability) => capability === 'edit' || capability === 'execute')

function packMarkdownFiles() {
  const files = [join(PACKS, 'PRINCIPLES.md')]
  for (const id of playbookIds()) files.push(join(PLAYBOOKS, `${id}.md`))
  for (const name of readdirSync(SKILLS)) {
    const locator = join(SKILLS, name, 'SKILL.md')
    if (existsSync(locator)) files.push(locator)
  }
  return files
}

test('a named playbook is read from the pack', () => {
  const text = playbookFor(stageWith('verify-behavior'))
  assert.match(text, /# Verify Behavior/)
  assert.match(text, /acceptance criteria/i)
})

test('a stage without a playbook, or with a broken one, adds nothing', () => {
  assert.equal(playbookFor(stageWith(undefined)), '')
  assert.equal(playbookFor(stageWith('')), '')
  assert.equal(playbookFor(stageWith('no-such-playbook')), '')
  assert.equal(playbookFor(null), '')
  assert.equal(playbookFor('verify-behavior'), '')
})

test('the stage prompt carries the checklist and names it', () => {
  const prompt = promptFor({
    workItem, stage: stageWith('verify-behavior'), priorStages: [], priorWork: [], tools: [],
  })
  assert.match(prompt, /playbook: verify-behavior/)
  assert.match(prompt, /本阶段的执行清单/)
  assert.match(prompt, /# Verify Behavior/)
  assert.match(prompt, /不要静默跳过/)
})

test('a stage without a playbook gets no checklist section', () => {
  const prompt = promptFor({
    workItem, stage: stageWith(undefined), priorStages: [], priorWork: [], tools: [],
  })
  assert.doesNotMatch(prompt, /本阶段的执行清单/)
  assert.match(prompt, /本阶段：验证（verify）/)
})

test('every stage playbook named by a manifest exists', () => {
  const missing = []
  for (const { label, stage } of stages()) {
    if (stage.playbook === undefined) continue
    if (!existsSync(join(PLAYBOOKS, `${stage.playbook}.md`))) {
      missing.push(`${label} -> ${stage.playbook}`)
    }
  }
  assert.deepEqual(missing, [])
  // Every manifest stage is wired: a workflow whose stages have no playbook is
  // the old state this change was meant to end.
  for (const { label, stage } of stages()) {
    assert.equal(typeof stage.playbook, 'string', `${label} has no playbook`)
  }
})

test('the workflow list and the roster expose playbooks as data', () => {
  withWorkbench(({ service }) => {
    const feature = service.listWorkflows().find((definition) => definition.id === 'feature')
    assert.ok(feature)
    const plan = feature.stages.find((stage) => stage.id === 'plan')
    assert.equal(plan.playbook, 'shape-work-item')

    const roster = service.teamRoster()
    const role = roster.find((entry) => entry.playbooks.includes('verify-behavior'))
    assert.ok(role, 'some role executes verify-behavior')
    assert.ok(Array.isArray(role.workflows) && role.workflows.length > 0)
  })
})

test('every writable playbook tells the stage to stay inside its worktree', () => {
  const declared = new Map()
  for (const id of playbookIds()) {
    const front = frontmatterOf(readPlaybook(id))
    assert.ok(front, `${id} has no frontmatter`)
    if (front.fields.writable === 'true') declared.set(id, true)
  }

  // The manifests are the authority for what a stage may do; the frontmatter
  // may not claim less than a stage that uses the playbook can do.
  const fromManifests = new Set(stages()
    .filter(({ stage }) => mayTouchTheTree(stage))
    .map(({ stage }) => stage.playbook))
  for (const id of fromManifests) {
    assert.equal(declared.has(id), true, `${id} is used by a stage that may edit or execute but is not marked writable`)
  }

  const missing = [...declared.keys()].filter((id) => !readPlaybook(id).includes(WORKSPACE_PARAGRAPH))
  assert.deepEqual(missing, [], 'writable playbooks without the Workspace paragraph')
  // A library playbook that changes files needs the paragraph even though no
  // manifest wires it yet.
  assert.equal(declared.has('refactor-safely'), true)
  assert.equal(declared.has('spike-prototype'), true)
})

test('every stage with a protected action says the run pauses for approval', () => {
  const silent = []
  for (const { label, stage } of stages()) {
    if ((stage.protectedActions ?? []).length === 0) continue
    const playbook = readPlaybook(stage.playbook)
    const says = /pauses? for approval|waits? in `?waiting_approval`?/i.test(stage.objective ?? '')
      || /pauses here|waits in `waiting_approval`/i.test(playbook)
    if (!says) silent.push(`${label} (${stage.playbook})`)
  }
  assert.deepEqual(silent, [])
  // The playbook a protected stage uses must be about approval, not shipping.
  for (const { label, stage } of stages()) {
    if ((stage.protectedActions ?? []).length === 0) continue
    assert.match(readPlaybook(stage.playbook), /approv/i, `${label} uses a playbook that never mentions approval`)
  }
})

test('no pack text names a status the service would refuse', () => {
  const offenders = []
  for (const file of packMarkdownFiles()) {
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    lines.forEach((line, index) => {
      const where = `${file.replace(`${ROOT}/`, '')}:${index + 1}`
      // A code span is a literal value in this pack's style.
      for (const [, token] of line.matchAll(/`([a-z][a-z0-9_-]*)`/g)) {
        if (ILLEGAL_STATUS_WORDS.includes(token)) offenders.push(`${where} \`${token}\``)
      }
      // And so is a word the sentence tells the agent to record.
      const patterns = [
        /\bmark(?:ed|s)?\s+(?:it|them|each criterion|the criterion|the status|status)?\s*(?:as\s+)?`?([a-z][a-z0-9_-]*)`?/gi,
        /\bstatus(?:es)?\s+(?:as|is|are|to)?\s*`?([a-z][a-z0-9_-]*)`?/gi,
        /\bremains?\s+`?([a-z][a-z0-9_-]*)`?/gi,
        /\brecorded as\s+`?([a-z][a-z0-9_-]*)`?/gi,
      ]
      for (const pattern of patterns) {
        for (const [, word] of line.matchAll(pattern)) {
          if (ILLEGAL_STATUS_WORDS.includes(word)) offenders.push(`${where} ${word}`)
        }
      }
    })
  }
  assert.deepEqual(offenders, [])

  // The set this test defends is the set the service really accepts.
  withWorkbench(({ service }) => {
    const item = service.createWorkItem({
      title: 'Status vocabulary', objective: 'The legal statuses are the ones the pack may name',
      acceptanceCriteria: ['one'],
    })
    let revision = item.revision
    for (const status of ['passed', 'failed', 'inconclusive', 'skipped']) {
      const saved = service.verifyCriterion(
        { id: item.id, criterionId: 'ac_1', status, note: status, expectedRevision: revision },
        'human:local',
      )
      revision = saved.revision
    }
    assert.throws(
      () => service.verifyCriterion(
        { id: item.id, criterionId: 'ac_1', status: 'unverified', expectedRevision: revision },
        'human:local',
      ),
      (error) => error.code === 'VALIDATION',
      'the service must refuse a status outside the legal set',
    )
  })
})

test('every playbook declares its phase, title and summary', () => {
  for (const id of playbookIds()) {
    const front = frontmatterOf(readPlaybook(id))
    assert.ok(front, `${id} has no frontmatter`)
    assert.ok(PHASES.includes(front.fields.phase), `${id} has phase ${front.fields.phase}`)
    assert.ok((front.fields.title ?? '') !== '', `${id} has no title`)
    assert.ok((front.fields.summary ?? '') !== '', `${id} has no summary`)
    // The body still starts with its own heading, so a prompt that keeps the
    // frontmatter is still readable.
    assert.match(front.body, /^# /)
  }
})

test('a playbook a pack text points at exists', () => {
  const ids = new Set(playbookIds())
  const pointers = []
  for (const file of packMarkdownFiles()) {
    const text = readFileSync(file, 'utf8')
    for (const [, id] of text.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`(?=[^.]{0,40}playbook)/g)) pointers.push(id)
    for (const [, id] of text.matchAll(/playbook `([a-z0-9]+(?:-[a-z0-9]+)*)`/g)) pointers.push(id)
  }
  assert.ok(pointers.includes('acceptance-criteria'), 'shape-work-item still points at acceptance-criteria')
  const dangling = [...new Set(pointers)].filter((id) => !ids.has(id))
  assert.deepEqual(dangling, [])
})

test('the completion gate in the pack names both halves', () => {
  const mode = readFileSync(join(SKILLS, 'workbench-mode', 'SKILL.md'), 'utf8')
  const principles = readFileSync(join(PACKS, 'PRINCIPLES.md'), 'utf8')
  for (const [name, text] of [['workbench-mode', mode], ['PRINCIPLES', principles]]) {
    const gates = text.split(/\n\s*\n/)
      .filter((paragraph) => /completed/i.test(paragraph) && /criteri/i.test(paragraph) && /pass/i.test(paragraph))
    assert.ok(gates.length > 0, `${name} states the completion gate`)
    for (const gate of gates) {
      assert.match(gate, /accept/i, `${name}: the gate must also require the primary deliverable to be accepted: ${gate}`)
    }
  }
})

test('the method library returns every playbook with its references', () => {
  withWorkbench(({ service }) => {
    assert.equal(typeof service.listPlaybooks, 'function', 'service.listPlaybooks() is missing')
    const catalogue = service.listPlaybooks()
    assert.ok(Array.isArray(catalogue))
    const ids = playbookIds()
    assert.deepEqual(catalogue.map((entry) => entry.id).sort(), ids)

    const referenced = new Map(ids.map((id) => [id, []]))
    for (const { label, stage } of stages()) {
      if (stage.playbook !== undefined) referenced.get(stage.playbook)?.push(label)
    }

    for (const entry of catalogue) {
      assert.equal(typeof entry.title, 'string', `${entry.id} has no title`)
      assert.ok(entry.title.length > 0, `${entry.id} has an empty title`)
      assert.ok(PHASES.includes(entry.phase), `${entry.id} has phase ${entry.phase}`)
      assert.equal(typeof entry.summary, 'string', `${entry.id} has no summary`)
      assert.ok(entry.summary.length > 0, `${entry.id} has an empty summary`)
      assert.ok(Array.isArray(entry.referencedBy), `${entry.id} has no referencedBy`)
      assert.deepEqual(
        [...entry.referencedBy].sort(),
        [...(referenced.get(entry.id) ?? [])].sort(),
        `${entry.id} lists the wrong referencing stages`,
      )
      assert.equal(typeof entry.content, 'string', `${entry.id} has no content`)
      assert.match(entry.content, /^# /m, `${entry.id} content has no heading`)
    }

    // An unreferenced playbook is a library entry, not a dangling file.
    const library = catalogue.filter((entry) => entry.referencedBy.length === 0).map((entry) => entry.id)
    for (const id of ['acceptance-criteria', 'clarify-request', 'close-out-retrospective',
      'handle-blocked-work', 'refactor-safely', 'resume-tracked-work', 'scope-negotiation',
      'spike-prototype']) {
      assert.ok(library.includes(id), `${id} is not reachable as a library playbook`)
    }
  })
})
