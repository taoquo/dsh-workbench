    function WorkList({ items, projects, t, openTask, projectFilter, setProjectFilter,
      priorityFilter, setPriorityFilter, needsYouOnly, setNeedsYouOnly, onCreate,
      showHidden, onExitHidden, onShowHidden }) {
      const [query, setQuery] = React.useState('')
      // A sort is a reading habit, not a one-off: someone who reads this list
      // by status every time was re-choosing it on every visit, and the table
      // always came back saying 「更新于 ↓」. Remembered like the board's
      // density, and validated on read so a stale key cannot break the order.
      const [sort, setSort] = React.useState(() => {
        try {
          const raw = JSON.parse(window.localStorage.getItem('wb-work-sort') ?? 'null')
          if (raw && ['status', 'priority', 'updated'].includes(raw.key)
            && (raw.dir === 'asc' || raw.dir === 'desc')) return { key: raw.key, dir: raw.dir }
        } catch { /* private mode, or a damaged value */ }
        return { key: 'updated', dir: 'desc' }
      })
      React.useEffect(() => {
        try { window.localStorage.setItem('wb-work-sort', JSON.stringify(sort)) } catch { /* private mode */ }
      }, [sort])
      const projectName = (id) => projectTitle(
        (projects ?? []).find((project) => project.id === id) ?? null, t)
      const needle = query.trim().toLowerCase()
      const needsYou = (item) => item.status === 'awaiting_input'
        || item.status === 'blocked' || item.status === 'awaiting_review'
      // Same slice as the board: project, priority and attention filters are
      // shared state on the page, so switching view does not re-scope the work.
      // One door into canceled and archived work, opened from the board's
      // hidden count. The list is the right room for it: a table can carry a
      // scope note and a way back, a board lane would just be a graveyard.
      const isClosed = (item) => item.status === 'archived' || item.status === 'canceled'
      const closedCount = (items ?? []).filter(isClosed).length
      const visible = (items ?? [])
        .filter((item) => (showHidden ? isClosed(item) : !isClosed(item)))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      // Opening the scope swaps the whole page under the pointer; focus goes
      // with it so the scope note is the next thing a screen reader reads.
      const scopeRef = React.useRef(null)
      React.useEffect(() => {
        if (showHidden) scopeRef.current?.focus()
      }, [showHidden])
      const live = visible
        .filter((item) => projectFilter === 'all' || item.projectId === projectFilter)
        .filter((item) => priorityFilter === 'all' || item.priority === priorityFilter)
        .filter((item) => !needsYouOnly || needsYou(item))
      // The filters carry into the scope, so the note has to say so: a note
      // reading 「30 项」 over an empty table is the same contradiction the
      // scope exists to remove.
      const scopeNote = live.length === visible.length
        ? fmt(t('hiddenListNote'), { count: visible.length })
        : fmt(t('hiddenListNoteFiltered'), { shown: live.length, total: visible.length })
      const scopeStrip = showHidden ? h('div', {
        key: 'scope', className: 'wb-list-scope', 'data-testid': 'work-hidden-scope',
        role: 'region', 'aria-label': t('hiddenScopeLabel'), tabIndex: -1, ref: scopeRef,
      }, [
        h('span', { key: 'note', className: 'wb-muted wb-small' }, scopeNote),
        h('button', {
          key: 'back', type: 'button', className: 'wb-link wb-small',
          'data-testid': 'work-hidden-back', onClick: onExitHidden,
        }, t('hiddenListBack')),
      ]) : null
      const filtersActive = projectFilter !== 'all' || priorityFilter !== 'all' || needsYouOnly
      const clearFilters = () => {
        setProjectFilter('all')
        setPriorityFilter('all')
        setNeedsYouOnly(false)
      }
      // The board has no room for a search box; the dense list is where a user
      // looks for a specific piece of work, so search lives here.
      // The placeholder promises acceptance criteria, so they are searched too.
      const searchable = (item) => [item.title, item.objective, item.id,
        ...(item.acceptanceCriteria ?? []).map((criterion) => criterion.description)]
      const rows = needle === '' ? live : live.filter((item) =>
        searchable(item).some((value) => String(value ?? '').toLowerCase().includes(needle)))
      // The table used to be fixed to "most recently updated" with no hint.
      // Status, priority and update time are now sortable, with aria-sort on
      // the header so the current order is part of the table's semantics.
      const priorityRank = { low: 0, normal: 1, high: 2, urgent: 3 }
      const statusRank = { draft: 1, ready: 2, queued: 3, in_progress: 4,
        awaiting_input: 5, blocked: 5, awaiting_review: 6, completed: 7 }
      const toggleSort = (key) => setSort((previous) => (previous.key === key
        ? { key, dir: previous.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'updated' ? 'desc' : 'asc' }))
      const ariaSort = (key) => (sort.key === key
        ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none')
      const sortValue = (item, key) => {
        if (key === 'priority') return priorityRank[item.priority] ?? 0
        if (key === 'status') return statusRank[item.status] ?? 0
        return String(item.updatedAt ?? '')
      }
      const sortedRows = [...rows].sort((a, b) => {
        const left = sortValue(a, sort.key)
        const right = sortValue(b, sort.key)
        const delta = typeof left === 'number' ? left - right : left.localeCompare(right)
        return sort.dir === 'asc' ? delta : -delta
      })
      // On a phone the header keeps only two columns and every tap target in it
      // is 20px tall, so sorting moves to a strip under the toolbar (see below).
      // The header then shows the same words as plain text, not a dead button.
      const sortHeader = (key, label) => h('th', { key, 'aria-sort': ariaSort(key) }, [
        h('button', {
          key: 'sort', type: 'button', className: 'wb-th-sort',
          'data-testid': `work-sort-${key}`, onClick: () => toggleSort(key),
        }, label, sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''),
        // Not aria-hidden: under 560 the button above is display:none and this
        // span is what the column header is called, so hiding it left the 状态
        // header with an empty name and its cells with no column context. On
        // the desktop rule this span is display:none instead, so the button is
        // the only name and nothing is read twice.
        h('span', { key: 'plain', className: 'wb-th-plain' }, label),
      ])
      const sortChip = (key, label) => h('button', {
        key, type: 'button',
        className: `wb-seg${sort.key === key ? ' wb-seg-active' : ''}`,
        'data-testid': `work-mobile-sort-${key}`,
        'aria-pressed': sort.key === key ? 'true' : 'false',
        onClick: () => toggleSort(key),
      }, [label, sort.key === key
        ? h('span', { key: 'dir', className: 'wb-sort-dir', 'aria-hidden': 'true' },
          sort.dir === 'asc' ? '↑' : '↓')
        : null])
      // An empty scope is not an empty workspace: offering 「新建任务」 here
      // would answer a question nobody asked, so the scope keeps its note and
      // its way back and says plainly that there is nothing in it.
      if (visible.length === 0 && showHidden) {
        return h('div', { className: 'wb-stack' }, [
          scopeStrip,
          h('div', { key: 'empty', className: 'wb-pad' }, [
            h('p', { key: 'text', className: 'wb-muted', 'data-testid': 'work-hidden-empty' },
              t('hiddenListEmpty')),
          ]),
        ])
      }
      if (visible.length === 0) {
        return h('div', { className: 'wb-stack' }, [
          h(EmptyState, {
            key: 'empty',
            testid: 'work-list-empty',
            title: t('workEmptyTitle'),
            body: t('workEmptyBody'),
            action: onCreate === undefined ? null : h('button', {
              key: 'create', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
              'data-testid': 'work-list-create', onClick: onCreate,
            }, t('newTask')),
          }),
          filtersActive ? h('button', {
            key: 'clear', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'work-clear-filters', onClick: clearFilters,
          }, t('clearFilters')) : null,
          // A list whose only work is closed is not a new workspace: hiding the
          // history behind "还没有任务" made finished work unreachable from the
          // one view that can show it.
          closedCount === 0 || onShowHidden === undefined ? null : h('button', {
            key: 'hidden', type: 'button', className: 'wb-link wb-small',
            'data-testid': 'work-list-hidden', onClick: onShowHidden,
          }, t('boardHiddenOpen')),
        ])
      }
      return h('div', { className: 'wb-stack' }, [
        h('div', { key: 'toolbar', className: 'wb-toolbar' }, [
          h('input', {
            key: 'search', type: 'search', className: 'wb-input wb-search',
            'data-testid': 'work-search', 'aria-label': t('searchTasks'),
            placeholder: t('searchTasks'), value: query,
            onChange: (event) => setQuery(event.target.value),
          }),
          h('select', {
            key: 'project', className: 'wb-input wb-select', 'data-testid': 'work-project-filter',
            'aria-label': t('project'), value: projectFilter,
            onChange: (event) => setProjectFilter(event.target.value),
          }, [
            h('option', { key: 'all', value: 'all' }, t('projectAll')),
            ...(projects ?? []).map((project) => h('option', {
              key: project.id, value: project.id,
            }, projectTitle(project, t))),
          ]),
          h('button', {
            key: 'needs', type: 'button',
            className: `wb-btn wb-btn-small${needsYouOnly ? ' wb-btn-on' : ''}`,
            'data-testid': 'work-needs-you', 'aria-pressed': needsYouOnly ? 'true' : 'false',
            onClick: () => setNeedsYouOnly((value) => !value),
          }, [
            h('span', { key: 'dot', className: 'wb-filter-dot', 'aria-hidden': 'true' }),
            t('needsYou'),
          ]),
          h('select', {
            key: 'priority', className: 'wb-input wb-select', 'data-testid': 'work-filter-priority',
            'aria-label': t('priority'), value: priorityFilter,
            onChange: (event) => setPriorityFilter(event.target.value),
          }, [
            h('option', { key: 'all', value: 'all' }, t('boardPriorityAll')),
            ...['urgent', 'high', 'normal', 'low'].map((priority) => h('option', {
              key: priority, value: priority,
            }, localeRef(`priority_${priority}`))),
          ]),
          // The board's hidden count is the only door to closed work; a reader
          // who lives in the list never sees the board, so the same door has
          // to stand here while the open list is non-empty.
          !showHidden && closedCount > 0 && onShowHidden !== undefined ? h('button', {
            key: 'hidden', type: 'button', className: 'wb-link wb-small',
            'data-testid': 'work-list-hidden-open', onClick: onShowHidden,
          }, fmt(t('listHiddenOpen'), { count: closedCount })) : null,
          h('span', { key: 'count', className: 'wb-muted wb-small wb-toolbar-count', 'data-testid': 'work-list-count' },
            fmt(t('taskCount'), { shown: sortedRows.length, total: live.length })),
        ]),
        // A scope has to say it is one and offer the way back; without this the
        // list looked like the whole workspace had shrunk to 30 finished tasks.
        scopeStrip,
        rows.length === 0
          ? h('div', { key: 'nomatch', className: 'wb-pad' }, [
            h('p', { key: 'text', className: 'wb-muted', 'data-testid': 'work-list-no-match' }, t('noMatch')),
            filtersActive ? h('button', {
              key: 'clear', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'work-clear-filters', onClick: clearFilters,
            }, t('clearFilters')) : null,
          ])
          : [
            h('div', {
              key: 'sortbar', className: 'wb-sort-bar',
              'data-testid': 'work-sort-bar',
            }, [
              h('span', { key: 'label', className: 'wb-sort-label', id: 'wb-sort-label' }, t('sortBy')),
              h('div', {
                key: 'seg', className: 'wb-segmented', role: 'group', 'aria-labelledby': 'wb-sort-label',
              }, [
                sortChip('status', t('status')),
                sortChip('priority', t('priority')),
                sortChip('updated', t('updated')),
              ]),
            ]),
            h('table', {
            key: 'table', className: 'wb-table', 'data-testid': 'work-list',
            'aria-label': t('work'),
          }, [
        h('thead', { key: 'head' }, h('tr', null, [
          h('th', { key: 'title' }, t('work')),
          sortHeader('status', t('status')),
          h('th', { key: 'project' }, t('project')),
          sortHeader('priority', t('priority')),
          sortHeader('updated', t('updated')),
        ])),
        h('tbody', { key: 'body' }, sortedRows.map((item) => h('tr', {
          key: item.id,
          'data-testid': `work-row-${item.id}`,
          onClick: () => openTask(item.id),
        }, [
          // The row stays clickable for the pointer, but keyboard users get a
          // real button with a name instead of a focusable table row.
          h('td', { key: 'title', className: 'wb-table-title' }, [
            h('button', {
              key: 'open', type: 'button', className: 'wb-row-link',
              'data-testid': `work-open-${item.id}`,
              onClick: (event) => { event.stopPropagation(); openTask(item.id) },
            }, item.title),
            // Below 560 the three trailing columns are hidden: at phone width
            // they squeezed to 40-odd pixels and broke every project name
            // across two lines. What they carried moves under the title.
            h('span', { key: 'sub', className: 'wb-table-sub' }, [
              h('span', { key: 'project' }, projectName(item.projectId)),
              item.priority === 'normal' ? null : h('span', { key: 'priority' }, [
                ' · ', h(PriorityTag, { key: 'tag', priority: item.priority }),
              ]),
              h('span', { key: 'updated' }, ` · ${elapsedAgo(item.updatedAt, t)}`),
            ]),
          ]),
          h('td', { key: 'status' }, h(StatusPill, { status: item.status })),
          h('td', { key: 'project', className: 'wb-muted' }, projectName(item.projectId)),
          // A board where every task is 普通 turns the column into a wall of
          // the same two words; the dash keeps the column legible and lets the
          // one raised priority in twelve rows stand out.
          h('td', { key: 'priority' }, item.priority === 'normal'
            ? h('span', { key: 'default', className: 'wb-muted', title: localeRef('priority_normal') }, '—')
            : h(PriorityTag, { key: 'tag', priority: item.priority })),
          h('td', { key: 'updated', className: 'wb-muted wb-small' }, elapsedAgo(item.updatedAt, t)),
        ]))),
            ]),
          ],
      ])
    }

