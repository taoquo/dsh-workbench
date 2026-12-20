/**
 * A model reference is `provider/model` or `provider/model/effort`. Models are
 * provider-owned ids, so they may contain slashes; only the first and last
 * segment are structural. Returns null for an unusable value rather than
 * silently falling back to the worker's model.
 */

const EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'max', 'default'])

export function parseModelRef(value) {
  if (typeof value !== 'string') return null
  const parts = value.trim().split('/').filter((part) => part !== '')
  if (parts.length < 2) return null
  const [provider] = parts
  // Only a recognised effort word is structural. A model id may itself contain
  // slashes (`vendor/family/model`), so an unknown last segment stays part of
  // the model rather than becoming an invented effort.
  const effort = parts.length > 2 && EFFORTS.has(parts.at(-1)) ? parts.at(-1) : undefined
  const model = parts.slice(1, effort === undefined ? undefined : -1).join('/')
  if (provider === '' || model === '') return null
  return { provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) }
}

/**
 * The one-line name of a model the host reported — `provider/model` — or null
 * when it reported none. A host names a model either as text or as an object;
 * both are read, and neither is invented.
 */
export function modelLabel(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (value !== null && typeof value === 'object'
    && typeof value.model === 'string' && value.model !== '') {
    return typeof value.provider === 'string' && value.provider !== ''
      ? `${value.provider}/${value.model}`
      : value.model
  }
  return null
}

/** A parsed route as the text a person typed it: `provider/model[/effort]`. */
export function formatModelRef(route) {
  if (route === null || typeof route !== 'object' || typeof route.model !== 'string') return null
  const provider = typeof route.provider === 'string' && route.provider !== '' ? `${route.provider}/` : ''
  const effort = typeof route.reasoningEffort === 'string' && route.reasoningEffort !== ''
    ? `/${route.reasoningEffort}`
    : ''
  return `${provider}${route.model}${effort}`
}
