// Coverage for the 0.2.8 paths: network tiers, task sources, role
// reassignment, deliverable previews and versions, global activity, analytics
// and the grant budget gates.
import test from 'node:test'
import assert from 'node:assert/strict'
import { withWorkbench, readyItem } from './fixtures.js'
import {
  SOURCE_LIMITS, briefSources, normalizeSource,
} from '../src/application/sources.js'
import { PREVIEW_LIMITS, officeFormat, previewForArtifact } from '../src/application/office-preview.js'
import { promptFor } from '../src/runtime/dsh.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { DEFAULT_MAX_TOOL_CALLS } from '../src/application/policy.js'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

// ── a minimal stored ZIP writer for the Office previews ──────────────────────
let crcTable = null
function crc32(buffer) {
  if (crcTable === null) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function zipOf(files) {
  const parts = []
  const center = []
  let offset = 0
  const names = Object.keys(files)
  for (const name of names) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.from(files[name], 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    parts.push(local, nameBuf, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBuf.length, 28)
    entry.writeUInt32LE(offset, 42)
    center.push(entry, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const directory = Buffer.concat(center)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 8)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

function docxBytes() {
  return zipOf({
    'word/document.xml': [
      '<w:document><w:body>',
      '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Quarterly &amp; Report</w:t></w:r></w:p>',
      '<w:p><w:r><w:t xml:space="preserve">Plain </w:t></w:r><w:r><w:t>text&#39;s</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>  </w:t></w:r></w:p>',
      '</w:body></w:document>',
    ].join(''),
  })
}

function xlsxBytes() {
  return zipOf({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>Count</t></si><si><t>Alpha</t></si></sst>',
    'xl/worksheets/sheet1.xml': [
      '<worksheet><sheetData>',
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>',
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>2</v></c></row>',
      '<row r="3"><c r="A3" t="inlineStr"><is><t>Gamma</t></is></c><c r="C3" t="b"><v>1</v></c></row>',
      '</sheetData></worksheet>',
    ].join(''),
  })
}

function pptxBytes() {
  const slide = (text) => `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p><a:p><a:r><a:t> </a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  return zipOf({
    'ppt/slides/slide2.xml': slide('Second'),
    'ppt/slides/slide10.xml': slide('Tenth'),
    'ppt/slides/slide1.xml': slide('First'),
  })
}

function holdingRuntime() {
  const emitters = new Map()
  return {
    emitters,
    runtime: {
      name: 'holding',
      available: true,
      reason: null,
      startAssignment({ assignment, emit }) {
        emitters.set(assignment.id, emit)
        return { sessionId: `s-${assignment.id}` }
      },
      pending: () => [...emitters.keys()],
      cancel: (assignmentId) => emitters.delete(assignmentId),
    },
  }
}

function startedResearch(service, drain, title, overrides = {}) {
  const item = readyItem(service, { type: 'research', title, ...overrides })
  service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision }, 'human:local')
  const runId = service.startRun({ workItemId: item.id, workflowId: 'research' }, 'human:local').run.id
  drain()
  return { item, runId }
}

function completeTask(service, title) {
  const revision = (id) => service.getWorkItem(id).workItem.revision
  const item = readyItem(service, { title })
  for (const to of ['queued', 'in_progress', 'awaiting_review']) {
    service.transition({ id: item.id, to, expectedRevision: revision(item.id) }, 'human:local')
  }
  const criterion = service.getWorkItem(item.id).workItem.acceptanceCriteria[0]
  service.verifyCriterion({
    id: item.id, criterionId: criterion.id, status: 'passed', expectedRevision: revision(item.id),
  }, 'human:local')
  return service.getWorkItem(item.id).workItem
}

// ── task sources ─────────────────────────────────────────────────────────────

test('normalizeSource validates connectors, addresses and limits', () => {
  const web = normalizeSource({ uri: '  https://example.com/docs  ', note: '  read this  ' })
  assert.deepEqual(web, {
    connector: 'web', uri: 'https://example.com/docs', title: 'example.com/docs', note: 'read this',
  })
  const repo = normalizeSource({ connector: 'repo', uri: 'git@github.com:org/tool.git' })
  assert.equal(repo.connector, 'repo')
  assert.equal(repo.uri, 'git@github.com:org/tool.git')
  assert.equal(repo.title, 'github.com/org/tool')
  assert.equal(normalizeSource({ connector: 'repo', uri: 'https://github.com/org/tool.git' }).title, 'github.com/org/tool')
  assert.equal(normalizeSource({ connector: 'FEED', uri: 'https://example.com/feed.xml', title: 'Updates' }).connector, 'feed')

  const invalid = (input, field) => assert.throws(
    () => normalizeSource(input),
    (error) => error.code === 'VALIDATION' && error.details.field === field,
    JSON.stringify(input),
  )
  invalid({ connector: 'smtp', uri: 'https://example.com' }, 'connector')
  invalid({ uri: '' }, 'uri')
  invalid({ uri: 'ftp://example.com/file' }, 'uri')
  invalid({ uri: 'https://user:pw@example.com/' }, 'uri')
  invalid({ connector: 'repo', uri: 'ftp://example.com/repo.git' }, 'uri')
  invalid({ uri: 'https://example.com', title: 'x'.repeat(SOURCE_LIMITS.titleChars + 1) }, 'title')
  invalid({ uri: 'https://example.com', note: 'x'.repeat(SOURCE_LIMITS.noteChars + 1) }, 'note')
  invalid({ uri: `https://example.com/${'x'.repeat(SOURCE_LIMITS.uriChars)}` }, 'uri')
})

test('sources attach to a task, appear in its detail and event log, and can be detached', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Sourced task' })
    const added = service.addTaskSource({
      workItemId: item.id, connector: 'web', uri: 'https://example.com/docs/report?x=1',
    }, 'human:local')
    assert.equal(added.created, true)
    assert.equal(added.source.title, 'example.com/docs/report')
    assert.equal(added.source.createdBy, 'human:local')
    assert.equal(added.source.workItemId, item.id)

    const duplicate = service.addTaskSource({
      workItemId: item.id, connector: 'web', uri: 'https://example.com/docs/report?x=1',
    }, 'human:local')
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.source.id, added.source.id)

    const repo = service.addTaskSource({
      workItemId: item.id, connector: 'repo', uri: 'https://github.com/org/tool.git', note: 'upstream',
    }, 'human:local')
    const feed = service.addTaskSource({
      workItemId: item.id, connector: 'feed', uri: 'https://example.com/feed.xml', title: 'Updates',
    }, 'human:local')
    assert.equal(repo.source.title, 'github.com/org/tool')
    assert.deepEqual(feed.source.title, 'Updates')

    const detail = service.getWorkItem(item.id)
    assert.deepEqual(detail.sources.map((source) => source.connector), ['web', 'repo', 'feed'])
    const events = service.listEvents(item.id, 50).filter((event) => event.type === 'work_item.source_added')
    assert.equal(events.length, 3)

    const removed = service.removeTaskSource({ id: repo.source.id }, 'human:local')
    assert.deepEqual(removed, { removed: true, id: repo.source.id })
    assert.deepEqual(service.getWorkItem(item.id).sources.map((source) => source.id), [added.source.id, feed.source.id])
    assert.ok(service.listEvents(item.id, 50).some((event) => event.type === 'work_item.source_removed'))

    assert.throws(
      () => service.removeTaskSource({ id: 'src_missing' }, 'human:local'),
      (error) => error.code === 'NOT_FOUND',
    )
    assert.throws(
      () => service.addTaskSource({ workItemId: item.id, uri: 'javascript:alert(1)' }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'uri',
    )

    const closed = readyItem(service, { title: 'Closed task' })
    service.transition({ id: closed.id, to: 'canceled', expectedRevision: closed.revision }, 'human:local')
    assert.throws(
      () => service.addTaskSource({ workItemId: closed.id, uri: 'https://example.com' }, 'human:local'),
      (error) => error.code === 'CONFLICT',
    )
  })
})

