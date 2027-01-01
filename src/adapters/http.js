import { timingSafeEqual } from 'node:crypto'
import { WorkbenchError } from '../domain/errors.js'

export const API_PREFIX = '/workbench/api'

const STATUS_BY_CODE = {
  VALIDATION: 400,
  INVALID_STATUS: 400,
  INVALID_TRANSITION: 409,
  NOT_FOUND: 404,
  CONFLICT: 409,
  FORBIDDEN: 403,
  UNAUTHORIZED: 401,
  UNAVAILABLE: 503,
  STORE_UNAVAILABLE: 503,
  INTERNAL: 500,
}

/**
 * The routes that still answer when the store could not be opened: what is
 * wrong with it, what can be restored, and the restore commands. Everything
 * else answers 503 — there is no store to answer from.
 */
const RECOVERY_PATHS = new Set([
  '/health', '/queries/integrity', '/queries/backups', '/queries/restore',
  '/commands/restore', '/commands/cancel-restore',
])

/** The header a webhook caller presents a trigger's secret in. */
const TRIGGER_SECRET_HEADER = 'x-workbench-trigger-secret'

/** The header a caller presents the workbench's own API token in. */
const API_TOKEN_HEADER = 'x-workbench-token'

/** Equal without telling a guesser how much of the token was right. */
function sameToken(presented, expected) {
  const a = Buffer.from(presented, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(payload)
}

function fail(res, status, code, message, details) {
  sendJson(res, status, { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } })
}

/**
 * Same-origin guard. The route is not behind the Host `/api` bearer session, so
 * it must reject cross-site form/fetch attempts itself. A browser always sends
 * Origin on cross-origin POST; a same-origin or non-browser (curl) request may
 * omit it. Loopback binding is the second layer.
 */
function originAllowed(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  try {
    const parsed = new URL(origin)
    const host = req.headers.host
    // `URL` lower-cases the host it parses; the header is whatever was sent.
    return typeof host === 'string' && parsed.host === host.trim().toLowerCase()
  } catch {
    return false
  }
}

/**
 * The actor a caller claims to be. This is a label, never a credential: the
 * governance layer checks it, and with a host connection service it is not
 * even read, because the admitted Peer has already said who is calling.
 */
function actorOf(req) {
  const raw = req.headers['x-workbench-actor']
  if (typeof raw === 'string' && /^(human|agent|system|runtime):[^\s]{1,80}$/.test(raw)) return raw
  return undefined
}

/** The host part of a `Host` header, without the port and without brackets. */
function hostName(host) {
  if (typeof host !== 'string') return ''
  const value = host.trim().toLowerCase()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end === -1 ? value.slice(1) : value.slice(1, end)
  }
  const colon = value.lastIndexOf(':')
  return colon === -1 || value.indexOf(':') !== colon ? value : value.slice(0, colon)
}

/** Loopback only: a name or address that cannot be reached from another machine. */
function isLoopbackHost(host) {
  const name = hostName(host)
  if (name === 'localhost' || name === '::1') return true
  const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name)
  return octets !== null && octets.slice(1).every((octet) => Number(octet) <= 255)
}

/**
 * Did this request really come from this machine?
 *
 * `Host` says where the caller wanted to go, not where it came from, and
 * anyone who can reach the port can write it. The socket's peer address is
 * the one thing a caller cannot choose. Both have to say loopback: the peer
 * address alone would admit what a tunnel or a proxy on this machine
 * forwarded from somewhere else, and `Host` alone is a header.
 */
function isLoopbackRequest(req) {
  const address = req.socket?.remoteAddress
  if (typeof address !== 'string') return false
  const peer = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address
  return isLoopbackHost(peer) && isLoopbackHost(req.headers.host)
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let exceeded = false
    req.on('data', (chunk) => {
      if (exceeded) return
      size += chunk.length
      if (size > limit) {
        // Drain instead of destroying: the client must still receive the JSON
        // error envelope rather than a reset connection.
        exceeded = true
        chunks.length = 0
        req.resume()
        reject(new WorkbenchError('VALIDATION', `request body exceeds ${limit} bytes`))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (exceeded) return
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim().length === 0) return resolve({})
      try {
        // A body that is not an object carries no fields: every route then
        // answers with its own "field is required" instead of a 500.
        const parsed = JSON.parse(raw)
        resolve(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {})
      } catch {
        reject(new WorkbenchError('VALIDATION', 'request body is not valid JSON'))
      }
    })
    req.on('error', reject)
  })
}

