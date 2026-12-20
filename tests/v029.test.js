// Coverage for the 0.2.9 paths: brief drafting, role model routes, inbox
// snooze and bulk actions, trigger editing and history, manual recovery,
// custom analytics ranges and skill switches.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { withWorkbench, readyItem } from './fixtures.js'
import { apiJson, startApi } from './helpers.js'
import { createLocalRuntime } from '../src/runtime/local.js'
import { draftBrief } from '../src/domain/brief.js'
import { formatModelRef, modelLabel, parseModelRef } from '../src/domain/model-ref.js'
import { loadDefinitions } from '../src/domain/workflow.js'

const itemsOf = (value) => (Array.isArray(value) ? value : (value?.items ?? []))

/** The deterministic simulator with a drafting agent bolted on. */
function draftingRuntime(draftBrief) {
  return { ...createLocalRuntime({ stepMs: 0 }), name: 'drafting', draftBrief }
}

const AGENT_ANSWER = {
  brief: {
    title: '修复登录超时',
    objective: '修复登录超时并补充回归测试。',
    scope: ['定位超时原因', '修复并补测试'],
    exclusions: ['不改动注册流程', 42],
    acceptanceCriteria: ['登录 30 分钟无操作后会话过期', ' ', '回归测试通过'],
  },
  type: 'engineering',
  typeReason: '要改代码',
  sessionId: 'wb-brief-1',
  model: 'acme/strong',
  runtime: 'drafting',
  finishedAt: '2026-12-19T00:00:00.000Z',
}

// ── brief drafting ───────────────────────────────────────────────────────────

test('the organizer turns an intent into a brief without adding to it', () => {
  const brief = draftBrief({
    title: '  发布 0.3 版本 ',
    objective: '整理发布说明。列出升级注意事项；通知用户。',
  })
  assert.equal(brief.title, '发布 0.3 版本')
  assert.deepEqual(brief.scope, ['整理发布说明。', '列出升级注意事项；', '通知用户。'])
  // Nothing in the intent says what is out of scope, so nothing is invented.
  assert.deepEqual(brief.exclusions, [])
  assert.ok(brief.acceptanceCriteria.length >= 2)
  for (const criterion of brief.acceptanceCriteria) assert.equal(criterion.source, 'auto')
})

test('an intent with no title is titled by its first line', () => {
  const brief = draftBrief({ objective: '写一份发布说明\n列出变更' })
  assert.equal(brief.title, '写一份发布说明')
  assert.deepEqual(brief.scope, ['写一份发布说明', '列出变更'])
})

test('without a drafting agent the brief is organized by the rules, and says so', async () => {
  await withWorkbench(async ({ service }) => {
    const result = await service.draftBrief({ title: 'T', objective: '第一件事。第二件事。' })
    assert.equal(result.draftedBy, 'auto')
    assert.equal(result.model, null)
    assert.match(result.reason, /has no drafting agent/)
    assert.deepEqual(result.brief.scope, ['第一件事。', '第二件事。'])
    assert.ok(result.brief.acceptanceCriteria.length > 0)
    // A draft is not a task: nothing was written.
    assert.equal(itemsOf(service.listWorkItems({ limit: 10 })).length, 0)
  })
})

test('a drafting agent writes the brief, and a type the person chose is not second-guessed', async () => {
  const calls = []
  await withWorkbench(async ({ service }) => {
    const open = await service.draftBrief({ title: '登录超时', objective: '用户反馈登录后会超时' })
    assert.equal(open.draftedBy, 'agent')
    assert.equal(open.model, 'acme/strong')
    assert.equal(open.sessionId, 'wb-brief-1')
    assert.equal(open.runtime, 'drafting')
    assert.equal(open.reason, null)
    assert.equal(open.type, 'engineering')
    assert.equal(open.typeReason, '要改代码')
    assert.deepEqual(open.brief.scope, ['定位超时原因', '修复并补测试'])
    // Only strings are kept: a model that answers with anything else has said
    // nothing about that field.
    assert.deepEqual(open.brief.exclusions, ['不改动注册流程'])
    assert.deepEqual(open.brief.acceptanceCriteria, [
      { description: '登录 30 分钟无操作后会话过期', required: true },
      { description: '回归测试通过', required: true },
    ])
    assert.equal(calls[0].brief.type, 'general')

    const chosen = await service.draftBrief({ title: '登录超时', objective: '用户反馈登录后会超时', type: 'research' })
    assert.equal(chosen.type, null)
    assert.equal(chosen.typeReason, null)
    assert.equal(calls[1].brief.type, 'research')
  }, { runtime: draftingRuntime(async (input) => { calls.push(input); return AGENT_ANSWER }) })
})