test('a task takes at most its source limit', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Many sources' })
    for (let i = 0; i < SOURCE_LIMITS.maxSources; i += 1) {
      const result = service.addTaskSource({
        workItemId: item.id, uri: `https://example.com/source/${i}`,
      }, 'human:local')
      assert.equal(result.created, true)
    }
    assert.throws(
      () => service.addTaskSource({ workItemId: item.id, uri: 'https://example.com/one-too-many' }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'uri',
    )
  })
})

test('briefSources and the stage prompt carry source references under the network tier', () => {
  assert.equal(briefSources([]), '')
  assert.equal(briefSources(null), '')
  const brief = briefSources([
    { connector: 'web', title: 'API docs', uri: 'https://example.com/api', note: '看接口' },
    { connector: 'repo', title: 'tool', uri: 'git@github.com:org/tool.git', note: '' },
  ])
  assert.match(brief, /来源连接器/)
  assert.match(brief, /【网页】API docs：https:\/\/example\.com\/api — 说明：看接口/)
  assert.match(brief, /【Git 仓库】tool：git@github\.com:org\/tool\.git$/)

  const base = {
    workItem: { title: 'T', objective: 'O', scope: [], exclusions: [], acceptanceCriteria: [] },
    stage: { id: 's', title: 'S', objective: 'SO', agentProfile: 'analyst' },
    tools: ['read', 'web_search'],
    sources: [{ connector: 'web', title: 'Docs', uri: 'https://example.com', note: 'n' }],
  }
  const read = promptFor({ ...base, network: 'web-read' })
  assert.match(read, /联网档位是 web-read/)
  assert.match(read, /来源连接器/)
  assert.match(read, /Docs：https:\/\/example\.com/)
  const offline = promptFor({ ...base, network: 'none', tools: ['read'] })
  assert.match(offline, /本会话不能联网/)
  assert.doesNotMatch(offline, /联网档位是 web-read/)
  const full = promptFor({ ...base, network: 'web-full' })
  assert.doesNotMatch(full, /联网档位是 web-read|本会话不能联网/)
})