function requireJson(req) {
  const type = req.headers['content-type']
  if (typeof type !== 'string' || !type.toLowerCase().includes('application/json')) {
    throw new WorkbenchError('VALIDATION', 'content-type must be application/json')
  }
}

/**
 * @param {object} service - Workbench application service (commands/queries).
 * @param {{maxBodyBytes?: number, catalogs?: {skills?: () => Promise<unknown[]>, tools?: () => unknown[]}}} config
 */
/**
 * `serviceOrGetter` is the service, or a function that returns the current
 * one. A host that re-applies a plugin keeps the handler the first run
 * registered; capturing the service here meant that surviving handler went on
 * answering from a service whose database had already been closed, and every
 * route returned 500 "statement has been finalized" until the host restarted.
 * With a getter the handler follows the live service instead.
 */
export function createHttpHandler(serviceOrGetter, config = {}) {
  const maxBodyBytes = Number(config.maxBodyBytes) > 0 ? Number(config.maxBodyBytes) : 1_048_576
  const maxAttachmentBytes = Number(config.maxAttachmentBytes) > 0
    ? Number(config.maxAttachmentBytes)
    : 10 * 1024 * 1024
  const catalogs = config.catalogs ?? {}
  const resolveService = typeof serviceOrGetter === 'function' ? serviceOrGetter : () => serviceOrGetter
  // The host's connection service, when it has one. It is read per request:
  // the service may register after this plugin applies.
  const resolveConnection = typeof config.getConnection === 'function'
    ? config.getConnection
    : () => config.connection ?? null
  // The workbench's own credential, for a host with no connection service.
  // Read per request, like the connection: a re-applied plugin replaces it.
  const resolveToken = typeof config.getToken === 'function' ? config.getToken : () => config.token ?? null
  let fallbackAnnounced = false
  // Rebound at the top of every request: routeQuery and routeCommand read this
  // binding, so one assignment moves all of them to the current service.
  let service = resolveService()
  // What the plugin can still do when the store could not be opened: say what
  // is wrong with it, list the backups, stage a restore. Null in normal operation.
  const resolveRecovery = typeof config.getRecovery === 'function' ? config.getRecovery : () => null
  let recovery = null

  /**
   * The body limit for one command. Attaching a file carries the file itself,
   * base64-encoded, so that route gets the envelope of the largest attachment
   * plus the JSON around it. Every other route keeps the small default.
   */
  function bodyLimitFor(path) {
    if (path !== '/commands/attach-file') return maxBodyBytes
    return Math.ceil(maxAttachmentBytes / 3) * 4 + 64 * 1024
  }

  /**
   * Who is calling, and whether they may call at all.
   *
   * With the host's connection service, the only person is the owner of an
   * admitted Peer: the browser panel carries the host's signed session cookie
   * on same-origin requests, and nothing else does.
   *
   * Without that service nothing tells the owner's browser apart from a
   * command a stage ran in its worktree: both are loopback clients that can
   * send any header, and a stage that can run `bash` can call this API as the
   * human. So the workbench asks for a credential of its own — a token this
   * process made, which a stage has no way to read — on top of the loopback
   * and same-origin rules. The actor header is then a label on a caller the
   * token has already identified.
   *
   * @returns {Promise<{actor: string} | {status: number, code: string, message: string}>}
   */
  async function identify(req) {
    const connection = resolveConnection()
    // A host that has no connection service answers its lookup with undefined
    // as readily as null, and the plugin passes that answer on as it is.
    // Neither may be read for `admit`: either one means "no service", and
    // reading the property threw, which turned every route into a 500.
    if (connection === null || connection === undefined || typeof connection.admit !== 'function') {
      if (!fallbackAnnounced) {
        fallbackAnnounced = true
        // The first request that finds no connection service is when the
        // fallback is really in use, and when its token has to be printed.
        config.onFallback?.()
      }
      if (!isLoopbackRequest(req)) {
        return { status: 403, code: 'FORBIDDEN', message: 'this API is only reachable on the loopback interface' }
      }
      if (!originAllowed(req)) {
        return { status: 403, code: 'FORBIDDEN', message: 'cross-origin request rejected' }
      }
      const expected = resolveToken()
      if (typeof expected !== 'string' || expected === '') {
        return {
          status: 503,
          code: 'UNAVAILABLE',
          message: 'this host has no connection service and the workbench has no API token, so it cannot tell its owner from any other process on this machine',
        }
      }
      const presented = req.headers[API_TOKEN_HEADER]
      if (typeof presented !== 'string' || !sameToken(presented, expected)) {
        return {
          status: 401,
          code: 'TOKEN_REQUIRED',
          message: 'this API needs the workbench token, which the host printed when it was first asked',
        }
      }
      return { actor: actorOf(req) ?? 'human:local' }
    }
    let outcome
    try {
      outcome = await connection.admit({ headers: req.headers })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { status: 503, code: 'UNAVAILABLE', message: `the host could not admit this request: ${message}` }
    }
    if (outcome?.rejection === 401) {
      return { status: 401, code: 'UNAUTHORIZED', message: 'this API needs the signed browser session of the host owner' }
    }
    if (outcome?.rejection !== undefined && outcome?.rejection !== null) {
      return { status: 403, code: 'FORBIDDEN', message: 'the host refused this request' }
    }
    if (outcome?.peer?.principal?.kind !== 'owner') {
      return { status: 403, code: 'FORBIDDEN', message: 'only the host owner may use this API' }
    }
    if (!originAllowed(req)) {
      return { status: 403, code: 'FORBIDDEN', message: 'cross-origin request rejected' }
    }
    return { actor: 'human:local' }
  }

  return async function handle(req, res) {
    try {
      recovery = resolveRecovery()
      // A store that could not be opened has no service, and the handler an
      // earlier run left behind must stop answering from the old one.
      service = recovery === null ? (resolveService() ?? service) : null
      if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'HEAD') {
        return fail(res, 405, 'METHOD_NOT_ALLOWED', 'only GET and POST are supported')
      }

      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname.startsWith(API_PREFIX)
        ? url.pathname.slice(API_PREFIX.length)
        : url.pathname
      const isRead = req.method === 'GET' || req.method === 'HEAD'
      // The two routes a caller without a browser session may reach: a
      // liveness check, and a webhook that presents its trigger's secret.
      const isHealth = isRead && path === '/health'
      const isWebhook = req.method === 'POST' && path === '/hooks/trigger'

      const caller = await identify(req)
      if (caller.status !== undefined && !isHealth && !isWebhook) {
        return fail(res, caller.status, caller.code, caller.message)
      }
      if (recovery !== null && !RECOVERY_PATHS.has(path)) {
        return fail(res, 503, 'STORE_UNAVAILABLE', 'the workbench store could not be opened; restore a backup and restart the host', {
          result: recovery.integrity().result,
        })
      }

      if (isRead) {
        const value = await routeQuery(path, url.searchParams)
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'cache-control': 'no-store' })
          return res.end()
        }
        return sendJson(res, 200, { ok: true, value })
      }

      requireJson(req)
      const body = await readBody(req, bodyLimitFor(path))
      let actor = caller.actor
      let source
      if (isWebhook && caller.status !== undefined) {
        // A fence failure is final. Otherwise the trigger's own secret is the
        // credential: a trigger without one can only be fired from the panel.
        if (caller.status !== 401) return fail(res, caller.status, caller.code, caller.message)
        const presented = req.headers[TRIGGER_SECRET_HEADER]
        if (!service.webhookSecretMatches({ id: body.id, secret: typeof presented === 'string' ? presented : '' })) {
          return fail(res, 401, 'UNAUTHORIZED', `this trigger needs its secret in the ${TRIGGER_SECRET_HEADER} header`)
        }
        actor = 'system:webhook'
        source = 'webhook'
      }
      const value = await routeCommand(path, body, actor, source)
      return sendJson(res, 200, { ok: true, value })
    } catch (error) {
      if (error instanceof WorkbenchError) {
        const status = STATUS_BY_CODE[error.code] ?? 400
        return fail(res, status, error.code, error.message, error.details)
      }
      const message = error instanceof Error ? error.message : String(error)
      return fail(res, 500, 'INTERNAL', message)
    }
  }

  async function routeQuery(path, search) {
    switch (path) {
      case '/health':
        if (service !== null) return { ok: true, name: 'workbench', version: service.settings().pluginVersion }
        // The one route that answers without a session. That the store is
        // unusable is all it says: what is wrong with it — paths, SQLite
        // messages — is for the owner, through `/queries/integrity`.
        return {
          ok: true,
          name: 'workbench',
          version: recovery.version,
          store: { ok: recovery.integrity().ok, result: recovery.integrity().ok ? 'ok' : 'unavailable' },
        }
      case '/queries/overview':
        return service.overview()
      case '/queries/projects':
        return service.listProjects()
      case '/queries/work-items':
        return service.listWorkItems({
          status: search.get('status') ?? undefined,
          projectId: search.get('projectId') ?? undefined,
          q: search.get('q') ?? undefined,
          limit: search.get('limit') ?? undefined,
        })
      case '/queries/dependencies':
        return service.dependencyGraph()
      case '/queries/work-item': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.getWorkItem(id)
      }
      case '/queries/project': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.getProjectDetail(id)
      }
      case '/queries/notifications':
        return service.notifications()
      case '/queries/wakeups':
        return service.wakeupRules()
      case '/queries/triggers':
        return service.listTriggers()
      case '/queries/trigger-runs': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.triggerRuns({ triggerId: id })
      }
      case '/queries/saved-views':
        return service.savedViews()
      case '/queries/artifact': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.artifactContent({ id })
      }
      case '/queries/artifact-versions': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.getArtifactVersions({ id })
      }
      case '/queries/commands': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.listCommands({ workItemId: id })
      }
      case '/queries/plans': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.listPlanRevisions(id, search.get('limit') ?? undefined)
      }
      case '/queries/events': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.listEvents(id, search.get('limit') ?? undefined)
      }
      case '/queries/settings':
        return service.settings()
      case '/queries/workspace':
        return service.workspaceInfo()
      case '/queries/team':
        return service.teamRoster()
      case '/queries/workflows':
        return service.listWorkflows()
      case '/queries/playbooks':
        return { playbooks: service.listPlaybooks() }
      case '/queries/principles':
        return service.principles()
      case '/queries/route': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.routeWorkItem(id)
      }
      case '/queries/runs': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.listRunsForItem(id)
      }
      case '/queries/run': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.getRun(id)
      }
      case '/queries/run-workspace': {
        const id = search.get('runId')
        if (id === null) throw new WorkbenchError('VALIDATION', 'runId query parameter is required')
        return service.runWorkspace({ runId: id })
      }
      case '/queries/review-comments': {
        const id = search.get('artifactId')
        if (id === null) throw new WorkbenchError('VALIDATION', 'artifactId query parameter is required')
        return service.listReviewComments({ artifactId: id })
      }
      case '/queries/activity': {
        const id = search.get('runId')
        if (id === null) throw new WorkbenchError('VALIDATION', 'runId query parameter is required')
        const limit = search.get('limit')
        return service.listActivity({
          runId: id,
          after: search.get('after') ?? undefined,
          limit: limit === null ? undefined : limit,
        })
      }
      case '/queries/analytics': {
        const days = search.get('days')
        const from = search.get('from')
        const to = search.get('to')
        return service.analytics({
          days: days === null ? undefined : days,
          from: from === null ? undefined : from,
          to: to === null ? undefined : to,
        })
      }
      case '/queries/activity-global': {
        const limit = search.get('limit')
        return service.listGlobalActivity({
          runId: search.get('runId') ?? undefined,
          workItemId: search.get('workItemId') ?? undefined,
          kind: search.get('kind') ?? undefined,
          q: search.get('q') ?? undefined,
          after: search.get('after') ?? undefined,
          limit: limit === null ? undefined : limit,
        })
      }
      case '/queries/approvals':
        return service.listApprovals(search.get('status') ?? 'pending', search.get('limit') ?? undefined)
      case '/queries/verifications': {
        const id = search.get('id')
        if (id === null) throw new WorkbenchError('VALIDATION', 'id query parameter is required')
        return service.listVerifications(id, search.get('limit') ?? undefined)
      }
      case '/queries/outbox':
        return service.listOutbox(search.get('limit') ?? undefined, search.get('status'))
      case '/queries/runtime':
        return service.runtimeInfo()
      case '/queries/integrity':
        return service === null ? recovery.integrity() : service.integrity()
      case '/queries/backups':
        return service === null ? recovery.listBackups() : service.listBackups()
      case '/queries/restore':
        return service === null ? recovery.restoreStatus() : service.restoreStatus()
      // Live introspection: proves what DSH actually registered, rather than
      // what the bundle intended to register.
      case '/queries/skills': {
        if (typeof catalogs.skills !== 'function') {
          return { registered: false, skills: [] }
        }
        const catalog = await catalogs.skills()
        // The catalogue answers with the whole read model. A wiring that hands
        // over the list alone is the older shape and still gets an answer.
        return Array.isArray(catalog) ? { registered: true, skills: catalog } : catalog
      }
      // One skill in full: its file's facts, the setting a person gave it,
      // and the evaluation — each check traced to one of those two sources.
      case '/queries/skill': {
        if (typeof catalogs.skillDetail !== 'function') {
          return { registered: false, skill: null }
        }
        const name = search.get('name')
        const skill = await catalogs.skillDetail(name)
        if (skill === null) {
          throw new WorkbenchError('NOT_FOUND', `skill not found: ${name ?? ''}`, { name })
        }
        return skill
      }
      case '/queries/tools': {
        if (typeof catalogs.tools !== 'function') {
          return { registered: false, tools: [] }
        }
        return { registered: true, tools: catalogs.tools() }
      }
      case '/queries/services':
        if (typeof catalogs.services !== 'function') return { supported: false, resolved: [], candidates: [] }
        return catalogs.services()
      default:
        throw new WorkbenchError('NOT_FOUND', `unknown query route: ${path}`)
    }
  }

  function routeCommand(path, body, actor, source) {
    switch (path) {
      case '/commands/create-project':
        return service.createProject(body, actor)
      case '/commands/update-project':
        return service.updateProject(body, actor)
      case '/commands/delete-project':
        return service.deleteProject(body, actor)
      case '/commands/create-work-item':
        // The drafting path may call a model before the row is written; the
        // handler awaits it, so the response still carries the final item.
        return (service.createWorkItemDrafting ?? service.createWorkItem).call(service, body, actor)
      case '/commands/update-work-item':
        return service.updateWorkItem(body, actor)
      case '/commands/reassign-workstream':
        return service.reassignWorkstream(body, actor)
      case '/commands/transition':
        return service.transition(body, actor)
      case '/commands/reopen-work-item':
        return service.reopenWorkItem(body, actor)
      case '/commands/verify-criterion':
        return service.verifyCriterion(body, actor)
      case '/commands/auto-review':
        return service.autoReview(body, actor)
      case '/commands/apply-auto-review':
        return service.applyAutoReview(body, actor)
      case '/commands/add-dependency':
        return service.addDependency(body, actor)
      case '/commands/remove-dependency':
        return service.removeDependency(body, actor)
      case '/commands/update-dependency':
        return service.updateDependency(body, actor)
      case '/commands/update-workspace-policy':
        return service.updateWorkspacePolicy(body, actor)
      case '/commands/set-workspace-root':
        return service.setWorkspaceRoot(body, actor)
      case '/commands/reorder-work':
        return service.reorderWorkItem(body, actor)
      case '/commands/preview-plan':
        return service.previewPlan(body)
      case '/commands/draft-brief':
        // Drafting may call a model; the handler awaits it, so the response
        // carries the finished brief (or the deterministic one).
        return service.draftBrief(body)
      case '/commands/apply-plan':
        return service.applyPlan(body, actor)

      // Projects
      case '/commands/update-project-context':
        return service.updateProjectContext(body, actor)
      case '/commands/update-project-policy':
        return service.updateProjectPolicy(body, actor)
      case '/commands/add-project-knowledge':
        return service.addProjectKnowledge(body, actor)
      case '/commands/delete-project-knowledge':
        return service.deleteProjectKnowledge(body, actor)
      case '/commands/record-project-decision':
        return service.recordProjectDecision(body, actor)

      // Deliverables
      case '/commands/accept-deliverable':
        return service.acceptDeliverable(body, actor)
      case '/commands/request-changes':
        return service.requestChanges(body, actor)
      case '/commands/add-review-comment':
        return service.addReviewComment(body, actor)
      case '/commands/resolve-review-comment':
        return service.resolveReviewComment(body, actor)
      case '/commands/save-artifact-to-project':
        return service.saveArtifactToProject(body, actor)

      // Attachments and connector sources
      case '/commands/attach-file':
        return service.attachFile(body, actor)
      case '/commands/remove-attachment':
        return service.removeAttachment(body, actor)
      case '/commands/add-task-source':
        return service.addTaskSource(body, actor)
      case '/commands/remove-task-source':
        return service.removeTaskSource(body, actor)

      // Notifications and views
      case '/commands/notification-read':
        return service.markNotificationRead(body, actor)
      case '/commands/notification-snooze':
        return service.snoozeNotification(body)
      case '/commands/notification-restore':
        return service.restoreNotification(body)
      case '/commands/notifications-snooze':
        return service.snoozeNotifications(body)
      case '/commands/notifications-restore':
        return service.restoreNotifications(body)
      case '/commands/preview-transition':
        return service.previewTransition(body)
      case '/commands/create-saved-view':
        return service.createSavedView(body, actor)
      case '/commands/delete-saved-view':
        return service.deleteSavedView(body)

      // Execution
      case '/commands/start-run':
        return service.startRun(body, actor)
      case '/commands/cancel-run':
        return service.cancelRun(body, actor)
      case '/commands/pause-run':
        return service.pauseRun(body, actor)
      case '/commands/resume-run':
        return service.resumeRun(body, actor)
      case '/commands/retry-run':
        return service.retryRun(body, actor)
      case '/commands/cleanup-workspace':
        return service.cleanupWorkspace(body, actor)
      case '/commands/retry-workspace-commit':
        return service.retryWorkspaceCommit(body, actor)
      case '/commands/merge-run':
        return service.mergeRun(body, actor)
      case '/commands/send-command':
        return service.sendCommand(body, actor)
      case '/commands/dispatch':
        return service.dispatch(body, actor)
      case '/commands/dispatch-async':
        return service.dispatchAsync(body, actor)
      case '/commands/recover':
        return service.recover(body, actor)
      case '/commands/retry-outbox':
        return service.retryOutbox(body, actor)

      // External triggers. `/hooks/trigger` is the webhook entry point: it takes
      // the same body as a manual fire, so one rule has one firing path.
      case '/commands/create-trigger':
        return service.createTrigger(body, actor)
      case '/commands/update-trigger':
        return service.updateTrigger(body, actor)
      case '/commands/update-skill-setting':
        return service.updateSkillSetting(body, actor)
      case '/commands/delete-trigger':
        return service.deleteTrigger(body, actor)
      case '/commands/fire-trigger':
      case '/hooks/trigger':
        return service.fireTrigger(source === undefined ? body : { ...body, source }, actor)
      case '/commands/pause-trigger':
        return service.pauseTrigger(body, actor)
      case '/commands/resume-trigger':
        return service.resumeTrigger(body, actor)
      case '/commands/pause-wakeup':
        return service.pauseWakeupRule(body, actor)
      case '/commands/resume-wakeup':
        return service.resumeWakeupRule(body, actor)

      // Governance
      case '/commands/request-approval':
        return service.requestApproval(body, actor)
      case '/commands/decide-approval':
        return service.decideApproval(body, actor)
      case '/commands/execute-approved':
        return service.executeApprovedAction(body, actor)
      case '/commands/record-verification':
        return service.recordVerification(body, actor)

      // Operations
      case '/commands/backup':
        return service.backup(actor)
      case '/commands/restore':
        return service === null ? recovery.restore(body, actor) : service.restore(body, actor)
      case '/commands/cancel-restore':
        return service === null ? recovery.cancelRestore(body, actor) : service.cancelRestore(body, actor)
      case '/commands/prune-outbox':
        return service.pruneOutbox(body, actor)
      default:
        throw new WorkbenchError('NOT_FOUND', `unknown command route: ${path}`)
    }
  }
}