test('a drafting agent that fails leaves the rules to answer, and the reason is kept', async () => {
  await withWorkbench(async ({ service, warnings }) => {
    const result = await service.draftBrief({ title: 'T', objective: '一件事。' })
    assert.equal(result.draftedBy, 'auto')
    assert.equal(result.reason, 'model timed out')
    assert.deepEqual(result.brief.scope, ['一件事。'])
    assert.ok(warnings.some((message) => message.includes('brief drafting failed')))
  }, { runtime: draftingRuntime(async () => { throw new Error('model timed out') }) })
})

test('an agent that writes a brief but no rubric gets the rules to write the rubric', async () => {
  await withWorkbench(async ({ service }) => {
    const result = await service.draftBrief({ title: 'T', objective: '一件事。' })
    assert.equal(result.draftedBy, 'agent')
    assert.ok(result.brief.acceptanceCriteria.length > 0)
    for (const criterion of result.brief.acceptanceCriteria) assert.equal(criterion.source, 'auto')
  }, { runtime: draftingRuntime(async () => ({ ...AGENT_ANSWER, brief: { ...AGENT_ANSWER.brief, acceptanceCriteria: [] } })) })
})

test('a brief with neither a title nor an objective is refused', async () => {
  await withWorkbench(async ({ service }) => {
    await assert.rejects(() => service.draftBrief({}), (error) => error.code === 'VALIDATION')
    await assert.rejects(() => service.draftBrief({ title: '  ', objective: '\n' }), (error) => error.code === 'VALIDATION')
  })
})

test('the HTTP route drafts a brief and writes nothing', async () => {
  await withWorkbench(async ({ service }) => {
    const api = await startApi(service)
    try {
      const response = await apiJson(api.base, '/commands/draft-brief', {
        method: 'POST',
        body: { title: 'T', objective: '一件事。另一件事。' },
      })
      assert.equal(response.status, 200)
      assert.equal(response.body.value.draftedBy, 'auto')
      assert.deepEqual(response.body.value.brief.scope, ['一件事。', '另一件事。'])
      assert.equal(itemsOf(service.listWorkItems({ limit: 10 })).length, 0)
    } finally {
      await api.close()
    }
  })
})

// ── role model routes ────────────────────────────────────────────────────────

test('a model the host reports is named provider/model, and a reference keeps its effort', () => {
  assert.equal(modelLabel({ provider: 'acme', model: 'strong' }), 'acme/strong')
  assert.equal(modelLabel({ model: 'strong' }), 'strong')
  assert.equal(modelLabel('acme/strong'), 'acme/strong')
  assert.equal(modelLabel(null), null)
  assert.equal(modelLabel({}), null)
  assert.deepEqual(parseModelRef('vendor/family/model'), { provider: 'vendor', model: 'family/model' })
  assert.deepEqual(parseModelRef('acme/strong/high'), { provider: 'acme', model: 'strong', reasoningEffort: 'high' })
  assert.equal(parseModelRef('strong'), null)
  assert.equal(formatModelRef({ provider: 'acme', model: 'strong', reasoningEffort: 'high' }), 'acme/strong/high')
})

