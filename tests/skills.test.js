import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerSkills } from '../src/adapters/skills.js'

const BUNDLED = fileURLToPath(new URL('../packs/core/skills', import.meta.url))

/** A host that records what the provider registration was given. */
function fakeCtx() {
  const warnings = []
  let factory = null
  return {
    warnings,
    get provider() {
      return factory === null ? null : factory()
    },
    logger: { warn: (message) => warnings.push(message) },
    skills: {
      registerProvider(fn) {
        factory = fn
        return () => { factory = null }
      },
    },
  }
}

async function withSkillsDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'wb-skills-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function writeSkill(dir, name, body) {
  await mkdir(join(dir, name), { recursive: true })
  await writeFile(join(dir, name, 'SKILL.md'), body)
}

test('the bundled pack registers one provider with eight skills', async () => {
  const ctx = fakeCtx()
  const result = registerSkills(ctx, { skillsDir: BUNDLED })
  assert.deepEqual(result, { provider: 'dsh-workbench', count: 8 })
  assert.ok(ctx.provider, 'a provider factory was registered')

  const skills = await ctx.provider.list()
  assert.deepEqual(skills.map((skill) => skill.name), [
    'architect', 'interrogate', 'investigation', 'prove-it-works',
    'research', 'task-shaping', 'verify-project', 'workbench-mode',
  ])
  for (const skill of skills) {
    assert.equal(skill.provider, 'dsh-workbench')
    assert.equal(skill.source, 'bundled')
    assert.equal(skill.rank, 600)
    assert.deepEqual(skill.invocation, { modelInvocable: true, userInvocable: true })
    assert.equal(typeof skill.description, 'string')
    assert.ok(skill.description.length > 0)
    assert.equal(typeof skill.whenToUse, 'string')
    assert.deepEqual(skill.resourceBase, { kind: 'directory', path: join(BUNDLED, skill.name) })
    assert.equal(skill.locator, join(BUNDLED, skill.name, 'SKILL.md'))
    assert.equal(skill.path, skill.locator)
  }
  assert.deepEqual(ctx.warnings, [])
})

test('a skill body is read on load, without its frontmatter', async () => {
  const ctx = fakeCtx()
  registerSkills(ctx, { skillsDir: BUNDLED })
  const listed = await ctx.provider.list()
  const candidate = listed.find((skill) => skill.name === 'workbench-mode')

  const loaded = await ctx.provider.get(candidate)
  assert.equal(loaded.name, 'workbench-mode')
  assert.equal(loaded.description, candidate.description)
  assert.equal(loaded.rank, undefined, 'the rank is a listing concern, not part of the skill')
  assert.doesNotMatch(loaded.content, /^---/)
  assert.doesNotMatch(loaded.content, /whenToUse:/)
  assert.match(loaded.content, /^# Workbench Mode/)
  assert.match(loaded.content, /primary deliverable has been accepted/)
})

test('an aborted load rejects instead of returning a partial skill', async () => {
  const ctx = fakeCtx()
  registerSkills(ctx, { skillsDir: BUNDLED })
  const [candidate] = await ctx.provider.list()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(() => ctx.provider.get(candidate, { signal: controller.signal }))
})

test('a missing skills directory is an empty catalogue, not a boot failure', async () => {
  const ctx = fakeCtx()
  const result = registerSkills(ctx, { skillsDir: join(BUNDLED, 'no-such-directory') })
  assert.deepEqual(result, { provider: 'dsh-workbench', count: 0 })
  assert.deepEqual(await ctx.provider.list(), [])
  assert.deepEqual(ctx.warnings, [])
})

test('a broken skill is skipped with a warning and the rest still load', async () => {
  await withSkillsDir(async (dir) => {
    await writeSkill(dir, 'good', '---\nname: good\ndescription: A usable skill.\n---\n\n# Good\n')
    // No frontmatter at all.
    await writeSkill(dir, 'no-frontmatter', '# No frontmatter\n')
    // Frontmatter without the one field the host needs.
    await writeSkill(dir, 'no-description', '---\nname: no-description\nwhenToUse: never\n---\n\n# Nope\n')
    // A directory that is not a skill name.
    await writeSkill(dir, 'Not_Kebab', '---\nname: Not_Kebab\ndescription: x\n---\n\n# Nope\n')
    // A directory with no SKILL.md.
    await mkdir(join(dir, 'empty-dir'), { recursive: true })

    const ctx = fakeCtx()
    const result = registerSkills(ctx, { skillsDir: dir })
    assert.equal(result.count, 1)
    const skills = await ctx.provider.list()
    assert.deepEqual(skills.map((skill) => skill.name), ['good'])
    assert.equal(skills[0].whenToUse, undefined, 'an absent whenToUse is not an empty string')

    // The registration count and the first listing each scan the directory, so
    // every broken entry is reported once per scan. A name that is not a skill
    // name is not a broken skill and stays silent.
    assert.equal(ctx.warnings.length, 6)
    assert.ok(ctx.warnings.every((message) => message.startsWith('dsh-workbench: skipping skill')))
    assert.ok(ctx.warnings.some((message) => message.includes('no-frontmatter')))
    assert.ok(ctx.warnings.some((message) => message.includes('no-description')))
    assert.ok(ctx.warnings.some((message) => message.includes('empty-dir')))
    assert.ok(!ctx.warnings.some((message) => message.includes('Not_Kebab')))
  })
})

test('folded and literal description blocks are read as one line', async () => {
  await withSkillsDir(async (dir) => {
    await writeSkill(dir, 'folded', [
      '---',
      'name: folded',
      'description: >',
      '  First line of the description',
      '  continues on the second line.',
      'whenToUse: |',
      '  When the work is folded.',
      '  And the second line.',
      '---',
      '',
      '# Folded',
      '',
    ].join('\n'))
    await writeSkill(dir, 'plain', [
      '---',
      'name: plain',
      'description: "A quoted one-liner."',
      '---',
      '',
      '# Plain',
      '',
    ].join('\n'))

    const ctx = fakeCtx()
    registerSkills(ctx, { skillsDir: dir })
    const skills = await ctx.provider.list()
    const folded = skills.find((skill) => skill.name === 'folded')
    assert.equal(folded.description, 'First line of the description continues on the second line.')
    assert.equal(folded.whenToUse, 'When the work is folded. And the second line.')
    const plain = skills.find((skill) => skill.name === 'plain')
    assert.equal(plain.description, 'A quoted one-liner.')
  })
})

test('the catalogue is re-read on every listing', async () => {
  await withSkillsDir(async (dir) => {
    const ctx = fakeCtx()
    registerSkills(ctx, { skillsDir: dir })
    assert.deepEqual(await ctx.provider.list(), [])

    await writeSkill(dir, 'added-later', '---\nname: added-later\ndescription: Appeared after boot.\n---\n\n# Later\n')
    const skills = await ctx.provider.list()
    assert.deepEqual(skills.map((skill) => skill.name), ['added-later'])
    const loaded = await ctx.provider.get(skills[0])
    assert.match(loaded.content, /^# Later/)
  })
})
