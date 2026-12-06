    // ── transport ──────────────────────────────────────────────────────────

    // Every list route clamps `limit` to 1…500 and answers 400 for anything
    // that is not an integer, so the panel always says what it asked for
    // instead of inheriting a server default it cannot see. `WORK_ITEM_LIMIT`
    // is the ceiling: a workspace with more tasks than this shows the most
    // recent ones and says so.
    const LIST_LIMIT = 500

    // The host verifies the panel through the browser session cookie it set
    // when it printed the URL. A 401 or 403 on any route means this page is
    // not that session — a copied URL, an expired cookie, a proxy — and no
    // retry will fix it, so the failure gets its own words.
    function isAuthError(error) {
      return error?.code === 'PANEL_UNAUTHENTICATED'
    }

    async function call(path, body) {
      const init = body === undefined
        ? { method: 'GET', credentials: 'same-origin' }
        : {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
      let response
      try {
        response = await fetch(`${API}${path}`, init)
      } catch (cause) {
        throw new Error(`${API}${path}: ${cause.message}`)
      }
      const text = await response.text()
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
        error.code = 'PANEL_UNAUTHENTICATED'
        error.status = response.status
        throw error
      }
      if (parsed?.ok !== true) {
        const error = new Error(parsed?.error?.message ?? `${path} failed`)
        error.code = parsed?.error?.code
        error.details = parsed?.error?.details
        throw error
      }
      return parsed.value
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
      run: (id) => call(`/queries/run?id=${encodeURIComponent(id)}`),
      activity: (runId, after = 0, limit = 200) => call(
        `/queries/activity?runId=${encodeURIComponent(runId)}&after=${after}&limit=${limit}`,
      ),
      workflows: () => call('/queries/workflows'),
      team: () => call('/queries/team'),
      skills: () => call('/queries/skills'),
      outbox: (limit = 50, status = null) => call(`/queries/outbox?limit=${limit}`
        + (status === null ? '' : `&status=${encodeURIComponent(status)}`)),
      integrity: () => call('/queries/integrity'),
      project: (id) => call(`/queries/project?id=${encodeURIComponent(id)}`),
      notifications: () => call('/queries/notifications'),
      savedViews: () => call('/queries/saved-views'),
      artifact: (id) => call(`/queries/artifact?id=${encodeURIComponent(id)}`),
      reviewComments: (artifactId) => call(
        `/queries/review-comments?artifactId=${encodeURIComponent(artifactId)}`,
      ),
      principles: () => call('/queries/principles'),
      wakeups: () => call('/queries/wakeups'),
      triggers: () => call('/queries/triggers'),
      playbooks: () => call('/queries/playbooks'),
      dependencyGraph: () => call('/queries/dependencies'),
    }

    const commands = {
      createProject: (body) => call('/commands/create-project', body),
      createTask: (body) => call('/commands/create-work-item', body),
      updateTask: (body) => call('/commands/update-work-item', body),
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
      dispatch: (body) => call('/commands/dispatch', body),
      retryOutbox: (body) => call('/commands/retry-outbox', body),
      updateProject: (body) => call('/commands/update-project', body),
      deleteProject: (body) => call('/commands/delete-project', body),
      removeDependency: (body) => call('/commands/remove-dependency', body),
      updateDependency: (body) => call('/commands/update-dependency', body),
      updateWorkspacePolicy: (body) => call('/commands/update-workspace-policy', body),
      reorder: (body) => call('/commands/reorder-work', body),
      previewPlan: (body) => call('/commands/preview-plan', body),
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
      cleanupWorkspace: (body) => call('/commands/cleanup-workspace', body),
      retryWorkspaceCommit: (body) => call('/commands/retry-workspace-commit', body),
      notificationRead: (body) => call('/commands/notification-read', body),
      notificationSnooze: (body) => call('/commands/notification-snooze', body),
      notificationRestore: (body) => call('/commands/notification-restore', body),
      previewTransition: (body) => call('/commands/preview-transition', body),
      createSavedView: (body) => call('/commands/create-saved-view', body),
      deleteSavedView: (body) => call('/commands/delete-saved-view', body),
      updateProjectContext: (body) => call('/commands/update-project-context', body),
      addProjectKnowledge: (body) => call('/commands/add-project-knowledge', body),
      deleteProjectKnowledge: (body) => call('/commands/delete-project-knowledge', body),
      recordProjectDecision: (body) => call('/commands/record-project-decision', body),
      createTrigger: (body) => call('/commands/create-trigger', body),
      deleteTrigger: (body) => call('/commands/delete-trigger', body),
      fireTrigger: (body) => call('/commands/fire-trigger', body),
      pauseTrigger: (body) => call('/commands/pause-trigger', body),
      resumeTrigger: (body) => call('/commands/resume-trigger', body),
      pauseWakeup: (body) => call('/commands/pause-wakeup', body),
      resumeWakeup: (body) => call('/commands/resume-wakeup', body),
    }