test('a model route set in the workbench is validated, merged, cleared and shown on the roster', async () => {
  await withWorkbench(async ({ service }) => {
    const roles = service.teamRoster()
    assert.ok(roles.length >= 2)
    const [first, second] = roles
    assert.equal(first.model.source, 'default')
    assert.equal(first.model.route, null)
    assert.equal(first.model.lastUsed, null)

    service.updateWorkspacePolicy({ policy: { models: { [first.profile]: 'acme/strong/high' } } }, 'human:local')
    const routed = service.teamRoster().find((role) => role.profile === first.profile)
    assert.equal(routed.model.source, 'workspace')
    assert.deepEqual(routed.model.route, { provider: 'acme', model: 'strong', reasoningEffort: 'high' })

    // A merge: naming another role leaves this one alone.
    service.updateWorkspacePolicy({ policy: { models: { [second.profile]: 'acme/fast' } } }, 'human:local')
    assert.deepEqual(service.workspaceInfo().policy.models, {
      [first.profile]: 'acme/strong/high', [second.profile]: 'acme/fast',
    })

    // null and an empty string both remove one role's route.
    service.updateWorkspacePolicy({ policy: { models: { [first.profile]: null } } }, 'human:local')
    assert.deepEqual(service.workspaceInfo().policy.models, { [second.profile]: 'acme/fast' })
    service.updateWorkspacePolicy({ policy: { models: { [second.profile]: '' } } }, 'human:local')
    assert.equal(service.workspaceInfo().policy.models, undefined)

    // A reference without a provider, and a role no workflow defines, are refused.
    assert.throws(
      () => service.updateWorkspacePolicy({ policy: { models: { [first.profile]: 'strong' } } }, 'human:local'),
      (error) => error.code === 'VALIDATION',
    )
    assert.throws(
      () => service.updateWorkspacePolicy({ policy: { models: { nobody: 'acme/strong' } } }, 'human:local'),
      (error) => error.code === 'VALIDATION',
    )
    assert.equal(service.workspaceInfo().policy.models, undefined)
  })
})

test('a project policy cannot set a model route', async () => {
  await withWorkbench(({ service }) => {
    const project = service.createProject({ title: 'Models' })
    const profile = service.teamRoster()[0].profile
    assert.throws(
      () => service.updateProjectPolicy({ id: project.id, policy: { models: { [profile]: 'acme/strong' } } }, 'human:local'),
      /belong to the workspace/,
    )
  })
})

test('a route from the bundle configuration shows as overridable until the workbench sets one', async () => {
  const definitions = loadDefinitions(fileURLToPath(new URL('../packs/core/workflows/', import.meta.url)))
  const profile = definitions[0].manifest.stages[0].agentProfile
  await withWorkbench(({ service }) => {
    const fromBundle = service.teamRoster().find((role) => role.profile === profile)
    assert.equal(fromBundle.model.source, 'config')
    assert.deepEqual(fromBundle.model.route, { provider: 'acme', model: 'bundle-model', reasoningEffort: null })

    service.updateWorkspacePolicy({ policy: { models: { [profile]: 'other/strong' } } }, 'human:local')
    const overridden = service.teamRoster().find((role) => role.profile === profile)
    assert.equal(overridden.model.source, 'workspace')
    assert.equal(overridden.model.route.model, 'strong')
  }, { service: { stageModels: { [profile]: { provider: 'acme', model: 'bundle-model' } } } })
})

