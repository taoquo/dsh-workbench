/**
 * What a person decides about a bundled methodology skill.
 *
 * The host owns the skill registry; this plugin owns the catalogue it offers
 * the host. A setting stored here is read by the provider on its next listing
 * (see `src/adapters/skills.js`), so enabling, disabling and narrowing who may
 * invoke a skill take effect without a restart.
 *
 * The store keeps a row only for a skill somebody changed. The defaults — the
 * state every bundled skill ships in — live in the domain, so a fresh store
 * and a store where every skill was put back agree on what an unchanged skill
 * is.
 */

import { nowIso } from '../../domain/ids.js'
import { validation } from '../../domain/errors.js'
import { DEFAULT_SKILL_SETTING, SKILL_NAME, SKILL_NAME_MAX } from '../../domain/skill-setting.js'
import { createCommand } from '../command.js'

/** A flag from a request: present and boolean, or absent. Anything else is refused. */
function optionalFlag(input, field) {
  const value = input[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') validation(`${field} must be true or false`, { field })
  return value
}

export function createSkillCommands(ctx) {
  const { repo } = ctx
  const command = createCommand(ctx)

  /**
   * Change one skill's setting. Only the fields a caller sends are changed;
   * `enabled`, `modelInvocable` and `userInvocable` are independent, except
   * that an enabled skill must stay invocable by someone — a skill nobody may
   * invoke is a disabled skill, and saying so is the caller's decision.
   */
  const save = command({ tx: true, human: 'changing a skill setting' }, (input = {}, actor, { event, who }) => {
    const name = input.name
    if (typeof name !== 'string' || name.length === 0 || name.length > SKILL_NAME_MAX || !SKILL_NAME.test(name)) {
      validation('name must be a skill name in kebab-case', { field: 'name' })
    }
    const changes = {
      enabled: optionalFlag(input, 'enabled'),
      modelInvocable: optionalFlag(input, 'modelInvocable'),
      userInvocable: optionalFlag(input, 'userInvocable'),
    }
    if (Object.values(changes).every((value) => value === undefined)) {
      validation('nothing to change: send enabled, modelInvocable or userInvocable', { field: 'setting' })
    }

    const current = repo.skillSetting(name) ?? { name, ...DEFAULT_SKILL_SETTING }
    const next = {
      name,
      enabled: changes.enabled ?? current.enabled,
      modelInvocable: changes.modelInvocable ?? current.modelInvocable,
      userInvocable: changes.userInvocable ?? current.userInvocable,
      updatedAt: nowIso(),
      updatedBy: who,
    }
    if (next.enabled && !next.modelInvocable && !next.userInvocable) {
      validation('an enabled skill must stay invocable by the model or the user; disable it instead', {
        field: 'invocation',
      })
    }

    const saved = repo.saveSkillSetting(next)
    event('skill.setting_changed', {
      enabled: saved.enabled,
      modelInvocable: saved.modelInvocable,
      userInvocable: saved.userInvocable,
    }, { aggregateType: 'skill', aggregateId: name })
    return saved
  })

  return {
    /**
     * The change is announced only after its transaction has committed: the
     * host must not be told to drop its cached catalogue while a setting that
     * is about to be rolled back is still visible to it.
     */
    updateSkillSetting(input, actor) {
      const saved = save(input, actor)
      try {
        ctx.skillSettingChanged?.(saved)
      } catch (error) {
        ctx.warn?.(`workbench: the skill catalogue change could not be announced: ${error?.message ?? error}`)
      }
      return saved
    },
  }
}
