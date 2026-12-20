import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Workflow definitions and deterministic routing.
 *
 * A definition is data (`manifest.json`), loaded at boot and stored with a
 * content hash so a run can say exactly which version it executed. Routing is a
 * first-match rule table: reproducible, explainable, and recorded on the run.
 * No model is consulted here in VS4.
 */

const STAGE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// `edit` is changing files in the workspace; `write` stays what it was —
// producing a deliverable — and `execute` is running commands.
const CAPABILITIES = ['read', 'analyze', 'write', 'edit', 'execute', 'publish', 'announce']

const TYPE_ROUTES = Object.freeze({
  research: 'research',
  engineering: 'feature',
  automation: 'feature',
  document: 'document',
  analysis: 'investigation',
  review: 'review',
  general: 'investigation',
})

// Every type that names a workflow of its own: everything but `general`, which
// says "you decide".
const DECLARED_TYPES = new Set(Object.keys(TYPE_ROUTES).filter((type) => type !== 'general'))

export const ROUTER_RULES = Object.freeze([
  { id: 'keyword-ship', workflow: 'shipping', pattern: /发布|上线|发版|release|ship|deploy|rollout/i },
  { id: 'keyword-announce', workflow: 'shipping', pattern: /公告|announce|通知全员/i },
  // The words of the read-only workflows name an artifact or a topic,
  // not an action the task performs: a task mentions `README.md` because it
  // edits that file, `日志分析` because it builds that module, `方案对比`
  // because it builds that page — and none of those workflows can change the
  // workspace. They pick a workflow only when the person left the type
  // undecided; a declared type is believed, and its workflow can still deliver
  // the document, report, analysis or review. (`review` has no keyword: its
  // type is the only thing that routes a task to it.)
  //
  // The words of `shipping` and `bug-fix` still outrank the type: they name an
  // action, a release typed as a document is a release, and a fix typed as
  // engineering is a fix.
  {
    id: 'keyword-document', workflow: 'document',
    pattern: /文档|documentation|readme|write-?up|说明书|手册/i,
    yieldsTo: DECLARED_TYPES,
  },
  {
    id: 'keyword-research', workflow: 'research',
    pattern: /调研|研究|research|survey|选型|对比|compare/i,
    yieldsTo: DECLARED_TYPES,
  },
  { id: 'keyword-bugfix', workflow: 'bug-fix', pattern: /\bbug\b|缺陷|修复|regression|crash|报错|回归/i },
  {
    id: 'keyword-investigation', workflow: 'investigation',
    pattern: /调查|排查|investigate|diagnos|分析|定位/i,
    yieldsTo: DECLARED_TYPES,
  },
])

function fail(message, details) {
  const error = new Error(message)
  error.code = 'INVALID_WORKFLOW'
  error.details = details
  throw error
}