test('the roster measures how long a role takes, and says there is no model when none was reported', async () => {
  await withWorkbench(async ({ service, drain }) => {
    const item = readyItem(service, { title: 'Timed' })
    service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
    drain()
    // The simulator finishes on its own schedule; give it the event loop.
    let role
    for (let attempt = 0; attempt < 200 && role === undefined; attempt += 1) {
      role = service.teamRoster().find((entry) => entry.counts.completed > 0)
      if (role === undefined) await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(role !== undefined, 'a role finished an attempt')
    assert.ok(role.latency.count >= 1)
    assert.equal(typeof role.latency.avgMinutes, 'number')
    assert.ok(role.latency.avgMinutes >= 0)
    // The simulator reports no model, so the roster has none to show.
    assert.equal(role.model.lastUsed, null)
  })
})

// ── inbox snooze and batch ───────────────────────────────────────────────────

/** A task waiting for a review: one occurrence in the feed, as the Inbox shows it. */
function reviewable(service, title) {
  let item = readyItem(service, { title, type: 'document' })
  item = service.transition({ id: item.id, to: 'queued', expectedRevision: item.revision })
  item = service.transition({ id: item.id, to: 'in_progress', expectedRevision: item.revision })
  return service.transition({ id: item.id, to: 'awaiting_review', expectedRevision: item.revision })
}

test('the overview names the occurrence each Inbox row acts on', async () => {
  await withWorkbench(async ({ service }) => {
    const item = reviewable(service, 'Read the draft')
    const review = service.notifications().entries.find((entry) => entry.workItemId === item.id)
    const overview = service.overview()
    const row = overview.needsAttention.find((entry) => entry.id === item.id)
    // The same key the feed gave it: the client never rebuilds the format.
    assert.equal(row.notificationKey, review.key)
    assert.deepEqual(overview.pendingApprovals, [])
  })
})

test('a selection is snoozed until one shared time, leaves the feed, and comes back together', async () => {
  await withWorkbench(async ({ service }) => {
    const a = reviewable(service, 'A')
    const b = reviewable(service, 'B')
    const keys = service.notifications().entries
      .filter((entry) => entry.workItemId === a.id || entry.workItemId === b.id)
      .map((entry) => entry.key)
    assert.equal(keys.length, 2)

    const result = service.snoozeNotifications({ keys: [...keys, keys[0]], minutes: 90 })
    assert.deepEqual(result.keys, keys, 'a repeated key is one row, not two')
    assert.ok(new Date(result.until).getTime() - Date.now() > 89 * 60_000)

    const feed = service.notifications()
    assert.equal(feed.entries.some((entry) => keys.includes(entry.key)), false)
    assert.deepEqual(feed.snoozed.map((entry) => entry.key).sort(), [...keys].sort())
    assert.ok(feed.snoozed.every((entry) => entry.snoozedUntil === result.until))

    // One restore brings the whole selection back.
    service.restoreNotifications({ keys })
    const back = service.notifications()
    assert.equal(back.snoozed.length, 0)
    assert.equal(back.entries.filter((entry) => keys.includes(entry.key)).length, 2)
  })
})

test('a batch is refused when it names nothing, is not a list, or asks for an impossible time', async () => {
  await withWorkbench(async ({ service }) => {
    const invalid = (error) => error.code === 'VALIDATION'
    for (const keys of [[], ['  '], null, 'k', [42]]) {
      assert.throws(() => service.snoozeNotifications({ keys, minutes: 60 }), (error) => (
        error.code === 'VALIDATION' && error.details.field === 'keys'
      ))
    }
    assert.throws(() => service.restoreNotifications({ keys: [] }), invalid)
    assert.throws(() => service.snoozeNotifications({ keys: ['k'], minutes: 0 }), invalid)
    assert.throws(() => service.snoozeNotifications({ keys: ['k'] }), invalid)
    assert.throws(() => service.snoozeNotifications({ keys: ['k'], minutes: 8 * 24 * 60 }), invalid)
    assert.throws(
      () => service.snoozeNotifications({ keys: Array.from({ length: 201 }, (_, i) => `k${i}`), minutes: 60 }),
      invalid,
    )
    // None of the refusals wrote anything.
    assert.equal(service.notifications().snoozed.length, 0)
  })
})

test('the HTTP routes snooze and restore a selection', async () => {
  await withWorkbench(async ({ service }) => {
    const api = await startApi(service)
    try {
      const item = reviewable(service, 'Over HTTP')
      const key = service.notifications().entries.find((entry) => entry.workItemId === item.id).key
      const snoozed = await apiJson(api.base, '/commands/notifications-snooze', {
        method: 'POST', body: { keys: [key], minutes: 60 },
      })
      assert.equal(snoozed.status, 200)
      assert.equal(service.notifications().snoozed.length, 1)
      const restored = await apiJson(api.base, '/commands/notifications-restore', {
        method: 'POST', body: { keys: [key] },
      })
      assert.equal(restored.status, 200)
      assert.equal(service.notifications().snoozed.length, 0)
    } finally {
      await api.close()
    }
  })
})

// ── trigger editing and history ──────────────────────────────────────────────

test('editing a trigger keeps what the form does not show, and the history says what each firing did', async () => {
  await withWorkbench(async ({ service }) => {
    const created = service.createTrigger({
      name: 'Nightly digest',
      kind: 'manual',
      template: {
        title: 'Write the digest',
        objective: 'Summarise the day.',
        type: 'research',
        status: 'ready',
        scope: ['today'],
        acceptanceCriteria: ['one page'],
      },
    }, 'human:local')

    // The edit form sends the two fields it shows plus the template it was
    // given; everything else in the template has to survive the round trip.
    const edited = service.updateTrigger({
      id: created.id,
      name: 'Morning digest',
      template: { ...created.template, objective: 'Summarise the night.' },
    }, 'human:local')
    assert.equal(edited.name, 'Morning digest')
    assert.equal(edited.template.objective, 'Summarise the night.')
    assert.equal(edited.template.title, 'Write the digest')
    assert.equal(edited.template.type, 'research')
    assert.deepEqual(edited.template.scope, ['today'])
    assert.deepEqual(edited.template.acceptanceCriteria, ['one page'])

    service.fireTrigger({ id: created.id }, 'human:local')
    service.fireTrigger({ id: created.id, dedupeKey: 'evt-1' }, 'human:local')
    service.fireTrigger({ id: created.id, dedupeKey: 'evt-1' }, 'human:local')
    const runs = service.triggerRuns({ triggerId: created.id })
    assert.deepEqual(runs.map((run) => run.status), ['deduped', 'fired', 'fired'])
    assert.ok(runs.every((run) => typeof run.createdAt === 'string'))
    assert.equal(runs[1].summary, 'Write the digest')
    assert.ok(runs[1].workItemId !== null)
    // The list carries the same rows, newest first, for the row's own line.
    const listed = service.listTriggers().find((trigger) => trigger.id === created.id)
    assert.deepEqual(listed.recentRuns.map((run) => run.id), runs.slice(0, 5).map((run) => run.id))
    assert.equal(listed.lastRun.id, runs[0].id)
  })
})

// ── custom analytics range ───────────────────────────────────────────────────

test('analytics answers for the UTC days it is given, and for nothing outside them', async () => {
  await withWorkbench(async ({ service, db }) => {
    const dayBefore = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
    const today = dayBefore(0)
    // The fixtures are created now, so their timestamps are moved to where the
    // test needs them: one inside the window, one well before it.
    const fresh = readyItem(service, { title: 'In the window' })
    const old = readyItem(service, { title: 'Before the window' })
    db.prepare('UPDATE work_item SET created_at = ? WHERE id = ?').run(`${dayBefore(7)}T12:00:00.000Z`, fresh.id)
    db.prepare('UPDATE work_item SET created_at = ? WHERE id = ?').run(`${dayBefore(40)}T12:00:00.000Z`, old.id)

    const from = dayBefore(9)
    const to = dayBefore(5)
    const data = service.analytics({ from, to })
    // Both ends are whole days: nine days ago through five days ago is five days.
    assert.equal(data.range.days, 5)
    assert.equal(data.range.dates.length, 5)
    assert.equal(data.range.dates[0], from)
    assert.equal(data.range.dates.at(-1), to)
    assert.equal(data.range.from, `${from}T00:00:00.000Z`)
    // Half-open: the end is the midnight after the last day in the window.
    assert.equal(data.range.to, `${dayBefore(4)}T00:00:00.000Z`)
    assert.equal(data.summary.createdTasks, 1)
    assert.equal(data.series.reduce((total, point) => total + point.tasksCreated, 0), 1)
    // Open tasks are a now-number: the one created before the window counts too.
    assert.equal(data.summary.openTasks, 2)

    // `to` alone is the 14 days up to that day; `from` alone ends today.
    assert.equal(service.analytics({ to }).range.days, 14)
    assert.equal(service.analytics({ to }).range.dates.at(-1), to)
    assert.equal(service.analytics({ from }).range.dates.at(-1), today)
    // An ISO timestamp is read as its UTC day.
    assert.deepEqual(
      service.analytics({ from: `${from}T23:30:00.000Z`, to: `${to}T00:00:00.000Z` }).range.dates,
      data.range.dates,
    )
    // Named days win over a preset sent beside them.
    assert.equal(service.analytics({ days: 30, from, to }).range.days, 5)

    for (const [input, field] of [
      [{ from: to, to: from }, 'from'],
      [{ from: '2026-02-30', to }, 'from'],
      [{ from: 'soon', to }, 'from'],
      [{ from, to: '2026-13-01' }, 'to'],
      [{ from: '2020-01-01', to }, 'from'],
    ]) {
      assert.throws(
        () => service.analytics(input),
        (error) => error.code === 'VALIDATION' && error.details.field === field,
        JSON.stringify(input),
      )
    }
    // 366 days is the most it answers with.
    const earliest = new Date(Date.parse(`${to}T00:00:00Z`) - 365 * 86400000).toISOString().slice(0, 10)
    assert.equal(service.analytics({ from: earliest, to }).range.days, 366)
  })
})

test('the analytics route takes the window from the query string', async () => {
  await withWorkbench(async ({ service }) => {
    const api = await startApi(service)
    try {
      const to = new Date().toISOString().slice(0, 10)
      const from = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10)
      const named = await apiJson(api.base, `/queries/analytics?from=${from}&to=${to}`)
      assert.equal(named.status, 200)
      assert.equal(named.body.value.range.days, 7)
      const preset = await apiJson(api.base, '/queries/analytics?days=30')
      assert.equal(preset.body.value.range.days, 30)
      const refused = await apiJson(api.base, `/queries/analytics?from=${to}&to=${from}`)
      assert.equal(refused.status, 400)
    } finally {
      await api.close()
    }
  })
})

