    /**
     * Roles are derived from workflow manifests: a profile exists because a
     * stage names it. Model, provider and permission scope have no source in
     * this system, so the detail says "not configured" instead of inventing
     * metadata the runtime never supplied.
     */
    function TeamPage({ roster, t, openTask, onNewWork, stale, onRetry }) {
      const [workflows, setWorkflows] = React.useState([])
      const [selected, setSelected] = React.useState(null)
      const detailRef = React.useRef(null)
      const detailTitleRef = React.useRef(null)
      const roleButtonRefs = React.useRef({})
      const lastOpenRef = React.useRef(null)
      // The detail opens above the grid. On a phone the tapped card can sit
      // far below the fold, and the panel would arrive off-screen — the page
      // would look as if the tap had done nothing. Keyboard focus goes to the
      // panel's title rather than staying on the card: the panel is inserted
      // before the grid, so a reader who pressed Enter would otherwise tab
      // straight into the next role and never reach 「关闭」. Closing hands
      // that focus back to the card that opened it.
      React.useEffect(() => {
        if (selected !== null) {
          lastOpenRef.current = selected
          if (detailRef.current !== null) detailRef.current.scrollIntoView({ block: 'nearest' })
          const title = detailTitleRef.current
          if (title !== null && typeof title.focus === 'function') title.focus({ preventScroll: true })
          return
        }
        const back = lastOpenRef.current === null ? null : roleButtonRefs.current[lastOpenRef.current]
        lastOpenRef.current = null
        if (back !== null && back !== undefined && back.isConnected
          && typeof back.focus === 'function') back.focus()
      }, [selected])
      React.useEffect(() => {
        let live = true
        queries.workflows()
          .then((list) => { if (live) setWorkflows(list ?? []) })
          .catch(() => {})
        return () => { live = false }
      }, [])
      const stagesFor = (profile) => workflows.flatMap((workflow) =>
        (workflow.stages ?? [])
          .filter((stage) => stage.agentProfile === profile)
          .map((stage) => ({ workflow: workflow.title, stage: stage.title })))
      const role = selected === null
        ? null
        : ((roster ?? []).find((entry) => entry.profile === selected) ?? null)
      const roleStages = role === null ? [] : stagesFor(role.profile)
      // 「缺陷修复 · 复现 / · 诊断 / · 修复 …」 repeated the workflow name on
      // every line: the list is a set of stages per workflow, so say it that
      // way and let each workflow own one line.
      const roleStageGroups = roleStages.reduce((groups, entry) => {
        const last = groups[groups.length - 1]
        if (last !== undefined && last.workflow === entry.workflow) last.stages.push(entry.stage)
        else groups.push({ workflow: entry.workflow, stages: [entry.stage] })
        return groups
      }, [])

      return h('div', { className: 'wb-page', 'data-testid': 'team-page' }, [
        h('div', { key: 'head', className: 'wb-focus-head' }, [
          h('div', { key: 'title' }, [
            h('h1', { key: 'h', className: 'wb-page-title' }, t('team')),
            h('p', { key: 'p', className: 'wb-muted' }, t('teamIntro')),
          ]),
        ]),
        stale === undefined || stale === null ? null : h('div', {
          key: 'stale', className: 'wb-banner', 'data-testid': 'team-stale',
        }, [
          h('div', { key: 'body', className: 'wb-banner-body' }, [
            h('strong', { key: 'title' }, stale),
            h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('staleList')),
          ]),
          h('button', {
            key: 'retry', type: 'button', className: 'wb-btn', onClick: onRetry,
          }, t('retry')),
        ]),
        role === null ? null : h('section', {
          key: 'detail', ref: detailRef, className: 'wb-section wb-team-detail',
          id: TEAM_DETAIL_ID, 'aria-labelledby': `${TEAM_DETAIL_ID}-title`,
          'data-testid': 'team-detail',
          // Escape is how this panel's neighbours (palette, dialogs) dismiss.
          // Without it, Escape dropped focus to <body> and left the record open.
          onKeyDown: (event) => {
            if (event.key !== 'Escape' || event.isComposing) return
            event.stopPropagation()
            setSelected(null)
          },
        }, [
          h('div', { key: 'head', className: 'wb-section-title' }, [
            h('h2', {
              key: 'title', id: `${TEAM_DETAIL_ID}-title`, tabIndex: -1, ref: detailTitleRef,
            }, `${t('teamDetail')} · ${roleLabel(role.profile, t)}`),
            h('button', {
              key: 'close', type: 'button', className: 'wb-btn wb-btn-small',
              onClick: () => setSelected(null),
            }, t('close')),
          ]),
          h('dl', { key: 'facts', className: 'wb-facts' }, [
            h('div', { key: 'caps' }, [
              h('dt', { key: 'k' }, t('teamCapabilities')),
              h('dd', { key: 'v' }, role.capabilities.map((cap) => capabilityLabel(cap, t)).join(' · ')),
            ]),
            h('div', { key: 'stages' }, [
              h('dt', { key: 'k' }, t('teamStages')),
              h('dd', { key: 'v', className: 'wb-stage-groups' }, roleStageGroups.length === 0
                ? t('none')
                // One grid for all rows, so every workflow name and every
                // stage list line up in the same two columns whatever their
                // length — English workflow names are not all the same width.
                : roleStageGroups.flatMap((group) => [
                  h('span', { key: `${group.workflow}-k`, className: 'wb-stage-group-key' },
                    workflowLabel(group.workflow, t)),
                  h('span', { key: `${group.workflow}-v`, className: 'wb-stage-group-val' },
                    group.stages.map((stage) => stageLabel(stage, t)).join(' · ')),
                ])),
            ]),
            h('div', { key: 'presence' }, [
              h('dt', { key: 'k' }, t('teamStatus')),
              h('dd', { key: 'v' }, role.current === null
                ? t(`teamPresence_${role.presence}`)
                : `${t(`teamPresence_${role.presence}`)} · ${role.current.itemTitle}`),
            ]),
            h('div', { key: 'activity' }, [
              h('dt', { key: 'k' }, t('teamActivity')),
              h('dd', { key: 'v' }, [
                fmt(t('teamCompleted'), { n: role.activity?.completed ?? 0 }),
                ` · ${fmt(t('teamFailed'), { n: role.activity?.failed ?? 0 })}`,
                role.activity?.successRate === null || role.activity?.successRate === undefined
                  ? ''
                  : ` · ${fmt(t('teamSuccessRate'), { rate: `${Math.round(role.activity.successRate * 100)}%` })}`,
              ]),
            ]),
            // Model, provider and permission scope share one answer here,
            // because this system has no source for any of them: three
            // rows of "not configured" only spread the same fact out.
            h('div', { key: 'model' }, [
              h('dt', { key: 'k' }, t('teamModelAccess')),
              h('dd', { key: 'v', className: 'wb-muted' }, t('teamNotConfigured')),
            ]),
          ]),
          h('p', { key: 'note', className: 'wb-muted wb-small' }, t('teamRolesFromWorkflows')),
        ]),
        (roster ?? []).length === 0
          ? h(EmptyState, {
            key: 'empty',
            testid: 'team-empty',
            title: t('teamEmptyTitle'),
            body: t('teamEmptyBody'),
            action: onNewWork === undefined ? null : h('button', {
              key: 'create', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
              'data-testid': 'team-empty-create', onClick: onNewWork,
            }, t('teamEmptyAction')),
          })
          // The five role cards are h3 sections under a page h1 with nothing
          // in between: navigating by heading jumped a level, and the roster
          // as a whole had no name. The label stays visually hidden because
          // the intro sentence above already says what the grid is.
          : h('section', { key: 'roles', 'aria-labelledby': 'wb-team-roster' }, [
            h('h2', { key: 'label', id: 'wb-team-roster', className: 'wb-sr-only' }, t('teamRoles')),
            h('div', { key: 'grid', className: 'wb-cards wb-team-grid' }, (roster ?? []).map((entry) => {
            // One work item can be assigned more than once (pause/retry). The
            // card lists work, not attempts, so the row appears once.
            const recent = (entry.recent ?? []).filter((row, index, all) =>
              all.findIndex((other) => other.workItemId === row.workItemId) === index)
            return h('section', {
              key: entry.profile,
              className: `wb-card wb-team-card${selected === entry.profile ? ' wb-team-card-open' : ''}`,
              'data-testid': `team-role-${entry.profile}`,
            }, [
            // A heading, not just big text: role names are how a screen reader
            // user moves between the five cards. The monogram is decoration —
            // five identical cards had no visual anchor to tell them apart at a
            // glance, so each gets its initial in a tinted tile.
            h('div', { key: 'name', className: 'wb-team-head' }, [
              h('span', {
                key: 'mark', className: 'wb-team-mark', 'aria-hidden': 'true',
              }, h(RoleGlyph, { profile: entry.profile })),
              // The name is the way into the role's record, but at rest it
              // looked like a heading — five cards whose only action was
              // invisible. It now carries the same faint chevron the library
              // rows use, and the button spans the header so the whole row of
              // the card, not just the four characters, is the target.
              h('h3', { key: 'h', className: 'wb-team-name-heading' },
                h('button', {
                  type: 'button', className: 'wb-link wb-team-name',
                  'data-testid': `team-open-${entry.profile}`,
                  ref: (node) => { roleButtonRefs.current[entry.profile] = node },
                  // The panel is a disclosure above the grid, so the card has to
                  // say whether it is the one open — without it a screen reader
                  // heard a button named 「工程师」 with no state at all.
                  'aria-expanded': selected === entry.profile ? 'true' : 'false',
                  // The record panel is mounted only for the open role; a
                  // closed card must not point at an id that is not there.
                  'aria-controls': selected === entry.profile ? TEAM_DETAIL_ID : undefined,
                  onClick: () => setSelected(selected === entry.profile ? null : entry.profile),
                }, [
                  h('span', { key: 'text', className: 'wb-team-name-text' }, roleLabel(entry.profile, t)),
                  h('span', { key: 'go', className: 'wb-team-go', 'aria-hidden': 'true' }, '›'),
                ])),
              // Presence is derived from a live assignment, not a heartbeat:
              // "busy" means an assignment is running right now.
              h('span', {
                key: 'presence',
                className: `wb-tag wb-team-presence wb-team-presence-${entry.presence}`,
                'data-testid': `team-presence-${entry.profile}`,
                title: t(`teamPresence_${entry.presence}`),
              }, t(`teamPresence_${entry.presence}`)),
            ]),
            entry.current === null ? null : h('p', {
              key: 'current', className: 'wb-small wb-team-current', 'data-testid': `team-current-${entry.profile}`,
            }, [
              h('span', { key: 'label', className: 'wb-muted' }, `${t('teamCurrent')} · `),
              h('button', {
                key: 'open', type: 'button', className: 'wb-link wb-small',
                onClick: () => openTask(entry.current.workItemId),
              }, entry.current.itemTitle),
            ]),
            h('p', { key: 'caps', className: 'wb-muted wb-small' },
              fmt(t('teamCapabilitiesLine'), {
                list: entry.capabilities.map((cap) => capabilityLabel(cap, t)).join(' · '),
              })),
            // A role that has never run is said once, in one line. The counts
            // row read "0 次执行" directly above "还没有执行记录。" — the same
            // fact twice, with a rule between them.
            entry.counts.total === 0 ? null : h('p', { key: 'counts', className: 'wb-small wb-team-counts' }, [
              h('span', { key: 'total' }, fmt(t('teamRuns'), { count: entry.counts.total })),
              entry.counts.completed > 0
                ? h('span', { key: 'done', className: 'wb-tag wb-tag-ok' }, fmt(t('teamCompleted'), { n: entry.counts.completed }))
                : null,
              entry.counts.active > 0 ? h('span', { key: 'active', className: 'wb-tag' }, fmt(t('teamActive'), { n: entry.counts.active })) : null,
              entry.counts.failed > 0
                ? h('span', { key: 'failed', className: 'wb-tag wb-tag-danger' }, fmt(t('teamFailed'), { n: entry.counts.failed }))
                : null,
            ]),
            h('p', { key: 'activity', className: 'wb-small wb-muted', 'data-testid': `team-activity-${entry.profile}` }, (entry.activity?.completed ?? 0) + (entry.activity?.failed ?? 0) === 0
              ? t('teamNoActivity')
              : [
                h('span', { key: 'window' }, `${t('teamActivity')} · `),
                h('span', { key: 'done' }, fmt(t('teamCompleted'), { n: entry.activity.completed })),
                entry.activity.failed > 0
                  ? h('span', { key: 'failed' }, ` · ${fmt(t('teamFailed'), { n: entry.activity.failed })}`)
                  : null,
                entry.activity.successRate === null
                  ? null
                  : h('span', { key: 'rate' }, ` · ${fmt(t('teamSuccessRate'), { rate: `${Math.round(entry.activity.successRate * 100)}%` })}`),
              ]),
            // The rule above this block separates a section, and the section
            // never said what it was: a bare task title under a hairline read
            // as "what this role is doing now" rather than "what it last ran".
            h('div', {
              key: 'recent',
              className: `wb-team-recent-block${entry.counts.total === 0 ? ' wb-team-recent-empty' : ''}`,
            }, [
              h('p', { key: 'label', className: 'wb-team-recent-label' }, t('teamRecent')),
              h('ul', { key: 'list', className: 'wb-list wb-team-recent' },
                recent.length === 0
                  ? h('li', { key: 'none', className: 'wb-muted wb-small' }, t('teamNoAssignments'))
                  : recent.map((row) => h('li', { key: row.id },
                    h('button', {
                      type: 'button', className: 'wb-link wb-small',
                      'data-testid': `team-work-${row.workItemId}`, onClick: () => openTask(row.workItemId),
                    }, `${row.itemTitle} · ${statusLabel(row.status, t)}`)))),
            ]),
          ])
            })),
          ]),
      ])
    }