export function validateManifest(manifest) {
  if (manifest === null || typeof manifest !== 'object') fail('manifest is not an object')
  for (const field of ['id', 'version', 'title']) {
    if (typeof manifest[field] !== 'string' || manifest[field].trim() === '') {
      fail(`manifest.${field} is required`)
    }
  }
  if (!STAGE_ID.test(manifest.id)) fail(`manifest.id must be kebab-case: ${manifest.id}`)
  if (!Array.isArray(manifest.stages) || manifest.stages.length === 0) {
    fail(`workflow ${manifest.id} has no stages`)
  }
  const seen = new Set()
  manifest.stages.forEach((stage, index) => {
    if (typeof stage.id !== 'string' || !STAGE_ID.test(stage.id)) {
      fail(`workflow ${manifest.id} stage ${index} has an invalid id`)
    }
    if (seen.has(stage.id)) fail(`workflow ${manifest.id} repeats stage id ${stage.id}`)
    seen.add(stage.id)
    if (typeof stage.title !== 'string' || stage.title.trim() === '') {
      fail(`workflow ${manifest.id} stage ${stage.id} has no title`)
    }
    if (typeof stage.agentProfile !== 'string' || stage.agentProfile.trim() === '') {
      fail(`workflow ${manifest.id} stage ${stage.id} has no agentProfile`)
    }
    // Optional, but when present it must name a playbook file: a typo here
    // would silently produce a stage with no method rather than a startup
    // error the author can see.
    if (stage.playbook !== undefined && (typeof stage.playbook !== 'string' || !STAGE_ID.test(stage.playbook))) {
      fail(`workflow ${manifest.id} stage ${stage.id} has an invalid playbook name`)
    }
    const capabilities = stage.capabilities ?? []
    if (!Array.isArray(capabilities) || capabilities.some((cap) => !CAPABILITIES.includes(cap))) {
      fail(`workflow ${manifest.id} stage ${stage.id} has an unknown capability`)
    }
    const actions = stage.protectedActions ?? []
    if (!Array.isArray(actions)) fail(`workflow ${manifest.id} stage ${stage.id} protectedActions must be an array`)
    // A gate stage decides whether the stages after it run. A value that is
    // not true or false would be read as "not a gate" without anyone noticing.
    if (stage.gate !== undefined && typeof stage.gate !== 'boolean') {
      fail(`workflow ${manifest.id} stage ${stage.id} gate must be true or false`)
    }
    // Principles are a closed list (1–24). A typo must fail at load, not
    // silently produce a stage with no method.
    if (stage.principles !== undefined) {
      if (!Array.isArray(stage.principles)
        || stage.principles.some((number) => !Number.isInteger(number) || number < 1 || number > 24)) {
        fail(`workflow ${manifest.id} stage ${stage.id} has an invalid principle number`)
      }
    }
    if (stage.fanout !== undefined) {
      const count = stage.fanout?.count
      if (stage.fanout === null || typeof stage.fanout !== 'object'
        || !Number.isInteger(count) || count < 2 || count > 4) {
        fail(`workflow ${manifest.id} stage ${stage.id} has an invalid fanout count`)
      }
      if (stage.fanout.label !== undefined && typeof stage.fanout.label !== 'string') {
        fail(`workflow ${manifest.id} stage ${stage.id} fanout label must be a string`)
      }
      // Parallel slices share one workspace. A stage that may change files in
      // it or run commands in it would have its slices overwrite each other.
      if (capabilities.includes('edit') || capabilities.includes('execute')) {
        fail(`workflow ${manifest.id} stage ${stage.id} fans out but may edit or execute`)
      }
    }
  })
  return manifest
}

export function contentHash(manifest) {
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
}

/** Reads `<dir>/<workflow>/manifest.json`; a broken definition is skipped, not fatal. */
export function loadDefinitions(dir, warn = () => {}) {
  const definitions = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return definitions
    throw error
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(dir, entry.name, 'manifest.json')
    try {
      if (!statSync(path).isFile()) continue
      const manifest = validateManifest(JSON.parse(readFileSync(path, 'utf8')))
      if (manifest.id !== entry.name) {
        warn(`workflow directory ${entry.name} declares id ${manifest.id}; skipped`)
        continue
      }
      for (const stage of manifest.stages) {
        if (stage.playbook === undefined) continue
        const playbook = join(dir, '..', 'playbooks', `${stage.playbook}.md`)
        try {
          if (!statSync(playbook).isFile()) throw new Error('not a file')
        } catch {
          warn(`workflow ${manifest.id} stage ${stage.id} names missing playbook ${stage.playbook}`)
        }
      }
      definitions.push({
        id: manifest.id,
        version: String(manifest.version),
        manifest,
        hash: contentHash(manifest),
        path,
      })
    } catch (error) {
      warn(`skipping workflow "${entry.name}": ${error.message}`)
    }
  }
  return definitions.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * First match wins, except that a rule with `yieldsTo` is skipped for the types
 * it names: those words are too weak to overrule what the person declared. The
 * reason is stored on the run so "why this workflow" is answerable later
 * without re-running the router.
 */
export function routeWorkItem(item) {
  const haystack = `${item.title ?? ''} ${item.objective ?? ''}`
  for (const rule of ROUTER_RULES) {
    if (rule.yieldsTo?.has(item.type)) continue
    if (rule.pattern.test(haystack)) {
      return { workflowId: rule.workflow, reason: rule.id, source: 'keyword' }
    }
  }
  const byType = TYPE_ROUTES[item.type]
  if (byType !== undefined) {
    return { workflowId: byType, reason: `type:${item.type}`, source: 'type' }
  }
  return { workflowId: 'investigation', reason: 'default', source: 'default' }
}

export function stageById(manifest, id) {
  return manifest.stages.find((stage) => stage.id === id) ?? null
}

/** Risk is a property of what a stage may do, not of who asked. */
export function riskLevelFor(capabilities = []) {
  if (capabilities.includes('publish') || capabilities.includes('announce')) return 'high'
  if (capabilities.includes('write') || capabilities.includes('edit') || capabilities.includes('execute')) return 'medium'
  return 'low'
}
