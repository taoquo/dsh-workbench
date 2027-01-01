    // ── page ───────────────────────────────────────────────────────────────

    // Primary navigation follows the product IA: Focus / Work / Projects /
    // Team / Library. Settings stays a tab for keyboard reachability but is
    // rendered apart from the working entries.
    const TAB_KEYS = ['focus', 'work', 'projects', 'team', 'library', 'activity', 'analytics', 'settings']
    const TAB_PANEL_ID = 'wb-tabpanel'
    // The team page's role record: the cards point at it with aria-controls,
    // and its heading is the focus target when the record opens.
    const TEAM_DETAIL_ID = 'wb-team-detail'

    // Live-region text must change even when two identical messages arrive in
    // a row: empty the region now, fill it on the next tick so assistive tech
    // observes a transition instead of a silent identical update.
    function useLiveMessage(value) {
      const [message, setMessage] = React.useState('')
      React.useEffect(() => {
        setMessage('')
        const next = value === null || value === undefined ? '' : String(value)
        if (next === '') return undefined
        const timer = setTimeout(() => setMessage(next), 0)
        return () => clearTimeout(timer)
      }, [value])
      return message
    }

    // Every read the panel makes takes a ticket, and only the answer that still
    // holds the newest ticket is written. Four polls and a manual refresh
    // write the same state at four different cadences, so without this a slow
    // response that lands after a newer one repaints the panel with the older
    // payload. The counter is a ref, so taking a ticket never re-renders.
    function useRequestSeq() {
      const seq = React.useRef(0)
      return React.useCallback(() => {
        seq.current += 1
        const ticket = seq.current
        return { ticket, isCurrent: () => seq.current === ticket }
      }, [])
    }

    // How long a poll waits for an answer before it lets the next tick ask
    // anyway. Long enough that a slow host is never asked twice at once,
    // short enough that one request that never answers cannot stop the poll.
    const POLL_STACK_LIMIT_MS = 15000

    // One timer, one cadence, one sequence. `task` is asked for a *writer*
    // rather than writing itself: the poll decides whether the answer is still
    // the newest one and only then runs it, so an old payload cannot land on
    // top of a fresh one. A tick that fails keeps the last good value, and a
    // hidden tab does not ask at all.
    //
    // `nextTicket` lets a caller share its own sequence with the poll, so a
    // tick and that caller's manual refresh can never overwrite each other.
    //
    // The hook answers whether its last tick failed. A rejection used to be
    // swallowed, which made a lost connection look exactly like a quiet
    // workspace; the page shows one status line while any poll holds it.
    function usePolling(task, intervalMs, enabled = true, nextTicket = null) {
      const ownTicket = useRequestSeq()
      const takeTicket = nextTicket ?? ownTicket
      const [failed, setFailed] = React.useState(false)
      const taskRef = React.useRef(task)
      taskRef.current = task
      React.useEffect(() => {
        // A poll that is not running has no last tick to report.
        if (!enabled) {
          setFailed(false)
          return undefined
        }
        let live = true
        // A tick whose answer has not arrived is not asked again. On a slow
        // host the requests used to pile up, one per interval, each holding
        // a connection and a ticket, and every answer but the last was
        // dropped. The wait is bounded: past the limit the ticks overlap
        // again, and the ticket is what keeps the older answer from landing.
        let pendingSince = null
        const tick = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          if (pendingSince !== null && Date.now() - pendingSince < POLL_STACK_LIMIT_MS) return
          const guard = takeTicket()
          const startedAt = Date.now()
          pendingSince = startedAt
          Promise.resolve()
            .then(() => taskRef.current(guard))
            .then((write) => {
              // The ticket is checked here as well as inside the writer, so a
              // task that forgets to check cannot paint a stale payload.
              if (live && guard.isCurrent() && typeof write === 'function') write()
              // An answer, even one too old to paint, means the host is
              // answering again.
              if (live) setFailed(false)
            })
            .catch(() => {
              // A failed poll keeps what the panel already shows, and now
              // says that it failed.
              if (live) setFailed(true)
            })
            .finally(() => { if (pendingSince === startedAt) pendingSince = null })
        }
        const timer = setInterval(tick, intervalMs)
        return () => { live = false; clearInterval(timer) }
      }, [intervalMs, enabled, takeTicket])
      return failed
    }

    // One dialog contract for the whole panel: Tab cycles inside the layer,
    // Escape closes only the topmost one, and focus goes back to the control
    // that opened it — or, when confirming removed that control, to the
    // nearest stable one instead of <body>.
    //
    // `confirmedRef` is the caller's record of which button closed the dialog:
    // a confirmed row is often still mounted when the dialog unmounts and only
    // disappears once the request resolves, so the restore is retried briefly.
    function useDialog({ onClose, openerSelector, fallbackSelector, confirmedRef = null }) {
      const backdropRef = React.useRef(null)
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      React.useEffect(() => {
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          // Only the topmost dialog closes: two stacked layers must not both
          // disappear on one Escape.
          const layers = document.querySelectorAll('.wb-modal-backdrop')
          if (layers.length > 0 && layers[layers.length - 1] !== backdropRef.current) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        const restore = () => {
          const opener = openerSelector === undefined ? null : document.querySelector(openerSelector)
          const fallback = fallbackSelector === undefined ? null : document.querySelector(fallbackSelector)
          const target = opener ?? fallback
          if (target === null || target.isConnected !== true) return
          if (typeof target.focus === 'function') target.focus({ preventScroll: true })
        }
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          // Cancel returns to the control that opened the dialog. Confirm may
          // remove that control (a deleted row, a decided approval); then focus
          // falls to the nearest stable control instead of <body>, where a
          // keyboard user would have to start the page over.
          restore()
          if (confirmedRef !== null && confirmedRef.current === true && fallbackSelector !== undefined) {
            [250, 600, 1000].forEach((delay) => {
              setTimeout(() => { if (document.activeElement === document.body) restore() }, delay)
            })
          }
        }
      }, [openerSelector, fallbackSelector, confirmedRef])
      return { backdropRef, modalRef, onKeyDown: trapDialogTab }
    }

    // The page's four read models behind one sequence. The loaders are what the
    // polls schedule and `refresh` is what a command calls. A poll answer that
    // started before a command cannot land on top of what the command did: it
    // holds an older ticket of the shared sequence, and is dropped. The other
    // direction is the one that used to lose data: a poll tick that fired
    // while a command's refresh was in flight took a newer ticket, and the
    // refresh's write was dropped without a word, so the command reported
    // success over a list that never changed. `refresh` therefore waits on a
    // ticket of a second sequence, which no poll shares, and reports whether
    // its write landed.
    function useWorkbenchData() {
      const [overview, setOverview] = React.useState(null)
      const [items, setItems] = React.useState([])
      const [projects, setProjects] = React.useState([])
      const [settings, setSettings] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [lastSyncedAt, setLastSyncedAt] = React.useState(null)
      const nextTicket = useRequestSeq()
      const nextManualTicket = useRequestSeq()

      // Ask for every status once, then derive both views from it: `items` is
      // the live list Settings reads and keeps archived rows, so a project's
      // history still resolves by id. The writer says whether it painted.
      const loadAll = React.useCallback(async (guard) => {
        try {
          const [nextOverview, allItems, nextProjects, nextSettings] = await Promise.all([
            queries.overview(),
            queries.workItems('all'),
            queries.projects(),
            queries.settings(),
          ])
          return () => {
            if (!guard.isCurrent()) return false
            setOverview(nextOverview)
            setItems(allItems)
            setProjects(nextProjects)
            setSettings(nextSettings)
            setLastSyncedAt(new Date().toISOString())
            setError(null)
            return true
          }
        } catch (cause) {
          // A load that failed is a rejection. A poll reports it as a lost
          // connection and keeps the last good payload; `refresh` shows it as
          // the page's error. A poll that swallowed it used to paint the
          // "the plugin is not enabled" banner for a blip, while the status
          // line said the connection was lost.
          throw cause
        }
      }, [])

      // Two tickets, two jobs. The shared one is taken so a poll answer that is
      // already on its way is stale by the time it arrives; the write itself
      // waits on the manual one, which no poll takes from. A poll that asks
      // after this refresh and answers before it can therefore be repainted
      // by a read that is a moment older — both were made after the command,
      // and the next tick corrects it — but it can no longer cancel the write.
      // Only a later manual refresh can overtake this one, and that one read
      // more recently.
      const refresh = React.useCallback(async () => {
        nextTicket()
        try {
          const write = await loadAll(nextManualTicket())
          return write()
        } catch (cause) {
          // A refresh that failed is the page's error, and the next good poll
          // clears it.
          setError(cause)
          return false
        }
      }, [loadAll, nextManualTicket, nextTicket])

      // Overview-only poll: runs advance on the host every ~1.5s, so the 10s
      // full refresh leaves 进行中/待审批 stale. This touches nothing but the
      // overview payload — no items/projects/settings reload, no
      // selection/tab/filter/scroll reset.
      const loadOverview = React.useCallback(async (guard) => {
        const next = await queries.overview()
        return () => { if (guard.isCurrent()) setOverview(next) }
      }, [])

      // Board/reviews poll: a card must move to its new column when the run
      // does, and an approval row must be able to name the task it belongs to
      // (titles come from this list, approvals from the 2s overview poll).
      const loadItems = React.useCallback(async (guard) => {
        const next = await queries.workItems('all')
        return () => { if (guard.isCurrent()) setItems(next) }
      }, [])

      return {
        overview, items, projects, settings, error, setError, lastSyncedAt,
        refresh, loadAll, loadOverview, loadItems, nextTicket,
      }
    }