// ── skill switches ───────────────────────────────────────────────────────────

test("a skill setting is a person's decision, kept per skill and written to the log", async () => {
  await withWorkbench(async ({ service, db }) => {
    assert.deepEqual(service.skillSettings(), {})

    const disabled = service.updateSkillSetting({ name: 'architect', enabled: false }, 'human:local')
    assert.equal(disabled.name, 'architect')
    assert.equal(disabled.enabled, false)
    assert.equal(disabled.modelInvocable, true)
    assert.equal(disabled.userInvocable, true)
    assert.equal(disabled.updatedBy, 'human:local')
    assert.match(disabled.updatedAt, /^\d{4}-\d{2}-\d{2}T/)

    // Only what was sent changes, and only for the skill it names.
    service.updateSkillSetting({ name: 'architect', modelInvocable: false }, 'human:local')
    assert.deepEqual(Object.keys(service.skillSettings()), ['architect'])
    const stored = service.skillSettings().architect
    assert.deepEqual([stored.enabled, stored.modelInvocable, stored.userInvocable], [false, false, true])

    const events = db.prepare(
      "SELECT type, aggregate_type, aggregate_id, actor, payload_json FROM domain_event WHERE aggregate_type = 'skill' ORDER BY seq",
    ).all()
    assert.deepEqual(events.map((event) => [event.type, event.aggregate_type, event.aggregate_id, event.actor]), [
      ['skill.setting_changed', 'skill', 'architect', 'human:local'],
      ['skill.setting_changed', 'skill', 'architect', 'human:local'],
    ])
    assert.deepEqual(JSON.parse(events[1].payload_json), { enabled: false, modelInvocable: false, userInvocable: true })

    // An agent may not make this decision, and an unnamed caller is nobody.
    assert.throws(
      () => service.updateSkillSetting({ name: 'architect', enabled: true }, 'agent:writer'),
      (error) => error.code === 'FORBIDDEN',
    )
    assert.throws(
      () => service.updateSkillSetting({ name: 'architect', enabled: true }),
      (error) => error.code === 'FORBIDDEN',
    )

    for (const [input, field] of [
      [{ name: 'Not Kebab', enabled: true }, 'name'],
      [{ name: '', enabled: true }, 'name'],
      [{ name: 'architect' }, 'setting'],
      [{ name: 'architect', enabled: 'yes' }, 'enabled'],
      [{ name: 'architect', modelInvocable: 1 }, 'modelInvocable'],
      [{ name: 'architect', userInvocable: null }, 'userInvocable'],
      // Enabled, with nobody left who may invoke it. (Architect still has the
      // user, so this is asked of a skill nobody has a row for.)
      [{ name: 'interrogate', enabled: true, modelInvocable: false, userInvocable: false }, 'invocation'],
    ]) {
      assert.throws(
        () => service.updateSkillSetting(input, 'human:local'),
        (error) => error.code === 'VALIDATION' && error.details.field === field,
        JSON.stringify(input),
      )
    }
    assert.equal(events.length, 2, 'a refused call writes nothing')

    // A disabled skill may have both scopes off; it cannot be enabled again
    // until one of them is back.
    service.updateSkillSetting(
      { name: 'research', enabled: false, modelInvocable: false, userInvocable: false },
      'human:local',
    )
    assert.throws(
      () => service.updateSkillSetting({ name: 'research', enabled: true }, 'human:local'),
      (error) => error.code === 'VALIDATION' && error.details.field === 'invocation',
    )
    service.updateSkillSetting({ name: 'research', userInvocable: true }, 'human:local')
    const enabled = service.updateSkillSetting({ name: 'research', enabled: true }, 'human:local')
    assert.deepEqual([enabled.enabled, enabled.modelInvocable, enabled.userInvocable], [true, false, true])
  })
})