// ── role reassignment and effective stage ────────────────────────────────────

test('reassignWorkstream validates the role, records the change and can be cleared', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Reassign me' })
    const unchanged = service.reassignWorkstream({
      id: item.id, expectedRevision: item.revision, agentProfile: null,
    }, 'human:local')
    assert.equal(unchanged.agentProfile, null)
    assert.equal(unchanged.revision, item.revision, 'clearing an unset role is a no-op')

    assert.throws(
      () => service.reassignWorkstream({
        id: item.id, expectedRevision: item.revision, agentProfile: 'wizard',
      }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'agentProfile'
        && error.details.allowed.includes('analyst') && error.details.allowed.includes('engineer'),
    )
    const assigned = service.reassignWorkstream({
      id: item.id, expectedRevision: item.revision, agentProfile: 'analyst',
    }, 'human:local')
    assert.equal(assigned.agentProfile, 'analyst')
    assert.equal(assigned.revision, item.revision + 1)
    const event = service.listEvents(item.id, 20).find((entry) => entry.type === 'work_item.reassigned')
    assert.deepEqual(event.payload, {
      fromProfile: null, toProfile: 'analyst', previousRevision: item.revision, revision: assigned.revision,
    })
    assert.equal(event.actor, 'human:local')

    assert.throws(
      () => service.reassignWorkstream({
        id: item.id, expectedRevision: item.revision, agentProfile: 'writer',
      }, 'human:local'),
      (error) => error.code === 'CONFLICT',
    )
    const cleared = service.reassignWorkstream({
      id: item.id, expectedRevision: assigned.revision, agentProfile: null,
    }, 'human:local')
    assert.equal(cleared.agentProfile, null)

    const closed = readyItem(service, { title: 'Closed reassignment' })
    service.transition({ id: closed.id, to: 'canceled', expectedRevision: closed.revision }, 'human:local')
    assert.throws(
      () => service.reassignWorkstream({
        id: closed.id, expectedRevision: service.getWorkItem(closed.id).workItem.revision, agentProfile: 'analyst',
      }, 'human:local'),
      (error) => error.code === 'CONFLICT',
    )
  })
})

