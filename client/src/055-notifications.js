    /**
     * Notifications are derived server-side from the same states the room
     * shows; the bell is a shortcut to them, never a second source of truth.
     * Each row can be dismissed for this occurrence or snoozed, because a
     * count that cannot be cleared stops being read.
     *
     * The row's job is to tell the user what to do next, so the primary action
     * opens the work that is waiting and everything else — mark read, snooze —
     * is a low-weight text link. The panel used to offer three equal buttons
     * and no way to act at all.
     */
    const NOTIFICATION_KINDS = ['decision', 'approval', 'review', 'attention', 'system']

    function NotificationBell({
      feed, error, projects, t, open, onToggle, onClose, onOpenItem, onRead, onReadAll, onOpenInbox, onSnooze, onRetry,
      onResumeNotice,
    }) {
      const counts = feed?.counts ?? {}
      const total = feed?.total ?? 0
      // The filter is a reading aid, not a setting: closing the panel clears
      // it, so the bell always reopens showing everything unread.
      const [filter, setFilter] = React.useState('all')
      // Secondary actions (read / snooze) expand under the row that owns them.
      // A floating menu would be clipped by the scrolling list, and four flat
      // links per row made every notification look equally urgent.
      const [menuKey, setMenuKey] = React.useState(null)
      const panelRef = React.useRef(null)
      const wrapRef = React.useRef(null)
      // The panel is fixed and measured against the viewport: anchored to the
      // bell it ran off the left edge on a phone, and to the right edge it
      // covered the bell on a narrow header.
      const [pos, setPos] = React.useState(null)
      React.useEffect(() => {
        if (!open) {
          setFilter('all')
          setMenuKey(null)
          return undefined
        }
        const handleKeyDown = (event) => {
          // The panel is a dialog over the page; Tab from its last control
          // used to walk into the header behind it (搜索, then 刷新) while the
          // panel stayed open, so the reader was looking at an unchanged
          // popover with no focus ring in sight. Tab stays inside, as it does
          // in the command palette.
          if (event.key === 'Tab') {
            const root = panelRef.current
            if (root === null) return
            const focusable = Array.from(root.querySelectorAll(
              'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
            if (focusable.length === 0) return
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            const current = document.activeElement
            if (event.shiftKey) {
              // The panel itself is the first thing focused (it is tabIndex
              // -1); Shift+Tab from there must reach the last control, not the
              // bell outside the dialog.
              if (current === first || current === root || !root.contains(current)) {
                event.preventDefault()
                last.focus()
              }
            } else if (current === last || !root.contains(current)) {
              event.preventDefault()
              first.focus()
            }
            return
          }
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          // Escape closes the innermost layer first.
          if (menuKey !== null) setMenuKey(null)
          else {
            onClose()
            focusBell()
          }
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
      }, [open, onClose, menuKey])
      // Land focus inside the popover: Escape then works from the keyboard and
      // Tab cycles within the panel instead of jumping back into the page.
      // It waits for `pos`: the first render is `visibility:hidden` while the
      // panel is measured against the viewport, and a hidden element refuses
      // focus — so focusing on `open` alone left the dialog silent and the
      // keyboard reader still on the bell.
      const focusPending = React.useRef(false)
      React.useEffect(() => {
        focusPending.current = open
      }, [open])
      React.useEffect(() => {
        if (!open || pos === null || !focusPending.current) return undefined
        // The first positioned commit still carries the measuring styles for a
        // moment, and a node with visibility:hidden silently refuses focus —
        // measured: focus() ran with the panel at visibility:hidden, and the
        // reader stayed on the bell. One frame later the panel is on screen.
        const panel = panelRef.current
        if (panel === null) return undefined
        const take = () => {
          if (!panel.isConnected || panelRef.current !== panel) return true
          if (window.getComputedStyle(panel).visibility === 'hidden') return false
          focusPending.current = false
          panel.focus()
          return true
        }
        // Try now; if the styles have not been recalculated yet, one frame
        // later they have. The timer is the fallback for a tab whose frames
        // are throttled (a background tab still runs timers), so the reader
        // never opens the panel and keeps focus on the bell.
        if (take()) return undefined
        const id = window.requestAnimationFrame(take)
        const timer = window.setTimeout(take, 60)
        return () => {
          window.cancelAnimationFrame(id)
          window.clearTimeout(timer)
        }
      }, [open, pos])
      // Closing a dialog returns the reader to the control that opened it, not
      // to <body>: the × and Escape both hand focus back to the bell.
      const focusBell = () => {
        const bell = wrapRef.current?.querySelector('[data-testid="notifications-open"]')
        if (bell !== null && bell !== undefined && typeof bell.focus === 'function') bell.focus()
      }
      React.useEffect(() => {
        if (!open) { setPos(null); return undefined }
        const place = () => {
          const bell = wrapRef.current?.querySelector('[data-testid="notifications-open"]')
          if (bell === null || bell === undefined) return
          const rect = bell.getBoundingClientRect()
          const width = Math.min(440, window.innerWidth - 16)
          const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
          setPos({ top: Math.round(rect.bottom + 6), left: Math.round(left), width: Math.round(width) })
        }
        place()
        window.addEventListener('resize', place)
        return () => window.removeEventListener('resize', place)
      }, [open])
      // A popover closes when the user works anywhere else; without this the
      // only ways out were Esc and the ×.
      React.useEffect(() => {
        if (!open) return undefined
        const handlePointer = (event) => {
          const target = event.target
          const inside = wrapRef.current !== null && wrapRef.current.contains(target)
          if (!inside) { onClose(); return }
          // A click elsewhere inside the panel collapses the open row menu.
          if (typeof target.closest === 'function' && target.closest('[data-notif-menu]') === null) {
            setMenuKey(null)
          }
        }
        document.addEventListener('pointerdown', handlePointer)
        return () => document.removeEventListener('pointerdown', handlePointer)
      }, [open, onClose])

      const entries = feed?.entries ?? []
      const visible = filter === 'all' ? entries : entries.filter((entry) => entry.kind === filter)
      // Counts double as filters, but a strip of chips is a map of places to
      // go: when one category holds everything, "全部" and that category lead
      // to the same rows, and the strip only pushes the list 34px down. It
      // appears once there is a second door — or when a filter is already
      // applied, so the way back stays visible.
      const kindsWithItems = NOTIFICATION_KINDS.filter((kind) => (counts[kind] ?? 0) > 0)
      const showFilters = kindsWithItems.length > 1 || filter !== 'all'

      const chip = (kind, count) => h('button', {
        key: kind,
        type: 'button',
        className: `wb-notif-filter${filter === kind ? ' wb-notif-filter-on' : ''}${count === 0 ? ' wb-notif-filter-zero' : ''}`,
        'data-testid': `notification-filter-${kind}`,
        'aria-pressed': filter === kind ? 'true' : 'false',
        onClick: () => setFilter(filter === kind ? 'all' : kind),
      }, [
        h('span', { key: 'label' }, t(kind === 'all' ? 'notificationAll' : `notificationKind_${kind}`)),
        h('span', { key: 'n', className: 'wb-notif-filter-count' }, String(count)),
      ])

      const row = (entry) => {
        const expiry = entry.kind === 'approval' ? expiryText(entry, t) : null
        const when = elapsedAgo(entry.updatedAt, t)
        // Two tasks can share a title; the project is the difference. Inbox is
        // the default and says nothing here, so it is left out and the line
        // stays about how long the decision has been waiting.
        const where = entry.projectId === 'prj_inbox'
          ? ''
          : ((projects ?? []).find((project) => project.id === entry.projectId)?.title ?? '')
        const meta = [where, when, expiry].filter((part) => part !== null && part !== '')
        const opened = menuKey === entry.key
        const isSystem = entry.kind === 'system'
        // A wakeup rule's server label is English; the rule id has a name in
        // both dictionaries.
        const displayTitle = entry.subject?.type === 'wakeup_rule'
          ? dictLabel(`wakeupRule_${entry.subject.id}`, entry.title, t)
          : entry.title
        const menuItem = (key, label, run) => h('button', {
          key,
          type: 'button',
          className: 'wb-notif-menu-item',
          'data-testid': `notification-${key}-${entry.key}`,
          onClick: () => { setMenuKey(null); run() },
        }, label)
        return h('li', {
          key: entry.key, className: 'wb-notif-row', 'data-kind': entry.kind,
          'data-testid': `notification-${entry.key}`,
          // The row is the target, as in the focus list and on the board: one
          // notification is one thing to open, and a 32px boxed button per row
          // made three notifications look like three separate errands. The
          // labelled action stays — a first-time reader still needs a verb —
          // but it is a quiet one, and the rest of the row opens it too.
          onClick: (event) => {
            if (event.target.closest('button') !== null || isSystem) return
            onOpenItem(entry.workItemId)
          },
        }, [
          h('div', { key: 'head', className: 'wb-notif-head' }, [
            h('span', { key: 'title', className: 'wb-notif-title' }, displayTitle),
            entry.severity === 'critical'
              ? h('span', { key: 'sev', className: 'wb-tag wb-tag-danger' }, t('notificationSeverityCritical'))
              : null,
            h('span', { key: 'kind', className: `wb-notif-kind wb-notif-kind-${entry.kind}` },
              t(`notificationKind_${entry.kind}`)),
          ]),
          // When and where — and what you can do about it — are one line: the
          // meta used to have a line of its own and the actions a second one,
          // 40px of a 97px row spent saying one short phrase each.
          h('div', { key: 'foot', className: 'wb-notif-line' }, [
            meta.length === 0
              ? h('span', { key: 'meta', className: 'wb-muted wb-small wb-notif-meta' }, '')
              : h('span', { key: 'meta', className: 'wb-muted wb-small wb-notif-meta' },
                meta.join(' · ')),
            h('div', { key: 'actions', className: 'wb-notif-actions' }, [
              h('button', {
                key: 'go', type: 'button', className: 'wb-btn wb-btn-small wb-notif-go',
                'data-testid': `notification-open-${entry.key}`,
                onClick: () => {
                  if (isSystem) {
                    if (typeof onResumeNotice === 'function') onResumeNotice(entry)
                    return
                  }
                  onOpenItem(entry.workItemId)
                },
                // A paused rule has no task to open; the useful verb is resume.
              }, isSystem ? t('triggerResume') : t(`notificationGo_${entry.kind}`)),
              h('button', {
                key: 'more', type: 'button',
                className: `wb-link wb-small wb-notif-more-toggle${opened ? ' wb-notif-more-on' : ''}`,
                'data-testid': `notification-more-${entry.key}`,
                'data-notif-menu': 'true',
                'aria-expanded': opened ? 'true' : 'false',
                'aria-controls': `notif-menu-${entry.key}`,
                'aria-label': fmt(t('notificationMoreFor'), { title: displayTitle }),
                onClick: () => setMenuKey(opened ? null : entry.key),
              }, [t('notificationMore'),
                // A CSS triangle, not a glyph: at 11px the text caret rendered as a dot.
                h('span', { key: 'caret', 'aria-hidden': 'true', className: 'wb-notif-caret' })]),
            ]),
          ]),
          // The menu sits under the whole row rather than inside the foot:
          // nested in the flex line it dragged the action out of line while open.
          // It is a disclosure of three buttons, not an ARIA menu: it lays out
          // horizontally and moves by Tab, while a menu promises arrow keys and
          // traps focus. Same shape as the board's 视图设置 group.
          opened ? h('div', {
            key: 'menu',
            id: `notif-menu-${entry.key}`,
            role: 'group',
            className: 'wb-notif-menu-list',
            'aria-label': displayTitle,
            'data-testid': `notification-menu-${entry.key}`,
            'data-notif-menu': 'true',
          }, [
            menuItem('read', t('notificationMarkRead'), () => onRead(entry.key)),
            menuItem('snooze60', t('notificationSnooze1h'), () => onSnooze(entry.key, 60)),
            menuItem('snooze1440', t('notificationSnoozeTomorrow'), () => onSnooze(entry.key, 24 * 60)),
          ]) : null,
        ])
      }

      const empty = filter === 'all'
        ? h('p', { key: 'empty', className: 'wb-muted', 'data-testid': 'notifications-empty' },
          t('notificationEmpty'))
        : h('div', { key: 'empty', className: 'wb-notif-empty' }, [
          h('p', { key: 'text', className: 'wb-muted' }, t('notificationFilterEmpty')),
          h('button', {
            key: 'all', type: 'button', className: 'wb-link wb-small',
            'data-testid': 'notification-show-all',
            onClick: () => setFilter('all'),
          }, t('notificationShowAll')),
        ])

      return h('div', { ref: wrapRef, className: 'wb-notif-wrap' }, [
        h('button', {
          key: 'bell',
          type: 'button',
          className: `wb-btn wb-bell${open ? ' wb-btn-on' : ''}`,
          'data-testid': 'notifications-open',
          'aria-expanded': open ? 'true' : 'false',
          'aria-haspopup': 'dialog',
          'aria-label': total === 0 ? t('notifications') : `${t('notifications')} · ${total}`,
          onClick: onToggle,
        }, [
          h('span', { key: 'label' }, t('notifications')),
          total === 0 ? null : h('span', {
            key: 'badge', className: 'wb-bell-badge', 'data-testid': 'notification-count',
            'aria-hidden': 'true',
          }, String(total)),
        ]),
        open ? h('div', {
          key: 'panel',
          ref: panelRef,
          tabIndex: -1,
          className: 'wb-notif-panel',
          style: {
            position: 'fixed',
            right: 'auto',
            top: `${pos === null ? 0 : pos.top}px`,
            left: `${pos === null ? 0 : pos.left}px`,
            width: `${pos === null ? 420 : pos.width}px`,
            visibility: pos === null ? 'hidden' : 'visible',
          },
          role: 'dialog',
          // It traps Tab and takes focus back, so it owns the keyboard while
          // it is open: page shortcuts must not fire on top of it.
          'aria-modal': 'true',
          'aria-label': t('notifications'),
          'data-testid': 'notifications-panel',
        }, [
          h('div', { key: 'head', className: 'wb-notif-panel-head' }, [
            h('span', { key: 'title', className: 'wb-notif-panel-title' }, t('notifications')),
            h('button', {
              key: 'close', type: 'button', className: 'wb-icon-btn wb-notif-close',
              'aria-label': t('close'), 'data-testid': 'notifications-close',
              onClick: () => { onClose(); focusBell() },
            }, '×'),
          ]),
          showFilters ? h('div', { key: 'filters', className: 'wb-notif-filters', role: 'group' }, [
            chip('all', total),
            NOTIFICATION_KINDS.map((kind) => chip(kind, counts[kind] ?? 0)),
          ]) : null,
          feed === null && error !== null
            ? h('div', {
              key: 'failed', className: 'wb-notif-loading wb-notif-failed', 'data-testid': 'notifications-error',
            }, [
              h('p', { key: 'text', className: 'wb-muted' }, errorTitle(error, t)),
              h('button', {
                key: 'retry', type: 'button', className: 'wb-btn wb-btn-small', onClick: onRetry,
              }, t('retry')),
            ])
            : feed === null
            ? h('p', { key: 'loading', className: 'wb-muted wb-notif-loading' }, t('loading'))
            : visible.length === 0
              ? empty
              : h('ul', { key: 'list', className: 'wb-list wb-notif-list' }, visible.map(row)),
          h('div', { key: 'foot', className: 'wb-notif-foot' }, [
            entries.length === 0 ? null : h('button', {
              key: 'readall', type: 'button', className: 'wb-link wb-small',
              'data-testid': 'notification-read-all',
              onClick: () => onReadAll(entries.map((entry) => entry.key)),
            }, t('notificationReadAll')),
            h('button', {
              key: 'inbox', type: 'button', className: 'wb-link wb-small',
              'data-testid': 'notification-open-inbox',
              onClick: onOpenInbox,
            }, t('notificationOpenInbox')),
          ]),
        ]) : null,
      ])
    }

