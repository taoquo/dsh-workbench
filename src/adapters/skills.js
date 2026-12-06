import { readFileSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const PROVIDER = 'dsh-workbench'
const BUNDLED_SKILL_RANK = 600
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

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
      skills.push({ name, description, whenToUse: readScalar(block, 'whenToUse'), dir, locator })
    } catch (error) {
      warn(`skipping skill "${name}": ${error.message}`)
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Register the Workbench methodology skills. Mirrors the Office and Agent Team
 * providers: summaries are listed cheaply, bodies are read only on load.
 */
export function registerSkills(ctx, { skillsDir }) {
  const warn = (message) => {
    if (typeof ctx?.logger?.warn === 'function') ctx.logger.warn(`${PROVIDER}: ${message}`)
  }

  const provider = {
    name: PROVIDER,
    list: () => Promise.resolve(
      scanSkills(skillsDir, warn).map((skill) => ({
        name: skill.name,
        description: skill.description,
        ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
        invocation: { modelInvocable: true, userInvocable: true },
        provider: PROVIDER,
        source: 'bundled',
        rank: BUNDLED_SKILL_RANK,
        resourceBase: { kind: 'directory', path: skill.dir },
        locator: skill.locator,
        path: skill.locator,
      })),
    ),
    async get(candidate, options) {
      const { rank: _rank, locator, ...summary } = candidate
      const raw = await readFile(locator, { encoding: 'utf8', signal: options?.signal })
      return { ...summary, content: splitFrontmatter(raw).body }
    },
  }

  ctx.skills.registerProvider(() => provider)
  const count = scanSkills(skillsDir, warn).length
  return { provider: PROVIDER, count }
}