test('the task\'s chosen agent profile overrides the declared stage role when a run starts', () => {
  const starts = []
  const inner = createLocalRuntime({ stepMs: 0 })
  const runtime = {
    ...inner,
    startAssignment(input) {
      starts.push(input)
      return inner.startAssignment(input)
    },
  }
  withWorkbench(({ service, drain }) => {
    const item = readyItem(service, { title: 'Runs as analyst' })
    const assigned = service.reassignWorkstream({
      id: item.id, expectedRevision: item.revision, agentProfile: 'analyst',
    }, 'human:local')
    service.transition({ id: item.id, to: 'queued', expectedRevision: assigned.revision }, 'human:local')
    drain()
    const started = starts.find((entry) => entry.workItem.id === item.id)
    assert.ok(started, 'the stage started')
    assert.equal(started.stage.agentProfile, 'analyst')
    assert.equal(started.assignment.agentProfile, 'analyst')
    assert.equal(service.getWorkItem(item.id).workItem.agentProfile, 'analyst')
  }, { runtime })
})

// ── budgets ──────────────────────────────────────────────────────────────────

test('a stage report over its grant tool-call budget fails instead of completing', () => {
  const holding = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startedResearch(service, drain, 'Over budget')
    const [assignment] = service.getRun(runId).assignments
    assert.equal(service.getWorkItem(item.id).grants[0].budget.maxToolCalls, DEFAULT_MAX_TOOL_CALLS)
    const emit = holding.emitters.get(assignment.id)
    const over = DEFAULT_MAX_TOOL_CALLS + 1
    const result = emit({
      type: 'assignment.completed',
      payload: { report: { stageId: assignment.stageId, content: 'done', toolCalls: { total: over } } },
    })
    assert.equal(result.failed, true)
    assert.match(result.error, new RegExp(`tool call budget exceeded: ${over} calls > ${DEFAULT_MAX_TOOL_CALLS} allowed`))
    const run = service.getRun(runId)
    assert.equal(run.assignments[0].status, 'failed')
    assert.equal(run.run.status, 'blocked')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')
  }, { runtime: holding.runtime })
})

test('a project policy lowers the tool-call ceiling, and its stages stop at it', () => {
  const holding = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const project = service.createProject({ title: 'Tight ceiling' })
    service.updateProjectPolicy({ id: project.id, policy: { budget: { maxToolCalls: 30 } } }, 'human:local')
    const { item, runId } = startedResearch(service, drain, 'Project budget', { projectId: project.id })
    const [assignment] = service.getRun(runId).assignments
    assert.equal(service.getWorkItem(item.id).grants[0].budget.maxToolCalls, 30)
    const result = holding.emitters.get(assignment.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: assignment.stageId, content: 'done', toolCalls: { total: 31 } } },
    })
    assert.equal(result.failed, true)
    assert.match(result.error, /tool call budget exceeded: 31 calls > 30 allowed/)
    assert.equal(service.getRun(runId).run.status, 'blocked')
  }, { runtime: holding.runtime })
})

