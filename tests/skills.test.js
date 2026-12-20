import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeSkill, registerSkills } from '../src/adapters/skills.js'
import { tempDir } from './helpers.js'

const BUNDLED = fileURLToPath(new URL('../packs/core/skills', import.meta.url))

/**
 * A host that records what the provider registration was given. The registry
 * hands the factory a control object; `invalidations` counts what the provider
 * asked the host to drop from its cache.
 */
function fakeCtx() {
  const warnings = []
  const invalidations = []
  let factory = null
  return {
    warnings,
    invalidations,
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

/** The control a real registry passes to the provider factory. */
function control(ctx) {
  return { signal: new AbortController().signal, invalidate: () => ctx.invalidations.push(true) }
}

async function withSkillsDir(fn) {
  const dir = tempDir('wb-skills-')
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
  assert.equal(result.provider, 'dsh-workbench')
  assert.equal(result.count, 8)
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
  assert.equal(result.provider, 'dsh-workbench')
  assert.equal(result.count, 0)
  assert.deepEqual(await ctx.provider.list(), [])
  assert.deepEqual(result.catalog(), { readable: true, skills: [] })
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

// ── what a person decided about a skill ──────────────────────────────────────

test('a disabled skill is not offered to the host, and a narrowed one says who may invoke it', async () => {
  const ctx = fakeCtx()
  const info = registerSkills(ctx, {
    skillsDir: BUNDLED,
    settings: () => ({
      architect: { name: 'architect', enabled: false, modelInvocable: true, userInvocable: true },
      research: { name: 'research', enabled: true, modelInvocable: false, userInvocable: true },
    }),
  })

  const offered = await ctx.provider.list()
  assert.ok(!offered.some((skill) => skill.name === 'architect'), 'a disabled skill is not offered')
  assert.equal(offered.length, 7)
  assert.deepEqual(
    offered.find((skill) => skill.name === 'research').invocation,
    { modelInvocable: false, userInvocable: true },
  )
  // A skill nobody stored a decision about keeps the defaults.
  assert.deepEqual(
    offered.find((skill) => skill.name === 'workbench-mode').invocation,
    { modelInvocable: true, userInvocable: true },
  )

  // The catalogue is what the Library shows: every skill, with its state.
  const { readable, skills } = info.catalog()
  assert.equal(readable, true)
  assert.equal(skills.length, 8)
  const architect = skills.find((skill) => skill.name === 'architect')
  assert.equal(architect.enabled, false)
  assert.deepEqual(architect.invocation, { modelInvocable: true, userInvocable: true })
  assert.equal(architect.updatedAt, null)
  assert.equal(architect.path, undefined, 'the catalogue does not carry the file path')
  assert.equal(architect.rank, undefined, 'nor the listing rank')
  assert.equal(skills.find((skill) => skill.name === 'research').enabled, true)
})

test('a setting is read on every listing, and a change is announced to the host', async () => {
  const ctx = fakeCtx()
  // A registry that hands the factory its control, the way the host's does.
  let provider = null
  ctx.skills.registerProvider = (factory) => {
    provider = factory(control(ctx))
    return () => { provider = null }
  }
  const stored = {}
  const info = registerSkills(ctx, { skillsDir: BUNDLED, settings: () => stored })
  assert.equal((await provider.list()).length, 8)

  stored.architect = { name: 'architect', enabled: false, modelInvocable: true, userInvocable: true }
  assert.ok(!(await provider.list()).some((skill) => skill.name === 'architect'))
  assert.equal(info.catalog().skills.find((skill) => skill.name === 'architect').enabled, false)

  // The host caches what a provider lists; this is how it is told to look again.
  assert.deepEqual(ctx.invalidations, [], 'nothing is announced before a change')
  info.invalidate()
  assert.deepEqual(ctx.invalidations, [true])
})

test('a registry that hands the provider no control still gets a working provider', async () => {
  const ctx = fakeCtx()
  const info = registerSkills(ctx, { skillsDir: BUNDLED })
  assert.equal((await ctx.provider.list()).length, 8)
  // Nothing to announce to is not a failure.
  info.invalidate()
  assert.deepEqual(ctx.invalidations, [])
})

test('settings that cannot be read offer nothing, and say why', async () => {
  const ctx = fakeCtx()
  const info = registerSkills(ctx, {
    skillsDir: BUNDLED,
    settings: () => { throw new Error('the workbench store could not be opened') },
  })

  // A provider that throws would take every provider's skills down with it.
  assert.deepEqual(await ctx.provider.list(), [])
  assert.equal(ctx.warnings.length, 1)
  assert.match(ctx.warnings[0], /skill settings could not be read/)
  assert.match(ctx.warnings[0], /store could not be opened/)
  assert.equal(info.catalog().readable, false)
})

test('inputs and outputs are read as lists, and a scalar in their place is not one', async () => {
  await withSkillsDir(async (dir) => {
    await writeSkill(dir, 'listed', [
      '---',
      'name: listed',
      'description: A skill with declared inputs and outputs.',
      'inputs:',
      '  - The task brief',
      '  - "The paths it names"',
      'outputs: [A decision record, The rejected options]',
      '---',
      '',
      '# Listed',
      '',
    ].join('\n'))
    await writeSkill(dir, 'bare', [
      '---',
      'name: bare',
      'description: A skill that declares neither.',
      'inputs: the brief',
      '---',
      '',
      '# Bare',
      '',
    ].join('\n'))

    const ctx = fakeCtx()
    const { skills } = registerSkills(ctx, { skillsDir: dir }).catalog()
    const listed = skills.find((skill) => skill.name === 'listed')
    assert.deepEqual(listed.inputs, ['The task brief', 'The paths it names'])
    assert.deepEqual(listed.outputs, ['A decision record', 'The rejected options'])
    const bare = skills.find((skill) => skill.name === 'bare')
    assert.equal(bare.inputs, undefined)
    assert.equal(bare.outputs, undefined)
    // A list is not part of what the host is offered.
    assert.equal((await ctx.provider.list()).find((skill) => skill.name === 'listed').inputs, undefined)
  })
})

test('the evaluation traces every check to the file, the setting or the host', async () => {
  const ctx = fakeCtx()
  const { skills } = registerSkills(ctx, { skillsDir: BUNDLED }).catalog()
  const architect = skills.find((skill) => skill.name === 'architect')
  const loaded = await registerSkills(ctx, { skillsDir: BUNDLED }).load('architect')
  assert.match(loaded.content, /^# Architect/)

  const offered = describeSkill(architect, { hostListed: true, body: loaded.content, version: '9.9.9' })
  assert.deepEqual(offered.checks, [
    { id: 'offered', ok: true },
    { id: 'metadata', ok: true },
    { id: 'body', ok: true },
    { id: 'io', ok: true },
  ])
  assert.deepEqual(offered.inputs, architect.inputs)
  assert.deepEqual(offered.outputs, architect.outputs)
  // Every bundled skill says what it takes and what it leaves behind, so the
  // Library never has to show an empty field for one of them.
  for (const skill of skills) {
    assert.ok(Array.isArray(skill.inputs) && skill.inputs.length > 0, `${skill.name} declares inputs`)
    assert.ok(Array.isArray(skill.outputs) && skill.outputs.length > 0, `${skill.name} declares outputs`)
  }
  assert.equal(offered.version, '9.9.9', 'a bundled skill ships with the plugin, so that is its version')
  assert.ok(offered.body.characters > 500)
  assert.ok(offered.body.headings >= 2)
  assert.equal(offered.usage, null, 'no usage is reported rather than a number nobody measured')
  assert.equal(offered.hostListed, true)

  // A host that still offers a skill somebody disabled is a failed check, not
  // a hidden one; a host that could not be asked leaves it unknown.
  assert.equal(describeSkill({ ...architect, enabled: false }, { hostListed: true, body: loaded.content }).checks[0].ok, false)
  assert.equal(describeSkill(architect, { body: loaded.content }).checks[0].ok, null)
  // A file without a when-to-use, without a body, or with neither input nor
  // output declared fails the check that names it.
  const thin = describeSkill(
    { ...architect, whenToUse: undefined, inputs: [], outputs: ['x'] },
    { hostListed: true, body: 'no heading here' },
  )
  assert.deepEqual(thin.checks.map((check) => check.ok), [true, false, false, false])
  assert.equal(thin.version, null, 'a skill that is not bundled has no version to trace')
})
