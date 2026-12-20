import { readFileSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_SKILL_SETTING, SKILL_NAME, settingOf } from '../domain/skill-setting.js'

const PROVIDER = 'dsh-workbench'
const BUNDLED_SKILL_RANK = 600

function readScalar(block, key) {
  const match = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(block)
  if (match === null) return undefined
  const inline = match[1].trim()
  if (!/^[>|][+-]?$/.test(inline)) return inline.replace(/^["']|["']$/g, '').trim() || undefined
  const lines = []
  for (const line of block.slice(match.index + match[0].length).split('\n')) {
    if (line.trim() === '') continue
    if (!/^\s/.test(line)) break
    lines.push(line.trim())
  }
  return lines.join(' ').trim() || undefined
}

/**
 * A list from the frontmatter: `key: [a, b]` or a block sequence of `- item`
 * lines under `key:`. A scalar written where a list belongs is not a list,
 * and an empty one is absent rather than an empty array.
 */
function readList(block, key) {
  const match = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(block)
  if (match === null) return undefined
  const inline = match[1].trim()
  const unquote = (value) => value.trim().replace(/^["']|["']$/g, '').trim()
  if (inline !== '') {
    if (!inline.startsWith('[') || !inline.endsWith(']')) return undefined
    const items = inline.slice(1, -1).split(',').map(unquote).filter((item) => item !== '')
    return items.length === 0 ? undefined : items
  }
  const items = []
  for (const line of block.slice(match.index + match[0].length).split('\n')) {
    if (line.trim() === '') continue
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item === null) break
    const value = unquote(item[1])
    if (value !== '') items.push(value)
  }
  return items.length === 0 ? undefined : items
}

function splitFrontmatter(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (match === null) throw new Error('SKILL.md has no YAML frontmatter')
  return { block: match[1], body: raw.slice(match[0].length).trim() }
}

/** One directory per skill under packs/core/skills. Re-read on every listing. */
function scanSkills(skillsDir, warn) {
  let entries
  try {
    entries = readdirSync(skillsDir, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const skills = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const name = entry.name
    if (!SKILL_NAME.test(name)) continue
    const dir = join(skillsDir, name)
    const locator = join(dir, 'SKILL.md')
    try {
      if (!statSync(locator).isFile()) continue
      const raw = readFileSync(locator, 'utf8')
      const { block } = splitFrontmatter(raw)
      const description = readScalar(block, 'description')
      if (description === undefined) throw new Error('frontmatter has no description')
      skills.push({
        name,
        description,
        whenToUse: readScalar(block, 'whenToUse'),
        inputs: readList(block, 'inputs'),
        outputs: readList(block, 'outputs'),
        dir,
        locator,
      })
    } catch (error) {
      warn(`skipping skill "${name}": ${error.message}`)
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * One skill as the Library shows it: what the file says, and what a person
 * decided about it. `hostListed` is the host registry's own answer — whether
 * it currently offers the skill — so a catalogue that disagrees with a setting
 * is visible instead of silent.
 *
 * `checks` are the evaluation: each one is a fact that can be traced to the
 * file, the setting or the host's answer. `ok: null` means the host could not
 * be asked. Usage is not among them: the host does not tell a provider when
 * one of its skills was used, so `usage` stays null rather than becoming a
 * number nobody measured.
 */
export function describeSkill(skill, { hostListed = skill.hostListed ?? null, body = '', version = null } = {}) {
  const text = typeof body === 'string' ? body : ''
  const headings = text.split('\n').filter((line) => /^#{1,6}\s+\S/.test(line)).length
  const filled = (value) => typeof value === 'string' && value.trim() !== ''
  const inputs = Array.isArray(skill.inputs) ? skill.inputs : []
  const outputs = Array.isArray(skill.outputs) ? skill.outputs : []
  return {
    name: skill.name,
    description: skill.description,
    whenToUse: skill.whenToUse ?? null,
    inputs,
    outputs,
    provider: skill.provider,
    source: skill.source,
    enabled: skill.enabled,
    invocation: { modelInvocable: skill.invocation.modelInvocable, userInvocable: skill.invocation.userInvocable },
    updatedAt: skill.updatedAt ?? null,
    updatedBy: skill.updatedBy ?? null,
    hostListed,
    // A bundled skill has no version of its own: it ships with the plugin, so
    // the plugin's version is the only one that can be traced to anything.
    version: skill.source === 'bundled' ? version : null,
    body: { characters: text.length, headings },
    checks: [
      { id: 'offered', ok: hostListed === null ? null : hostListed === skill.enabled },
      { id: 'metadata', ok: filled(skill.description) && filled(skill.whenToUse) },
      { id: 'body', ok: text.trim() !== '' && headings > 0 },
      { id: 'io', ok: inputs.length > 0 && outputs.length > 0 },
    ],
    usage: null,
  }
}

/**
 * Register the Workbench methodology skills. Mirrors the Office and Agent Team
 * providers: summaries are listed cheaply, bodies are read only on load.
 *
 * `settings` is an optional function returning the stored decisions by skill
 * name. It is read on every listing, so a setting takes effect on the next
 * one; the host caches what a provider lists, and `invalidate` (the control
 * its registry hands the provider factory) is how a change is pushed to it.
 */
export function registerSkills(ctx, { skillsDir, settings = null, logger = ctx?.logger }) {
  const warn = (message) => {
    if (typeof logger?.warn === 'function') logger.warn(`${PROVIDER}: ${message}`)
  }

  let invalidateHost = () => {}

  const readSettings = () => {
    if (typeof settings !== 'function') return {}
    const values = settings()
    return values === null || typeof values !== 'object' ? {} : values
  }

  const candidate = (skill, setting) => ({
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    invocation: { modelInvocable: setting.modelInvocable, userInvocable: setting.userInvocable },
    provider: PROVIDER,
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    resourceBase: { kind: 'directory', path: skill.dir },
    locator: skill.locator,
    path: skill.locator,
  })

  const provider = {
    name: PROVIDER,
    list: () => {
      let values
      try {
        values = readSettings()
      } catch (error) {
        // Never throw into the host's registry: one provider that fails would
        // take every provider's skills down with it. With the settings
        // unreadable, a skill somebody disabled might be offered again, so
        // nothing is offered until they can be read.
        warn(`skill settings could not be read, so no methodology skills are offered: ${error?.message ?? error}`)
        return Promise.resolve([])
      }
      return Promise.resolve(
        scanSkills(skillsDir, warn)
          .map((skill) => ({ skill, setting: settingOf(values, skill.name) }))
          .filter(({ setting }) => setting.enabled)
          .map(({ skill, setting }) => candidate(skill, setting)),
      )
    },
    async get(candidate, options) {
      const { rank: _rank, locator, ...summary } = candidate
      const raw = await readFile(locator, { encoding: 'utf8', signal: options?.signal })
      return { ...summary, content: splitFrontmatter(raw).body }
    },

    /**
     * Everything this provider owns, whatever a person decided about it: the
     * list the Library shows, not the list the host is offered.
     */
    catalog() {
      let values = {}
      let readable = true
      try {
        values = readSettings()
      } catch {
        readable = false
      }
      const skills = scanSkills(skillsDir, warn).map((skill) => {
        const setting = settingOf(values, skill.name)
        const { rank: _rank, locator: _locator, path: _path, resourceBase: _base, ...summary } = candidate(skill, setting)
        return {
          ...summary,
          ...(skill.inputs === undefined ? {} : { inputs: skill.inputs }),
          ...(skill.outputs === undefined ? {} : { outputs: skill.outputs }),
          enabled: setting.enabled,
          updatedAt: setting.updatedAt ?? null,
          updatedBy: setting.updatedBy ?? null,
        }
      })
      return { readable, skills }
    },

    /** The body of one skill, read the way the host reads it. Null when there is no such skill. */
    async load(name) {
      const skill = scanSkills(skillsDir, warn).find((entry) => entry.name === name)
      if (skill === undefined) return null
      return provider.get(candidate(skill, DEFAULT_SKILL_SETTING))
    },

    /** Tell the host that what this provider lists has changed. */
    invalidate() {
      invalidateHost()
    },
  }

  ctx.skills.registerProvider((control) => {
    invalidateHost = () => { control?.invalidate?.() }
    return provider
  })
  const count = scanSkills(skillsDir, warn).length
  return {
    provider: PROVIDER,
    count,
    catalog: () => provider.catalog(),
    load: (name) => provider.load(name),
    invalidate: () => provider.invalidate(),
  }
}