test('a fan-out stage report is counted across its slices against the grant tool-call budget', () => {
  const holding = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startedResearch(service, drain, 'Fan-out over budget')
    const [frame] = service.getRun(runId).assignments
    holding.emitters.get(frame.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: frame.stageId, content: 'done', toolCalls: { total: 1, names: ['read'] } } },
    })
    drain()
    const sources = service.getRun(runId).assignments.find((assignment) => assignment.stageId === 'sources')
    assert.equal(sources.status, 'running')

    // Every slice is inside the grant on its own; together they are over it.
    const slice = Math.floor(DEFAULT_MAX_TOOL_CALLS / 3)
    const last = DEFAULT_MAX_TOOL_CALLS + 1 - 2 * slice
    const result = holding.emitters.get(sources.id)({
      type: 'assignment.completed',
      payload: {
        report: {
          stageId: sources.stageId,
          content: 'done',
          toolCalls: [{ total: slice, names: ['read'] }, { total: slice, names: ['read'] }, { total: last, names: ['read'] }],
        },
      },
    })
    assert.equal(result.failed, true)
    assert.match(result.error, new RegExp(`tool call budget exceeded: ${DEFAULT_MAX_TOOL_CALLS + 1} calls > ${DEFAULT_MAX_TOOL_CALLS} allowed`))
    const run = service.getRun(runId)
    assert.equal(run.assignments.find((assignment) => assignment.id === sources.id).status, 'failed')
    assert.equal(run.run.status, 'blocked')
    assert.equal(service.getWorkItem(item.id).workItem.status, 'blocked')
  }, { runtime: holding.runtime })
})

test('a fan-out stage report whose slices add up to less than the grant tool-call budget completes', () => {
  const holding = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { runId } = startedResearch(service, drain, 'Fan-out under budget')
    const [frame] = service.getRun(runId).assignments
    holding.emitters.get(frame.id)({
      type: 'assignment.completed',
      payload: { report: { stageId: frame.stageId, content: 'done' } },
    })
    drain()
    const sources = service.getRun(runId).assignments.find((assignment) => assignment.stageId === 'sources')

    const result = holding.emitters.get(sources.id)({
      type: 'assignment.completed',
      payload: {
        report: {
          stageId: sources.stageId,
          content: 'done',
          toolCalls: [{ total: 20, names: ['read'] }, { total: 20, names: ['read'] }, { total: 5, names: ['read'] }],
        },
      },
    })
    assert.equal(result.advanced, true)
    assert.equal(result.stage, 'compare')
    assert.equal(service.getRun(runId).run.status, 'running')
  }, { runtime: holding.runtime })
})

test('retrying a failed stage stops at the grant attempt budget', () => {
  const holding = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { runId } = startedResearch(service, drain, 'Attempt budget')
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const latest = service.getRun(runId).assignments.at(-1)
      assert.equal(latest.attempt, attempt)
      const emit = holding.emitters.get(latest.id)
      emit({ type: 'assignment.failed', payload: { error: { message: `boom ${attempt}` } } })
      assert.equal(service.getRun(runId).run.status, 'blocked')
      if (attempt < 3) {
        service.retryRun({ runId }, 'human:local')
        drain()
      }
    }
    assert.throws(
      () => service.retryRun({ runId }, 'human:local'),
      (error) => error.code === 'CONFLICT' && error.details.reason === 'attempt_budget_exhausted'
        && error.details.attempts === 3 && error.details.maxAttempts === 3,
    )
    assert.equal(service.getRun(runId).assignments.length, 3)
  }, { runtime: holding.runtime })
})

// ── deliverable previews and versions ────────────────────────────────────────

test('officeFormat recognises Office types by MIME and by file name', () => {
  assert.equal(officeFormat({ mime: DOCX }), 'docx')
  assert.equal(officeFormat({ mime: `${XLSX}; charset=binary` }), 'xlsx')
  assert.equal(officeFormat({ uri: 'workbench://x/deck.PPTX' }), 'pptx')
  assert.equal(officeFormat({ mime: 'text/plain', uri: 'a.txt' }), null)
  assert.equal(officeFormat(null), null)
})

