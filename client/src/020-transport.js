    // ── transport ──────────────────────────────────────────────────────────

    // The list routes that take a `limit` cap it and answer 400 for anything
    // that is not an integer: work items, events, activity and the outbox at
    // 500, approvals and verifications at 200, plan revisions at 100 (see
    // src/application/queries.js). So the panel always says what it asked for
    // instead of inheriting a server default it cannot see. `LIST_LIMIT` is
    // the work-item ceiling: a workspace with more tasks than this shows the
    // most recent ones and says so.
    const LIST_LIMIT = 500

    // The host verifies the panel through the browser session cookie it set
    // when it printed the URL. A 401 or 403 on any route means this page is
    // not that session — a copied URL, an expired cookie, a proxy — and no
    // retry will fix it, so the failure gets its own words.
    function isAuthError(error) {
      return error?.code === 'PANEL_UNAUTHENTICATED'
    }

    // A host with no connection service cannot tell this page from any other
    // process on this machine, so there the API asks for a token of its own
    // (see `identify` in src/adapters/http.js). It is kept in this browser and
    // sent with every call. The API answers 401 TOKEN_REQUIRED when it has none
    // or the wrong one; the page asks for it and nothing else can load until
    // it is given.
    const TOKEN_KEY = 'workbench.api-token'
    const TOKEN_HEADER = 'x-workbench-token'

    // Private mode can refuse localStorage; the token then lasts for this page.
    let memoryToken = null

    function readToken() {
      if (memoryToken !== null) return memoryToken
      try {
        const stored = window.localStorage.getItem(TOKEN_KEY)
        return stored === null || stored === '' ? null : stored
      } catch {
        return null
      }
    }

    function rememberToken(token) {
      memoryToken = token
      try {
        if (token === null) window.localStorage.removeItem(TOKEN_KEY)
        else window.localStorage.setItem(TOKEN_KEY, token)
      } catch { /* private mode */ }
    }

    /** `needed`: the API wants a token. `rejected`: it refused the one it was given. */
    let tokenState = { needed: false, rejected: false }
    const tokenWatchers = new Set()

    function announceToken(next) {
      if (next.needed === tokenState.needed && next.rejected === tokenState.rejected) return
      tokenState = next
      for (const watcher of tokenWatchers) watcher(tokenState)
    }

    /** Watch the token state; the watcher is called now and on every change. */
    function watchToken(watcher) {
      tokenWatchers.add(watcher)
      watcher(tokenState)
      return () => { tokenWatchers.delete(watcher) }
    }

    function isTokenError(error) {
      return error?.code === 'TOKEN_REQUIRED'
    }

    // No request is left pending forever. A host that stops answering used to
    // leave a button disabled, a poll frozen and a run stuck on 「加载中…」
    // with nothing on screen to say why; every request now carries a deadline
    // and the rejection is what clears those flags.
    const REQUEST_TIMEOUT_MS = 30000
    // Backup, restore and the integrity check walk the whole store in one
    // synchronous call, so they get a budget a normal read does not need.
    const LONG_REQUEST_TIMEOUT_MS = 5 * 60 * 1000
    // A command that waits on a model turn runs on the server's own budget
    // for that turn, and the client has to be more patient than the server:
    // drafting criteria or a brief is given a minute, an automatic review as
    // long as a stage (15 minutes). A client that gives up first reports a
    // failure the server then completes minutes later — and a second click
    // starts a second reviewer.
    const DRAFT_REQUEST_TIMEOUT_MS = 90 * 1000
    const REVIEW_REQUEST_TIMEOUT_MS = 16 * 60 * 1000
    const REQUEST_TIMEOUTS = new Map([
      ['/commands/backup', LONG_REQUEST_TIMEOUT_MS],
      ['/commands/restore', LONG_REQUEST_TIMEOUT_MS],
      ['/queries/integrity', LONG_REQUEST_TIMEOUT_MS],
      ['/commands/create-work-item', DRAFT_REQUEST_TIMEOUT_MS],
      ['/commands/draft-brief', DRAFT_REQUEST_TIMEOUT_MS],
      ['/commands/auto-review', REVIEW_REQUEST_TIMEOUT_MS],
    ])

    function timeoutError(path, timeoutMs) {
      const error = new Error(`${path} timed out after ${timeoutMs} ms`)
      error.code = 'TIMEOUT'
      error.timeoutMs = timeoutMs
      return error
    }

    async function call(path, body) {
      const presented = readToken()
      const headers = {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (presented !== null) headers[TOKEN_HEADER] = presented
      const init = body === undefined
        ? { method: 'GET', credentials: 'same-origin', headers }
        : { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body) }
      const timeoutMs = REQUEST_TIMEOUTS.get(path) ?? REQUEST_TIMEOUT_MS
      const timeout = timeoutError(path, timeoutMs)
      const controller = new AbortController()
      let timedOut = false
      let timer = null
      // The deadline is raced against both halves of the request — the answer
      // and the body it carries — so a host that accepts the connection and
      // then says nothing is abandoned as well, and the rejection does not
      // depend on `fetch` honouring the signal.
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          // Rejected before the abort, so the timeout is what the caller sees
          // even where the abort's own AbortError would be delivered first.
          reject(timeout)
          controller.abort()
        }, timeoutMs)
      })
      try {
        let response
        try {
          response = await Promise.race([
            fetch(`${API}${path}`, { ...init, signal: controller.signal }), deadline,
          ])
        } catch (cause) {
          if (timedOut) throw timeout
          throw new Error(`${API}${path}: ${cause.message}`)
        }
        let text
        try {
          text = await Promise.race([response.text(), deadline])
        } catch (cause) {
          if (timedOut) throw timeout
          throw cause
        }
        let parsed
        try {
          parsed = JSON.parse(text)
        } catch {
          if (response.status === 401 || response.status === 403) {
            const error = new Error(`${path} returned ${response.status}`)
            error.code = 'PANEL_UNAUTHENTICATED'
            error.status = response.status
            throw error
          }
          throw new Error(`${path} returned ${response.status} ${text.slice(0, 120)}`)
        }
        if (response.status === 401 || response.status === 403) {
          const error = new Error(parsed?.error?.message ?? `${path} returned ${response.status}`)
          error.status = response.status
          if (parsed?.error?.code === 'TOKEN_REQUIRED') {
            error.code = 'TOKEN_REQUIRED'
            // A refusal that arrives after the token was changed is about the
            // old one: the dialog the user is looking at must not be reopened.
            if (presented === readToken()) announceToken({ needed: true, rejected: presented !== null })
            throw error
          }
          error.code = 'PANEL_UNAUTHENTICATED'
          throw error
        }
        if (parsed?.ok !== true) {
          const error = new Error(parsed?.error?.message ?? `${path} failed`)
          error.code = parsed?.error?.code
          error.details = parsed?.error?.details
          throw error
        }
        return parsed.value
      } finally {
        // Cleared on every path: an answer, a refusal, a timeout.
        clearTimeout(timer)
      }
    }

    const queries = {
      overview: () => call('/queries/overview'),
      projects: () => call('/queries/projects'),
      workItems: (status, projectId, limit = LIST_LIMIT) => {
        const params = new URLSearchParams()
        if (status && status !== 'all') params.set('status', status)
        if (projectId && projectId !== 'all') params.set('projectId', projectId)
        params.set('limit', String(limit))
        return call(`/queries/work-items?${params.toString()}`)
      },
      workItem: (id) => call(`/queries/work-item?id=${encodeURIComponent(id)}`),
      settings: () => call('/queries/settings'),
      backups: () => call('/queries/backups'),
      restoreStatus: () => call('/queries/restore'),
      run: (id) => call(`/queries/run?id=${encodeURIComponent(id)}`),
      activity: (runId, after = 0, limit = 200) => call(
        `/queries/activity?runId=${encodeURIComponent(runId)}&after=${after}&limit=${limit}`,
      ),
      activityGlobal: (params = {}) => {
        const search = new URLSearchParams()
        for (const key of ['runId', 'workItemId', 'kind', 'q', 'after', 'limit']) {
          const value = params[key]
          if (value === undefined || value === null || value === '') continue
          search.set(key, String(value))
        }
        const query = search.toString()
        return call(`/queries/activity-global${query === '' ? '' : `?${query}`}`)
      },
      // A preset is a number of days; a custom window is { from, to } as UTC days.
      analytics: (range) => {
        const search = new URLSearchParams()
        if (range !== null && typeof range === 'object') {
          if (range.from !== undefined) search.set('from', range.from)
          if (range.to !== undefined) search.set('to', range.to)
        } else if (range !== undefined && range !== null) {
          search.set('days', String(range))
        }
        const query = search.toString()
        return call(`/queries/analytics${query === '' ? '' : `?${query}`}`)
      },
      workflows: () => call('/queries/workflows'),
      team: () => call('/queries/team'),
      skills: () => call('/queries/skills'),
      skill: (name) => call(`/queries/skill?name=${encodeURIComponent(name)}`),
      outbox: (limit = 50, status = null) => call(`/queries/outbox?limit=${limit}`
        + (status === null ? '' : `&status=${encodeURIComponent(status)}`)),
      integrity: () => call('/queries/integrity'),
      project: (id) => call(`/queries/project?id=${encodeURIComponent(id)}`),
      notifications: () => call('/queries/notifications'),
      savedViews: () => call('/queries/saved-views'),
      artifact: (id) => call(`/queries/artifact?id=${encodeURIComponent(id)}`),
      artifactVersions: (id) => call(`/queries/artifact-versions?id=${encodeURIComponent(id)}`),
      reviewComments: (artifactId) => call(
        `/queries/review-comments?artifactId=${encodeURIComponent(artifactId)}`,
      ),
      principles: () => call('/queries/principles'),
      wakeups: () => call('/queries/wakeups'),
      triggers: () => call('/queries/triggers'),
      triggerRuns: (id) => call(`/queries/trigger-runs?id=${encodeURIComponent(id)}`),
      playbooks: () => call('/queries/playbooks'),
      dependencyGraph: () => call('/queries/dependencies'),
    }

    const commands = {
      createProject: (body) => call('/commands/create-project', body),
      createTask: (body) => call('/commands/create-work-item', body),
      updateTask: (body) => call('/commands/update-work-item', body),
      reassignWorkstream: (body) => call('/commands/reassign-workstream', body),
      transition: (body) => call('/commands/transition', body),
      reopenWorkItem: (body) => call('/commands/reopen-work-item', body),
      verify: (body) => call('/commands/verify-criterion', body),
      autoReview: (body) => call('/commands/auto-review', body),
      applyAutoReview: (body) => call('/commands/apply-auto-review', body),
      dependency: (body) => call('/commands/add-dependency', body),
      startRun: (body) => call('/commands/start-run', body),
      cancelRun: (body) => call('/commands/cancel-run', body),
      decideApproval: (body) => call('/commands/decide-approval', body),
      backup: () => call('/commands/backup', {}),
      restore: (body) => call('/commands/restore', body),
      cancelRestore: (body) => call('/commands/cancel-restore', body),
      dispatch: (body) => call('/commands/dispatch', body),
      retryOutbox: (body) => call('/commands/retry-outbox', body),
      pruneOutbox: (body) => call('/commands/prune-outbox', body),
      updateProject: (body) => call('/commands/update-project', body),
      deleteProject: (body) => call('/commands/delete-project', body),
      removeDependency: (body) => call('/commands/remove-dependency', body),
      updateDependency: (body) => call('/commands/update-dependency', body),
      updateWorkspacePolicy: (body) => call('/commands/update-workspace-policy', body),
      setWorkspaceRoot: (body) => call('/commands/set-workspace-root', body),
      reorder: (body) => call('/commands/reorder-work', body),
      previewPlan: (body) => call('/commands/preview-plan', body),
      draftBrief: (body) => call('/commands/draft-brief', body),
      applyPlan: (body) => call('/commands/apply-plan', body),
      pauseRun: (body) => call('/commands/pause-run', body),
      resumeRun: (body) => call('/commands/resume-run', body),
      retryRun: (body) => call('/commands/retry-run', body),
      sendCommand: (body) => call('/commands/send-command', body),
      acceptDeliverable: (body) => call('/commands/accept-deliverable', body),
      requestChanges: (body) => call('/commands/request-changes', body),
      addReviewComment: (body) => call('/commands/add-review-comment', body),
      resolveReviewComment: (body) => call('/commands/resolve-review-comment', body),
      saveArtifact: (body) => call('/commands/save-artifact-to-project', body),
      attachFile: (body) => call('/commands/attach-file', body),
      removeAttachment: (body) => call('/commands/remove-attachment', body),
      addTaskSource: (body) => call('/commands/add-task-source', body),
      removeTaskSource: (body) => call('/commands/remove-task-source', body),
      cleanupWorkspace: (body) => call('/commands/cleanup-workspace', body),
      retryWorkspaceCommit: (body) => call('/commands/retry-workspace-commit', body),
      mergeRun: (body) => call('/commands/merge-run', body),
      notificationRead: (body) => call('/commands/notification-read', body),
      notificationSnooze: (body) => call('/commands/notification-snooze', body),
      notificationRestore: (body) => call('/commands/notification-restore', body),
      notificationsSnooze: (body) => call('/commands/notifications-snooze', body),
      notificationsRestore: (body) => call('/commands/notifications-restore', body),
      previewTransition: (body) => call('/commands/preview-transition', body),
      createSavedView: (body) => call('/commands/create-saved-view', body),
      deleteSavedView: (body) => call('/commands/delete-saved-view', body),
      updateProjectContext: (body) => call('/commands/update-project-context', body),
      updateProjectPolicy: (body) => call('/commands/update-project-policy', body),
      addProjectKnowledge: (body) => call('/commands/add-project-knowledge', body),
      deleteProjectKnowledge: (body) => call('/commands/delete-project-knowledge', body),
      recordProjectDecision: (body) => call('/commands/record-project-decision', body),
      createTrigger: (body) => call('/commands/create-trigger', body),
      deleteTrigger: (body) => call('/commands/delete-trigger', body),
      fireTrigger: (body) => call('/commands/fire-trigger', body),
      pauseTrigger: (body) => call('/commands/pause-trigger', body),
      resumeTrigger: (body) => call('/commands/resume-trigger', body),
      updateTrigger: (body) => call('/commands/update-trigger', body),
      updateSkillSetting: (body) => call('/commands/update-skill-setting', body),
      recover: (body) => call('/commands/recover', body),
      pauseWakeup: (body) => call('/commands/pause-wakeup', body),
      resumeWakeup: (body) => call('/commands/resume-wakeup', body),
    }

