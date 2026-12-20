    const OUTBOX_SKIPPED_LIST_ID = 'wb-outbox-skipped-list'
const RECOVER_STALE_MS = 15 * 60 * 1000
    const OUTBOX_FAILED_LIST_ID = 'wb-outbox-failed-list'

    // A row that swaps its buttons in place has to move focus with the swap:
    // opening a confirmation otherwise dropped focus onto <body>, and closing
    // it did the same, so a keyboard reader had to Tab in from the top of the
    // panel to get back to the row they were working on. One frame is the
    // natural moment to take focus, but it is not a promise — a backgrounded
    // tab delivers no frames at all. The timers are the fallback the
    // notification panel uses; whichever lands first wins and the rest no-op.
    function focusTestId(testid, fallback = null) {
      let taken = false
      const take = () => {
        if (taken) return
        const node = document.querySelector(`[data-testid="${testid}"]`)
          ?? (fallback === null ? null : document.querySelector(`[data-testid="${fallback}"]`))
        if (node === null || typeof node.focus !== 'function') return
        taken = true
        node.focus()
      }
      requestAnimationFrame(take)
      window.setTimeout(take, 60)
      window.setTimeout(take, 240)
    }

    function Settings({
      settings, projects, items, t, projectDraft, setProjectDraft, createProject, openProject,
      backup, lastBackup, refresh, busy, onOpenTask,
      locale, onChangeLocale, theme, onThemeChange,
    }) {
      const runtime = settings.runtime ?? { selected: 'unknown', adapters: [] }
      const outbox = settings.outbox ?? {}
      const [outboxFailures, setOutboxFailures] = React.useState([])
      const [skippedRows, setSkippedRows] = React.useState([])
      const [failuresOpen, setFailuresOpen] = React.useState(false)
      const [skippedOpen, setSkippedOpen] = React.useState(false)
      const [retryingId, setRetryingId] = React.useState(null)
      const [retryErrors, setRetryErrors] = React.useState({})
      const [outboxNotice, setOutboxNotice] = React.useState(null)
      const [backupBusy, setBackupBusy] = React.useState(false)
      const [backupResult, setBackupResult] = React.useState(null)
      const [backupError, setBackupError] = React.useState(null)
      // A restore never touches the running store: the dialog asks, the
      // command stages the backup for the next start of the host, and the
      // answer stays on the page with the name of the safety backup.
      const [restoreTarget, setRestoreTarget] = React.useState(null)
      const [restoreBusy, setRestoreBusy] = React.useState(false)
      const [restoreResult, setRestoreResult] = React.useState(null)
      const [restoreError, setRestoreError] = React.useState(null)
      const [restorePending, setRestorePending] = React.useState(null)
      const [cancelRestoreTarget, setCancelRestoreTarget] = React.useState(false)
      const [cancelRestoreBusy, setCancelRestoreBusy] = React.useState(false)
      const [cancelRestoreError, setCancelRestoreError] = React.useState(null)
      const [restoreCanceled, setRestoreCanceled] = React.useState(false)
      // What is on disk: the newest backups with what each one carries, so a
      // person can see that the deliverable files are in them.
      const [backups, setBackups] = React.useState(null)
      const [backupsTick, setBackupsTick] = React.useState(0)
      React.useEffect(() => {
        let alive = true
        queries.backups()
          .then((list) => { if (alive) setBackups(Array.isArray(list) ? list : []) })
          .catch(() => { if (alive) setBackups([]) })
        queries.restoreStatus()
          .then((answer) => { if (alive) setRestorePending(answer?.staged ?? null) })
          .catch(() => {})
        return () => { alive = false }
      }, [backupsTick])
      const [integrityBusy, setIntegrityBusy] = React.useState(false)
      const [integrityResult, setIntegrityResult] = React.useState(null)
      const [dispatchBusy, setDispatchBusy] = React.useState(false)
      const [dispatchResult, setDispatchResult] = React.useState(null)
      const [recoverBusy, setRecoverBusy] = React.useState(false)
      const [recoverResult, setRecoverResult] = React.useState(null)
      const [recoverConfirm, setRecoverConfirm] = React.useState(false)
      const [pruneBusy, setPruneBusy] = React.useState(false)
      const [pruneResult, setPruneResult] = React.useState(null)
      const [projectBusy, setProjectBusy] = React.useState(false)
      const [projectError, setProjectError] = React.useState(null)
      const [projectNotice, setProjectNotice] = React.useState(null)
      const [renamingId, setRenamingId] = React.useState(null)
      const [renameDraft, setRenameDraft] = React.useState('')
      const [confirmDeleteId, setConfirmDeleteId] = React.useState(null)
      const [projectRowErrors, setProjectRowErrors] = React.useState({})
      // Permissions live on the workspace, not in a global allowlist. The
      // fields mirror the stored policy and reset when settings refresh.
      const storedPolicy = settings.workspace?.policy ?? {}
      // The directory a run works in when it has no worktree of its own — not
      // the store home, which is what the workspace row's rootPath names.
      const workspaceRoot = settings.workspaceRoot ?? settings.workspace?.rootPath ?? settings.rootPath ?? ''
      // The daily switch for writable execution. The stored form is a list of
      // roots, so the toggle reads "is the workspace root one of them" — and a
      // workspace nobody has written a policy for is writable by default, so
      // the switch reads as on until a policy says otherwise. The textarea
      // below it is for any other directory.
      const isWritable = (policy) => typeof workspaceRoot === 'string' && workspaceRoot !== ''
        && (policy?.writeRoots === undefined || policy?.writeRoots === null
          || policy.writeRoots.includes(workspaceRoot))
      const [policyRoots, setPolicyRoots] = React.useState((storedPolicy.readRoots ?? []).join('\n'))
      const [policyWriteRoots, setPolicyWriteRoots] = React.useState((storedPolicy.writeRoots ?? []).join('\n'))
      const [policyWritable, setPolicyWritable] = React.useState(isWritable(storedPolicy))
      const storedScripts = storedPolicy.scripts ?? {}
      const [setupScript, setSetupScript] = React.useState(storedScripts.setup ?? '')
      const [cleanupScript, setCleanupScript] = React.useState(storedScripts.cleanup ?? '')
      const [envPassthrough, setEnvPassthrough] = React.useState((storedScripts.envPassthrough ?? []).join('\n'))
      const [policyTools, setPolicyTools] = React.useState((storedPolicy.tools ?? []).join('\n'))
      const [policyNetwork, setPolicyNetwork] = React.useState(
        storedPolicy.network === false || storedPolicy.network === 'none' ? 'none'
          : storedPolicy.network === 'web-full' ? 'web-full' : 'web-read',
      )
      // Two different knobs: the level a new task starts at, and the most
      // independent a task may ever become. One select for both used to say
      // "default autonomy" while only capping, so setting it changed nothing
      // about new tasks.
      const [policyDefault, setPolicyDefault] = React.useState(storedPolicy.defaultAutonomy ?? 'assisted')
      const [policyCeiling, setPolicyCeiling] = React.useState(storedPolicy.maxAutonomy ?? '')
      // How many tool calls one stage may spend. Empty means the built-in
      // default; a project may lower it, never raise it.
      const [policyMaxToolCalls, setPolicyMaxToolCalls] = React.useState(storedPolicy.budget?.maxToolCalls ?? '')
      const [policyBusy, setPolicyBusy] = React.useState(false)
      const [policyNotice, setPolicyNotice] = React.useState(null)
      // The workspace root is a stored setting, changed here by a person and
      // checked by the server (a git repository root, nothing in flight).
      const [rootDraft, setRootDraft] = React.useState('')
      const [rootConfirm, setRootConfirm] = React.useState(null)
      const [rootBusy, setRootBusy] = React.useState(false)
      const [rootNotice, setRootNotice] = React.useState(null)
      React.useEffect(() => {
        setRootDraft('')
        setRootNotice(null)
      }, [workspaceRoot])
      React.useEffect(() => {
        const policy = settings.workspace?.policy ?? {}
        setPolicyRoots((policy.readRoots ?? []).join('\n'))
        setPolicyWriteRoots((policy.writeRoots ?? []).join('\n'))
        setPolicyWritable(isWritable(policy))
        setSetupScript(policy.scripts?.setup ?? '')
        setCleanupScript(policy.scripts?.cleanup ?? '')
        setEnvPassthrough((policy.scripts?.envPassthrough ?? []).join('\n'))
        setPolicyTools((policy.tools ?? []).join('\n'))
        setPolicyNetwork(policy.network === false || policy.network === 'none' ? 'none'
          : policy.network === 'web-full' ? 'web-full' : 'web-read')
        setPolicyDefault(policy.defaultAutonomy ?? 'assisted')
        setPolicyCeiling(policy.maxAutonomy ?? '')
        setPolicyMaxToolCalls(policy.budget?.maxToolCalls ?? '')
      }, [settings.workspace?.updatedAt])

      // Keep the last successful backup visible until the next one; after a
      // reload the newest backup event restores it without a new API.
      const shownBackup = backupResult ?? lastBackup ?? null

      React.useEffect(() => {
        if (projectNotice === null) return undefined
        const timer = setTimeout(() => setProjectNotice(null), 3000)
        return () => clearTimeout(timer)
      }, [projectNotice])

      React.useEffect(() => {
        if (outboxNotice === null) return undefined
        const timer = setTimeout(() => setOutboxNotice(null), 3000)
        return () => clearTimeout(timer)
      }, [outboxNotice])

      // The counts say 3 failed; these rows say which task and why. A failed
      // fetch here is not the settings page's error to report — the counts may
      // simply be stale — so it stays silent.
      // A page big enough to match the counts it sits under. At 20 the summary
      // could say 29 skipped while the button offered 20 and the list itself
      // showed 10, so two silent caps disagreed with the number above them.
      const OUTBOX_LIST_LIMIT = 100
      React.useEffect(() => {
        let active = true
        // Ask for the failures themselves: a terminal row can be older than
        // the newest messages, so a page of history would miss it.
        queries.outbox(OUTBOX_LIST_LIMIT, 'failed').then((rows) => {
          if (!active) return
          setOutboxFailures(rows ?? [])
        }).catch(() => {})
        // Skipped rows are terminal too, but for a different reason: the task
        // was no longer queued. The list explains that instead of offering a
        // retry the server would refuse.
        queries.outbox(OUTBOX_LIST_LIMIT, 'skipped').then((rows) => {
          if (!active) return
          setSkippedRows(rows ?? [])
        }).catch(() => {})
        return () => { active = false }
        // A retry or a dispatch moves the counts; the rows under them have to
        // move with them, or the list keeps explaining the queue as it was.
      }, [outbox.failed, outbox.skipped])

      const itemTitles = new Map((items ?? []).map((item) => [item.id, item.title]))

      const runBackup = async () => {
        setBackupBusy(true)
        setBackupError(null)
        try {
          const result = await backup()
          setBackupResult(result)
          setBackupsTick((value) => value + 1)
        } catch (cause) {
          setBackupResult(null)
          setBackupError(cause)
        } finally {
          setBackupBusy(false)
        }
      }

      const runRestore = async (entry) => {
        setRestoreBusy(true)
        setRestoreError(null)
        setRestoreResult(null)
        setCancelRestoreError(null)
        setRestoreCanceled(false)
        try {
          const result = await commands.restore({ name: entry.name })
          setRestoreResult({ name: entry.name, result })
          setRestorePending({
            name: result?.name ?? entry.name,
            stagedAt: result?.stagedAt ?? null,
          })
          setBackupsTick((value) => value + 1)
          await refresh()
        } catch (cause) {
          setRestoreError(cause)
        } finally {
          setRestoreBusy(false)
          setRestoreTarget(null)
        }
      }

      const runCancelRestore = async () => {
        setCancelRestoreBusy(true)
        setCancelRestoreError(null)
        setRestoreError(null)
        try {
          await commands.cancelRestore({})
          setRestorePending(null)
          setRestoreResult(null)
          setRestoreCanceled(true)
          setBackupsTick((value) => value + 1)
        } catch (cause) {
          setCancelRestoreError(cause)
        } finally {
          setCancelRestoreBusy(false)
          setCancelRestoreTarget(false)
        }
      }

      const runSetRoot = async (path) => {
        setRootBusy(true)
        setRootNotice(null)
        try {
          const saved = await commands.setWorkspaceRoot({ path })
          setRootNotice({
            tone: 'muted',
            text: saved?.changed === false
              ? t('workspaceRootUnchanged')
              : fmt(t('workspaceRootSaved'), { root: saved?.rootPath ?? path }),
          })
          setRootDraft('')
          await refresh()
        } catch (cause) {
          setRootNotice({
            tone: 'error',
            text: workspaceRootOutcome(cause, t),
            detail: String(cause?.message ?? cause),
          })
        } finally {
          setRootBusy(false)
          setRootConfirm(null)
        }
      }

      const runIntegrity = async () => {
        setIntegrityBusy(true)
        setIntegrityResult(null)
        try {
          setIntegrityResult(await queries.integrity())
        } catch (cause) {
          setIntegrityResult({ ok: false, error: cause })
        } finally {
          setIntegrityBusy(false)
        }
      }

      const runDispatch = async () => {
        setDispatchBusy(true)
        setDispatchResult(null)
        try {
          const summary = await commands.dispatch({ limit: 10 })
          setDispatchResult({ summary })
          await refresh()
        } catch (cause) {
          setDispatchResult({ error: cause })
        } finally {
          setDispatchBusy(false)
        }
      }

      // Work the runtime no longer holds is not lost until someone says so.
      // Boot asks the same question; this is the way to ask it again when the
      // runtime was unavailable at boot and nothing has restarted since.
      const runRecover = async () => {
        setRecoverBusy(true)
        setRecoverResult(null)
        try {
          const answer = await commands.recover({ staleMs: RECOVER_STALE_MS })
          setRecoverResult({ answer })
          await refresh()
        } catch (cause) {
          setRecoverResult({ error: cause })
        } finally {
          setRecoverBusy(false)
          setRecoverConfirm(false)
        }
      }

      const runPrune = async () => {
        setPruneBusy(true)
        setPruneResult(null)
        try {
          const result = await commands.pruneOutbox({})
          setPruneResult({ deleted: result?.deleted ?? 0 })
          await refresh()
        } catch (cause) {
          setPruneResult({ error: cause })
        } finally {
          setPruneBusy(false)
        }
      }

      const submitProject = async () => {
        const name = String(projectDraft ?? '').trim()
        setProjectNotice(null)
        if (name === '') {
          setProjectError(t('projectNameRequired'))
          return
        }
        const duplicate = (projects ?? []).some((project) => (
          String(project.title ?? '').trim().toLowerCase() === name.toLowerCase()
        ))
        if (duplicate) {
          setProjectError(fmt(t('projectNameDuplicate'), { name }))
          return
        }
        setProjectBusy(true)
        setProjectError(null)
        try {
          await createProject(name)
          setProjectDraft('')
          setProjectNotice(fmt(t('projectCreatedName'), { name }))
        } catch (cause) {
          setProjectError(cause.message)
        } finally {
          setProjectBusy(false)
        }
      }

      const clearProjectRowError = (id) => setProjectRowErrors((current) => {
        if (current[id] === undefined) return current
        const next = { ...current }
        delete next[id]
        return next
      })
      const showProjectRowError = (id, message) => {
        setProjectRowErrors((current) => ({ ...current, [id]: message }))
      }

      const startRename = (project) => {
        setConfirmDeleteId(null)
        clearProjectRowError(project.id)
        setRenamingId(project.id)
        setRenameDraft(project.title)
      }
      const cancelDeleteConfirm = (project) => {
        setConfirmDeleteId(null)
        focusTestId(`project-delete-${project.id}`, `project-row-${project.id}`)
      }
      const cancelRename = () => {
        const id = renamingId
        setRenamingId(null)
        setRenameDraft('')
        if (id !== null) focusTestId(`project-rename-${id}`, `project-row-${id}`)
      }
      const saveRename = async (project) => {
        if (busy || projectBusy) return
        const title = renameDraft.trim()
        if (title === '') {
          showProjectRowError(project.id, t('projectNameRequired'))
          return
        }
        setProjectBusy(true)
        clearProjectRowError(project.id)
        try {
          await commands.updateProject({ id: project.id, title })
          await refresh()
          setProjectNotice(t('projectRenamed'))
          setRenamingId(null)
          setRenameDraft('')
          focusTestId(`project-rename-${project.id}`, `project-row-${project.id}`)
        } catch (cause) {
          showProjectRowError(project.id, cause)
        } finally {
          setProjectBusy(false)
        }
      }
      const toggleArchive = async (project) => {
        if (busy || projectBusy) return
        const archived = project.status === 'archived'
        setProjectBusy(true)
        clearProjectRowError(project.id)
        try {
          await commands.updateProject({
            id: project.id, status: archived ? 'active' : 'archived',
          })
          await refresh()
          setProjectNotice(archived ? t('projectUnarchivedNotice') : t('projectArchivedNotice'))
        } catch (cause) {
          showProjectRowError(project.id, cause)
        } finally {
          setProjectBusy(false)
        }
      }
      const confirmDeleteProject = async (project) => {
        if (busy || projectBusy) return
        setProjectBusy(true)
        clearProjectRowError(project.id)
        try {
          await commands.deleteProject({ id: project.id })
          await refresh()
          setProjectNotice(t('projectDeleted'))
          setConfirmDeleteId(null)
          // The row is gone; hand focus to the list that remains.
          requestAnimationFrame(() => {
            const next = document.querySelector('[data-testid^="project-row-"]')
            if (next !== null && typeof next.focus === 'function') next.focus()
          })
        } catch (cause) {
          showProjectRowError(project.id, cause)
        } finally {
          setProjectBusy(false)
        }
      }

      const retryFailure = async (row) => {
        setRetryingId(row.id)
        setOutboxNotice(null)
        setRetryErrors((current) => {
          if (current[row.id] === undefined) return current
          const next = { ...current }
          delete next[row.id]
          return next
        })
        try {
          await commands.retryOutbox({ id: row.id })
          setOutboxFailures((rows) => rows.filter((candidate) => candidate.id !== row.id))
          setOutboxNotice(fmt(t('outboxRetryOk'), {}))
          await refresh()
        } catch (cause) {
          setRetryErrors((current) => ({ ...current, [row.id]: cause }))
        } finally {
          setRetryingId(null)
        }
      }

      const schemaCurrent = String(settings.schemaVersion) === String(settings.expectedSchemaVersion)
      const schemaValue = schemaCurrent
        ? fmt(t('schemaOk'), { version: settings.schemaVersion })
        : fmt(t('schemaStale'), {
            version: settings.schemaVersion,
            expected: settings.expectedSchemaVersion,
          })
      // A missing count must not read as "— 个"; only format a real number.
      const workflowValue = settings.workflows === undefined || settings.workflows === null
        ? '—'
        : fmt(t('workflowCount'), { n: settings.workflows })

      // Paths and version strings are machine text: they are read character by
      // character (does the path end in .sqlite?), so they get the mono face the
      // rest of the panel already uses for URIs.
      const databaseRows = [
        [t('dbPath'), settings.path, undefined, true],
        [
          t('schema'),
          schemaValue,
          `${settings.schemaVersion} / ${settings.expectedSchemaVersion}`,
        ],
        [t('journal'), journalModeText(settings.journalMode, t), settings.journalMode],
        [t('version'), settings.pluginVersion, undefined, true],
        [t('root'), settings.rootPath, undefined, true],
      ]
      const stageTools = Array.isArray(runtime.host?.tools) ? runtime.host.tools : []
      // The write and command lists are what this deployment offers, not what
      // a stage gets: a stage only receives them when its workflow declares the
      // capability and it runs in a worktree of its own.
      const writableTools = Array.isArray(runtime.host?.writableTools) ? runtime.host.writableTools : []
      const shellTools = Array.isArray(runtime.host?.shellTools) ? runtime.host.shellTools : []
      const runtimeRows = [
        [t('runtime'), runtime?.selected === 'local'
          ? t('runtimeLocal')
          : (runtime?.selected === 'dsh' ? t('runtimeDsh') : (runtime?.selected ?? '—'))],
        [t('workflow'), workflowValue],
        [t('runtimeTools'), stageTools.length > 0 ? stageTools.join(', ') : t('none')],
        [t('runtimeWritableTools'), writableTools.length > 0 ? writableTools.join(', ') : t('none')],
        [t('runtimeShellTools'), shellTools.length > 0 ? shellTools.join(', ') : t('none')],
        [t('workspaceIsolation'), settings.workspaces?.available === true
          ? fmt(t('workspaceIsolationOn'), { dir: settings.workspaces.worktreesDir ?? '—' })
          : t('workspaceIsolationOff')],
      ]

      // The queue's kind is an internal id; the one kind this build emits has
      // a plain name, and anything new falls back to the id rather than hiding.
      const outboxKindLabel = (kind) => (kind === 'assignment.dispatch'
        ? t('outboxKindDispatch')
        : String(kind ?? ''))
      // Counts come from the overview; rows come from one page of the queue.
      // When the page is shorter than the count, say so instead of stopping
      // without a word.
      const cappedRow = (shown, total, testid) => (total > shown ? h('p', {
        key: 'capped', className: 'wb-muted wb-small', 'data-testid': testid,
      }, fmt(t('outboxListCapped'), { shown, total })) : null)

      const failureRows = outboxFailures.map((row) => {
        const workItemId = row.payload?.workItemId
        const taskLabel = workItemId === undefined || workItemId === null
          ? '—'
          : (itemTitles.get(workItemId) ?? workItemId)
        return h('div', {
          key: row.id,
          className: 'wb-outbox-failure',
          'data-testid': `outbox-failure-${row.id}`,
        }, [
          h('div', { key: 'line', className: 'wb-outbox-failure-line' }, [
            h('span', { key: 'kind' }, outboxKindLabel(row.kind)),
            h('span', { key: 'dot1', className: 'wb-muted' }, '·'),
            h('span', { key: 'task' }, String(taskLabel)),
            h('span', { key: 'dot2', className: 'wb-muted' }, '·'),
            h('span', { key: 'attempts', className: 'wb-muted' },
              fmt(t('attempts'), { n: row.attempts ?? 0 })),
          ]),
          row.lastError === undefined || row.lastError === null
            ? null
            : h('p', {
                key: 'lastError',
                className: 'wb-muted wb-small wb-outbox-failure-error',
                title: String(row.lastError),
              }, outboxErrorText(row.lastError, t)),
          h('div', { key: 'actions', className: 'wb-inline wb-outbox-failure-actions' }, [
            typeof workItemId === 'string'
              ? h('button', {
                  key: 'open',
                  type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': `outbox-open-${workItemId}`,
                  onClick: () => onOpenTask(workItemId),
                }, t('openTask'))
              : null,
            h('button', {
              key: 'retry',
              type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': `outbox-retry-${row.id}`,
              disabled: busy || retryingId === row.id,
              onClick: () => retryFailure(row),
            }, t('outboxRetry')),
          ]),
          retryErrors[row.id] === undefined ? null : h('p', {
            key: 'retry-error',
            className: 'wb-result wb-error-text',
            role: 'alert',
            title: String(retryErrors[row.id]?.message ?? ''),
            'data-testid': `outbox-retry-error-${row.id}`,
          }, fmt(t('outboxRetryFailed'), { message: errorTitle(retryErrors[row.id], t) })),
        ])
      })

      // Every fetched row, not the first ten: the page is already bounded, and
      // a second cap nobody was told about made the count a lie.
      const skippedRowItems = skippedRows.map((row) => {
        const workItemId = row.payload?.workItemId
        const taskLabel = workItemId === undefined || workItemId === null
          ? '—'
          : (itemTitles.get(workItemId) ?? workItemId)
        const reason = row.lastError === undefined || row.lastError === null
          ? t('outboxNoError')
          : outboxErrorText(row.lastError, t)
        return h('div', {
          key: row.id,
          className: 'wb-outbox-failure',
          'data-testid': `outbox-skipped-row-${row.id}`,
        }, h('div', { className: 'wb-outbox-failure-line' }, [
          h('span', { key: 'kind' }, outboxKindLabel(row.kind)),
          h('span', { key: 'dot1', className: 'wb-muted' }, '·'),
          h('span', { key: 'task' }, String(taskLabel)),
          h('span', { key: 'dot2', className: 'wb-muted' }, '·'),
          h('span', { key: 'attempts', className: 'wb-muted' },
            fmt(t('attempts'), { n: row.attempts ?? 0 })),
          h('span', { key: 'dot3', className: 'wb-muted' }, '·'),
          h('span', {
            key: 'reason',
            className: 'wb-muted wb-small wb-outbox-failure-error',
            title: row.lastError === undefined || row.lastError === null
              ? undefined
              : String(row.lastError),
          }, reason),
        ]))
      })
      const skippedBox = skippedRows.length === 0 ? null : h('div', {
        key: 'skipped', className: `wb-outbox-failures${skippedOpen ? ' wb-outbox-open' : ''}`,
      }, [
        h('button', {
          key: 'toggle',
          type: 'button', className: 'wb-btn wb-btn-small',
          'data-testid': 'outbox-skipped',
          'aria-expanded': skippedOpen ? 'true' : 'false',
          'aria-controls': OUTBOX_SKIPPED_LIST_ID,
          onClick: () => setSkippedOpen((value) => !value),
        }, fmt(t('outboxSkippedRows'), { count: skippedRows.length })),
        // Kept in the document while closed so aria-controls has something to
        // point at; hidden is enough, the rows carry no focus of their own.
        h('div', {
          key: 'list', id: OUTBOX_SKIPPED_LIST_ID,
          className: 'wb-outbox-failure-list', hidden: !skippedOpen,
        }, skippedRowItems),
        skippedOpen ? cappedRow(skippedRows.length, outbox.skipped ?? 0, 'outbox-skipped-capped') : null,
        // The hint explains what the list means, so it appears with the list
        // instead of leaving a permanent paragraph under a lone button.
        skippedOpen
          ? h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('outboxSkippedHint'))
          : null,
      ])

      const failureBox = outboxFailures.length === 0 ? null : h('div', {
        key: 'failures', className: `wb-outbox-failures${failuresOpen ? ' wb-outbox-open' : ''}`,
      }, [
        h('button', {
          key: 'toggle',
          type: 'button', className: 'wb-btn wb-btn-small',
          'data-testid': 'outbox-failures',
          'aria-expanded': failuresOpen ? 'true' : 'false',
          'aria-controls': OUTBOX_FAILED_LIST_ID,
          onClick: () => setFailuresOpen((value) => !value),
        }, fmt(t('outboxFailures'), { count: outboxFailures.length })),
        h('div', {
          key: 'list', id: OUTBOX_FAILED_LIST_ID,
          className: 'wb-outbox-failure-list', hidden: !failuresOpen,
        }, failureRows),
        failuresOpen ? cappedRow(outboxFailures.length, outbox.failed ?? 0, 'outbox-failures-capped') : null,
        failuresOpen
          ? h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('outboxFailuresHint'))
          : null,
      ])

      const outboxRow = h('div', { key: 'outbox' },
        h('dt', null, t('outbox')),
        h('dd', null, [
          // Counts on their own line, actions on the next: the dispatch button
          // used to trail the numbers, so the recovery toggles looked stranded
          // on a second row of their own. A failing count is the one number
          // that should catch the eye.
          h('div', { key: 'line', className: 'wb-outbox-line' }, [
            h('span', { key: 'counts', className: 'wb-outbox-counts' }, [
              ['pending', outbox.pending ?? 0, t('outboxPending')],
              ['dispatched', outbox.dispatched ?? 0, t('outboxDispatched')],
              ['skipped', outbox.skipped ?? 0, t('outboxSkipped')],
              ['failed', outbox.failed ?? 0, t('outboxFailed')],
            ].map(([key, value, label]) => h('span', {
              key,
              className: `wb-outbox-count${key === 'failed' && value > 0 ? ' wb-outbox-count-bad' : ''}`,
            }, `${value} ${label}`))),
          ]),
          dispatchResult === null ? null : h('p', {
            key: 'feedback',
            className: `wb-result ${dispatchResult.error === undefined ? 'wb-muted' : 'wb-error-text'}`,
            'data-testid': 'dispatch-result',
            role: dispatchResult.error === undefined ? undefined : 'alert',
          }, dispatchResult.error === undefined
            ? (dispatchResult.summary?.claimed === 0
                ? t('dispatchEmpty')
                : fmt(t('dispatchResult'), {
                    claimed: dispatchResult.summary?.claimed ?? 0,
                    dispatched: dispatchResult.summary?.dispatched ?? 0,
                    skipped: dispatchResult.summary?.skipped ?? 0,
                    failed: dispatchResult.summary?.failed ?? 0,
                  }))
            : fmt(t('dispatchFailed'), { message: errorTitle(dispatchResult.error, t) })),
          // Every outbox action shares one row: dispatch, then the two
          // recovery toggles. An opened list takes the full width below.
          h('div', { key: 'recovery', className: 'wb-outbox-actions' }, [
            h('button', {
              key: 'dispatch',
              type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'dispatch', disabled: busy || dispatchBusy,
              onClick: runDispatch,
            }, t('dispatchNow')),
            h('button', {
              key: 'prune',
              type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'outbox-prune', disabled: busy || pruneBusy,
              onClick: runPrune,
            }, pruneBusy ? t('outboxPruneBusy') : t('outboxPrune')),
            ...([failureBox, skippedBox].filter(Boolean)),
          ]),
          pruneResult === null ? null : h('p', {
            key: 'prune-result',
            className: `wb-result ${pruneResult.error === undefined ? 'wb-muted' : 'wb-error-text'}`,
            'data-testid': 'outbox-prune-result',
            role: pruneResult.error === undefined ? 'status' : 'alert',
            title: pruneResult.error === undefined ? undefined : String(pruneResult.error?.message ?? pruneResult.error),
          }, pruneResult.error === undefined
            ? fmt(t('outboxPruneOk'), { deleted: pruneResult.deleted })
            : fmt(t('outboxPruneFailed'), { message: errorTitle(pruneResult.error, t) })),
          outboxNotice === null ? null : h('p', {
            key: 'outbox-notice',
            className: 'wb-result wb-muted',
            'data-testid': 'outbox-notice',
          }, outboxNotice),
        ]))

      return h('div', { className: 'wb-stack wb-pad wb-settings' },
        // Every other page opens with a line saying what it is for; settings
        // was the one page that jumped straight from its name to controls.
        h('div', { key: 'head', className: 'wb-focus-head' }, h('div', { key: 'title' }, [
          h('h1', { key: 'h', className: 'wb-page-title' }, t('settings')),
          h('p', { key: 'p', className: 'wb-muted' }, t('settingsIntro')),
        ])),
        // Reader preferences belong here, not in the top bar: theme and
        // language are set once, while 通知 / 新建任务 are used every day.
        h('section', { key: 'appearance', className: 'wb-section' }, [
          h('h2', { key: 'heading', className: 'wb-section-heading' }, t('appearanceSection')),
          h('div', { key: 'fields', className: 'wb-settings-fields' }, [
            h('label', { key: 'locale', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('languageField')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'locale-select',
                value: locale,
                onChange: (event) => onChangeLocale(event.target.value),
              }, [
                h('option', { key: 'auto', value: 'auto' }, t('localeAuto')),
                h('option', { key: 'zh', value: 'zh' }, '中文'),
                h('option', { key: 'en', value: 'en' }, 'English'),
              ]),
            ]),
            h('label', { key: 'theme', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('theme')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'theme-select',
                value: theme,
                onChange: (event) => onThemeChange(event.target.value),
              }, [
                h('option', { key: 'system', value: 'system' }, t('themeSystem')),
                h('option', { key: 'light', value: 'light' }, t('themeLight')),
                h('option', { key: 'dark', value: 'dark' }, t('themeDark')),
              ]),
            ]),
          ]),
          h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('languageHint')),
        ]),
        // The main permission surface: what a stage may read, whether it may
        // use the network, and its default autonomy. Projects and tasks can
        // only narrow this, never widen it.
        h('section', { key: 'workspace-policy', className: 'wb-section', 'data-testid': 'workspace-policy' }, [
          h('h2', { key: 'heading', className: 'wb-section-heading' }, t('workspacePolicy')),
          h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('workspacePolicyHint')),
          h('div', { key: 'workspace-root', className: 'wb-settings-fields', 'data-testid': 'workspace-root' }, [
            h('label', { key: 'field', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('workspaceRootField')),
              h('input', {
                key: 'input', className: 'wb-input', type: 'text',
                'data-testid': 'workspace-root-input',
                placeholder: workspaceRoot,
                value: rootDraft,
                onChange: (event) => { setRootDraft(event.target.value); setRootNotice(null) },
              }),
            ]),
            h('div', { key: 'action', className: 'wb-inline wb-field-action' }, [
              h('button', {
                key: 'change', type: 'button', className: 'wb-btn wb-btn-small',
                'data-testid': 'workspace-root-change',
                disabled: busy || rootBusy || rootDraft.trim() === '',
                onClick: () => { setRootNotice(null); setRootConfirm(rootDraft.trim()) },
              }, rootBusy ? t('workspaceRootChanging') : t('workspaceRootChange')),
            ]),
          ]),
          h('p', { key: 'workspace-root-hint', className: 'wb-muted wb-small' },
            fmt(t('workspaceRootHint'), { root: workspaceRoot })),
          rootNotice === null ? null : h('p', {
            key: 'workspace-root-notice',
            className: `wb-result ${rootNotice.tone === 'error' ? 'wb-error-text' : 'wb-muted'}`,
            role: rootNotice.tone === 'error' ? 'alert' : 'status',
            'data-testid': 'workspace-root-notice',
            title: rootNotice.detail ?? undefined,
          }, rootNotice.text),
          h('label', { key: 'writable', className: 'wb-field wb-field-inline' }, [
            h('input', {
              key: 'toggle',
              type: 'checkbox',
              'data-testid': 'policy-writable',
              checked: policyWritable,
              disabled: settings.workspaces?.available !== true,
              onChange: (event) => setPolicyWritable(event.target.checked),
            }),
            h('span', { key: 'label' }, t('policyWritable')),
          ]),
          h('p', { key: 'writable-hint', className: 'wb-muted wb-small' },
            settings.workspaces?.available === true
              ? `${t('policyWritableHint')} ${fmt(t('policyWritableRoot'), { root: workspaceRoot })}`
              : t('workspaceIsolationOff')),
          h('div', { key: 'paths', className: 'wb-settings-fields' }, [
            h('label', { key: 'read', className: 'wb-field' }, [
              h('span', { key: 'label' }, `${t('policyReadRoots')} · ${t('onePerLine')}`),
              h('textarea', {
                key: 'input',
                className: 'wb-input wb-textarea', rows: 3,
                'data-testid': 'policy-read-roots',
                placeholder: settings.rootPath,
                value: policyRoots,
                onChange: (event) => setPolicyRoots(event.target.value),
              }),
            ]),
            h('label', { key: 'write', className: 'wb-field' }, [
              h('span', { key: 'label' }, `${t('policyOtherWriteRoots')} · ${t('onePerLine')}`),
              h('textarea', {
                key: 'input',
                className: 'wb-input wb-textarea', rows: 3,
                'data-testid': 'policy-write-roots',
                value: policyWriteRoots,
                onChange: (event) => setPolicyWriteRoots(event.target.value),
              }),
            ]),
          ]),
          h('div', { key: 'tools', className: 'wb-settings-fields' }, [
            h('label', { key: 'field', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyToolsTitle')),
              h('textarea', {
                key: 'input',
                className: 'wb-input wb-textarea', rows: 3,
                'data-testid': 'policy-tools',
                value: policyTools,
                onChange: (event) => setPolicyTools(event.target.value),
              }),
              h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('policyToolsHint')),
            ]),
          ]),
          h('h3', { key: 'scripts-heading', className: 'wb-section-heading' }, t('scriptsTitle')),
          h('p', { key: 'scripts-hint', className: 'wb-muted wb-small' }, t('scriptsHint')),
          h('div', { key: 'scripts', className: 'wb-settings-fields' }, [
            h('label', { key: 'setup', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('setupScript')),
              h('input', {
                key: 'input',
                className: 'wb-input',
                'data-testid': 'policy-setup-script',
                value: setupScript,
                onChange: (event) => setSetupScript(event.target.value),
              }),
            ]),
            h('label', { key: 'cleanup', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('cleanupScript')),
              h('input', {
                key: 'input',
                className: 'wb-input',
                'data-testid': 'policy-cleanup-script',
                value: cleanupScript,
                onChange: (event) => setCleanupScript(event.target.value),
              }),
            ]),
            h('label', { key: 'env', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('envPassthrough')),
              h('textarea', {
                key: 'input',
                className: 'wb-input wb-textarea', rows: 3,
                'data-testid': 'policy-env-passthrough',
                placeholder: 'CI\nNODE_ENV',
                value: envPassthrough,
                onChange: (event) => setEnvPassthrough(event.target.value),
              }),
              h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('envPassthroughHint')),
            ]),
          ]),
          h('div', { key: 'rules', className: 'wb-settings-fields' }, [
            h('label', { key: 'network', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyNetwork')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'policy-network',
                value: policyNetwork,
                onChange: (event) => setPolicyNetwork(event.target.value),
              }, [
                h('option', { key: 'read', value: 'web-read' }, t('policyNetworkRead')),
                h('option', { key: 'full', value: 'web-full' }, t('policyNetworkFull')),
                h('option', { key: 'none', value: 'none' }, t('policyNetworkNone')),
              ]),
            ]),
            h('label', { key: 'autonomy', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyDefault')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'policy-default-autonomy',
                title: t('policyDefaultHint'),
                value: policyDefault,
                onChange: (event) => setPolicyDefault(event.target.value),
              }, ['manual', 'assisted', 'bounded_auto'].map((autonomy) => h('option', {
                key: autonomy, value: autonomy,
              }, t(AUTONOMY_LABELS[autonomy])))),
            ]),
            h('label', { key: 'ceiling', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyCeiling')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'policy-autonomy',
                value: policyCeiling,
                onChange: (event) => setPolicyCeiling(event.target.value),
              }, [
                h('option', { key: 'inherit', value: '' }, t('policyCeilingInherit')),
                ...['manual', 'assisted', 'bounded_auto'].map((autonomy) => h('option', {
                  key: autonomy, value: autonomy,
                }, t(AUTONOMY_LABELS[autonomy]))),
              ]),
            ]),
            h('label', { key: 'budget', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyMaxToolCalls')),
              h('input', {
                key: 'input',
                type: 'number',
                min: 1,
                max: 1000,
                step: 1,
                className: 'wb-input',
                'data-testid': 'policy-max-tool-calls',
                value: policyMaxToolCalls,
                onChange: (event) => setPolicyMaxToolCalls(event.target.value),
              }),
              h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('policyMaxToolCallsHint')),
            ]),
          ]),
          h('p', { key: 'autonomy-hint', className: 'wb-muted wb-small' }, t('policyDefaultHint')),
          h('div', { key: 'actions', className: 'wb-inline' }, [
            h('button', {
              key: 'save', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'policy-save', disabled: busy || policyBusy,
              onClick: async () => {
                setPolicyBusy(true)
                setPolicyNotice(null)
                const lines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean)
                // The root is the toggle's business; the textarea never
                // carries it, so one directory has exactly one control.
                const others = lines(policyWriteRoots).filter((line) => line !== workspaceRoot)
                const toolNames = [...new Set(lines(policyTools))]
                try {
                  await commands.updateWorkspacePolicy({
                    policy: {
                      readRoots: lines(policyRoots),
                      writeRoots: policyWritable && workspaceRoot !== '' ? [workspaceRoot, ...others] : others,
                      tools: toolNames.length === 0 ? null : toolNames,
                      network: policyNetwork,
                      defaultAutonomy: policyDefault,
                      maxAutonomy: policyCeiling === '' ? null : policyCeiling,
                      budget: policyMaxToolCalls === '' ? null : { maxToolCalls: Number(policyMaxToolCalls) },
                      scripts: {
                        setup: setupScript.trim() === '' ? null : setupScript.trim(),
                        cleanup: cleanupScript.trim() === '' ? null : cleanupScript.trim(),
                        envPassthrough: [...new Set(lines(envPassthrough))],
                      },
                    },
                  })
                  setPolicyNotice(t('policySaved'))
                  await refresh()
                } catch (cause) {
                  setPolicyNotice(cause.message)
                } finally {
                  setPolicyBusy(false)
                }
              },
            }, policyBusy ? t('policySaving') : t('policySave')),
            policyNotice === null ? null : h('span', {
              key: 'notice', className: 'wb-muted wb-small', role: 'status',
              'data-testid': 'policy-notice',
            }, policyNotice),
          ]),
        ]),
        h('section', { key: 'database', className: 'wb-section' }, [
          h('h2', { key: 'heading', className: 'wb-section-heading' }, t('databaseSection')),
          h('dl', { key: 'facts', className: 'wb-kv' },
            databaseRows.map(([key, value, title, mono]) => h('div', { key },
              h('dt', null, key),
              h('dd', {
                className: mono === true ? 'wb-kv-mono' : undefined,
                title: title === undefined ? undefined : String(title),
              }, mono === true ? breakablePath(value) : String(value))))),
          h('div', { key: 'actions', className: 'wb-inline' }, [
            h('button', {
              key: 'backup',
              type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'backup', disabled: busy || backupBusy, onClick: runBackup,
            }, t('backup')),
            h('button', {
              key: 'integrity',
              type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'integrity', disabled: busy || integrityBusy, onClick: runIntegrity,
            }, integrityBusy ? t('checkingIntegrity') : t('checkIntegrity')),
          ]),
          backupError === null ? null : h('p', {
            key: 'backup-error',
            className: 'wb-result wb-error-text',
            'data-testid': 'backup-result',
            role: 'alert',
            title: String(backupError?.message ?? backupError),
          }, fmt(t('backupFailed'), { message: errorTitle(backupError, t) })),
          backupError !== null || shownBackup === null ? null : h('p', {
            key: 'backup-result',
            className: 'wb-result wb-muted',
            'data-testid': 'backup-result',
            title: shownBackup.path,
          }, fmt(t('backupResult'), {
            path: shownBackup.path,
            size: formatBytes(shownBackup.size),
            time: shortTime(shownBackup.at),
          })),
          backups === null || backups.length === 0 ? null : h('div', {
            key: 'backups', className: 'wb-backups', 'data-testid': 'backups-list',
          }, [
            h('h3', { key: 'title', className: 'wb-small wb-muted' }, t('backupsListTitle')),
            h('ul', { key: 'list', className: 'wb-list wb-small' }, backups.slice(0, 10).map((entry) => h('li', {
              key: entry.name, 'data-testid': `backup-${entry.name}`, 'data-kind': entry.kind,
            }, [
              h('span', { key: 'time' }, shortTime(entry.createdAt)),
              h('span', { key: 'kind', className: 'wb-muted' }, ` · ${t(`backupKind_${entry.kind}`)}`),
              h('span', { key: 'size', className: 'wb-muted' }, ` · ${formatBytes(entry.size)}`),
              h('span', { key: 'files', className: 'wb-muted' }, ` · ${backupFilesText(entry.files, t)}`),
              h('button', {
                key: 'restore', type: 'button', className: 'wb-btn wb-btn-small wb-backup-restore',
                'data-testid': `backup-restore-${entry.name}`,
                disabled: busy || restoreBusy,
                onClick: () => { setRestoreError(null); setRestoreResult(null); setRestoreTarget(entry) },
              }, t('restoreButton')),
            ]))),
          ]),
          restoreError === null ? null : h('p', {
            key: 'restore-error', className: 'wb-result wb-error-text', 'data-testid': 'restore-error', role: 'alert',
            title: String(restoreError?.message ?? restoreError),
          }, fmt(t('restoreFailed'), { message: causeText(restoreError, t) })),
          restoreResult === null ? null : h('p', {
            key: 'restore-result', className: 'wb-result wb-muted', 'data-testid': 'restore-result', role: 'status',
            title: restoreResult.name,
          }, restoreStagedText(restoreResult.result, t)),
          restorePending === null ? null : h('div', {
            key: 'restore-pending', className: 'wb-restore-pending', 'data-testid': 'restore-pending', role: 'status',
          }, [
            h('p', { key: 'title', className: 'wb-small wb-muted' }, t('restorePendingTitle')),
            h('p', {
              key: 'text', 'data-testid': 'restore-pending-text', title: restorePending.name ?? undefined,
            }, fmt(t('restorePendingText'), {
              name: restorePending.name ?? '—',
              time: restorePending.stagedAt ? shortTime(restorePending.stagedAt) : '—',
            })),
            h('button', {
              key: 'cancel', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'restore-cancel',
              disabled: busy || restoreBusy || cancelRestoreBusy,
              onClick: () => {
                setCancelRestoreError(null)
                setRestoreCanceled(false)
                setCancelRestoreTarget(true)
              },
            }, t('restoreCancelButton')),
          ]),
          restoreCanceled ? h('p', {
            key: 'restore-cancel-result', className: 'wb-result wb-muted',
            'data-testid': 'restore-cancel-result', role: 'status',
          }, t('restoreCanceled')) : null,
          cancelRestoreError === null ? null : h('p', {
            key: 'restore-cancel-error', className: 'wb-result wb-error-text',
            'data-testid': 'restore-cancel-error', role: 'alert',
            title: String(cancelRestoreError?.message ?? cancelRestoreError),
          }, fmt(t('restoreCancelFailed'), { message: causeText(cancelRestoreError, t) })),
          integrityResult === null ? null : h('p', {
            key: 'integrity-result',
            className: `wb-result ${integrityResult.ok ? 'wb-muted' : 'wb-error-text'}`,
            'data-testid': 'integrity-result',
            role: integrityResult.ok ? undefined : 'alert',
            title: integrityResult.ok ? undefined
              : String(integrityResult.error?.message ?? integrityResult.error ?? ''),
          }, integrityResult.ok
            ? fmt(t('integrityOk'), { result: integrityResult.result })
            : fmt(t('integrityFailed'), { result: errorTitle(integrityResult.error, t) })),
        ]),
        h('section', { key: 'runtime-section', className: 'wb-section' }, [
          h('h2', { key: 'heading', className: 'wb-section-heading' }, t('runtimeSection')),
          h('dl', { key: 'facts', className: 'wb-kv' }, [
            ...runtimeRows.map(([key, value, title]) => h('div', { key },
              h('dt', null, key),
              h('dd', { title: title === undefined ? undefined : String(title) }, String(value)))),
            outboxRow,
            h('div', { key: 'recover' },
              h('dt', null, t('recoverTitle')),
              h('dd', null, [
                h('p', { key: 'intro', className: 'wb-muted wb-small' }, t('recoverIntro')),
                recoverResult === null ? null : h('p', {
                  key: 'result',
                  className: `wb-result ${recoverResult.error !== undefined
                    || recoverResult.answer?.reason === 'runtime_unavailable'
                    ? 'wb-error-text' : 'wb-muted'}`,
                  'data-testid': 'recover-result',
                  role: recoverResult.error !== undefined
                    || recoverResult.answer?.reason === 'runtime_unavailable' ? 'alert' : 'status',
                  title: recoverResult.error === undefined
                    ? undefined : String(recoverResult.error?.message ?? recoverResult.error),
                }, recoverResult.error !== undefined
                  ? fmt(t('recoverFailed'), { message: errorTitle(recoverResult.error, t) })
                  : recoverResult.answer?.reason === 'runtime_unavailable'
                    ? fmt(t('recoverUnavailable'), {
                      detail: recoverResult.answer.detail ?? recoverResult.answer.runtime ?? '',
                    })
                    : (recoverResult.answer?.recovered ?? []).length === 0
                      ? t('recoverNone')
                      : [
                        fmt(t('recoverOk'), {
                          count: recoverResult.answer.recovered.length,
                          scanned: recoverResult.answer.scanned ?? 0,
                        }),
                        recoverResult.answer.recovered.some((entry) => entry.budgetExhausted === true)
                          ? ` ${fmt(t('recoverBlocked'), {
                            count: recoverResult.answer.recovered
                              .filter((entry) => entry.budgetExhausted === true).length,
                          })}`
                          : '',
                      ].join('')),
                h('button', {
                  key: 'run', type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': 'recover', disabled: busy || recoverBusy,
                  onClick: () => { setRecoverResult(null); setRecoverConfirm(true) },
                }, recoverBusy ? t('recoverBusy') : t('recoverAction')),
              ])),
          ]),
          h('h3', { key: 'adapters-heading', className: 'wb-section-heading' }, t('runtimeAdapter')),
          h('ul', { key: 'adapters', className: 'wb-list' }, (runtime.adapters ?? []).map((adapter) => {
            const state = adapterState(adapter, t)
            return h('li', {
              key: adapter.name, className: 'wb-row-static wb-adapter-row',
            }, [
              h('span', { key: 'name', className: 'wb-adapter-name' }, [
                h('span', { key: 'title', className: 'wb-row-title', title: adapter.name }, adapter.name),
                state.hint === null ? null : h('span', {
                  key: 'hint', className: 'wb-muted wb-small wb-adapter-hint',
                }, state.hint),
              ]),
              h('span', {
                key: 'state',
                className: `wb-pill ${adapter.available ? 'wb-tone-ok' : 'wb-tone-muted'}`,
                title: adapter.available ? undefined : adapter.reason,
              }, state.label),
            ])
          })),
        ]),
        h('section', { className: 'wb-section' },
          h('h2', { className: 'wb-section-heading' }, t('projects')),
          h('ul', { className: 'wb-list' }, (projects ?? []).map((project) => {
            // Archived work is not live work; only the split line says so.
            let taskCountText
            if (items === undefined || items === null) {
              taskCountText = countLabel(project.workItemCount, 'projectTaskCountOne', 'projectTaskCount', t)
            } else {
              const activeCount = items.filter((item) => (
                item.projectId === project.id && item.status !== 'archived'
              )).length
              const archivedCount = items.filter((item) => (
                item.projectId === project.id && item.status === 'archived'
              )).length
              taskCountText = archivedCount > 0
                ? fmt(t('projectCounts'), { active: activeCount, archived: archivedCount })
                : countLabel(activeCount, 'projectTaskCountOne', 'projectTaskCount', t)
            }
            const isArchived = project.status === 'archived'
            const editing = renamingId === project.id
            const confirming = confirmDeleteId === project.id
            const rowBusy = busy || projectBusy
            const rowError = projectRowErrors[project.id]
            let controls
            if (editing) {
              controls = h('div', { key: 'rename', className: 'wb-inline wb-project-rename' }, [
                h('input', {
                  key: 'input',
                  className: 'wb-input wb-project-rename-input',
                  'data-testid': `project-rename-input-${project.id}`,
                  'aria-label': t('renameProject'),
                  value: renameDraft,
                  autoFocus: true,
                  disabled: rowBusy,
                  onChange: (event) => setRenameDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      saveRename(project)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      cancelRename()
                    }
                  },
                }),
                h('button', {
                  key: 'save',
                  type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
                  'data-testid': `project-rename-save-${project.id}`,
                  disabled: rowBusy,
                  onClick: () => saveRename(project),
                }, t('save')),
                h('button', {
                  key: 'cancel',
                  type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': `project-rename-cancel-${project.id}`,
                  disabled: rowBusy,
                  onClick: cancelRename,
                }, t('cancel')),
              ])
            } else if (confirming) {
              // A project with work says where that work goes, before the
              // user agrees: deletion never silently discards tasks.
              const confirmText = project.workItemCount > 0
                ? fmt(t('deleteProjectMoveConfirm'), {
                  name: projectTitle(project, t),
                  count: String(project.workItemCount),
                  inbox: t('inboxTitle'),
                })
                : fmt(t('deleteProjectConfirm'), { name: projectTitle(project, t) })
              const confirmTextId = `project-confirm-text-${project.id}`
              controls = h('div', {
                key: 'delete-confirm',
                className: 'wb-project-confirm',
                role: 'group',
                tabIndex: -1,
                'aria-describedby': confirmTextId,
                'data-testid': `project-confirm-${project.id}`,
                onKeyDown: (event) => {
                  if (event.key !== 'Escape') return
                  event.preventDefault()
                  event.stopPropagation()
                  cancelDeleteConfirm(project)
                },
              }, [
                h('span', { key: 'text', id: confirmTextId, className: 'wb-small wb-project-confirm-text' }, confirmText),
                // Cancel comes first: the safe choice is the one Tab reaches
                // first, and the destructive one keeps the far corner.
                h('div', { key: 'actions', className: 'wb-project-confirm-actions' }, [
                  h('button', {
                    key: 'cancel',
                    type: 'button', className: 'wb-btn wb-btn-small',
                    'data-testid': `project-delete-cancel-${project.id}`,
                    disabled: rowBusy,
                    onClick: () => cancelDeleteConfirm(project),
                  }, t('cancel')),
                  h('button', {
                    key: 'confirm',
                    type: 'button', className: 'wb-btn wb-btn-small wb-btn-danger-solid',
                    'data-testid': `project-delete-confirm-${project.id}`,
                    disabled: rowBusy,
                    onClick: () => confirmDeleteProject(project),
                  }, t('confirmDelete')),
                ]),
              ])
            } else {
              controls = h('div', { key: 'actions', className: 'wb-inline wb-project-actions' }, [
                h('button', {
                  key: 'rename',
                  type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': `project-rename-${project.id}`,
                  disabled: rowBusy,
                  onClick: () => startRename(project),
                }, t('renameProject')),
                h('button', {
                  key: 'archive',
                  type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': `project-archive-${project.id}`,
                  disabled: rowBusy,
                  onClick: () => toggleArchive(project),
                }, isArchived ? t('unarchiveProject') : t('archiveProject')),
                project.isDefault === true ? null : h('button', {
                  key: 'delete',
                  // Deleting is the one irreversible action in this row; it
                  // should not look like 归档 beside it. Inbox is the project
                  // moved work lands in, so it can never be deleted.
                  type: 'button', className: 'wb-btn wb-btn-small wb-btn-danger',
                  'data-testid': `project-delete-${project.id}`,
                  disabled: rowBusy,
                  onClick: () => {
                    setRenamingId(null)
                    clearProjectRowError(project.id)
                    setConfirmDeleteId(project.id)
                    // The confirmation reads itself out: the group carries the
                    // sentence, so a screen reader hears which project is about
                    // to be deleted before reaching either button.
                    focusTestId(`project-confirm-${project.id}`)
                  },
                }, t('deleteProject')),
              ])
            }
            return h('li', {
              key: project.id,
              className: `wb-project-item${isArchived ? ' wb-muted' : ''}`,
            }, [
              h('div', { key: 'row', className: 'wb-project-row' }, [
                h('button', {
                  key: 'open',
                  type: 'button', className: 'wb-row',
                  'data-testid': `project-row-${project.id}`,
                  onClick: () => openProject(project.id),
                }, [
                  h('span', {
                    key: 'title', className: 'wb-row-title',
                    title: `${projectTitle(project, t)}${isArchived ? t('projectArchivedSuffix') : ''}`,
                  }, `${projectTitle(project, t)}${isArchived ? t('projectArchivedSuffix') : ''}`),
                  h('span', { key: 'count', className: 'wb-muted wb-small' }, taskCountText),
                ]),
                controls,
              ]),
              rowError === undefined ? null : h('p', {
                key: 'error',
                className: 'wb-result wb-error-text',
                role: 'alert',
                title: typeof rowError === 'string' ? undefined : String(rowError?.message ?? ''),
                'data-testid': `project-error-${project.id}`,
              }, typeof rowError === 'string' ? rowError : errorTitle(rowError, t)),
            ])
          })),
          h('div', { className: 'wb-inline' }, [
            h('input', {
              key: 'input',
              className: 'wb-input',
              placeholder: t('projectName'),
              'aria-label': t('projectName'),
              'aria-invalid': projectError === null ? undefined : 'true',
              'aria-describedby': projectError === null ? undefined : 'wb-project-error',
              value: projectDraft,
              onChange: (event) => {
                setProjectDraft(event.target.value)
                if (projectError !== null) setProjectError(null)
                setProjectNotice(null)
              },
              onKeyDown: (event) => {
                if (event.key !== 'Enter' || projectBusy) return
                event.preventDefault()
                submitProject()
              },
            }),
            h('button', {
              key: 'create',
              type: 'button', className: 'wb-btn wb-btn-small',
              disabled: busy || projectBusy,
              onClick: submitProject,
            }, t('newProject')),
          ]),
          projectError === null ? null : h('p', {
            key: 'project-error',
            id: 'wb-project-error',
            className: 'wb-result wb-error-text',
            role: 'alert',
          }, projectError),
          projectNotice === null ? null : h('p', {
            key: 'project-notice',
            className: 'wb-result wb-muted',
          }, projectNotice),
          restoreTarget === null ? null : h(ConfirmDialog, {
            key: 'restore-confirm-dialog',
            t,
            title: t('restoreConfirmTitle'),
            body: fmt(t('restoreConfirmBody'), {
              name: restoreTarget.name, time: shortTime(restoreTarget.createdAt),
            }) + (restorePending === null
              ? ''
              : ` ${fmt(t('restoreReplacePending'), { name: restorePending.name ?? '—' })}`),
            confirmLabel: t('restoreConfirmAction'),
            busy: restoreBusy,
            testid: 'restore-confirm',
            onCancel: () => { if (!restoreBusy) setRestoreTarget(null) },
            onConfirm: () => { runRestore(restoreTarget) },
          }),
          cancelRestoreTarget ? h(ConfirmDialog, {
            key: 'restore-cancel-confirm-dialog',
            t,
            title: t('restoreCancelConfirmTitle'),
            body: fmt(t('restoreCancelConfirmBody'), { name: restorePending?.name ?? '—' }),
            confirmLabel: t('restoreCancelConfirmAction'),
            busy: cancelRestoreBusy,
            testid: 'restore-cancel-confirm',
            onCancel: () => { if (!cancelRestoreBusy) setCancelRestoreTarget(false) },
            onConfirm: () => { runCancelRestore() },
          }) : null,
          rootConfirm === null ? null : h(ConfirmDialog, {
            key: 'workspace-root-confirm-dialog',
            t,
            title: t('workspaceRootConfirmTitle'),
            body: fmt(t('workspaceRootConfirmBody'), { path: rootConfirm }),
            confirmLabel: t('workspaceRootConfirmAction'),
            busy: rootBusy,
            testid: 'workspace-root-confirm',
            onCancel: () => { if (!rootBusy) setRootConfirm(null) },
            onConfirm: () => { runSetRoot(rootConfirm) },
          }),
          recoverConfirm ? h(ConfirmDialog, {
            key: 'recover-confirm-dialog',
            t,
            title: t('recoverConfirmTitle'),
            body: fmt(t('recoverConfirmBody'), { minutes: RECOVER_STALE_MS / 60000 }),
            confirmLabel: t('recoverConfirm'),
            busy: recoverBusy,
            testid: 'recover-confirm',
            onCancel: () => { if (!recoverBusy) setRecoverConfirm(false) },
            onConfirm: () => { runRecover() },
          }) : null))
    }

    // Six ways work usually starts. A recipe fills the brief and the rubric;
    // it never creates the task — the two-step composer still shows the route
    // and the criteria, and the person still confirms them.