test('previewForArtifact extracts DOCX, XLSX and PPTX structure without a converter', () => {
  const docx = previewForArtifact({ mime: DOCX }, docxBytes())
  assert.deepEqual(docx, {
    kind: 'office',
    format: 'docx',
    paragraphs: [
      { text: 'Quarterly & Report', heading: 1 },
      { text: "Plain text's" },
      { text: 'A\tB\nC' },
    ],
    truncated: false,
  })

  const xlsx = previewForArtifact({ mime: XLSX }, xlsxBytes())
  assert.deepEqual(xlsx, {
    kind: 'office',
    format: 'xlsx',
    sheets: [{ name: 'Data', rows: [['Name', 'Count'], ['Alpha', '2'], ['Gamma', '', 'TRUE']] }],
    truncated: false,
  })

  const pptx = previewForArtifact({ uri: 'workbench://x/deck.pptx' }, pptxBytes())
  assert.deepEqual(pptx, {
    kind: 'office',
    format: 'pptx',
    slides: [
      { number: 1, paragraphs: ['First'] },
      { number: 2, paragraphs: ['Second'] },
      { number: 10, paragraphs: ['Tenth'] },
    ],
    truncated: false,
  })

  // Broken packages and unknown types fall back instead of throwing.
  assert.deepEqual(previewForArtifact({ mime: DOCX }, Buffer.from('not a zip')), {
    kind: 'office', format: 'docx', unreadable: true,
  })
  assert.deepEqual(previewForArtifact({ mime: DOCX }, zipOf({ 'word/styles.xml': '<w:styles/>' })), {
    kind: 'office', format: 'docx', unreadable: true,
  })
  assert.deepEqual(previewForArtifact({ mime: DOCX }, Buffer.alloc(PREVIEW_LIMITS.packageBytes + 1)), {
    kind: 'office', format: 'docx', tooLarge: true,
  })
  assert.equal(previewForArtifact({ mime: 'text/plain' }, Buffer.from('hello')), null)
  assert.equal(previewForArtifact({ mime: DOCX }, null), null)
})

test('a hostile Office entry is parsed in linear time', () => {
  // An open tag that never closes used to make the extractors retry from
  // every open tag, which is quadratic in the size of the entry.
  const hostile = (tag) => tag.repeat(Math.ceil((400 * 1024) / tag.length))
  const cases = [
    ['docx paragraph', DOCX, zipOf({
      'word/document.xml': `<w:p><w:r><w:t>Kept</w:t></w:r></w:p>${hostile('<w:p>')}`,
    }), { kind: 'office', format: 'docx', paragraphs: [{ text: 'Kept' }], truncated: false }],
    ['pptx paragraph', PPTX, zipOf({
      'ppt/slides/slide1.xml': `<p:sld><a:p><a:r><a:t>Kept</a:t></a:r></a:p>${hostile('<a:p>')}</p:sld>`,
    }), { kind: 'office', format: 'pptx', slides: [{ number: 1, paragraphs: ['Kept'] }], truncated: false }],
    ['xlsx shared string', XLSX, zipOf({
      'xl/sharedStrings.xml': `<sst><si><t>Kept</t></si>${hostile('<si>')}</sst>`,
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
    }), { kind: 'office', format: 'xlsx', sheets: [{ name: 'sheet1.xml', rows: [['Kept']] }], truncated: false }],
    ['xlsx row', XLSX, zipOf({
      'xl/worksheets/sheet1.xml': [
        '<worksheet><sheetData>',
        '<row r="1"><c r="A1" t="inlineStr"><is><t>Kept</t></is></c></row>',
        `${hostile('<row>')}</sheetData></worksheet>`,
      ].join(''),
    }), { kind: 'office', format: 'xlsx', sheets: [{ name: 'sheet1.xml', rows: [['Kept']] }], truncated: false }],
  ]
  for (const [label, mime, zip, expected] of cases) {
    const started = performance.now()
    const preview = previewForArtifact({ mime }, zip)
    const elapsed = performance.now() - started
    assert.deepEqual(preview, expected)
    // A generous ceiling: the fixed walk takes milliseconds, the quadratic one
    // took seconds at this size.
    assert.ok(elapsed < 1000, `${label} preview took ${elapsed.toFixed(0)} ms`)
  }
})

