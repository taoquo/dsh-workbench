    function WorkbenchPage() {
      const t = localeRef
      // Read once, before the first render: a fragment naming a view opens
      // the panel there, and an unknown one is ignored so the panel falls
      // back to its usual landing page.
      const initialView = React.useMemo(() => {
        try { return decodeViewState(window.location.hash) } catch { return null }
      }, [])
      const [tab, setTab] = React.useState(initialView?.tab ?? 'focus')
      // Focus's mode lives here so "打开收件箱" can land on the queue itself,
      // not on the page the reader is already looking at.
      const [focusMode, setFocusMode] = React.useState('today')
      // Overview, the task list, projects and settings share one request
      // sequence, so no poll and no manual refresh can paint an older payload
      // over a newer one.
      const {
        overview, items: boardItems, projects, settings, error, setError, lastSyncedAt,
        refresh, loadAll, loadOverview, loadItems, nextTicket,
      } = useWorkbenchData()
      // Filters live above the view switcher so 看板 and 列表 show the same
      // slice: switching views must not silently change which work is in scope.
      const [priorityFilter, setPriorityFilter] = React.useState('all')
      const [needsYouOnly, setNeedsYouOnly] = React.useState(false)
      const [team, setTeam] = React.useState([])
      const [library, setLibrary] = React.useState({ skills: [], playbooks: [], registered: false })
      // A read model that failed to load is not an empty one. Both tabs keep
      // the failure and a way to ask again instead of drawing "nothing here".
      const [teamError, setTeamError] = React.useState(null)
      const [teamReload, setTeamReload] = React.useState(0)
      const [libraryError, setLibraryError] = React.useState(null)
      const [libraryReload, setLibraryReload] = React.useState(0)
      // The sort (wb-work-sort), the board density and the project's last tab
      // all survive a reload; the view itself did not — a reader who works in
      // 列表 was handed the board back on every refresh, while the sort inside
      // it came back as chosen. Same treatment: remember it, ignore junk.
      const [workView, setWorkView] = React.useState(() => {
        if (initialView !== null && initialView.workView !== undefined) return initialView.workView
        try {
          const stored = window.localStorage.getItem('wb-work-view')
          if (stored === 'board' || stored === 'list' || stored === 'map') return stored
        } catch { /* private mode, or a damaged value */ }
        return 'board'
      })
      React.useEffect(() => {
        try { window.localStorage.setItem('wb-work-view', workView) } catch { /* private mode */ }
      }, [workView])
      // Canceled and archived work is hidden from every view; this is the one
      // door into it, and it belongs to the list rather than the board because
      // a lane per archived task would turn the board into a graveyard. Not
      // remembered: a reader who closed it expects the next visit to be the
      // work in front of them, not the history.
      const [showHidden, setShowHidden] = React.useState(false)
      // Anchor for focus when the archived scope closes: its back link unmounts,
      // and a keyboard user would otherwise be dropped at the top of the page.
      const listViewRef = React.useRef(null)
      // The room replaces the list wholesale, so both ends of that trip need an
      // anchor: the record's own title when it opens (TaskDetail focuses it),
      // and the view switch that is still on screen when it closes.
      const viewButtonRefs = React.useRef({})
      const restoreViewFocusRef = React.useRef(false)
      const [openProjectId, setOpenProjectId] = React.useState(initialView?.openProjectId ?? null)
      // Which skill's detail card is open. It lives here, not inside the
      // Library page, because the command bar can open a skill from anywhere:
      // a reader who searches 架构设计 and presses Enter must land on that
      // skill, not on the Library's first screen.
      const [librarySkill, setLibrarySkill] = React.useState(null)
      const [selectedId, setSelectedId] = React.useState(initialView?.selectedId ?? null)
      const [detail, setDetail] = React.useState(null)
      // The fragment mirrors the view above. The first write replaces the
      // entry the panel opened on (no phantom "back" step), later changes
      // push an entry so back and forward walk through the rooms visited.
      const viewHash = encodeViewState({ tab, selectedId, openProjectId, workView })
      const viewHashRef = React.useRef(viewHash)
      const firstViewSyncRef = React.useRef(true)
      React.useEffect(() => {
        viewHashRef.current = viewHash
        const current = typeof window.location.hash === 'string' ? window.location.hash : ''
        if (current === viewHash) {
          firstViewSyncRef.current = false
          return
        }
        const history = window.history
        if (history === undefined || history === null || typeof history.pushState !== 'function') return
        try {
          if (firstViewSyncRef.current) history.replaceState(history.state ?? null, '', viewHash)
          else history.pushState(history.state ?? null, '', viewHash)
        } catch { /* a host that refuses URL writes still gets the view */ }
        firstViewSyncRef.current = false
      }, [viewHash])
      React.useEffect(() => {
        const apply = () => {
          let next = null
          try { next = decodeViewState(window.location.hash) } catch { next = null }
          if (next === null) return
          if (typeof next.selectedId === 'string') {
            setDetail(null)
            setSelectedId(next.selectedId)
            setTab('work')
            return
          }
          if (next.tab === 'work') {
            setDetail(null)
            setSelectedId(null)
            if (next.workView !== undefined) setWorkView(next.workView)
            setTab('work')
            return
          }
          if (next.tab === 'projects') {
            setOpenProjectId(next.openProjectId ?? null)
            setTab('projects')
            return
          }
          setTab(next.tab)
        }
        window.addEventListener('popstate', apply)
        window.addEventListener('hashchange', apply)
        return () => {
          window.removeEventListener('popstate', apply)
          window.removeEventListener('hashchange', apply)
        }
      }, [])
      const [projectFilter, setProjectFilter] = React.useState('all')
      const [busy, setBusy] = React.useState(false)
      // A refresh that says nothing looks identical to a refresh that did
      // not happen: the button never changed, no toast followed, and the
      // only timestamp of the last sync lives on the Settings page. The
      // button now carries its own state while the request is in flight.
      const [refreshing, setRefreshing] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      // Some notices are reversible (marking a notification read); the undo
      // travels with the message instead of becoming a second banner.
      const [noticeAction, setNoticeAction] = React.useState(null)
      // A failed action answers where the eye already is. The top banner is
      // for a page that never loaded; an action pressed at the bottom of a
      // long room used to report only there, and the next poll wiped it.
      const [noticeTone, setNoticeTone] = React.useState(null)
      const [noticeDetail, setNoticeDetail] = React.useState(null)
      const [creating, setCreating] = React.useState(false)
      // A title carried from the command bar's "create from this search" path;
      // cleared on close so the next plain 新建任务 starts empty.
      const [createSeed, setCreateSeed] = React.useState('')
      const [projectDraft, setProjectDraft] = React.useState('')
      // ⌘K and ⌘J are global: they must work from every tab, including a room.
      const [paletteOpen, setPaletteOpen] = React.useState(false)
      const startCreate = React.useCallback((seed = '') => {
        setPaletteOpen(false)
        setCreateSeed(typeof seed === 'string' ? seed : '')
        setCreating(true)
      }, [])
      // The palette can only jump to capabilities that actually exist, so the
      // runtime catalog is loaded once rather than only when Library opens.
      const [catalog, setCatalog] = React.useState({ skills: [], playbooks: [] })
      // Theme is a reader preference, not a server setting: it survives reloads
      // in localStorage and only ever changes the workbench's own variables.
      const [theme, setTheme] = React.useState(() => {
        try {
          const stored = window.localStorage.getItem('wb-theme')
          return stored === 'light' || stored === 'dark' ? stored : 'system'
        } catch {
          return 'system'
        }
      })
      React.useEffect(() => {
        try { window.localStorage.setItem('wb-theme', theme) } catch { /* private mode */ }
      }, [theme])
      // Language is the same kind of preference: stored locally, applied on the
      // next render, and read by the translate wrapper at call time.
      const [locale, setLocale] = React.useState(() => localePreference())
      const changeLocale = React.useCallback((value) => {
        const next = value === 'zh' || value === 'en' ? value : 'auto'
        try { window.localStorage.setItem(LOCALE_KEY, next) } catch { /* private mode */ }
        setLocale(next)
      }, [])
      // A host with no connection service: the API asks for a token of its own,
      // and nothing on the page can load until one is accepted.
      const [tokenPrompt, setTokenPrompt] = React.useState(() => tokenState)
      React.useEffect(() => watchToken(setTokenPrompt), [])
      const confirmToken = React.useCallback(async (token) => {
        rememberToken(token)
        try {
          await queries.settings()
        } catch (cause) {
          if (isTokenError(cause)) {
            // A token the API refuses is not kept: the next load must not send it again.
            rememberToken(null)
            announceToken({ needed: true, rejected: true })
            return false
          }
          // Anything else is not the token's fault. It is kept, and the page's
          // own error panel says what failed.
        }
        announceToken({ needed: false, rejected: false })
        setError(null)
        await refresh()
        return true
      }, [refresh])

      const [feed, setFeed] = React.useState(null)
      // A bell that cannot reach its feed is not a bell with nothing to say.
      // The failure used to be swallowed, which left the panel on 「加载中…」
      // for as long as the query kept failing, with no way to ask again.
      const [feedError, setFeedError] = React.useState(null)
      const [feedOpen, setFeedOpen] = React.useState(false)
      const loadFeed = React.useCallback(() => {
        queries.notifications()
          .then((next) => { setFeed(next); setFeedError(null) })
          .catch((cause) => { setFeedError(cause) })
      }, [])
      React.useEffect(() => {
        // Same rule as usePolling: a feed read that has not answered is not
        // asked again, so a slow host cannot stack bell reads either.
        let pending = false
        const tick = () => {
          if (pending) return
          pending = true
          Promise.resolve().then(loadFeed).finally(() => { pending = false })
        }
        tick()
        const timer = setInterval(tick, 10000)
        return () => clearInterval(timer)
      }, [loadFeed])

      // Screen-reader mirrors of the visible notice/error regions.
      const liveNotice = useLiveMessage(notice)
      // The screen reader gets the same human title the banner shows, never the
      // raw route or the browser's English `Failed to fetch`.
      // The generic cause already reads 出错了, so prefixing the live region
      // with t('error') announced “出错了: 出错了” to screen readers. Announce
      // the cause once, then the same hint the panel shows.
      const liveError = useLiveMessage(
        error === null
          ? ''
          : fmt(t('errorAnnounce'), { error: errorTitle(error, t), hint: t('errorRetryHint') }))

      // Clear before revealing a notice so a repeated identical message still
      // produces a live-region change on the next tick.
      const noticeTimer = React.useRef(null)
      const showNotice = React.useCallback((message, duration = 2500, action = null, options = null) => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
        setNotice(null)
        setNoticeAction(action)
        setNoticeTone(options?.tone ?? null)
        setNoticeDetail(options?.detail ?? null)
        noticeTimer.current = setTimeout(() => {
          setNotice(message)
          noticeTimer.current = setTimeout(() => {
            setNotice(null)
            setNoticeAction(null)
            setNoticeTone(null)
            setNoticeDetail(null)
          }, duration)
        }, 0)
      }, [])
      React.useEffect(() => () => {
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
      }, [])

      // The Inbox puts a whole selection aside in one call and takes it back
      // the same way. Both wait for the feed, so by the time a handler
      // resolves the rows are gone (or back) on screen.
      const restoreNotifications = React.useCallback(async (keys) => {
        try {
          await commands.notificationsRestore({ keys })
          await loadFeed()
          showNotice(keys.length > 1
            ? fmt(t('notificationsRestored'), { count: keys.length })
            : t('notificationRestored'))
        } catch (error) {
          showNotice(errorTitle(error, t), 6000, null, {
            tone: 'error', detail: String(error?.message ?? error),
          })
        }
      }, [loadFeed, showNotice, t])
      const snoozeNotifications = React.useCallback(async (keys, minutes) => {
        try {
          await commands.notificationsSnooze({ keys, minutes })
          await loadFeed()
          showNotice(keys.length > 1
            ? fmt(t('notificationsSnoozed'), { count: keys.length })
            : t('notificationSnoozed'), 6000, {
            label: t('undo'),
            run: () => restoreNotifications(keys),
          })
        } catch (error) {
          showNotice(errorTitle(error, t), 6000, null, {
            tone: 'error', detail: String(error?.message ?? error),
          })
        }
      }, [loadFeed, showNotice, t, restoreNotifications])

      const tabRefs = React.useRef({})
      const selectTab = React.useCallback((key) => {
        setTab(key)
        const node = tabRefs.current[key]
        if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
      }, [])
      const onTabKeyDown = (event) => {
        const current = TAB_KEYS.indexOf(tab)
        let next = null
        if (event.key === 'ArrowRight') next = (current + 1) % TAB_KEYS.length
        else if (event.key === 'ArrowLeft') next = (current - 1 + TAB_KEYS.length) % TAB_KEYS.length
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = TAB_KEYS.length - 1
        if (next === null) return
        event.preventDefault()
        selectTab(TAB_KEYS[next])
      }

      const createProject = React.useCallback(async (title) => {
        const created = await commands.createProject({ title })
        await refresh()
        return created
      }, [refresh])

      // Detail responses arrive out of order: a command reloads the *old*
      // selection while the new selection's effect is already in flight. Drop
      // any response that no longer matches the live selection, otherwise the
      // stale one wins and the panel shows the previously selected task. The
      // ticket covers the other half: two loads of the *same* task, where the
      // slower one would otherwise repaint a revision the newer one replaced.
      const selectedIdRef = React.useRef(null)
      selectedIdRef.current = selectedId
      const nextDetailTicket = useRequestSeq()
      // The reload a command asks for, and the one a change of selection asks
      // for, wait on a second sequence no poll takes from: a 2 s tick that
      // fires while one is in flight could otherwise cancel its write, and the
      // command would report success over a room that never changed.
      const nextDetailManualTicket = useRequestSeq()

      const loadDetail = React.useCallback(async (id, guard = null) => {
        if (id === null || id === undefined) return
        let own = guard
        if (own === null) {
          // Taking the shared ticket first makes a poll answer that is already
          // on its way stale, so it cannot repaint what this load replaces.
          nextDetailTicket()
          own = nextDetailManualTicket()
        }
        try {
          const next = await queries.workItem(id)
          if (selectedIdRef.current === id && own.isCurrent()) setDetail(next)
        } catch (cause) {
          if (selectedIdRef.current === id && own.isCurrent()) setError(cause)
        }
      }, [nextDetailManualTicket, nextDetailTicket])

      React.useEffect(() => { refresh() }, [refresh])
      const fullPollFailed = usePolling(loadAll, 10000, true, nextTicket)

      // The polls stand down while the tab is hidden; the first frame back
      // must not show state that is up to a poll old.
      React.useEffect(() => {
        const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
        document.addEventListener('visibilitychange', onVisible)
        return () => document.removeEventListener('visibilitychange', onVisible)
      }, [refresh])

      // Overview-only poll: runs advance on the host every ~1.5s, so the 10s
      // full refresh leaves 进行中/待审批 stale. This touches nothing but the
      // overview payload — no items/projects/settings reload, no
      // selection/tab/filter/scroll reset — and stays quiet while hidden.
      const overviewPollFailed = usePolling(loadOverview, 2000, true, nextTicket)

      // Board/reviews poll: a card must move to its new column when the run
      // does, and an approval row must be able to name the task it belongs to
      // (titles come from this list, approvals from the 2 s overview poll).
      // Refreshes just the task list, only while those tabs are open, and only
      // while something can move by itself: a task that is queued or running.
      // With nothing under way the 10 s full refresh is all the list needs,
      // instead of the whole list (every field of up to 500 tasks) every 2.5 s.
      const somethingMoving = (boardItems ?? []).some((item) => item.status === 'queued' || item.status === 'in_progress')
      const itemsPollFailed = usePolling(loadItems, 2500, tab === 'work' || tab === 'focus' || tab === 'projects'
        ? somethingMoving
        : false, nextTicket)

      // Team and Library are read models over workflow definitions and runtime
      // catalogs; they change only when a run does, so refresh with the tab.
      // The roster used to be fetched on *every* tab change, including the
      // five tabs that never show it: a reader moving between 焦点 and 工作
      // paid for a roster read each time and got nothing for it.
      React.useEffect(() => {
        if (tab !== 'team') return undefined
        let live = true
        queries.team()
          .then((next) => {
            if (!live) return
            setTeam(next ?? [])
            setTeamError(null)
          })
          .catch((cause) => { if (live) setTeamError(cause) })
        return () => { live = false }
      }, [tab, teamReload])
      // One catalog fetch for the command bar; it is the same read the Library
      // page uses, so the two can never disagree about what is installed.
      React.useEffect(() => {
        let live = true
        Promise.all([queries.skills(), queries.workflows()])
          .then(([skills, playbooks]) => {
            if (!live) return
            setCatalog({ skills: skills?.skills ?? [], playbooks: playbooks ?? [] })
          })
          .catch(() => {})
        return () => { live = false }
      }, [])
      // ⌘K opens the command bar, ⌘J the delegate composer, from anywhere.
      // Both preventDefault so the browser's own shortcuts never fire instead.
      React.useEffect(() => {
        const typing = (target) => target instanceof Element
          && (target.closest('input, textarea, select, [contenteditable="true"]') !== null)
        const handleKeyDown = (event) => {
          // An IME is still composing: `n` or `/` belong to the candidate word,
          // not to the app. Safari reports composition through keyCode 229.
          if (event.isComposing || event.keyCode === 229) return
          // A dialog owns the keyboard. ⌘K used to close the new-task composer
          // (losing the typed intent, bypassing its own discard question) and
          // shortcuts stacked a second dialog on top of the first.
          if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]') !== null) return
          if (event.metaKey || event.ctrlKey) {
            const key = event.key.toLowerCase()
            if (key !== 'k' && key !== 'j') return
            event.preventDefault()
            if (key === 'k') {
              setCreating(false)
              setPaletteOpen((open) => !open)
            } else {
              startCreate()
            }
            return
          }
          // Unmodified shortcuts only fire outside a field: `n` must be a
          // letter in a title, not a stray composer.
          if (event.altKey || typing(event.target)) return
          if (event.key === 'n' || event.key === 'N') {
            event.preventDefault()
            startCreate()
          } else if (event.key === '/') {
            event.preventDefault()
            setCreating(false)
            setPaletteOpen(true)
          }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
      }, [])
      React.useEffect(() => {
        if (tab !== 'library') return undefined
        let live = true
        Promise.all([queries.skills(), queries.workflows()])
          .then(([catalog, playbooks]) => {
            if (!live) return
            setLibrary({
              skills: catalog?.skills ?? [],
              registered: catalog?.registered === true,
              playbooks: playbooks ?? [],
            })
            setLibraryError(null)
          })
          .catch((cause) => { if (live) setLibraryError(cause) })
        return () => { live = false }
      }, [tab, libraryReload])

      // Runtime progress messages carry a manifest stage *title* ("Write the
      // report"), while the store only keeps the stage id. Learn the mapping
      // once so both render as the same Chinese stage name.
      const [, setStageTitlesReady] = React.useState(0)
      React.useEffect(() => {
        queries.workflows().then((list) => {
          for (const workflow of list ?? []) {
            WORKFLOW_TITLE_INDEX.set(normalizeStage(workflow.title), workflow.id)
            for (const stage of workflow.stages ?? []) {
              STAGE_TITLE_INDEX.set(normalizeStage(stage.title), stage.id)
            }
          }
          setStageTitlesReady((value) => value + 1)
        }).catch(() => {})
      }, [])

      React.useEffect(() => { loadDetail(selectedId) }, [selectedId, loadDetail])

      // Runs advance on the host (dispatcher + runtime) without any UI event, so
      // the selected task is polled: otherwise a pending approval, a stage
      // advance, or the end of a run never surfaces in the panel.
      const detailPollFailed = usePolling(async (guard) => {
        const id = selectedIdRef.current
        if (id === null || id === undefined) return null
        await loadDetail(id, guard)
        return null
      }, 2000, true, nextDetailTicket)

      // A poll that failed is a host that stopped answering, not a quiet
      // workspace. One line above the tabs says so while any of them holds
      // it; the red banner stays what it was, the state of a read that did
      // not load.
      const connectionLost = fullPollFailed || overviewPollFailed || itemsPollFailed || detailPollFailed

      const act = React.useCallback(async (fn, message) => {
        setBusy(true)
        setError(null)
        try {
          const result = await fn()
          await refresh()
          if (selectedId) await loadDetail(selectedId)
          // A function message resolves after the work finishes, so summaries
          // that depend on per-item outcomes can state their counts.
          const notice = typeof message === 'function' ? message(result) : message
          if (notice) {
            showNotice(notice)
          }
          return true
        } catch (cause) {
          if (cause?.details?.reason === 'superseded') {
            // A superseded deliverable is the one refusal that changes what
            // the reviewer is looking at: the dialog below switches to the
            // latest version once the task reloads, so the notice says so
            // instead of naming no reason at all.
            showNotice(t('deliverableSuperseded'), 8000, null, {
              tone: 'error',
              detail: String(cause?.message ?? cause),
            })
          } else if (cause.code === 'CONFLICT') {
            // A conflict is several different things — a stale revision, a
            // closed completion gate, a closed task, a refused plan edit — and
            // "someone else changed this" is wrong for most of them. The
            // server says which in `details`; the notice says that.
            const notice = conflictNotice(cause, t)
            showNotice(notice.text, notice.ms, null, { tone: notice.tone, detail: notice.detail })
          } else {
            // The banner belongs to loading, not to a command: it sits at the
            // top of the scrolling page, so a failure from the bottom of a
            // room was invisible, and the next poll cleared it. The header
            // notice stays on screen and keeps the raw cause in its tooltip.
            // A timeout is the one failure the panel knows without the server:
            // the request was abandoned, and the host may still be at work.
            showNotice(cause?.code === 'TIMEOUT' ? t('actionTimedOut') : errorTitle(cause, t), 8000, null, {
              tone: 'error',
              detail: String(cause?.message ?? cause),
            })
          }
          if (selectedId) await loadDetail(selectedId)
          return false
        } finally {
          // Also on the path where the command never answered: `call` gives
          // up on its own deadline, so the buttons cannot stay disabled.
          setBusy(false)
        }
      }, [refresh, loadDetail, selectedId, t, showNotice])

      // Single approval wiring for both the task detail block and 待审查: the
      // detail handles failure through `act`, reviews renders it inline.
      const decideApproval = React.useCallback(async (id, decision, note) => {
        const rejection = { id, decision: 'rejected' }
        if (typeof note === 'string' && note.trim() !== '') rejection.note = note
        const result = decision === 'approved'
          ? await commands.decideApproval({ id, decision: 'approved', execute: true })
          : await commands.decideApproval(rejection)
        await refresh()
        if (selectedIdRef.current !== null && selectedIdRef.current !== undefined) {
          await loadDetail(selectedIdRef.current)
        }
        return result
      }, [refresh, loadDetail])

      // The queue decides on the spot: `act` refreshes both lists, shows the
      // outcome, and turns a stale revision into the conflict notice.
      const reviewTask = React.useCallback(async (item, to) => {
        await act(() => commands.transition({
          id: item.id, to, expectedRevision: item.revision,
        }), to === 'completed' ? t('reviewedPassed') : t('reviewedBack'))
      }, [act])

      // A card always opens inside Work, whether it came from Focus, the board,
      // a project or the inbox. `null` clears the selection and shows the board.
      const openTask = React.useCallback((id) => {
        // A previous task's payload must never be painted under a new title.
        setDetail(null)
        setSelectedId(id)
        setTab('work')
      }, [])
      const clearSelection = React.useCallback(() => { setSelectedId(null); setDetail(null) }, [])
      // 「← 返回工作」 takes the only control the room had with it, so focus
      // fell to <body> and the next Tab started again at the sidebar. The view
      // switch is still on screen when the list comes back, and it says which
      // view is showing — the same anchor the archived scope's back link uses.
      const leaveRoom = React.useCallback(() => {
        restoreViewFocusRef.current = true
        setSelectedId(null)
        setDetail(null)
      }, [])
      React.useEffect(() => {
        if (!restoreViewFocusRef.current || selectedId !== null) return
        restoreViewFocusRef.current = false
        const target = viewButtonRefs.current[workView]
        if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus()
      }, [selectedId, workView])
      const delegate = React.useCallback(async (draft) => {
        await act(async () => {
          // 「交给团队」means start: handing over a brief should not leave a
          // draft waiting for a second click. Ready is the dispatch trigger;
          // acceptance criteria are drafted server-side when omitted.
          const created = await commands.createTask({ ...draft, status: 'ready' })
          setSelectedId(created.id)
          setTab('work')
        }, t('delegateCreated'))
      }, [act])

      // Every palette result opens something that already exists. Work rows
      // carry their state so two similarly named items stay distinguishable,
      // and archived/canceled work is left out: it is history, not a target.
      const paletteEntries = React.useMemo(() => {
        // Nothing is sorted or mapped for a palette nobody has opened.
        if (!paletteOpen) return []
        const entries = []
        // Two tasks can share a title; the project is what tells them apart.
        const projectTitleOf = (id) => (id === 'prj_inbox'
          ? t('inboxTitle')
          : ((projects ?? []).find((project) => project.id === id)?.title ?? ''))
        // Recency is the only order a jump list can predict. The board's own
        // order put a 17 Nov task above one updated on the 19th.
        const paletteWork = (boardItems ?? [])
          .filter((item) => item.status !== 'archived' && item.status !== 'canceled')
          .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
        for (const item of paletteWork) {
          entries.push({
            key: `work-${item.id}`,
            group: 'work',
            groupLabel: t('commandGroupWork'),
            label: item.title,
            detail: [statusLabel(item.status, t), projectTitleOf(item.projectId), shortTime(item.updatedAt, t)]
              .filter((part) => typeof part === 'string' && part !== '').join(' · '),
            action: () => openTask(item.id),
          })
        }
        if (paletteWork.length > PALETTE_BROWSE_CAP) {
          entries.push({
            key: 'more-work',
            group: 'work',
            groupLabel: t('commandGroupWork'),
            label: fmt(t('commandSeeAllWork'), { count: paletteWork.length }),
            detail: '',
            moreFor: 'work',
            action: () => { clearSelection(); selectTab('work') },
          })
        }
        for (const project of projects ?? []) {
          entries.push({
            key: `project-${project.id}`,
            group: 'projects',
            groupLabel: t('commandGroupProjects'),
            label: projectTitle(project, t),
            detail: countLabel(
              (boardItems ?? []).filter((item) => item.projectId === project.id
                && item.status !== 'archived' && item.status !== 'canceled').length,
              'projectWorkCountOne', 'projectWorkCount', t,
            ),
            action: () => { setOpenProjectId(project.id); setTab('projects') },
          })
        }
        for (const skill of catalog.skills ?? []) {
          const handle = skill.name ?? skill.id ?? ''
          // Same name the Library row shows, in the same language. The runtime
          // handle stays searchable through `search`, so both 架构 and architect
          // find the skill — and the row opens its detail card.
          const label = dictLabel(`skillTitle_${handle}`, handle === '' ? t('librarySkills') : handle, t)
          entries.push({
            key: `skill-${skill.id ?? skill.name}`,
            group: 'library',
            groupLabel: t('commandGroupLibrary'),
            label,
            detail: dictLabel(`skillDesc_${handle}`,
              typeof skill.description === 'string' ? skill.description : '', t),
            search: handle === label ? '' : handle,
            action: () => {
              setLibrarySkill(skill.id ?? skill.name ?? null)
              setTab('library')
            },
          })
        }
        for (const playbook of catalog.playbooks ?? []) {
          const title = workflowLabel(playbook.title, t)
          const stages = playbook.stages ?? []
          entries.push({
            key: `playbook-${playbook.id}`,
            group: 'library',
            groupLabel: t('commandGroupLibrary'),
            label: title,
            detail: `${t('libraryPacks')} · ${countLabel(stages.length, 'libraryStagesOne', 'libraryStages', t)}`,
            search: typeof playbook.title === 'string' && playbook.title !== title ? playbook.title : '',
            action: () => setTab('library'),
          })
        }
        const libraryCount = (catalog.skills ?? []).length + (catalog.playbooks ?? []).length
        if (libraryCount > PALETTE_BROWSE_CAP) {
          entries.push({
            key: 'more-library',
            group: 'library',
            groupLabel: t('commandGroupLibrary'),
            label: fmt(t('commandSeeAllLibrary'), { count: libraryCount }),
            detail: '',
            moreFor: 'library',
            action: () => selectTab('library'),
          })
        }
        for (const key of TAB_KEYS) {
          entries.push({
            key: `nav-${key}`,
            group: 'nav',
            groupLabel: t('commandGroupNav'),
            label: t(key),
            current: key === tab,
            action: () => {
              if (key === 'work') clearSelection()
              selectTab(key)
            },
          })
        }
        return entries
      }, [paletteOpen, boardItems, projects, catalog, tab, locale, t, openTask, clearSelection, selectTab])

      // Quick Delegate carries the page's project into the composer; the user
      // can still switch it there, exactly like the Focus composer.
      const contextProjectId = tab === 'projects' && openProjectId !== null
        ? openProjectId
        : ((boardItems ?? []).find((item) => item.id === selectedId)?.projectId ?? '')

      // Two facts about this process that change what every control below can
      // do, so they sit above every tab: another process owns the store (this
      // page only reads), or the stages run on the simulator.
      const banners = settings === null ? [] : [
        settings.process?.mode === 'standby' ? h('div', {
          key: 'standby', className: 'wb-banner wb-banner-warn', role: 'status',
          'data-testid': 'banner-standby',
        }, t('standbyBanner')) : null,
        settings.runtime?.selected === 'local' ? h('div', {
          key: 'simulator', className: 'wb-banner wb-banner-warn', role: 'status',
          'data-testid': 'banner-simulator',
        }, t('simulatorBanner')) : null,
      ].filter((entry) => entry !== null)
      const header = h('header', { className: 'wb-header' },
        h('div', { className: 'wb-brand' },
          h('div', { className: 'wb-mark' }, h(WorkbenchGlyph, { size: 22 })),
          h('div', null,
            h('h1', null, t('title')),
            h('p', null, t('subtitle')))),
        h('div', { className: 'wb-header-actions' },
          notice === null ? null : h('span', {
            className: 'wb-notice',
            'data-tone': noticeTone ?? undefined,
            title: noticeDetail ?? undefined,
            'data-testid': 'notice',
          }, [
            h('span', { key: 'text' }, notice),
            noticeAction === null ? null : h('button', {
              key: 'undo', type: 'button', className: 'wb-link wb-small wb-notice-undo',
              'data-testid': 'notice-undo',
              onClick: () => {
                const run = noticeAction.run
                setNoticeAction(null)
                setNotice(null)
                run()
              },
            }, noticeAction.label),
          ]),
          h(NotificationBell, {
            key: 'notifications',
            feed,
            error: feedError,
            projects,
            t,
            open: feedOpen,
            onRetry: loadFeed,
            onToggle: () => {
              setFeedOpen((value) => !value)
              if (!feedOpen) loadFeed()
            },
            onClose: () => setFeedOpen(false),
            onOpenItem: (id) => { setFeedOpen(false); openTask(id) },
            onRead: async (key) => {
              await commands.notificationRead({ key })
              loadFeed()
              showNotice(t('notificationRead'), 6000, {
                label: t('undo'),
                run: async () => {
                  await commands.notificationRestore({ key })
                  loadFeed()
                  showNotice(t('notificationRestored'))
                },
              })
            },
            onReadAll: async (keys) => {
              for (const key of keys) await commands.notificationRead({ key })
              loadFeed()
              showNotice(t('notificationAllRead'), 6000, {
                label: t('undo'),
                run: async () => {
                  for (const key of keys) await commands.notificationRestore({ key })
                  loadFeed()
                  showNotice(t('notificationRestored'))
                },
              })
            },
            onOpenInbox: () => { setFeedOpen(false); setTab('focus'); setFocusMode('inbox') },
            onSnooze: (key, minutes) => snoozeNotifications([key], minutes),
            onResumeNotice: async (entry) => {
              const subject = entry.subject ?? {}
              try {
                if (subject.type === 'trigger') await commands.resumeTrigger({ id: subject.id })
                else if (subject.type === 'wakeup_rule') await commands.resumeWakeup({ ruleId: subject.id })
                else return
                loadFeed()
                showNotice(t('saved'))
              } catch (error) {
                showNotice(errorTitle(error, t), 6000, null, {
                  tone: 'error', detail: String(error?.message ?? error),
                })
              }
            },
          }),
          h('button', {
            type: 'button', className: 'wb-btn wb-btn-search',
            'data-testid': 'command-open',
            title: t('shortcutHint'),
            'aria-keyshortcuts': 'Meta+K Control+K',
            onClick: () => { setCreating(false); setPaletteOpen(true) },
          }, [
            h('span', { key: 'key', className: 'wb-search-key', 'aria-hidden': 'true' }, '⌘K '),
            h('span', { key: 'label' }, t('commandOpen')),
          ]),
          h('button', {
            type: 'button', className: 'wb-btn', disabled: busy || refreshing,
            'data-testid': 'refresh', 'aria-busy': refreshing ? 'true' : 'false',
            onClick: async () => {
              setRefreshing(true)
              try {
                await refresh()
                if (selectedId) await loadDetail(selectedId)
              } finally {
                setRefreshing(false)
              }
            },
          }, refreshing ? t('refreshing') : t('refresh')),
          h('button', {
            type: 'button', className: 'wb-btn wb-btn-primary',
            'data-testid': 'new-task', title: t('shortcutNewTask'),
            'aria-keyshortcuts': 'Meta+J Control+J', onClick: () => startCreate(),
          }, `+ ${t('newTask')}`)))

      // Settings is a tool drawer, not a place to work: it stays in the tablist
      // for keyboard reach but sits after a flexible gap so the five product
      // areas read as one group.
      const renderTab = (key) => h('button', {
        key,
        type: 'button',
        role: 'tab',
        id: `wb-tab-${key}`,
        // Quiet only while it is not the open tab: an active tab that stayed
        // dimmed read lighter than the inactive ones beside it.
        className: `wb-tab${tab === key ? ' wb-tab-active' : ''}${key === 'settings' && tab !== key ? ' wb-tab-quiet' : ''}`,
        'data-testid': `tab-${key}`,
        ref: (node) => { tabRefs.current[key] = node },
        'aria-selected': tab === key ? 'true' : 'false',
        'aria-controls': TAB_PANEL_ID,
        tabIndex: tab === key ? 0 : -1,
        onClick: () => setTab(key),
      }, t(key))

      const tabBar = h('nav', {
        className: 'wb-tabs',
        role: 'tablist',
        'aria-label': t('navLabel'),
        onKeyDown: onTabKeyDown,
      },
        TAB_KEYS.filter((key) => key !== 'settings').map(renderTab)
          .concat([
            h('span', { key: 'spacer', className: 'wb-tab-spacer', 'aria-hidden': 'true' }),
            renderTab('settings'),
          ]))

      // The latest backup event already carries path/size/at, so the settings
      // page can restore its last-backup line after a reload without a new API.
      const lastBackupEvent = (overview?.recentEvents ?? [])
        .find((event) => event.type === 'workspace.backed_up')
      const lastBackup = lastBackupEvent === undefined ? null : {
        path: lastBackupEvent.payload?.path,
        size: lastBackupEvent.payload?.size,
        at: lastBackupEvent.occurredAt,
      }

      // Team, library and settings each read outside the page-wide refresh, so
      // their failures never reach the banner above. Left alone, a failed read
      // drew the wrong screen: team said nobody had picked up work, the library
      // said the shelf was empty, and settings read a property of `null` and
      // took the whole panel down with it. This is the one shape all three use:
      // say what failed, and offer the same retry the page-level panel offers.
      // `subject` names the section that did not load. Without it every failed
      // read across five tabs read the same bare 「出错了」: no word about what
      // was missing, no hint about whether the data is gone or the connection
      // blipped, and no heading for a screen reader to land on.
      const unavailable = (testid, subject, cause, retry) => h('div', {
        className: 'wb-error-panel', 'data-testid': testid,
      }, [
        h('h2', {
          key: 'title',
          title: cause === null || cause === undefined || cause.message === undefined
            ? undefined
            : String(cause.message),
        }, fmt(t('errorSectionLoad'), { name: subject })),
        h('p', { key: 'text', className: 'wb-muted' }, t('errorRetryHint')),
        h('button', { key: 'retry', type: 'button', className: 'wb-btn', onClick: retry }, t('retry')),
      ])

      // `refresh()` is all-or-nothing: if any of its four reads fails, none of
      // the lists are replaced, so `lastSyncedAt` stays null. That makes it the
      // one honest test for "no list has ever loaded" — and an empty list in
      // that state is a failure wearing an empty state's clothes.
      const neverLoaded = error !== null && lastSyncedAt === null

      // The full-page panel is only for a first load that never produced data.
      // Once data exists, a failed poll keeps the whole shell and shows a
      // banner instead of throwing away the tab, selection, and typed input.
      let body
      if (error !== null && overview === null) {
        // Both exits are on the panel, in the order they cost the user. The
        // profile hint used to be the only sentence here, which sent someone
        // whose store had simply stopped answering to check a setting that was
        // already correct; a reload is the cheaper thing to try and the one
        // that actually brings a restarted host back. Neither helps when the
        // host never admitted this page: then the only fix is to reopen the
        // panel from the address the host printed, and saying so is the whole
        // difference between a dead panel and a fixable one.
        body = error?.code === 'STORE_UNAVAILABLE'
          ? h(StoreRecovery, {
            key: 'store-recovery',
            error,
            t,
            onRetry: () => { setError(null); refresh() },
          })
          : isAuthError(error) || isTokenError(error) || error.code === 'UNAVAILABLE'
          ? h('div', {
            className: 'wb-error-panel',
            'data-testid': isAuthError(error) ? 'panel-auth' : 'panel-token',
          }, [
            h('h2', { key: 'title' }, errorTitle(error, t)),
            h('p', {
              key: 'body',
            }, t(isAuthError(error) ? 'authBody' : isTokenError(error) ? 'tokenBody' : 'errorUnavailableHint')),
            h('p', {
              key: 'detail', className: 'wb-muted wb-small',
              title: error.message === undefined ? undefined : String(error.message),
            }, String(error.message ?? '')),
          ])
          : h('div', { className: 'wb-error-panel', 'data-testid': 'panel-error' }, [
            h('h2', { key: 'title', title: error.message === undefined ? undefined : String(error.message) }, errorTitle(error, t)),
            h('p', { key: 'hint' }, t(error.code === 'UNAVAILABLE' ? 'errorUnavailableHint' : 'errorPanelHint')),
            h('div', { key: 'actions', className: 'wb-error-actions' }, [
              h('button', { key: 'retry', type: 'button', className: 'wb-btn', onClick: () => { setError(null); refresh() } }, t('retry')),
              h('button', {
                key: 'reload', type: 'button', className: 'wb-btn wb-btn-quiet',
                onClick: () => { window.location.reload() },
              }, t('reloadPage')),
            ]),
          ])
      } else if (overview === null) {
        // The first load used to be one centred word on an otherwise empty
        // canvas: on a slow connection the panel sat still for seconds with no
        // sign that anything was coming. Placeholder blocks keep the shape that
        // is about to arrive; the caption underneath still says it in words, so
        // the status region keeps announcing something.
        body = h('div', { className: 'wb-loading wb-loading-skeleton' }, [
          h('div', { key: 'blocks', className: 'wb-skeleton', 'aria-hidden': 'true' }, [
            h('div', { key: 'title', className: 'wb-skeleton-block wb-skeleton-title' }),
            h('div', { key: 'lead', className: 'wb-skeleton-block wb-skeleton-lead' }),
            h('div', { key: 'card', className: 'wb-skeleton-block wb-skeleton-card' }),
            h('div', { key: 'rows', className: 'wb-skeleton-rows' }, [0, 1, 2].map((index) =>
              h('div', { key: index, className: 'wb-skeleton-block wb-skeleton-row' }))),
          ]),
          h('p', {
            key: 'note', className: 'wb-skeleton-note', role: 'status', 'aria-live': 'polite',
          }, t('loading')),
        ])
      } else if (tab === 'focus') {
        body = h(Focus, {
          overview, items: boardItems, projects, settings, t, openTask, decideApproval, act, busy, delegate,
          mode: focusMode, onModeChange: setFocusMode,
          feed, snooze: snoozeNotifications, restore: restoreNotifications,
        })
      } else if (tab === 'work') {
        const selectedItem = (boardItems ?? []).find((item) => item.id === selectedId)
        const openProject = (projects ?? []).find((project) => project.id === selectedItem?.projectId)
        body = neverLoaded
          ? unavailable('work-error', t('work'), error, () => { setError(null); refresh() })
          : selectedId === null
            ? h('div', { className: 'wb-page wb-work' }, [
            h('div', { key: 'bar', className: 'wb-workbar wb-workbar-views' }, [
              h('div', { key: 'titles' }, [
                h('h1', { key: 'h', className: 'wb-page-title' }, t('work')),
                // Same sentence, two verbs: a mouse drags, a finger swipes.
                // The sentence is about columns, and columns exist only in the
                // board view: on 列表 it described columns that were not on
                // screen, and on 计划图 it sat directly above the map's own
                // instructions, so the page opened with two conflicting leads.
                // With nothing on the page the sentence explains a gesture that
                // has no target: a first run opened on "drag a card" above an
                // empty board. The empty state below already says what to do.
                (boardItems ?? []).length === 0
                  ? null
                  : workView === 'board'
                    ? h('p', { key: 'p', className: 'wb-muted' }, [
                      h('span', { key: 'pointer', className: 'wb-lead-pointer' }, t('workLead')),
                      h('span', { key: 'touch', className: 'wb-lead-touch' }, t('workLeadTouch')),
                    ])
                    : workView === 'list'
                      ? h('p', { key: 'p', className: 'wb-muted' }, t('workLeadList'))
                      : null,
              ]),
              h('div', {
                key: 'views', className: 'wb-segmented', role: 'group', 'aria-label': t('workViewMode'),
              }, [
                h('button', {
                  key: 'board', type: 'button', 'data-testid': 'work-view-board',
                  className: `wb-seg${workView === 'board' ? ' wb-seg-active' : ''}`,
                  'aria-pressed': workView === 'board' ? 'true' : 'false',
                  ref: (el) => { viewButtonRefs.current.board = el },
                  onClick: () => { setWorkView('board'); setShowHidden(false) },
                }, t('viewBoard')),
                h('button', {
                  key: 'list', type: 'button', 'data-testid': 'work-view-list',
                  className: `wb-seg${workView === 'list' ? ' wb-seg-active' : ''}`,
                  'aria-pressed': workView === 'list' ? 'true' : 'false',
                  // Leaving and coming back is a fresh look at the list: the
                  // archived scope belongs to the click that asked for it.
                  onClick: () => { setWorkView('list'); setShowHidden(false) },
                  ref: (el) => { listViewRef.current = el; viewButtonRefs.current.list = el },
                }, t('viewList')),
                h('button', {
                  key: 'map', type: 'button', 'data-testid': 'work-view-map',
                  className: `wb-seg${workView === 'map' ? ' wb-seg-active' : ''}`,
                  'aria-pressed': workView === 'map' ? 'true' : 'false',
                  ref: (el) => { viewButtonRefs.current.map = el },
                  onClick: () => { setWorkView('map'); setShowHidden(false) },
                }, t('planMap')),
              ]),
            ]),
            // A list that came back exactly as long as the limit it asked for
            // may be cut off, and the counts everywhere else would be wrong
            // without saying so. The server clamps every list to 500 rows.
            (boardItems ?? []).length < LIST_LIMIT ? null : h('p', {
              key: 'truncated', className: 'wb-muted wb-small',
              'data-testid': 'work-truncated', role: 'status',
            }, fmt(t('listTruncated'), { n: LIST_LIMIT })),
            workView === 'board'
              ? h(Board, {
                key: 'board', items: boardItems, projects, projectFilter, setProjectFilter,
                priorityFilter, setPriorityFilter, needsYouOnly, setNeedsYouOnly,
                t, openTask, act, busy, showNotice, onCreate: () => startCreate(),
                // The hidden count is the only way to reach canceled and
                // archived work, so it opens the list already scoped to them.
                onShowHidden: () => { setShowHidden(true); setNeedsYouOnly(false); setWorkView('list') },
              })
              : workView === 'map'
                ? h(PlanMap, { key: 'map', t, act, busy, openTask })
                : h(WorkList, {
                  key: 'list', items: boardItems, projects, t, openTask,
                  projectFilter, setProjectFilter,
                  priorityFilter, setPriorityFilter, needsYouOnly, setNeedsYouOnly,
                  showHidden,
                  // The back link sits inside the list, so the page owns where
                  // focus goes when that link disappears: back to the view
                  // switcher, which stays put and says what view is showing.
                  onExitHidden: () => { setShowHidden(false); listViewRef.current?.focus() },
                  onShowHidden: () => setShowHidden(true),
                  onCreate: () => startCreate(),
                }),
          ])
          : h('div', { className: 'wb-page wb-room' }, [
            h('div', { key: 'bar', className: 'wb-workbar' }, [
              h('button', {
                key: 'back', type: 'button', className: 'wb-link', 'data-testid': 'work-back',
                onClick: leaveRoom,
              }, `← ${t('roomBack')}`),
              h('span', { key: 'context', className: 'wb-muted wb-small', 'data-testid': 'room-project' },
                openProject === undefined ? '' : projectTitle(openProject, t)),
            ]),
            detail === null
              ? h('p', { key: 'detail-loading', className: 'wb-muted' }, t('loading'))
              : h(TaskDetail, {
                key: 'detail', detail, items: boardItems, projects, t, act, busy, decideApproval,
                showNotice,
                runtime: settings?.runtime ?? null,
              }),
          ])
      } else if (tab === 'projects') {
        const project = (projects ?? []).find((entry) => entry.id === openProjectId)
        body = neverLoaded
          ? unavailable('projects-error', t('projects'), error, () => { setError(null); refresh() })
          : project === undefined
            ? h(ProjectsPage, {
            projects, items: boardItems, t, projectDraft, setProjectDraft,
            onOpen: (id) => setOpenProjectId(id),
            onCreate: (title) => act(async () => {
              await createProject(title)
              setProjectDraft('')
            }, t('projectCreated')),
            busy,
          })
          : h(ProjectHome, {
            project, items: boardItems, t, act, busy, openTask,
            onNewWork: () => startCreate(),
            onBack: () => setOpenProjectId(null),
            onManage: () => {
              setTab('settings')
              // Settings lists the project rows near its foot; land on this
              // project's own controls instead of the top of the page.
              const focusManage = () => {
                const node = document.querySelector(`[data-testid="project-rename-${project.id}"]`)
                if (node === null || typeof node.focus !== 'function') return
                node.focus()
                if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center' })
              }
              if (typeof setTimeout === 'function') {
                setTimeout(focusManage, 120)
                setTimeout(() => {
                  if (document.activeElement === document.body) focusManage()
                }, 700)
              }
            },
          })
      } else if (tab === 'team') {
        body = teamError !== null && team.length === 0
          ? unavailable('team-error', t('team'), teamError, () => setTeamReload((n) => n + 1))
          : h(TeamPage, {
            roster: team, t, openTask, onNewWork: () => startCreate(),
            // A reload that failed over a roster already on screen keeps the
            // roster, and says which list it is: the old one.
            stale: teamError === null ? null : errorTitle(teamError, t),
            onRetry: () => setTeamReload((n) => n + 1),
          })
      } else if (tab === 'library') {
        body = libraryError !== null && library.skills.length === 0 && library.playbooks.length === 0
          ? unavailable('library-error', t('library'), libraryError, () => setLibraryReload((n) => n + 1))
          : h(LibraryPage, {
            library, t, openSkill: librarySkill, onOpenSkill: setLibrarySkill, openTask,
            stale: libraryError === null ? null : errorTitle(libraryError, t),
            onRetry: () => setLibraryReload((n) => n + 1),
            // A skill setting changes what the list rows say, so a saved change
            // reads the catalogue again.
            reload: () => setLibraryReload((n) => n + 1),
          })
      } else if (tab === 'activity') {
        body = h(ActivityPage, { t, openTask })
      } else if (tab === 'analytics') {
        body = h(AnalyticsPage, { t })
      } else if (tab === 'settings') {
        // Settings reads six runtime objects directly; one absent object threw
        // and the panel went blank. A failed read now says so in place, and a
        // read still in flight says it is loading.
        body = settings === null
          ? (error === null
            ? h('div', { className: 'wb-loading', role: 'status', 'aria-live': 'polite' }, t('loading'))
            : unavailable('settings-error', t('settings'), error, () => { setError(null); refresh() }))
          : h(Settings, {
          settings, projects, items: boardItems, t, projectDraft, setProjectDraft, busy,
          locale, onChangeLocale: changeLocale, theme, onThemeChange: setTheme,
          createProject, onOpenTask: openTask,
          openProject: (id) => { setOpenProjectId(id); setTab('projects') },
          backup: async () => {
            const result = await commands.backup()
            refresh().catch(() => {})
            return result
          },
          lastBackup,
          refresh,
        })
      } else {
        // Unreachable with the current TAB_KEYS, but Focus is the safe landing
        // page if a key is ever added before its branch.
        body = h(Focus, {
          overview, items: boardItems, projects, settings, t, openTask, decideApproval, act, busy, delegate,
          mode: focusMode, onModeChange: setFocusMode,
          feed, snooze: snoozeNotifications, restore: restoreNotifications,
        })
      }

      // No role="alert": the dedicated live region above still announces the
      // failure, and the banner must not compete with it.
      // A settings read that never landed already says so in the page itself;
      // a banner above it repeated the same sentence and offered a second
      // retry for the same button. Work and projects say it the same way when
      // their list has never loaded.
      const errorBanner = error === null || overview === null
        || (tab === 'settings' && settings === null)
        || (neverLoaded && (tab === 'work' || tab === 'projects')) ? null
        // A panel the host never admitted has no retry worth offering: the
        // banner says what to do instead of offering a button that cannot work.
        : isAuthError(error) ? h('div', {
          className: 'wb-banner', 'data-testid': 'auth-banner',
        }, [
          h('div', { key: 'body', className: 'wb-banner-body' }, [
            h('strong', { key: 'title' }, t('authTitle')),
            h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('authBody')),
          ]),
        ])
        : h('div', {
        className: 'wb-banner', 'data-testid': 'error-banner',
      }, [
        h('div', { key: 'body', className: 'wb-banner-body' }, [
          h('strong', { key: 'title' }, errorTitle(error, t)),
          h('span', {
            key: 'meta', className: 'wb-muted wb-small', title: error.message,
          }, fmt(t('dataAsOf'), {
            time: lastSyncedAt === null ? '—' : shortTime(lastSyncedAt, t),
          })),
          error.code === undefined
            ? h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('loadingHint'))
            : null,
        ]),
        // The buttons are one group so they wrap as a group: as three separate
        // flex items the narrow banner kept 重试 on the sentence's line and
        // pushed 刷新页面 alone to the next one.
        h('div', { key: 'actions', className: 'wb-banner-actions' }, [
          h('button', {
            key: 'retry', type: 'button', className: 'wb-btn',
            onClick: () => { setError(null); refresh() },
          }, t('retry')),
          // Same second exit as the full-page error state. A host that was
          // restarted underneath the page leaves every retry failing, and the
          // banner is the only thing on screen once data exists — without this
          // the reader had to know to reload the window themselves.
          h('button', {
            key: 'reload', type: 'button', className: 'wb-btn wb-btn-quiet',
            onClick: () => { window.location.reload() },
          }, t('reloadPage')),
          h('button', {
            key: 'dismiss', type: 'button', className: 'wb-btn',
            'aria-label': t('dismiss'), onClick: () => setError(null),
          }, '×'),
        ]),
      ])

      // The panel is its own document region: without `lang` a screen reader
      // pronounces English UI with a Chinese voice (and vice versa).
      const rootLang = t('notifications') === '通知' ? 'zh-CN' : 'en'

      return h('div', { className: 'wb-root', 'data-theme': theme, lang: rootLang },
        h('div', {
          className: 'wb-sr-only',
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
        }, liveNotice),
        h('div', {
          className: 'wb-sr-only',
          role: 'alert',
          'aria-live': 'assertive',
          'aria-atomic': 'true',
        }, liveError),
        header,
        banners.length === 0 ? null : h('div', { key: 'banners', className: 'wb-banners' }, banners),
        connectionLost ? h('div', {
          key: 'connection', className: 'wb-banner wb-banner-warn', role: 'status',
          'data-testid': 'connection-banner',
        }, t('connectionLost')) : null,
        tabBar,
        // `role` replaces the implicit role of the element it sits on, so
        // putting `role="tabpanel"` on <main> left the page with no main
        // landmark at all. The landmark keeps its element; the tab panel is
        // the element inside it.
        h('main', { className: 'wb-main' },
          h('div', {
            className: 'wb-main-panel',
            role: 'tabpanel',
            id: TAB_PANEL_ID,
            'aria-labelledby': `wb-tab-${tab}`,
            tabIndex: 0,
          }, errorBanner, body)),
        paletteOpen ? h(CommandPalette, {
          key: 'palette',
          entries: paletteEntries,
          t,
          onCreate: (seed) => startCreate(seed),
          onClose: () => setPaletteOpen(false),
          onPick: (entry) => {
            setPaletteOpen(false)
            entry.action()
          },
        }) : null,
        creating ? h(CreateTask, {
          key: 'create',
          projects,
          t,
          busy,
          defaultProjectId: contextProjectId,
          defaultTitle: createSeed,
          onClose: () => { setCreating(false); setCreateSeed('') },
          onCreate: (draft) => {
            act(async () => {
              // Create first, then attach the confirmed plan to the record that
              // now exists: a plan revision always points at a real work item.
              // Always create as a draft: the confirmed plan is applied to the
              // row that now exists, and only then does the task move. Creating
              // it ready would let auto-dispatch start a run before the plan
              // revision was attached.
              const created = await commands.createTask({
                title: draft.title,
                objective: draft.objective,
                projectId: draft.projectId,
                type: draft.type,
                priority: draft.priority,
                acceptanceCriteria: draft.acceptanceCriteria,
                scope: draft.scope,
                exclusions: draft.exclusions,
                status: 'draft',
              })
              let current = created
              try {
                if (draft.workflowId !== undefined || draft.planSummary !== null) {
                  const applied = await commands.applyPlan({
                    id: created.id,
                    expectedRevision: created.revision,
                    summary: draft.planSummary ?? undefined,
                    workflowId: draft.workflowId,
                    patch: {
                      objective: draft.objective,
                      scope: draft.scope,
                      exclusions: draft.exclusions,
                      // An empty list means "let the workbench draft them"; it
                      // must not overwrite the criteria the server just wrote.
                      ...(draft.acceptanceCriteria.length === 0
                        ? {}
                        : { acceptanceCriteria: draft.acceptanceCriteria }),
                    },
                  })
                  current = applied.workItem
                }
                // Attachments go on before the task can start: a stage that began
                // without them would already have been given the wrong brief. A
                // file that fails leaves the task a draft with the rest attached,
                // and the notice names what is missing.
                const failed = []
                for (const file of draft.files ?? []) {
                  try {
                    await commands.attachFile({
                      workItemId: created.id,
                      name: file.name,
                      mime: file.type === '' ? undefined : file.type,
                      contentBase64: await fileToBase64(file),
                    })
                  } catch (cause) {
                    failed.push(file.name)
                  }
                }
                const failedSources = []
                for (const source of draft.sources ?? []) {
                  try {
                    await commands.addTaskSource({
                      workItemId: created.id,
                      connector: source.connector,
                      uri: source.uri,
                      title: source.title === '' ? undefined : source.title,
                      note: source.note === '' ? undefined : source.note,
                    })
                  } catch (cause) {
                    failedSources.push(source.title || source.uri)
                  }
                }
                if (failed.length > 0 || failedSources.length > 0) {
                  setCreating(false)
                  setSelectedId(created.id)
                  setTab('work')
                  const reasons = []
                  if (failed.length > 0) {
                    reasons.push(fmt(t('attachFailed'), { names: failed.join(t('listJoin')) }))
                  }
                  if (failedSources.length > 0) {
                    reasons.push(fmt(t('sourceAttachFailed'), { names: failedSources.join(t('listJoin')) }))
                  }
                  showNotice(reasons.join(' '), 10000, null, {
                    tone: 'error',
                  })
                  return false
                }
                if (draft.start) {
                  // Ready is the dispatch trigger: the server queues the task
                  // itself. Only a surface with auto-dispatch turned off answers
                  // with a task that is still ready, and that one needs the
                  // explicit move the dispatcher reacts to.
                  const moved = await commands.transition({
                    id: current.id, to: 'ready', expectedRevision: current.revision,
                  })
                  if (moved.status === 'ready') {
                    await commands.transition({
                      id: moved.id, to: 'queued', expectedRevision: moved.revision,
                    })
                  }
                }
              } catch (cause) {
                // The task exists now. A failure after this point used to leave
                // a draft nobody could find while the dialog stayed open, so
                // the next click created a second one. Close the dialog, open
                // the draft, and say what failed.
                setCreating(false)
                setSelectedId(created.id)
                setTab('work')
                showNotice(fmt(t('draftKeptAfterFailure'), { title: created.title }), 10000, null, {
                  tone: 'error',
                  detail: String(cause?.message ?? cause),
                })
                return false
              }
              setCreating(false)
              setSelectedId(created.id)
              setTab('work')
              return true
            }, (created) => (created === false ? null : t('taskCreated')))
          },
        }) : null,
        tokenPrompt.needed ? h(TokenDialog, {
          key: 'token',
          t,
          rejected: tokenPrompt.rejected,
          onConfirm: confirmToken,
        }) : null)
    }

    // `apply` rebinds this to the live translate function. Components call it
    // directly, so a locale switch is reflected without prop drilling and
    // without a provider that the page itself would sit outside of.
