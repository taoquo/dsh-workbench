    const AUTONOMY_LABELS = {
      manual: 'autonomousGuided',
      assisted: 'autonomousBalanced',
      bounded_auto: 'autonomousIndependent',
    }

    const BOARD_COLUMNS = [
      { id: 'ready', labelKey: 'boardColReady', statuses: ['draft', 'ready'] },
      { id: 'progress', labelKey: 'boardColProgress', statuses: ['queued', 'in_progress'] },
      { id: 'waiting', labelKey: 'boardColWaiting', statuses: ['awaiting_input', 'blocked'] },
      { id: 'review', labelKey: 'boardColReview', statuses: ['awaiting_review'] },
      { id: 'done', labelKey: 'boardColDone', statuses: ['completed'] },
    ]

    // One empty state for every list: a title, a sentence that says how the
    // list fills up, and the action that fills it. A bare "Nothing here" is a
    // dead end on a fresh workspace.
    /**
     * Tab must not walk out of a dialog onto the page the backdrop covers.
     * Dialogs that focus a field on open get this from the browser; the bare
     * confirms have no field, so they cycle between their own buttons.
     */
    function trapDialogTab(event) {
      if (event.key !== 'Tab') return
      const selector = '[role="dialog"], [role="alertdialog"]'
      const current = event.currentTarget
      // The handler sits on the backdrop for a dialog with a field, and on the
      // dialog itself for a bare confirm. `querySelector` never matches the
      // element it is called on, so a confirm — which is its own handler —
      // was not found, and Tab walked out onto the page behind it.
      const root = typeof current.matches === 'function' && current.matches(selector)
        ? current
        : current.querySelector(selector)
      if (root === null || root === undefined) return
      const focusable = Array.from(root.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      const outside = !root.contains(active)
      if (event.shiftKey) {
        if (active === first || outside) { event.preventDefault(); last.focus() }
      } else if (active === last || outside) { event.preventDefault(); first.focus() }
    }

    function EmptyState({ title, body, action, testid }) {
      return h('div', { className: 'wb-empty-state', 'data-testid': testid }, [
        h('strong', { key: 'title' }, title),
        body === undefined || body === null || body === ''
          ? null
          : h('p', { key: 'body' }, body),
        action === undefined || action === null ? null : h('div', { key: 'action' }, action),
      ])
    }

    // Tells CSS which edges of a horizontally scrolling strip still hide
    // something: `data-edges` is none / start / end / both. A zero-range
    // scroll timeline would keep painting a fade with nothing behind it, so
    // the panel measures instead. Used by the board's lanes and the project's
    // tab strip; the guard makes it safe to call from a ref on every render.
    function trackScrollEdges(node) {
      if (node === null || node === undefined || node.__wbEdges === true) return undefined
      node.__wbEdges = true
      const sync = () => {
        const max = node.scrollWidth - node.clientWidth
        const atStart = node.scrollLeft <= 2
        const atEnd = node.scrollLeft >= max - 2
        const edges = max <= 1 ? 'none' : atStart ? 'end' : atEnd ? 'start' : 'both'
        if (node.getAttribute('data-edges') !== edges) node.setAttribute('data-edges', edges)
      }
      sync()
      const observer = new ResizeObserver(sync)
      const watch = () => {
        observer.disconnect()
        observer.observe(node)
        for (const child of Array.from(node.children)) observer.observe(child)
      }
      watch()
      const mutations = new MutationObserver(() => { watch(); sync() })
      mutations.observe(node, { childList: true })
      node.addEventListener('scroll', sync, { passive: true })
      window.addEventListener('resize', sync)
      // Nothing ever removed the two observers and the two listeners this
      // attaches, so every mount of the board (and of a project's tab strip)
      // left a set behind that kept measuring a detached node. The caller owns
      // the returned function; `useScrollEdges` calls it when the ref goes away.
      return () => {
        observer.disconnect()
        mutations.disconnect()
        node.removeEventListener('scroll', sync)
        window.removeEventListener('resize', sync)
        delete node.__wbEdges
      }
    }

    // The ref callback every scrolling strip uses. One strip, one release: a
    // grouped board gives the same callback to every lane, and a single slot
    // released the lane before the last one as soon as the next was attached.
    // The releases are all called from an unmount effect, so the cleanup runs
    // on the React versions that ignore a ref's return value as well as on
    // the ones that honour it.
    function useScrollEdges() {
      const attached = React.useRef(new Map())
      React.useEffect(() => () => {
        for (const release of attached.current.values()) release()
        attached.current.clear()
      }, [])
      return React.useCallback((node) => {
        if (node === null || node === undefined) return undefined
        const release = trackScrollEdges(node)
        if (typeof release !== 'function') return undefined
        attached.current.set(node, release)
        return () => {
          if (attached.current.get(node) === release) attached.current.delete(node)
          release()
        }
      }, [])
    }

    function Board({ items, projects, projectFilter, setProjectFilter,
      priorityFilter, setPriorityFilter, needsYouOnly, setNeedsYouOnly,
      t, openTask, act, busy, showNotice, onCreate, onShowHidden }) {
      const columns = BOARD_COLUMNS
      // Five product columns always fit, and an empty column is itself the
      // information ("nothing is waiting"). Narrow viewports scroll instead.
      const [showEmpty, setShowEmpty] = React.useState(true)
      // Per-column collapse state; a collapsed column keeps its head (status and
      // count) so the board still reads as a whole.
      const [collapsed, setCollapsed] = React.useState({})
      // Drag state: `draggingId` is the card being moved, `dropColumn` is the
      // one column currently accepting it (used only for the highlight).
      const [draggingId, setDraggingId] = React.useState(null)
      const [dropColumn, setDropColumn] = React.useState(null)
      const [dropLane, setDropLane] = React.useState(null)
      // The product attention marker is orthogonal to status: the filter keeps
      // the board usable as an attention queue without inventing a column.
      // Its state is owned by the page so the list view shares it.
      // One-step undo for a drag or a move-menu change. A move that the state
      // machine cannot reverse is not offered as undoable at all.
      const [lastMove, setLastMove] = React.useState(null)
      // Canceling or archiving cannot be undone from the board (the reverse
      // transition does not exist), so those targets ask once before writing.
      const [confirmMove, setConfirmMove] = React.useState(null)
      // A dialog that opens takes focus; closing it has to give the focus
      // back to the control that opened it, or the keyboard is left on <body>
      // with no way to tell where it is. The opener is recorded where the
      // dialog is summoned: by the time the dialog mounts, its autoFocus has
      // already moved focus to its own first button.
      const returnFocusRef = React.useRef(null)
      const confirmOpen = confirmMove !== null
      React.useEffect(() => {
        if (confirmOpen) return undefined
        const target = returnFocusRef.current
        returnFocusRef.current = null
        if (target !== null && typeof target.focus === 'function' && document.contains(target)) target.focus()
        return undefined
      }, [confirmOpen])
      // Runs are extra context per card, read through the same store the room
      // uses: a run is fetched once per tick however many cards and panels
      // show it. Only a card whose task is in progress has a run that is still
      // advancing; a finished run is read once.
      const activeRunIds = (items ?? [])
        .map((item) => item.activeWorkflowRunId)
        .filter((id) => id !== null && id !== undefined)
      const liveRunIds = (items ?? [])
        .filter((item) => item.status === 'in_progress'
          && item.activeWorkflowRunId !== null && item.activeWorkflowRunId !== undefined)
        .map((item) => item.activeWorkflowRunId)
      const runs = useRunSummaries(activeRunIds, liveRunIds)

      // Prefer the live stage, then the most recently finished one, then the
      // next one that has not started. Runs that never exposed a stage simply
      // render the status line on their own.
      const stageFor = (run) => {
        const stages = run?.stages ?? []
        if (stages.length === 0) return null
        const running = stages.find((stage) => stage.status === 'running')
        const completed = [...stages].reverse().find((stage) => stage.status === 'completed')
        const pending = stages.find((stage) => stage.status === 'pending')
        const stage = running ?? completed ?? pending
        if (stage === undefined) return null
        return { stage, index: stages.indexOf(stage) }
      }

      // A strip that scrolls sideways says so with a fade on the edge that
      // still has content behind it, and stays clean when everything fits.
      // Only the panel can know which: a scroll-driven CSS animation keeps
      // painting its first frame when there is nothing to scroll. Shared by
      // the board's lanes and the project's tab strip.
      const trackEdges = useScrollEdges()

      const allItems = items ?? []
      // An empty board still has to run every hook below. This used to return
      // here, and the hooks for density, saved views and selection sat after
      // the return: a board that went from empty to one card (the first task
      // ever created, or data arriving after a failed load) rendered hooks it
      // had not rendered a moment before, and React tore the panel down. The
      // empty state is chosen after the hooks now.
      const emptyBoard = allItems.length === 0
      // Project scoping happens here rather than on the server: `boardItems`
      // stays the full list so the project selector can switch instantly.
      // Priority and Needs-you narrow the columns further without changing what
      // the project itself contains, so the hidden-history count stays honest.
      const needsYou = (item) => item.status === 'awaiting_input'
        || item.status === 'blocked' || item.status === 'awaiting_review'
      const projectScoped = allItems.filter((item) => projectFilter === 'all' || item.projectId === projectFilter)
      const scoped = projectScoped.filter((item) => (priorityFilter === 'all' || item.priority === priorityFilter)
        && (!needsYouOnly || needsYou(item)))
      const filtersActive = projectFilter !== 'all' || priorityFilter !== 'all' || needsYouOnly
      const clearFilters = () => {
        setProjectFilter('all')
        setPriorityFilter('all')
        setNeedsYouOnly(false)
        setActiveViewId('')
      }
      const columnOf = (status) => columns.find((column) => column.statuses.includes(status)) ?? null
      const populated = new Set(scoped.map((item) => columnOf(item.status)?.id).filter(Boolean))
      const emptyCount = columns.filter((column) => !populated.has(column.id)).length
      const visibleColumns = showEmpty ? columns : columns.filter((column) => populated.has(column.id))
      const canMove = (from, to) => (BOARD_TRANSITIONS[from] ?? []).includes(to)
      // "Completed" is the one move the state machine allows on paper and the
      // completion gate refuses in fact. Each row carries the server's own
      // answer for the gate, so the board offers the move only when it would
      // go through.
      const canMoveItem = (item, to) => canMove(item.status, to)
        && (to !== 'completed' || item.completion?.ok === true)
      // A column is a drop target when it owns at least one status the card can
      // legally reach; the first such status is the one the drop commits.
      const targetStatusFor = (item, column) => column.statuses.find((status) => canMoveItem(item, status)) ?? null
      const draggedItem = () => (draggingId === null
        ? null
        : (allItems.find((item) => item.id === draggingId) ?? null))
      const endDrag = () => { setDraggingId(null); setDropColumn(null); setDropLane(null) }
      const commitMove = async (item, to) => {
        setLastMove(null)
        await act(async () => {
          // Only a confirmed move becomes undoable: the state machine decides,
          // not the drag, and a rejected drop leaves nothing to undo.
          const moved = await commands.transition({ id: item.id, to, expectedRevision: item.revision })
          if (moved !== null && moved !== undefined) {
            setLastMove({ kind: 'status', id: item.id, from: item.status, to })
          }
        }, fmt(t('taskMoved'), { to: statusLabel(to, t) }))
      }
      const move = async (item, to) => {
        if (busy || item === null || item === undefined || !canMoveItem(item, to)) return
        if (to === 'canceled' || to === 'archived') {
          returnFocusRef.current = document.activeElement
          setConfirmMove({ item, to })
          return
        }
        await commitMove(item, to)
      }
      const setDragging = (event, item) => {
        if (busy) {
          event.preventDefault()
          return
        }
        const data = event.dataTransfer
        if (data !== null && data !== undefined) {
          data.setData('text/plain', item.id)
          data.effectAllowed = 'move'
        }
        setDraggingId(item.id)
      }
      const onColumnDragOver = (event, column) => {
        const item = draggedItem()
        if (busy || item === null || targetStatusFor(item, column) === null) return
        event.preventDefault()
        const data = event.dataTransfer
        if (data !== null && data !== undefined) data.dropEffect = 'move'
        if (dropColumn !== column.id) setDropColumn(column.id)
      }
      const onColumnDragLeave = (event, column) => {
        // Moving between children fires leave on the section; only a real exit
        // may clear the highlight.
        if (event.currentTarget.contains(event.relatedTarget)) return
        if (dropColumn === column.id) setDropColumn(null)
      }
      const onColumnDrop = (event, column) => {
        event.preventDefault()
        const data = event.dataTransfer
        const transferred = data === null || data === undefined
          ? ''
          : data.getData('text/plain')
        const id = transferred === '' ? draggingId : transferred
        endDrag()
        if (id === null || id === undefined) return
        const item = allItems.find((entry) => entry.id === id) ?? null
        if (item === null) return
        const to = targetStatusFor(item, column)
        if (to === null) return
        move(item, to)
      }
      const hiddenCount = projectScoped.filter((item) => columnOf(item.status) === null).length
      // Undo is offered only while the reverse transition is still legal; after
      // that the move is part of the work's history, not a mis-click.
      const undoCurrent = lastMove === null
        ? null
        : (allItems.find((item) => item.id === lastMove.id) ?? null)
      const undoable = undoCurrent !== null && lastMove !== null && (
        lastMove.kind === 'project'
          ? (undoCurrent.projectId ?? null) === lastMove.to
          : lastMove.kind === 'agent'
            ? (undoCurrent.agentProfile ?? null) === lastMove.to
            : canMove(undoCurrent.status, lastMove.from))
      const undoMove = async () => {
        if (!undoable || lastMove === null || undoCurrent === null) return
        const target = lastMove
        setLastMove(null)
        await act(async () => {
          // The board does not poll, so `undoCurrent` can be older than the
          // server: a queued task may already be running. Read the live row
          // before writing and say so instead of surfacing a raw conflict.
          const detail = await queries.workItem(target.id)
          // /queries/work-item answers the whole task detail; the fields a
          // move checks (status, revision, projectId, agentProfile) live on
          // its workItem, not on the wrapper.
          const fresh = detail?.workItem ?? null
          if (target.kind === 'project') {
            if (fresh === null || fresh === undefined || (fresh.projectId ?? null) !== target.to) {
              showNotice(t('boardUndoExpired'), 4000)
              return false
            }
            await commands.updateTask({
              id: target.id, expectedRevision: fresh.revision, patch: { projectId: target.from },
            })
            return true
          }
          if (target.kind === 'agent') {
            if (fresh === null || fresh === undefined || (fresh.agentProfile ?? null) !== target.to) {
              showNotice(t('boardUndoExpired'), 4000)
              return false
            }
            await commands.reassignWorkstream({
              id: target.id, expectedRevision: fresh.revision, agentProfile: target.from,
            })
            return true
          }
          if (fresh === null || fresh === undefined || !canMove(fresh.status, target.from)) {
            showNotice(t('boardUndoExpired'), 4000)
            return false
          }
          await commands.transition({
            id: target.id, to: target.from, expectedRevision: fresh.revision,
          })
          return true
        }, (undone) => (undone === true ? t('boardUndone') : null))
      }

      // ── reader preferences: density, swimlanes, saved views ──────────────
      const [density, setDensity] = React.useState(() => {
        try {
          const stored = window.localStorage.getItem('wb-board-density')
          return stored === 'compact' ? 'compact' : 'comfortable'
        } catch {
          return 'comfortable'
        }
      })
      React.useEffect(() => {
        try { window.localStorage.setItem('wb-board-density', density) } catch { /* private mode */ }
      }, [density])
      const [groupBy, setGroupBy] = React.useState('none')
      // The Agent swimlanes are the roster's roles, including the empty ones:
      // an empty role lane is a drop target, not an absence.
      const [agentProfiles, setAgentProfiles] = React.useState([])
      React.useEffect(() => {
        let live = true
        queries.workflows()
          .then((definitions) => {
            if (!live) return
            const profiles = []
            for (const definition of definitions ?? []) {
              for (const stage of definition.stages ?? []) {
                if (typeof stage.agentProfile === 'string' && stage.agentProfile !== ''
                  && !profiles.includes(stage.agentProfile)) profiles.push(stage.agentProfile)
              }
            }
            setAgentProfiles(profiles)
          })
          .catch(() => {})
        return () => { live = false }
      }, [])
      const [savedViews, setSavedViews] = React.useState([])
      const [activeViewId, setActiveViewId] = React.useState('')
      const [namingView, setNamingView] = React.useState(false)
      const [viewName, setViewName] = React.useState('')
      const [confirmViewDelete, setConfirmViewDelete] = React.useState(false)
      // Grouping, density, saved views and selection are configuration, not
      // filters a reader touches every visit. Collapsing them behind one
      // disclosure keeps the toolbar to the three filters that run the board.
      const [viewOptionsOpen, setViewOptionsOpen] = React.useState(false)
      React.useEffect(() => {
        let live = true
        queries.savedViews()
          .then((list) => { if (live) setSavedViews(list ?? []) })
          .catch(() => {})
        return () => { live = false }
      }, [])
      const currentFilter = {
        projectId: projectFilter === 'all' ? undefined : projectFilter,
        priority: priorityFilter === 'all' ? undefined : priorityFilter,
        needsYou: needsYouOnly ? true : undefined,
        groupBy: groupBy === 'none' ? undefined : groupBy,
        density: density === 'comfortable' ? undefined : density,
      }
      const applyView = (id) => {
        const view = savedViews.find((entry) => entry.id === id)
        if (view === undefined) return
        const filter = view.filter ?? {}
        setProjectFilter(filter.projectId ?? 'all')
        setPriorityFilter(filter.priority ?? 'all')
        setNeedsYouOnly(filter.needsYou === true)
        setGroupBy(filter.groupBy ?? 'none')
        setDensity(filter.density === 'compact' ? 'compact' : 'comfortable')
        setActiveViewId(id)
        showNotice(fmt(t('viewApplied'), { name: view.name }))
      }
      const saveCurrentView = async () => {
        const name = viewName.trim()
        if (name === '') return
        await act(async () => {
          const created = await commands.createSavedView({ name, filter: currentFilter })
          setSavedViews((previous) => [created, ...previous])
          setActiveViewId(created.id)
          setNamingView(false)
          setViewName('')
        }, t('viewSaved'))
      }
      const deleteActiveView = async () => {
        if (activeViewId === '') return
        await act(async () => {
          await commands.deleteSavedView({ id: activeViewId })
          setSavedViews((previous) => previous.filter((entry) => entry.id !== activeViewId))
          setActiveViewId('')
        }, t('viewDeleted'))
      }

      // ── same-column order and batch selection ────────────────────────────
      const [selected, setSelected] = React.useState({})
      const [selectMode, setSelectMode] = React.useState(false)
      const [dropIndex, setDropIndex] = React.useState(null)
      const selectedIds = Object.keys(selected).filter((id) => selected[id] === true)
      // Batch archive only touches the selected cards whose state can reach it;
      // the confirmation must state that same number, not the whole selection.
      const archivable = allItems.filter((item) => selected[item.id] === true
        && (BOARD_TRANSITIONS[item.status] ?? []).includes('archived'))
      // Same for "move to ready": the label already carries the count, so a
      // selection none of whose cards can move shows a disabled (0) instead of
      // a live button that silently does nothing.
      const readyable = allItems.filter((item) => selected[item.id] === true
        && (BOARD_TRANSITIONS[item.status] ?? []).includes('ready'))
      const toggleSelected = (id) => setSelected((previous) => ({ ...previous, [id]: !previous[id] }))
      const reorderTo = async (item, targetIndex) => {
        if (busy || item === null) return
        await act(() => commands.reorder({
          id: item.id, targetIndex, status: item.status, expectedRevision: item.revision,
        }), t('saved'))
      }
      const batchRun = async (target) => {
        const chosen = allItems.filter((item) => selected[item.id] === true)
        let done = 0
        // A card whose transition was refused used to vanish from the report:
        // the count said how many moved and the rest were silently dropped,
        // with the selection cleared so there was nothing left to retry. The
        // failures are named, and they stay selected.
        const failed = []
        await act(async () => {
          for (const item of chosen) {
            if (!(BOARD_TRANSITIONS[item.status] ?? []).includes(target)) continue
            try {
              await commands.transition({ id: item.id, to: target, expectedRevision: item.revision })
              done += 1
            } catch (cause) {
              failed.push({ id: item.id, title: item.title, cause })
            }
          }
          setSelected(Object.fromEntries(failed.map((entry) => [entry.id, true])))
          return { done, failed }
        }, (result) => {
          const outcome = result ?? { done, failed }
          if (outcome.failed.length === 0) return fmt(t('batchDone'), { count: outcome.done })
          return fmt(t('batchFailedSome'), {
            done: outcome.done,
            failed: outcome.failed.length,
            names: outcome.failed.map((entry) => entry.title ?? entry.id).join(t('listJoin')),
          })
        })
      }

      // A swimlane repeats the same five columns per group; `none` is the
      // ordinary single board so the code path stays identical. The lane's key
      // is the group's id, not its label: two projects may share a title, and
      // keying on the title merged their lanes and handed React two children
      // with the same key.
      const agentLane = (profile) => (profile === null || profile === undefined
        ? { key: 'agent:none', label: t('boardUnassigned'), profile: null }
        : { key: `agent:${profile}`, label: roleLabel(profile, t), profile })
      const laneOf = (item) => {
        if (groupBy === 'project') {
          const project = (projects ?? []).find((entry) => entry.id === item.projectId)
          return project === undefined
            ? { key: 'project:none', label: t('projectAll'), projectId: null }
            : { key: `project:${project.id}`, label: projectTitle(project, t), projectId: project.id }
        }
        if (groupBy === 'priority') {
          return { key: `priority:${item.priority}`, label: localeRef(`priority_${item.priority}`) }
        }
        if (groupBy === 'agent') return agentLane(item.agentProfile ?? null)
        return null
      }
      const lanes = []
      if (groupBy === 'none') {
        lanes.push({ key: 'all', label: null, items: scoped })
      } else if (groupBy === 'agent') {
        const profiles = [...agentProfiles]
        for (const item of scoped) {
          const profile = item.agentProfile ?? null
          if (profile !== null && !profiles.includes(profile)) profiles.push(profile)
        }
        for (const profile of profiles) {
          lanes.push({
            ...agentLane(profile),
            items: scoped.filter((item) => (item.agentProfile ?? null) === profile),
          })
        }
        lanes.push({
          ...agentLane(null),
          items: scoped.filter((item) => (item.agentProfile ?? null) === null),
        })
      } else if (groupBy === 'project') {
        // Every project is a lane even when it holds no cards: a lane is a drop
        // target for moving work into that project.
        for (const project of (projects ?? [])) {
          if (projectFilter !== 'all' && project.id !== projectFilter) continue
          lanes.push({
            key: `project:${project.id}`, label: projectTitle(project, t),
            projectId: project.id, items: [],
          })
        }
        for (const item of scoped) {
          const lane = laneOf(item)
          let existing = lanes.find((entry) => entry.key === lane.key)
          if (existing === undefined) {
            existing = { ...lane, items: [] }
            lanes.push(existing)
          }
          existing.items.push(item)
        }
      } else {
        for (const item of scoped) {
          const lane = laneOf(item)
          let existing = lanes.find((entry) => entry.key === lane.key)
          if (existing === undefined) {
            existing = { key: lane.key, label: lane.label, items: [] }
            lanes.push(existing)
          }
          existing.items.push(item)
        }
      }
      // Lane drops: a card dropped on a project lane moves to that project
      // (confirmed, because project membership is shared state); a card
      // dropped on an Agent lane records the role for its next assignment.
      const laneAccepts = (lane) => {
        const item = draggedItem()
        if (busy || item === null) return false
        if (groupBy === 'project') {
          return lane.projectId !== null && lane.projectId !== undefined && item.projectId !== lane.projectId
        }
        if (groupBy === 'agent') {
          return item.status !== 'archived' && item.status !== 'canceled'
            && (item.agentProfile ?? null) !== (lane.profile ?? null)
        }
        return false
      }
      const onLaneDragOver = (event, lane) => {
        if (!laneAccepts(lane)) return
        event.preventDefault()
        const data = event.dataTransfer
        if (data !== null && data !== undefined) data.dropEffect = 'move'
        if (dropLane !== lane.key) setDropLane(lane.key)
      }
      const onLaneDragLeave = (event, lane) => {
        if (event.currentTarget.contains(event.relatedTarget)) return
        if (dropLane === lane.key) setDropLane(null)
      }
      const commitReassign = async (item, profile) => {
        setLastMove(null)
        await act(async () => {
          const saved = await commands.reassignWorkstream({
            id: item.id, expectedRevision: item.revision, agentProfile: profile,
          })
          if (saved !== null && saved !== undefined) {
            setLastMove({ kind: 'agent', id: item.id, from: item.agentProfile ?? null, to: profile })
          }
        }, fmt(t('boardReassigned'), {
          profile: profile === null ? t('boardUnassigned') : roleLabel(profile, t),
        }))
      }
      const commitProjectMove = async (item, projectId, projectName) => {
        setLastMove(null)
        await act(async () => {
          const saved = await commands.updateTask({
            id: item.id, expectedRevision: item.revision, patch: { projectId },
          })
          if (saved !== null && saved !== undefined) {
            setLastMove({ kind: 'project', id: item.id, from: item.projectId ?? null, to: projectId })
          }
        }, fmt(t('boardMovedProject'), { project: projectName }))
      }
      const onLaneDrop = (event, lane) => {
        if (!laneAccepts(lane)) return
        event.preventDefault()
        event.stopPropagation()
        const data = event.dataTransfer
        const transferred = data === null || data === undefined ? '' : data.getData('text/plain')
        const id = transferred === '' ? draggingId : transferred
        const item = allItems.find((entry) => entry.id === id) ?? null
        endDrag()
        setDropIndex(null)
        if (item === null) return
        if (groupBy === 'project') {
          returnFocusRef.current = document.activeElement
          setConfirmMove({
            kind: 'project', item, projectId: lane.projectId, projectName: lane.label,
          })
        } else if (groupBy === 'agent') {
          commitReassign(item, lane.profile ?? null)
        }
      }

      // The disclosure carries a highlight when a collapsed setting is not at
      // its default, so a configured board never looks untouched.
      const viewOptionsActive = groupBy !== 'none' || density !== 'comfortable'
        || activeViewId !== '' || selectMode || !showEmpty

      if (emptyBoard) {
        return h('div', { className: 'wb-stack' },
          h(EmptyState, {
            testid: 'board-empty',
            title: t('workEmptyTitle'),
            body: t('workEmptyBody'),
            action: onCreate === undefined ? null : h('button', {
              key: 'create', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
              'data-testid': 'board-empty-create', onClick: onCreate,
            }, t('newTask')),
          }))
      }

      return h('div', { className: 'wb-stack' }, [
        h('div', { key: 'toolbar', className: 'wb-toolbar' }, [
          h('select', {
            key: 'project-filter',
            className: 'wb-input wb-select',
            'data-testid': 'board-project-filter',
            'aria-label': t('project'),
            value: projectFilter,
            onChange: (event) => { setActiveViewId(''); setProjectFilter(event.target.value) },
          }, [
            h('option', { key: 'all', value: 'all' }, t('projectAll')),
            // Archived projects stay listed: their tasks are still on the
            // board even though the project itself is closed.
            ...(projects ?? []).map((project) => h('option', {
              key: project.id, value: project.id,
            }, projectTitle(project, t))),
          ]),
          h('button', {
            key: 'needs-you',
            type: 'button',
            className: `wb-btn wb-btn-small${needsYouOnly ? ' wb-btn-on' : ''}`,
            'data-testid': 'board-filter-needs-you',
            'aria-pressed': needsYouOnly ? 'true' : 'false',
            onClick: () => { setActiveViewId(''); setNeedsYouOnly((value) => !value) },
          }, [
            h('span', { key: 'dot', className: 'wb-filter-dot', 'aria-hidden': 'true' }),
            t('boardNeedsYou'),
          ]),
          h('select', {
            key: 'priority-filter',
            className: 'wb-input wb-select',
            'data-testid': 'board-filter-priority',
            'aria-label': t('priority'),
            value: priorityFilter,
            onChange: (event) => { setActiveViewId(''); setPriorityFilter(event.target.value) },
          }, [
            h('option', { key: 'all', value: 'all' }, t('boardPriorityAll')),
            ...['urgent', 'high', 'normal', 'low'].map((priority) => h('option', {
              key: priority, value: priority,
            }, localeRef(`priority_${priority}`))),
          ]),
          // Undo is transient feedback about the last move, not a setting, so
          // it stays in the primary row.
          undoable ? h('button', {
            key: 'undo',
            type: 'button',
            className: 'wb-btn wb-btn-small',
            'data-testid': 'board-undo',
            disabled: busy,
            onClick: undoMove,
          }, t('boardUndo')) : null,
          h('button', {
            key: 'view-options-toggle',
            type: 'button',
            className: `wb-btn wb-btn-small${viewOptionsActive ? ' wb-btn-on' : ''}`,
            'data-testid': 'board-view-options-toggle',
            'aria-expanded': viewOptionsOpen ? 'true' : 'false',
            // The popover is mounted only while it is open.
            'aria-controls': viewOptionsOpen ? 'board-view-options' : undefined,
            onClick: () => setViewOptionsOpen((value) => !value),
          }, `${t('viewOptions')} ${viewOptionsOpen ? '▴' : '▾'}`),
          viewOptionsOpen ? h('div', {
            key: 'view-options', id: 'board-view-options', role: 'group',
            className: 'wb-toolbar-more', 'aria-label': t('viewOptions'),
          }, [
          h('select', {
            key: 'group',
            className: 'wb-input wb-select',
            'data-testid': 'board-group',
            'aria-label': t('groupBy'),
            value: groupBy,
            onChange: (event) => { setActiveViewId(''); setGroupBy(event.target.value) },
          }, [
            h('option', { key: 'none', value: 'none' }, `${t('groupBy')}: ${t('groupNone')}`),
            h('option', { key: 'project', value: 'project' }, `${t('groupBy')}: ${t('groupProject')}`),
            h('option', { key: 'priority', value: 'priority' }, `${t('groupBy')}: ${t('groupPriority')}`),
            h('option', { key: 'agent', value: 'agent' }, `${t('groupBy')}: ${t('groupAgent')}`),
          ]),
          h('select', {
            key: 'density',
            className: 'wb-input wb-select',
            'data-testid': 'board-density',
            'aria-label': t('density'),
            value: density,
            onChange: (event) => { setActiveViewId(''); setDensity(event.target.value) },
          }, [
            h('option', { key: 'comfortable', value: 'comfortable' },
              `${t('density')}: ${t('densityComfortable')}`),
            h('option', { key: 'compact', value: 'compact' },
              `${t('density')}: ${t('densityCompact')}`),
          ]),
          h('select', {
            key: 'views',
            className: 'wb-input wb-select',
            'data-testid': 'board-views',
            'aria-label': t('savedViews'),
            value: activeViewId,
            onChange: (event) => {
              if (event.target.value === '') {
                setActiveViewId('')
                return
              }
              applyView(event.target.value)
            },
          }, [
            h('option', { key: 'none', value: '' }, t('savedViews')),
            ...savedViews.map((view) => h('option', { key: view.id, value: view.id }, view.name)),
          ]),
          namingView
            ? h('span', { key: 'naming', className: 'wb-inline' }, [
                h('input', {
                  key: 'name', className: 'wb-input wb-name-input',
                  'data-testid': 'board-view-name', 'aria-label': t('viewNamePrompt'),
                  placeholder: t('viewNamePrompt'), autoFocus: true,
                  value: viewName,
                  onChange: (event) => setViewName(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      saveCurrentView()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      setNamingView(false)
                      setViewName('')
                    }
                  },
                }),
                h('button', {
                  key: 'ok', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
                  'data-testid': 'board-view-save', disabled: busy || viewName.trim() === '',
                  onClick: saveCurrentView,
                }, t('save')),
                h('button', {
                  key: 'no', type: 'button', className: 'wb-btn wb-btn-small',
                  onClick: () => { setNamingView(false); setViewName('') },
                }, t('cancel')),
              ])
            : h('button', {
              key: 'save-view', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'board-view-create',
              onClick: () => setNamingView(true),
            }, t('saveView')),
          activeViewId === '' ? null : h('button', {
            key: 'delete-view', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'board-view-delete', disabled: busy,
            onClick: () => setConfirmViewDelete(true),
          }, t('deleteView')),
          h('button', {
            key: 'select',
            type: 'button',
            className: `wb-btn wb-btn-small${selectMode ? ' wb-btn-on' : ''}`,
            'data-testid': 'board-select-mode',
            'aria-pressed': selectMode ? 'true' : 'false',
            onClick: () => {
              setSelectMode((value) => !value)
              setSelected({})
              // The panel exists to turn things on; with a mode on, its own
              // strip of actions belongs on screen, not behind an open panel
              // of switches.
              setViewOptionsOpen(false)
            },
            // A mode has to say how it ends: while selection is on, this
            // button read "已选 1 项" — a count, not a way out, so the only
            // exit was clicking that same count again.
          }, selectMode ? t('exitSelectMode') : t('multiSelect')),
          emptyCount > 0 && scoped.length > 0 ? h('button', {
            key: 'toggle-empty',
            type: 'button',
            className: 'wb-btn wb-btn-small',
            'data-testid': 'board-toggle-empty',
            onClick: () => setShowEmpty((value) => !value),
          }, fmt(showEmpty ? t('hideEmptyColumns') : t('showEmptyColumns'), { count: emptyCount })) : null,
          ]) : null,
          // Two wordings, one shown: the long one explains why the counts do
          // not add up and has room on a wide screen; the short one is what
          // lets a phone put this beside the toolbar buttons instead of on a
          // row of its own. It is a button, not a caption: the 30 tasks it
          // counts are otherwise unreachable from anywhere in the panel.
          hiddenCount === 0 ? null : h('button', {
            key: 'hidden', type: 'button',
            className: 'wb-link wb-small wb-board-hidden', 'data-testid': 'board-hidden-count',
            title: t('boardHiddenOpen'),
            onClick: onShowHidden,
          }, [
            h('span', { key: 'long', className: 'wb-hidden-long' }, fmt(t('boardHidden'), { count: hiddenCount })),
            h('span', { key: 'short', className: 'wb-hidden-short' }, fmt(t('boardHiddenShort'), { count: hiddenCount })),
            h('span', { key: 'chevron', 'aria-hidden': 'true', className: 'wb-board-hidden-go' }, '›'),
          ]),
        ]),
        // The bar appears the moment the mode is on, not at the first tick:
        // with nothing chosen the screen was just cards with checkboxes and no
        // word about what the mode was for or how to leave it.
        selectMode ? h('div', {
          key: 'batch',
          className: `wb-batchbar${selectedIds.length === 0 ? ' wb-batchbar-idle' : ''}`,
          'data-testid': 'board-batch',
        }, [
          h('span', { key: 'count' }, selectedIds.length === 0
            ? t('batchPickHint')
            : fmt(t('selectedCount'), { count: selectedIds.length })),
          selectedIds.length === 0 ? null : h('button', {
            key: 'ready', type: 'button', className: 'wb-btn wb-btn-small',
            disabled: busy || readyable.length === 0,
            'data-testid': 'batch-ready', onClick: () => batchRun('ready'),
          }, fmt(t('batchReady'), { count: readyable.length })),
          selectedIds.length === 0 ? null : h('button', {
            key: 'archive', type: 'button', className: 'wb-btn wb-btn-small',
            disabled: busy || archivable.length === 0,
            'data-testid': 'batch-archive',
            onClick: () => {
              returnFocusRef.current = document.activeElement
              setConfirmMove({ kind: 'batch', target: 'archived', count: archivable.length })
            },
          }, fmt(t('batchArchive'), { count: archivable.length })),
          h('button', {
            key: 'clear', type: 'button', className: 'wb-btn wb-btn-small',
            // Cancel means leaving the mode, not just emptying the count:
            // clearing alone left every card with a checkbox and no visible
            // way back.
            onClick: () => { setSelected({}); setSelectMode(false) },
          }, t('cancel')),
        ]) : null,
        confirmViewDelete ? h(ConfirmDialog, {
          key: 'confirm-view-delete',
          t,
          title: t('viewDeleteConfirmTitle'),
          body: fmt(t('viewDeleteConfirmBody'), {
            name: savedViews.find((view) => view.id === activeViewId)?.name ?? '',
          }),
          confirmLabel: t('deleteView'),
          tone: 'danger',
          busy,
          onCancel: () => setConfirmViewDelete(false),
          onConfirm: () => { setConfirmViewDelete(false); deleteActiveView() },
          testid: 'view-delete-confirm',
          openerSelector: '[data-testid="board-view-delete"]',
          fallbackSelector: '[data-testid="board-view-create"]',
        }) : null,
        confirmMove === null ? null : h('div', {
          key: 'confirm-move',
          className: 'wb-modal-backdrop',
          onClick: (event) => { if (event.target === event.currentTarget) setConfirmMove(null) },
          onKeyDown: (event) => {
            if (event.key === 'Escape') { setConfirmMove(null); return }
            trapDialogTab(event)
          },
        },
          h('div', {
            className: 'wb-modal',
            role: 'alertdialog',
            'aria-modal': 'true',
            'aria-labelledby': 'board-confirm-title',
            'data-testid': 'board-confirm',
          }, [
            h('h2', { key: 'title', id: 'board-confirm-title' },
              confirmMove.kind === 'project' ? t('boardMoveProjectTitle') : t('destructiveTitle')),
            h('p', { key: 'body', className: 'wb-muted' }, confirmMove.kind === 'batch'
              ? fmt(t('batchDestructiveBody'), {
                count: confirmMove.count, to: statusLabel(confirmMove.target, t),
              })
              : confirmMove.kind === 'project'
                ? fmt(t('boardMoveProjectConfirm'), {
                  title: confirmMove.item.title, project: confirmMove.projectName,
                })
                : fmt(t('destructiveBody'), {
                  title: confirmMove.item.title, to: statusLabel(confirmMove.to, t),
                })),
            h('div', { key: 'actions', className: 'wb-modal-actions' }, [
              h('button', {
                key: 'keep', type: 'button', className: 'wb-btn',
                'data-testid': 'board-confirm-keep', autoFocus: true,
                onClick: () => setConfirmMove(null),
              }, confirmMove.kind === 'project' ? t('cancel') : t('destructiveKeep')),
              h('button', {
                key: 'ok', type: 'button',
                className: `wb-btn ${confirmMove.kind === 'project' ? 'wb-btn-primary' : 'wb-btn-danger-solid'}`,
                'data-testid': 'board-confirm-ok',
                onClick: () => {
                  const pending = confirmMove
                  setConfirmMove(null)
                  if (pending.kind === 'batch') batchRun(pending.target)
                  else if (pending.kind === 'project') commitProjectMove(pending.item, pending.projectId, pending.projectName)
                  else commitMove(pending.item, pending.to)
                },
              }, confirmMove.kind === 'project' ? t('boardMoveProjectLabel') : t('destructiveConfirm')),
            ]),
          ])),
        scoped.length === 0
          ? h('div', { key: 'empty-filtered', className: 'wb-pad' }, [
            h('p', {
              key: 'text', className: 'wb-muted', 'data-testid': 'board-empty-filtered',
            }, projectScoped.length === 0 ? t('boardEmptyInProject') : t('noMatch')),
            filtersActive ? h('button', {
              key: 'clear', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'board-clear-filters', onClick: clearFilters,
            }, t('clearFilters')) : null,
          ])
          : h('div', {
            key: 'lanes',
            className: `wb-lanes wb-density-${density}`,
            'data-testid': 'board',
            'data-density': density,
            'data-group': groupBy,
          },
            lanes.map((lane) => {
              const suffix = groupBy === 'none' ? '' : `-${lane.key.replace(/[^\w-]+/g, '-')}`
              const laneTarget = groupBy === 'project' || groupBy === 'agent'
              return h('section', {
                key: lane.key,
                className: `wb-lane${dropLane === lane.key && laneAccepts(lane) ? ' wb-lane-drop' : ''}`,
                'data-lane': lane.label ?? 'all',
                'data-lane-key': lane.key,
              }, [
                lane.label === null ? null : h('div', {
                  key: 'label-wrap',
                  className: 'wb-lane-head',
                  'data-testid': `board-lane-head-${lane.key.replace(/[^\w-]+/g, '-')}`,
                  title: laneTarget ? t('boardLaneDropHint') : undefined,
                  onDragOver: (event) => onLaneDragOver(event, lane),
                  onDragLeave: (event) => onLaneDragLeave(event, lane),
                  onDrop: (event) => onLaneDrop(event, lane),
                }, h('h2', { key: 'label', className: 'wb-lane-title' }, lane.label)),
                lane.items.length === 0
                  ? h('p', {
                    key: 'lane-empty',
                    className: `wb-muted wb-small wb-pad${laneTarget ? ' wb-lane-dropzone' : ''}`,
                    onDragOver: laneTarget ? (event) => onLaneDragOver(event, lane) : undefined,
                    onDragLeave: laneTarget ? (event) => onLaneDragLeave(event, lane) : undefined,
                    onDrop: laneTarget ? (event) => onLaneDrop(event, lane) : undefined,
                  }, t('boardGroupEmpty'))
                  : h('div', { key: 'board', className: 'wb-board', 'data-testid': `board${suffix}`,
                    ref: trackEdges },
                    visibleColumns.map((column) => {
                      const columnItems = lane.items.filter((item) => column.statuses.includes(item.status))
                      const isCollapsed = collapsed[column.id] === true
                      const accepts = draggedItem() === null ? false : targetStatusFor(draggedItem(), column) !== null
                      // The heading names the state; compare case-insensitively
                      // so "ready" is recognised as the norm in a "Ready" column
                      // the same way 就绪 is in Chinese.
                      const columnTitle = t(column.labelKey).trim().toLowerCase()
                      return h('section', {
                        key: column.id,
                        className: `wb-board-col${dropColumn === column.id ? ' wb-board-col-drop' : ''}`,
                        'data-column': column.id,
                        'data-count': String(columnItems.length),
                        'data-accepts': accepts ? 'true' : 'false',
                        'data-collapsed': isCollapsed ? 'true' : 'false',
                        'aria-labelledby': `board-col-${column.id}${suffix}`,
                        onDragOver: (event) => onColumnDragOver(event, column),
                        onDragLeave: (event) => onColumnDragLeave(event, column),
                        onDrop: (event) => onColumnDrop(event, column),
                      }, [
                        h('header', { key: 'head', className: 'wb-board-head' }, [
                          h('h2', { key: 'title', id: `board-col-${column.id}${suffix}`, className: 'wb-board-col-title' },
                            t(column.labelKey)),
                          // The column count is the same pill the inbox and the
                          // section headers use, so "3" reads as a count here
                          // too rather than as loose text beside the name.
                          h('span', { key: 'count', className: 'wb-count wb-board-count' }, String(columnItems.length)),
                          h('button', {
                            key: 'collapse',
                            type: 'button',
                            className: 'wb-btn wb-btn-small wb-board-collapse',
                            'data-testid': `board-collapse-${column.id}${suffix}`,
                            'aria-expanded': !isCollapsed,
                            // A collapsed lane has no body element left.
                            'aria-controls': isCollapsed ? undefined : `board-body-${column.id}${suffix}`,
                            'aria-label': `${isCollapsed ? t('expandColumn') : t('collapseColumn')}「${t(column.labelKey)}」`,
                            title: `${isCollapsed ? t('expandColumn') : t('collapseColumn')}「${t(column.labelKey)}」`,
                            onClick: () => setCollapsed((previous) => ({
                              ...previous, [column.id]: !previous[column.id],
                            })),
                          }, isCollapsed ? '+' : '−'),
                        ]),
                        isCollapsed ? null : (columnItems.length === 0
                          ? h('p', {
                            key: 'empty', id: `board-body-${column.id}${suffix}`,
                            className: 'wb-board-empty',
                          }, t('boardColumnEmpty'))
                          : h('ul', {
                            key: 'list', id: `board-body-${column.id}${suffix}`,
                            className: 'wb-list',
                          },
                            columnItems.map((item, index) => {
                              const run = item.activeWorkflowRunId === null || item.activeWorkflowRunId === undefined
                                ? null
                                : (runs[item.activeWorkflowRunId] ?? null)
                              const stage = stageFor(run)
                              const targets = (BOARD_TRANSITIONS[item.status] ?? [])
                                .filter((target) => canMoveItem(item, target))
                              // A refused "completed" stays in the menu, greyed out and
                              // with its reason, so the reader learns what is missing
                              // instead of finding the option simply gone.
                              const blockedComplete = item.status === 'awaiting_review'
                                && item.completion?.ok !== true
                                ? completionBlockText(item.completion, t) : ''
                              const waiting = item.status === 'awaiting_input' || item.status === 'blocked'
                              const reorderable = columnItems.length > 1
                              // On "all projects" a card has to say whose work it
                              // is. The list view has a project column; the board
                              // only showed type and time, so the same row of work
                              // read differently depending on the view. Scoped to
                              // one project the name is the filter, so it is noise.
                              const projectName = projectFilter !== 'all' ? ''
                                : projectTitle((projects ?? []).find((project) => project.id === item.projectId) ?? null, t)
                              const metaParts = [typeLabel(item.type, t), projectName].filter(Boolean)
                              return h('li', {
                                key: item.id,
                                className: `wb-board-card${dropIndex === index && draggingId !== item.id ? ' wb-card-drop-before' : ''}`
                                  + `${selectMode ? ' wb-board-card-select' : ''}`
                                  + `${selectMode && selected[item.id] === true ? ' wb-board-card-on' : ''}`,
                                draggable: !selectMode && (targets.length > 0
                                  || ((groupBy === 'project' || groupBy === 'agent')
                                    && item.status !== 'archived' && item.status !== 'canceled')),
                                onDragStart: (event) => setDragging(event, item),
                                onDragEnd: () => { endDrag(); setDropIndex(null) },
                                onDragOver: (event) => {
                                  const dragged = draggedItem()
                                  if (dragged === null || dragged.id === item.id || dragged.status !== item.status) return
                                  event.preventDefault()
                                  event.stopPropagation()
                                  if (dropIndex !== index) setDropIndex(index)
                                },
                                onDrop: (event) => {
                                  const dragged = draggedItem()
                                  if (dragged === null || dragged.id === item.id || dragged.status !== item.status) return
                                  event.preventDefault()
                                  event.stopPropagation()
                                  setDropIndex(null)
                                  endDrag()
                                  reorderTo(dragged, index)
                                },
                              }, [
                                selectMode ? h('input', {
                                  key: 'select',
                                  type: 'checkbox',
                                  className: 'wb-card-check',
                                  'data-testid': `board-select-${item.id}`,
                                  'aria-label': item.title,
                                  checked: selected[item.id] === true,
                                  onChange: () => toggleSelected(item.id),
                                }) : null,
                                h('button', {
                                  key: 'open',
                                  type: 'button', className: 'wb-card-row',
                                  'data-testid': `board-${item.id}`,
                                  // Choosing cards is the whole point of the mode:
                                  // opening a work room from here would drop the
                                  // selection the user just built.
                                  onClick: () => (selectMode ? toggleSelected(item.id) : openTask(item.id)),
                                }, [
                                  // A badge that repeats the column heading is noise.
                                  // Mixed columns keep one pill slot for the
                                  // exception ("草稿" in 就绪), never for the norm.
                                  column.statuses.length === 1
                                    || statusLabel(item.status, t).trim().toLowerCase() === columnTitle
                                    ? null
                                    : h(StatusPill, { key: 'pill', status: item.status }),
                                  h('span', { key: 'title', className: 'wb-task-title', title: item.title }, item.title),
                                  waiting && typeof item.waitingReason === 'string' && item.waitingReason !== ''
                                    ? h('span', {
                                      key: 'waiting', className: 'wb-waiting-reason',
                                      'data-testid': `board-waiting-${item.id}`,
                                      title: transitionReasonText(item.waitingReason, t) || item.waitingReason,
                                    }, transitionReasonText(item.waitingReason, t) || item.waitingReason)
                                    : null,
                                  h('span', {
                                    key: 'meta', className: 'wb-muted wb-small wb-card-meta',
                                    title: `${metaParts.join(' · ')} · ${shortTime(item.updatedAt)}`,
                                  }, `${metaParts.join(' · ')} · ${elapsedAgo(item.updatedAt, t)}`),
                                  item.priority === 'normal' ? null : h(PriorityTag, { key: 'priority', priority: item.priority }),
                                  item.agentProfile === null || item.agentProfile === undefined ? null : h('span', {
                                    key: 'agent',
                                    className: 'wb-agent-chip',
                                    'data-testid': `board-agent-${item.id}`,
                                    title: roleLabel(item.agentProfile, t),
                                  }, roleLabel(item.agentProfile, t)),
                                  stage === null ? null : h('span', {
                                    key: 'stage', className: 'wb-board-stage',
                                    'data-testid': `board-run-${item.id}`,
                                  }, fmt(t('boardStage'), {
                                    index: stage.index + 1,
                                    total: run.stages.length,
                                    stage: stageLabel(stage.stage.stageId, t),
                                  })),
                                  run === null ? null : h('span', {
                                    key: 'run-status', className: 'wb-muted wb-small',
                                  }, dictLabel(`runStatus_${run.status}`, run.status, t)),
                                ]),
                                // Order and move live in one footer row so the
                                // card body is purely the summary. Both stay in
                                // the tab order; hover only lowers their ink.
                                h('div', { key: 'foot', className: 'wb-card-foot' }, [
                                  reorderable ? h('span', { key: 'order', className: 'wb-card-order' }, [
                                    h('button', {
                                      key: 'up', type: 'button', className: 'wb-icon-btn',
                                      'data-testid': `board-up-${item.id}`,
                                      'aria-label': t('moveUp'), title: t('moveUp'),
                                      disabled: busy || index === 0,
                                      onClick: () => reorderTo(item, index - 1),
                                    }, '↑'),
                                    h('button', {
                                      key: 'down', type: 'button', className: 'wb-icon-btn',
                                      'data-testid': `board-down-${item.id}`,
                                      'aria-label': t('moveDown'), title: t('moveDown'),
                                      disabled: busy || index === columnItems.length - 1,
                                      onClick: () => reorderTo(item, index + 1),
                                    }, '↓'),
                                  ]) : null,
                                  // Keyboard/no-drag equivalent: the same legal targets
                                  // the drop zones accept, offered per card. The
                                  // native select stays (keyboard, mobile pickers)
                                  // but is invisible: the card shows a quiet words
                                  // + caret affordance, not a browser bezel.
                                  h('label', {
                                    key: 'move',
                                    className: `wb-card-move-wrap${index === 0 ? ' wb-card-move-hint' : ''}`,
                                  }, [
                                    h('span', { key: 'text', className: 'wb-card-move-text' }, t('moveTo')),
                                    h('span', {
                                      key: 'caret', className: 'wb-card-move-caret', 'aria-hidden': 'true',
                                    }),
                                    h('select', {
                                      key: 'select',
                                      className: 'wb-input wb-select wb-card-move',
                                      'data-testid': `board-move-${item.id}`,
                                      'aria-label': fmt(t('moveTaskTo'), { title: item.title }),
                                      title: blockedComplete === '' ? undefined : blockedComplete,
                                      value: '',
                                      disabled: busy,
                                      onClick: (event) => event.stopPropagation(),
                                      onKeyDown: (event) => event.stopPropagation(),
                                      onChange: (event) => {
                                        const to = event.target.value
                                        if (to === '') return
                                        event.target.value = ''
                                        move(item, to)
                                      },
                                    }, [
                                      h('option', { key: 'none', value: '' }, t('moveTo')),
                                      ...targets.map((target) => h('option', {
                                        key: target, value: target,
                                      }, statusLabel(target, t))),
                                      blockedComplete === '' ? null : h('option', {
                                        key: 'completed-blocked', value: 'completed', disabled: true,
                                      }, `${statusLabel('completed', t)} · ${blockedComplete}`),
                                    ]),
                                  ]),
                                ]),
                              ])
                            }))),
                      ])
                    })),
              ])
            })),
      ])
    }