test('PDF previews are browser-native and refuse a body that is not a PDF', () => {
  assert.deepEqual(previewForArtifact({ mime: 'application/pdf' }, Buffer.from('%PDF-1.7\nbody')), { kind: 'pdf' })
  assert.deepEqual(previewForArtifact({ uri: 'report.pdf' }, Buffer.from('nope')), { kind: 'pdf', unreadable: true })
  assert.deepEqual(previewForArtifact({ mime: 'application/pdf' }, Buffer.alloc(PREVIEW_LIMITS.pdfBytes + 1)), {
    kind: 'pdf', tooLarge: true,
  })
})

test('artifactContent attaches structured previews to Office and PDF artifacts', () => {
  withWorkbench(({ service }) => {
    const item = readyItem(service, { title: 'Attached previews' })
    const office = service.attachFile({
      workItemId: item.id,
      name: 'report.docx',
      contentBase64: docxBytes().toString('base64'),
    }, 'human:local')
    assert.equal(office.attachment.mime, DOCX)
    const officeContent = service.artifactContent({ id: office.attachment.id })
    assert.equal(officeContent.available, true)
    assert.equal(officeContent.encoding, 'base64')
    assert.equal(officeContent.truncated, false)
    assert.deepEqual(Buffer.from(officeContent.content, 'base64'), docxBytes())
    assert.equal(officeContent.preview.kind, 'office')
    assert.equal(officeContent.preview.format, 'docx')
    assert.equal(officeContent.preview.paragraphs[0].text, 'Quarterly & Report')

    const pdf = service.attachFile({
      workItemId: item.id,
      name: 'summary.pdf',
      contentBase64: Buffer.from('%PDF-1.7\n').toString('base64'),
    }, 'human:local')
    const pdfContent = service.artifactContent({ id: pdf.attachment.id })
    assert.deepEqual(pdfContent.preview, { kind: 'pdf' })
  })
})

test('getArtifactVersions groups same-name artifacts on a task and marks the current one', () => {
  const holding = holdingRuntime()
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startedResearch(service, drain, 'Versions')
    const [assignment] = service.getRun(runId).assignments
    const emit = holding.emitters.get(assignment.id)
    const first = emit({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://x/report.txt', mime: 'text/plain', body: 'v1' } },
    }).artifact
    const second = emit({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://x/report.txt', mime: 'text/plain', body: 'v2' } },
    }).artifact
    emit({
      type: 'assignment.artifact',
      payload: { artifact: { uri: 'workbench://x/other.txt', mime: 'text/plain', body: 'other' } },
    })

    const fromFirst = service.getArtifactVersions({ id: first.id })
    assert.equal(fromFirst.artifactId, first.id)
    assert.equal(fromFirst.workItemId, item.id)
    assert.equal(fromFirst.fileName, 'report.txt')
    assert.deepEqual(fromFirst.versions.map((entry) => [entry.id, entry.sequence, entry.current]), [
      [first.id, 1, true],
      [second.id, 2, false],
    ])
    const fromSecond = service.getArtifactVersions({ id: second.id })
    assert.deepEqual(fromSecond.versions.map((entry) => [entry.id, entry.current]), [
      [first.id, false],
      [second.id, true],
    ])

    assert.throws(() => service.getArtifactVersions({ id: 'art_missing' }), (error) => error.code === 'NOT_FOUND')
    assert.throws(() => service.getArtifactVersions({}), (error) => error.code === 'VALIDATION')
  }, { runtime: holding.runtime })
})

// ── global activity and analytics ────────────────────────────────────────────

