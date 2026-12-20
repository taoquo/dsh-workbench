/**
 * What a bundled methodology skill's setting means, and what it is when
 * nobody has changed it.
 *
 * The provider that offers skills to the host and the command that stores a
 * person's decision both read the default from here, so "unchanged" cannot
 * come to mean two different things.
 */

/** The kebab-case grammar the host's skill registry accepts for a name. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const SKILL_NAME_MAX = 100

/** The state every bundled skill ships in. */
export const DEFAULT_SKILL_SETTING = Object.freeze({
  enabled: true,
  modelInvocable: true,
  userInvocable: true,
})

/**
 * One skill's setting from a map of the stored ones, with the defaults filled
 * in. The stored rows carry `updatedAt` and `updatedBy`; a skill nobody
 * changed has neither.
 */
export function settingOf(settings, name) {
  const stored = settings === null || typeof settings !== 'object' ? undefined : settings[name]
  if (stored === undefined || stored === null) return { name, ...DEFAULT_SKILL_SETTING }
  return {
    name,
    enabled: stored.enabled === true,
    modelInvocable: stored.modelInvocable === true,
    userInvocable: stored.userInvocable === true,
    updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : null,
    updatedBy: typeof stored.updatedBy === 'string' ? stored.updatedBy : null,
  }
}