test('the skill routes answer from the catalogue, and refuse what a person did not decide', async () => {
  await withWorkbench(async ({ service }) => {
    const api = await startApi(service, {
      catalogs: { skillDetail: async (name) => (name === 'architect' ? { name, enabled: true } : null) },
    })
    try {
      const known = await apiJson(api.base, '/queries/skill?name=architect')
      assert.equal(known.status, 200)
      assert.deepEqual(known.body.value, { name: 'architect', enabled: true })
      const unknown = await apiJson(api.base, '/queries/skill?name=no-such-skill')
      assert.equal(unknown.status, 404)
      assert.equal(unknown.body.error.code, 'NOT_FOUND')

      const saved = await apiJson(api.base, '/commands/update-skill-setting', {
        method: 'POST', body: { name: 'architect', enabled: false },
      })
      assert.equal(saved.status, 200)
      assert.equal(saved.body.value.enabled, false)
      const byAgent = await apiJson(api.base, '/commands/update-skill-setting', {
        method: 'POST', body: { name: 'architect', enabled: true }, headers: { 'x-workbench-actor': 'agent:writer' },
      })
      assert.equal(byAgent.status, 403)
      const nothing = await apiJson(api.base, '/commands/update-skill-setting', {
        method: 'POST', body: { name: 'architect' },
      })
      assert.equal(nothing.status, 400)
      assert.equal(nothing.body.error.details.field, 'setting')
    } finally {
      await api.close()
    }
  })
})

test('without a skill registry there is no skill to describe', async () => {
  await withWorkbench(async ({ service }) => {
    const api = await startApi(service)
    try {
      const response = await apiJson(api.base, '/queries/skill?name=architect')
      assert.equal(response.status, 200)
      assert.deepEqual(response.body.value, { registered: false, skill: null })
    } finally {
      await api.close()
    }
  })
})