test('the global activity timeline filters, pages by cursor and joins task titles', () => {
  withWorkbench(({ service, drain }) => {
    const { item, runId } = startedResearch(service, drain, 'Global activity probe')
    const all = service.listGlobalActivity({ limit: 200 })
    assert.ok(all.entries.length >= 2, 'a run writes activity entries')
    assert.ok(all.entries.every((entry) => entry.seq > 0))
    const target = all.entries.find((entry) => entry.workItemId === item.id)
    assert.ok(target)
    assert.equal(target.workItemTitle, 'Global activity probe')
    assert.equal(target.runStatus, 'completed')

    const page = service.listGlobalActivity({ limit: 1 })
    assert.equal(page.entries.length, 1)
    assert.equal(page.hasMore, true)
    const second = service.listGlobalActivity({ after: page.cursor, limit: 1 })
    assert.equal(second.entries.length, 1)
    assert.ok(second.entries[0].seq > page.entries[0].seq)

    const systems = service.listGlobalActivity({ kind: 'system', limit: 200 })
    assert.ok(systems.entries.length >= 1)
    assert.ok(systems.entries.every((entry) => entry.kind === 'system'))
    const byRun = service.listGlobalActivity({ runId, limit: 200 })
    assert.ok(byRun.entries.length >= 2)
    assert.ok(byRun.entries.every((entry) => entry.runId === runId))
    const search = service.listGlobalActivity({ q: 'Global activity probe', limit: 200 })
    assert.ok(search.entries.length >= 1)
    assert.ok(search.entries.every((entry) => entry.workItemTitle === 'Global activity probe'))
    assert.deepEqual(service.listGlobalActivity({ q: 'no such activity %_', limit: 200 }).entries, [])

    assert.throws(
      () => service.listGlobalActivity({ kind: 'not-a-kind' }),
      (error) => error.code === 'VALIDATION' && error.details.field === 'kind',
    )
    assert.throws(
      () => service.listGlobalActivity({ runId: 'run_missing' }),
      (error) => error.code === 'NOT_FOUND',
    )
  })
})

test('analytics buckets tasks, runs and assignments by UTC day over the requested window', () => {
  withWorkbench(({ service, drain }) => {
    completeTask(service, 'Done today')
    readyItem(service, { title: 'Still open' })
    startedResearch(service, drain, 'Analytics run')

    const data = service.analytics()
    assert.equal(data.range.days, 14)
    assert.equal(data.range.dates.length, 14)
    assert.equal(data.series.length, 14)
    const today = new Date().toISOString().slice(0, 10)
    assert.equal(data.range.dates.at(-1), today)
    assert.equal(data.range.dates[0] < today, true)

    assert.equal(data.summary.completedTasks, 1)
    assert.ok(data.summary.createdTasks >= 3)
    assert.ok(data.summary.openTasks >= 2)
    assert.ok(data.summary.avgCycleHours >= 0)
    assert.ok(data.summary.runsCompleted >= 1, 'the local run completed')
    assert.equal(data.summary.runsFailed, 0)
    assert.equal(data.summary.runSuccessRate, 1)
    assert.ok(data.summary.assignmentsCompleted >= 1)
    assert.ok(data.summary.assignmentSuccessRate >= 0 && data.summary.assignmentSuccessRate <= 1)
    assert.ok(data.summary.avgAssignmentMinutes >= 0)

    const sum = (key) => data.series.reduce((total, point) => total + point[key], 0)
    assert.equal(sum('tasksCreated'), data.summary.createdTasks)
    assert.equal(sum('tasksCompleted'), data.summary.completedTasks)
    assert.equal(sum('runsCompleted'), data.summary.runsCompleted)
    assert.equal(sum('runsFailed'), data.summary.runsFailed)
    assert.equal(sum('assignmentsCompleted'), data.summary.assignmentsCompleted)
    assert.equal(sum('assignmentsFailed'), data.summary.assignmentsFailed)

    assert.ok(data.roles.length >= 1)
    for (const role of data.roles) {
      assert.equal(typeof role.profile, 'string')
      assert.ok(role.completed + role.failed >= 1)
      assert.ok(role.successRate === null || (role.successRate >= 0 && role.successRate <= 1))
      assert.ok(role.avgMinutes === null || role.avgMinutes >= 0)
    }

    assert.equal(service.analytics({ days: 7 }).range.dates.length, 7)
    assert.equal(service.analytics({ days: 30 }).range.dates.length, 30)
    assert.equal(service.analytics({ days: '7' }).range.days, 7)
    for (const days of [6, 91, 7.5, 'soon']) {
      assert.throws(
        () => service.analytics({ days }),
        (error) => error.code === 'VALIDATION' && error.details.field === 'days',
        String(days),
      )
    }
  })
})
