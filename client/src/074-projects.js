    function ProjectsPage({ projects, items, t, onOpen, onCreate, busy, projectDraft, setProjectDraft }) {
      const list = projects ?? []
      // Fall back to counting locally for a server that does not send the
      // per-project histogram yet; the numbers must still be the project's own.
      const localCounts = new Map()
      for (const item of items ?? []) {
        if (item.status === 'archived' || item.status === 'canceled') continue
        localCounts.set(item.projectId, (localCounts.get(item.projectId) ?? 0) + 1)
      }
      const openCount = (project) => project.openWorkItemCount ?? localCounts.get(project.id) ?? 0
      const attentionCount = (project) => (
        (project.counts?.awaiting_review ?? 0)
        + (project.counts?.awaiting_input ?? 0)
        + (project.counts?.blocked ?? 0)
      )
      const inbox = list.find((project) => project.id === 'prj_inbox') ?? null
      const others = list.filter((project) => project.id !== 'prj_inbox')
      const totalWork = list.reduce((sum, project) => sum + openCount(project), 0)
      const nameOf = (project) => projectTitle(project, t)
      const leadOf = (project) => {
        if (project.id === 'prj_inbox') return t('inboxLead')
        const brief = project.contextJson?.brief ?? ''
        return brief !== '' ? brief : (project.description ?? '')
      }
      // The two sibling empty pages carry their next step as a button; this
      // one only had a bare text row below it, so the first action had to be
      // guessed. The button puts the cursor in that row.
      const createRef = React.useRef(null)
      // On an empty shelf the empty state's button opens the row itself, so
      // the first-time reader sees one action, not two with the same label.
      const [createOpen, setCreateOpen] = React.useState(false)
      const showCreate = others.length > 0 || createOpen
      React.useEffect(() => {
        if (createOpen) createRef.current?.focus()
      }, [createOpen])
      const draft = projectDraft.trim()
      const duplicate = draft !== ''
        && list.some((project) => project.title.trim().toLowerCase() === draft.toLowerCase())

      const row = (project) => {
        const lead = leadOf(project)
        const attention = attentionCount(project)
        return h('li', { key: project.id }, h('button', {
          type: 'button',
          className: `wb-project-card${project.status === 'archived' ? ' wb-muted' : ''}`,
          'data-testid': `project-open-${project.id}`,
          onClick: () => onOpen(project.id),
        }, [
          h('span', { key: 'main', className: 'wb-project-main' }, [
            h('span', { key: 'head', className: 'wb-project-head' }, [
              h('span', { key: 'title', className: 'wb-project-title' }, nameOf(project),
                project.status === 'archived'
                  ? h('span', { key: 'archived', className: 'wb-muted wb-small' }, t('projectArchivedSuffix'))
                  : null),
              attention > 0
                ? h('span', {
                  key: 'attention', className: 'wb-tag wb-project-attention',
                  'data-testid': `project-attention-${project.id}`,
                }, fmt(t('projectAttention'), { count: attention }))
                : null,
            ]),
            lead === '' ? null : h('span', { key: 'lead', className: 'wb-project-lead' }, lead),
            h('span', { key: 'meta', className: 'wb-project-meta' }, [
              h('span', { key: 'work' }, countLabel(openCount(project), 'projectWorkCountOne', 'projectWorkCount', t)),
              project.updatedAt === undefined
                ? null
                : h('span', { key: 'updated' }, fmt(t('projectUpdated'), { when: elapsedAgo(project.updatedAt, t) })),
            ]),
          ]),
          h('span', { key: 'chevron', className: 'wb-project-chevron', 'aria-hidden': 'true' }, '›'),
        ]))
      }

      return h('div', { className: 'wb-page', 'data-testid': 'projects-index' }, [
        h('div', { key: 'head', className: 'wb-focus-head' }, [
          h('div', { key: 'title' }, [
            h('h1', { key: 'h', className: 'wb-page-title' }, t('projects')),
            h('p', { key: 'p', className: 'wb-muted' }, t('projectsLead')),
          ]),
          h('span', { key: 'summary', className: 'wb-muted wb-small', 'data-testid': 'projects-summary' },
            `${countLabel(list.length, 'projectCountOne', 'projectCount', t)} · ${countLabel(totalWork, 'projectWorkCountOne', 'projectWorkCount', t)}`),
        ]),
        // One shelf, not two. The inbox used to be its own card holding a
        // single row, which read as an abandoned card above the real one
        // while both rows inside were styled identically anyway. It is now
        // simply the first row of the same list.
        h('section', { key: 'projects', className: 'wb-section' }, [
          h('ul', { key: 'list', className: 'wb-project-list' }, [
            ...(inbox === null ? [] : [row(inbox)]),
            ...others.map(row),
          ]),
          others.length === 0
            ? h('div', { key: 'empty', className: 'wb-empty', 'data-testid': 'projects-empty' }, [
              h('strong', { key: 't' }, t('projectEmptyTitle')),
              h('span', { key: 'b' }, t('projectEmptyBody')),
              h('button', {
                key: 'cta', type: 'button', className: 'wb-btn wb-btn-primary',
                'data-testid': 'projects-empty-new',
                onClick: () => setCreateOpen(true),
              }, t('newProject')),
            ])
            : null,
          // Adding a project belongs at the end of the shelf, as one more row:
          // a floating input under the page header looked like an orphan form.
          showCreate ? h('form', {
            key: 'create', className: 'wb-project-create-form',
            onSubmit: (event) => {
              event.preventDefault()
              if (duplicate) return
              onCreate(projectDraft)
            },
          }, [
            h('div', { key: 'row', className: 'wb-inline wb-project-create' }, [
              h('span', { key: 'plus', className: 'wb-project-add-icon', 'aria-hidden': 'true' }, '+'),
              h('input', {
                key: 'input', className: 'wb-input', 'data-testid': 'project-new-input',
                ref: createRef,
                'aria-label': t('projectName'), placeholder: t('projectName'), value: projectDraft,
                'aria-invalid': duplicate ? 'true' : 'false',
                onChange: (event) => setProjectDraft(event.target.value),
              }),
              draft === ''
                ? null
                : h('button', {
                  key: 'submit', type: 'submit', className: 'wb-btn wb-btn-small wb-btn-primary',
                  'data-testid': 'project-create',
                  disabled: busy || duplicate,
                }, t('createProject')),
            ]),
            duplicate
              ? h('p', {
                key: 'dup', className: 'wb-hint wb-hint-warn', role: 'alert',
                'data-testid': 'project-duplicate',
              }, t('projectDuplicate'))
              : null,
          ]) : null,
        ]),
      ])
    }

    /**
     * A project is a place, not a filter: its brief, knowledge, decisions and
     * accepted deliverables live here beside the work, and every panel reads
     * from the same server read model that the project route returns.
     */
    function policyDraftOf(project) {
      const policy = project?.policy ?? {}
      return {
        toolsOn: Array.isArray(policy.tools),
        tools: (policy.tools ?? []).join('\n'),
        readOn: Array.isArray(policy.readRoots),
        readRoots: (policy.readRoots ?? []).join('\n'),
        writeOn: Array.isArray(policy.writeRoots),
        writeRoots: (policy.writeRoots ?? []).join('\n'),
        network: policy.network === undefined || policy.network === null
          ? ''
          : (policy.network === false ? 'none' : (policy.network === true ? 'web-full' : policy.network)),
        defaultAutonomy: policy.defaultAutonomy ?? '',
        maxAutonomy: policy.maxAutonomy ?? '',
        maxToolCalls: policy.budget?.maxToolCalls ?? '',
      }
    }

    function ProjectHome({ project, items, t, act, busy, openTask, onNewWork, onBack, onManage }) {
      const [detail, setDetail] = React.useState(null)
      const [error, setError] = React.useState(null)
      // The project is a place: come back to the shelf you were last reading.
      const [tab, setTab] = React.useState(() => {
        try { return localStorage.getItem('wb-project-tab') ?? 'work' } catch { return 'work' }
      })
      const [knowledgeDraft, setKnowledgeDraft] = React.useState({ title: '', body: '', uri: '' })
      const [decisionDraft, setDecisionDraft] = React.useState({ title: '', decision: '', rationale: '' })
      const [brief, setBrief] = React.useState('')
      const [teamContext, setTeamContext] = React.useState('')
      const [policyDraft, setPolicyDraft] = React.useState(() => policyDraftOf(project))
      const [removing, setRemoving] = React.useState(null)
      // Closing the confirmation puts 移除 back where it was; focus follows it.
      const cancelKnowledgeRemove = (entry) => {
        setRemoving(null)
        focusTestId(`knowledge-remove-${entry.id}`, `knowledge-${entry.id}`)
      }
      const tabNavRef = React.useRef(null)
      // The strip scrolls at phone width; the fade that says "more to the
      // right" needs the same measurement the board's lanes get. The node is
      // also kept in a ref: a restored tab has to be scrolled into view.
      const trackTabNav = useScrollEdges()
      const attachTabNav = React.useCallback((node) => {
        tabNavRef.current = node
        trackTabNav(node)
      }, [trackTabNav])
      React.useEffect(() => {
        try { localStorage.setItem('wb-project-tab', tab) } catch { /* memory is a convenience */ }
      }, [tab])

      // `load` is memoised on the project id, so what the form holds is read
      // from here rather than from the render that created it.
      const formRef = React.useRef(null)
      formRef.current = { detail, brief, teamContext, policyDraft }

      // Any command on this page reloads the project, and every reload used
      // to reseed the brief, the team context and the policy draft from the
      // server — so adding a note wiped what someone had typed in another tab
      // and had not saved. A draft is reseeded only when it belongs to
      // another project or holds nothing unsaved. `saved` is the one
      // exception: a policy that was just saved is reseeded, because the
      // server stores its own reading of what was sent.
      const load = React.useCallback(async (saved = false) => {
        try {
          const next = await queries.project(project.id)
          const shown = formRef.current
          const moved = shown.detail?.project?.id !== project.id
          const briefClean = shown.detail === null
            || (shown.brief === (shown.detail.project.contextJson?.brief ?? '')
              && shown.teamContext === (shown.detail.project.contextJson?.teamContext ?? ''))
          const policyClean = shown.detail === null
            || JSON.stringify(shown.policyDraft) === JSON.stringify(policyDraftOf(shown.detail.project))
          setDetail(next)
          if (moved || briefClean) {
            setBrief(next.project.contextJson?.brief ?? '')
            setTeamContext(next.project.contextJson?.teamContext ?? '')
          }
          if (moved || saved || policyClean) setPolicyDraft(policyDraftOf(next.project))
          setError(null)
        } catch (cause) {
          setError(cause)
        }
      }, [project.id])
      React.useEffect(() => { load() }, [load])
      const run = async (fn, message, saved = false) => {
        const done = await act(fn, message)
        await load(done === true && saved)
      }

      const work = (detail?.workItems ?? items ?? []).filter((item) => item.projectId === project.id
        && item.status !== 'archived' && item.status !== 'canceled')
      const done = work.filter((item) => item.status === 'completed')
      const active = work.filter((item) => item.status !== 'completed')
      // The brief tab is a form: it should say whether what is on screen has
      // been saved, and the save button should rest when it has.
      const dirty = detail !== null && (brief !== (detail.project.contextJson?.brief ?? '')
        || teamContext !== (detail.project.contextJson?.teamContext ?? ''))
      const policyDirty = detail !== null
        && JSON.stringify(policyDraft) !== JSON.stringify(policyDraftOf(detail.project))

      const tabs = [
        ['work', t('projectWork')],
        ['knowledge', t('projectKnowledge')],
        ['deliverables', t('projectDeliverables')],
        ['decisions', t('projectDecisions')],
        ['context', t('projectContext')],
        ['policy', t('projectPolicy')],
      ]
      // Five labels are wider than a phone row; the strip scrolls instead of
      // wrapping, and a restored tab has to be brought into view or the page
      // opens with its selected tab off-screen.
      React.useEffect(() => {
        const nav = tabNavRef.current
        if (nav === null || nav.scrollWidth <= nav.clientWidth) return
        const active = nav.querySelector('.wb-subtab-active')
        if (active !== null && typeof active.scrollIntoView === 'function') {
          active.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      }, [tab])
      const tabNav = h('nav', {
        key: 'tabs', className: 'wb-subtabs', role: 'tablist', 'aria-label': projectTitle(project, t),
        ref: attachTabNav,
        onKeyDown: tabKeyHandler(tabs.map(([id]) => id), tab, setTab, 'project-tab-'),
      }, tabs.map(([id, label]) => h('button', {
        key: id,
        type: 'button',
        role: 'tab',
        // The Work Room's tabs already name themselves and point at their
        // panel; this strip had role="tab" alone, so the panel it changed was
        // never announced as the tab's own.
        id: `project-tab-${id}`,
        // Same rule as the room: the closed tabs have no panel in the
        // document, so they do not claim to control one.
        'aria-controls': tab === id ? `project-panel-${id}` : undefined,
        className: `wb-subtab${tab === id ? ' wb-subtab-active' : ''}`,
        'aria-selected': tab === id ? 'true' : 'false',
        tabIndex: tab === id ? 0 : -1,
        'data-testid': `project-tab-${id}`,
        'data-label': label,
        onClick: () => setTab(id),
      }, label)))

      // The shelf chips below the tabs are shortcuts into this same strip. A
      // chip disappears with the work panel it sits in, so a keyboard press on
      // it would leave focus on <body>; the tab that now names that shelf
      // takes it instead.
      const openShelfShortcut = (id) => {
        setTab(id)
        const focusTab = () => {
          const node = document.querySelector(`[data-testid="project-tab-${id}"]`)
          if (node !== null && typeof node.focus === 'function') node.focus({ preventScroll: true })
        }
        if (typeof setTimeout === 'function') setTimeout(focusTab, 0)
      }

      let panel
      if (error !== null) {
        // One failed read used to strand the page on a bare sentence: the
        // brief, the tabs and the way forward were all still there, but this
        // project's own data was not coming back without leaving and
        // returning. A retry reads the project again in place.
        panel = h('div', {
          key: 'error', className: 'wb-error-panel', 'data-testid': 'project-detail-error',
        }, [
          h('p', { key: 'text', className: 'wb-muted' }, errorTitle(error, t)),
          h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('errorRetryHint')),
          h('button', { key: 'retry', type: 'button', className: 'wb-btn', onClick: () => { load() } }, t('retry')),
        ])
      } else if (detail === null) {
        panel = h('p', { key: 'loading', className: 'wb-muted' }, t('loading'))
      } else if (tab === 'work') {
        // Work is the default shelf, but a project is also where knowledge and
        // decisions accumulate; show that they exist without a tab hunt.
        const deposit = (id, label, count) => h('button', {
          key: id, type: 'button', className: 'wb-deposit', 'data-testid': `project-deposit-${id}`,
          onClick: () => openShelfShortcut(id),
        }, [
          h('span', { key: 'count', className: 'wb-deposit-count' }, String(count)),
          h('span', { key: 'label', className: 'wb-deposit-label' }, label),
        ])
        panel = h('div', { key: 'work' }, [
          h('div', {
            key: 'deposits', className: 'wb-project-deposits',
            'data-testid': 'project-deposits', 'aria-label': t('projectDeposits'),
          }, [
            // Same order as the tab strip below (knowledge, deliverables,
            // decisions): the chips are a shortcut to those tabs, and a
            // shortcut that reorders its targets is one more thing to learn.
            deposit('knowledge', t('projectKnowledge'), detail.knowledge.length),
            deposit('deliverables', t('projectDeliverables'), detail.deliverables.length),
            deposit('decisions', t('projectDecisions'), detail.decisions.length),
          ]),
          // A brand-new project used to show two empty cards side by side, one
          // of them "recently completed: 0". One purposeful block with the next
          // step says more than two boxes with nothing in them.
          active.length === 0 && done.length === 0
            ? h('div', {
              key: 'empty-project', className: 'wb-empty-state wb-project-empty',
              'data-testid': 'project-empty',
            }, [
              h('strong', { key: 'title' }, t('projectNothingTitle')),
              h('p', { key: 'body' }, t('projectNothingBody')),
              // The header already carries the one primary action; repeating
              // it in accent here would put two orange buttons on one screen.
              h('div', { key: 'action' }, h('button', {
                key: 'new', type: 'button', className: 'wb-btn wb-btn-small',
                'data-testid': 'project-empty-new', onClick: onNewWork,
              }, t('newWorkInProject'))),
            ])
            : h('div', { key: 'columns', className: 'wb-columns' }, [
              h('section', { key: 'active', className: 'wb-section' }, [
                h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null, t('projectWork'),
                  h('span', { className: 'wb-count' }, String(active.length)))),
                active.length === 0
                  ? h('p', { key: 'empty', className: 'wb-muted' }, t('projectEmpty'))
                  : h('ul', { key: 'list', className: 'wb-list' }, active.map((item) => h('li', { key: item.id },
                    h('button', {
                      type: 'button', className: 'wb-row',
                      'data-testid': `project-work-${item.id}`, onClick: () => openTask(item.id),
                    }, [
                      // Status is a column, not a word of varying width: the
                      // pill sits in a slot sized for the longest status in
                      // this language, so every title starts on one edge.
                      h('span', { key: 'status', className: 'wb-status-slot' },
                        h(StatusPill, { status: item.status })),
                      h('span', { key: 'title', className: 'wb-row-title', title: item.title }, item.title),
                      h('span', { key: 'time', className: 'wb-muted wb-small' }, elapsedAgo(item.updatedAt, t)),
                    ])))),
              ]),
              h('section', { key: 'done', className: 'wb-section' }, [
                h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null, t('projectRecent'),
                  h('span', { className: 'wb-count' }, String(done.length)))),
                done.length === 0
                  ? h('p', { key: 'empty', className: 'wb-muted' }, t('projectRecentEmpty'))
                  : h('ul', { key: 'list', className: 'wb-list' }, done.map((item) => h('li', { key: item.id },
                    h('button', {
                      type: 'button', className: 'wb-row',
                      'data-testid': `project-done-${item.id}`, onClick: () => openTask(item.id),
                    }, [
                      h('span', { key: 'title', className: 'wb-row-title', title: item.title }, item.title),
                      h('span', { key: 'time', className: 'wb-muted wb-small' }, shortTime(item.completedAt ?? item.updatedAt, t)),
                    ])))),
              ]),
            ]),
        ])
      } else if (tab === 'knowledge') {
        panel = h('section', { key: 'knowledge', className: 'wb-section', 'data-testid': 'project-knowledge' }, [
          h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null, t('projectKnowledge'),
            h('span', { className: 'wb-count' }, String(detail.knowledge.length)))),
          detail.knowledge.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted' }, t('projectKnowledgeEmpty'))
            : h('ul', { key: 'list', className: 'wb-list wb-knowledge-list' }, detail.knowledge.map((entry) => h('li', {
              key: entry.id, className: 'wb-knowledge-row',
              'data-testid': `knowledge-${entry.id}`,
            }, [
              // Title leads, kind follows: a row is found by name, and a
              // leading chip of varying width staggered every title's start.
              h('div', { key: 'main', className: 'wb-knowledge-main' }, [
                h('div', { key: 'head', className: 'wb-knowledge-head' }, [
                  h('h3', { key: 'title', className: 'wb-knowledge-title', title: entry.title }, entry.title),
                  h('span', { key: 'kind', className: 'wb-tag' },
                    dictLabel(`knowledgeKind_${entry.kind}`, entry.kind, t)),
                ]),
                entry.body === null || entry.body === undefined || entry.body === ''
                  || legacyArtifactBody(entry.body)
                  ? null
                  : h('p', { key: 'body', className: 'wb-muted wb-small wb-knowledge-body' }, entry.body),
                // A web link is for opening; a workbench:// artifact reference
                // is not, so it reads as a value rather than a dead link.
                entry.uri === null
                  ? null
                  : (() => {
                    const shown = entry.uri.length > 60 ? `${entry.uri.slice(0, 60)}…` : entry.uri
                    return /^https?:/i.test(entry.uri)
                      ? h('a', {
                        key: 'uri', className: 'wb-knowledge-link', href: entry.uri,
                        target: '_blank', rel: 'noreferrer noopener', title: entry.uri,
                      }, shown)
                      : h('span', { key: 'uri', className: 'wb-knowledge-uri', title: entry.uri }, shown)
                  })(),
              ].filter(Boolean)),
              // The action keeps its own column so a long URL never pushes it
              // into the middle of the row.
              h('div', { key: 'actions', className: 'wb-knowledge-actions' },
                removing === entry.id
                  ? h('div', {
                    key: 'confirm',
                    className: 'wb-knowledge-confirm',
                    role: 'group',
                    tabIndex: -1,
                    // The row's title is right above, but a screen reader that
                    // lands here should hear which entry is about to go.
                    'aria-label': fmt(t('knowledgeRemoveAsk'), { title: entry.title }),
                    'data-testid': `knowledge-confirm-${entry.id}`,
                    onKeyDown: (event) => {
                      if (event.key !== 'Escape') return
                      event.preventDefault()
                      event.stopPropagation()
                      cancelKnowledgeRemove(entry)
                    },
                  }, [
                    // Cancel first, for the same reason as the project row: the
                    // safe choice is the one Tab reaches first.
                    h('button', {
                      key: 'no', type: 'button', className: 'wb-btn wb-btn-small',
                      'data-testid': `knowledge-remove-cancel-${entry.id}`,
                      onClick: () => cancelKnowledgeRemove(entry),
                    }, t('cancel')),
                    h('button', {
                      key: 'yes', type: 'button', className: 'wb-btn wb-btn-small wb-btn-danger-solid',
                      disabled: busy, 'data-testid': `knowledge-remove-confirm-${entry.id}`,
                      onClick: () => {
                        setRemoving(null)
                        run(() => commands.deleteProjectKnowledge({ id: entry.id }), t('knowledgeRemoved'))
                      },
                    }, t('removeConfirm')),
                  ])
                  : h('button', {
                    key: 'remove', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                    'data-testid': `knowledge-remove-${entry.id}`,
                    onClick: () => {
                      setRemoving(entry.id)
                      focusTestId(`knowledge-confirm-${entry.id}`, `knowledge-remove-${entry.id}`)
                    },
                  }, t('remove'))),
            ]))),
          h('div', { key: 'add', className: 'wb-form-card' }, [
            h('h3', { key: 'head', className: 'wb-form-head' }, t('knowledgeAddHeading')),
            h('label', { key: 'title', className: 'wb-form-field' }, [
              h('span', { key: 'label', className: 'wb-form-field-label' }, t('knowledgeTitle')),
              h('input', {
                key: 'input', className: 'wb-input',
                'aria-label': t('knowledgeTitle'), 'data-testid': 'knowledge-title',
                value: knowledgeDraft.title,
                onChange: (event) => setKnowledgeDraft({ ...knowledgeDraft, title: event.target.value }),
              }),
            ]),
            h('label', { key: 'body', className: 'wb-form-field' }, [
              h('span', { key: 'label', className: 'wb-form-field-label' }, t('knowledgeBody')),
              h('textarea', {
                key: 'input', className: 'wb-input wb-textarea', rows: 2,
                'aria-label': t('knowledgeBody'), 'data-testid': 'knowledge-body',
                value: knowledgeDraft.body,
                onChange: (event) => setKnowledgeDraft({ ...knowledgeDraft, body: event.target.value }),
              }),
            ]),
            h('label', { key: 'uri', className: 'wb-form-field' }, [
              h('span', { key: 'label', className: 'wb-form-field-label' }, t('knowledgeUrl')),
              h('input', {
                key: 'input', className: 'wb-input', placeholder: 'https://…',
                'aria-label': t('knowledgeUrl'), 'data-testid': 'knowledge-url',
                value: knowledgeDraft.uri,
                onChange: (event) => setKnowledgeDraft({ ...knowledgeDraft, uri: event.target.value }),
              }),
            ]),
            h('div', { key: 'actions', className: 'wb-form-actions' }, h('button', {
              key: 'submit', type: 'button', className: 'wb-btn wb-btn-primary',
              'data-testid': 'knowledge-add', disabled: busy || knowledgeDraft.title.trim() === '',
              onClick: () => run(async () => {
                await commands.addProjectKnowledge({
                  projectId: project.id,
                  kind: knowledgeDraft.uri.trim() === '' ? 'note' : 'link',
                  title: knowledgeDraft.title.trim(),
                  body: knowledgeDraft.body,
                  uri: knowledgeDraft.uri.trim() === '' ? undefined : knowledgeDraft.uri.trim(),
                })
                setKnowledgeDraft({ title: '', body: '', uri: '' })
              }, t('knowledgeAdded')),
            }, t('addKnowledge'))),
          ]),
        ])
      } else if (tab === 'deliverables') {
        panel = h('section', { key: 'deliverables', className: 'wb-section', 'data-testid': 'project-deliverables' }, [
          h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null, t('projectDeliverables'),
            h('span', { className: 'wb-count' }, String(detail.deliverables.length)))),
          // The other tabs answer their own empty state: work offers 「在此项目
          // 新建工作」, knowledge and decisions carry their form. This one used
          // to be a single sentence that named the condition but not the way
          // out — and the way out is on another tab.
          detail.deliverables.length === 0
            ? h(EmptyState, {
              key: 'empty',
              testid: 'project-deliverables-empty',
              title: t('projectDeliverablesEmpty'),
              body: t('projectDeliverablesEmptyBody'),
              action: h('button', {
                key: 'work', type: 'button', className: 'wb-btn wb-btn-small',
                'data-testid': 'project-deliverables-empty-work',
                onClick: () => setTab('work'),
              }, t('projectDeliverablesEmptyAction')),
            })
            : h('ul', { key: 'list', className: 'wb-list' }, detail.deliverables.map((artifact) => h('li', {
              key: artifact.id,
            // Artifact files repeat names ("report.json" three times); the
            // work item is what tells them apart, so it sits under the name
            // instead of drifting to the far right of a 1100px row.
            }, h('button', {
              type: 'button', className: 'wb-row wb-deliverable-row',
              'data-testid': `project-deliverable-${artifact.id}`,
              onClick: () => openTask(artifact.workItemId),
            }, [
              h('span', { key: 'main', className: 'wb-deliverable-main' }, [
                h('span', { key: 'title', className: 'wb-deliverable-name', title: artifact.uri },
                  artifact.uri.split('/').pop()),
                h('span', { key: 'work', className: 'wb-muted wb-small wb-deliverable-work' },
                  artifact.workItemTitle),
                // Two artifacts of one task can share both the file name and
                // the task title; only the artifact's own facts tell them
                // apart. The room already prints them under every file.
                h('span', { key: 'meta', className: 'wb-muted wb-small wb-deliverable-meta' },
                  `${artifact.mime} · ${formatBytes(artifact.size)} · v${artifact.version} · ${shortTime(artifact.createdAt)}`),
              ]),
              h('span', { key: 'review', className: `wb-review-chip wb-review-${artifact.reviewStatus}` },
                reviewStatusLabel(artifact.reviewStatus, t)),
            ])))),
        ])
      } else if (tab === 'decisions') {
        panel = h('section', { key: 'decisions', className: 'wb-section', 'data-testid': 'project-decisions' }, [
          h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null, t('projectDecisions'),
            h('span', { className: 'wb-count' }, String(detail.decisions.length)))),
          detail.decisions.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted' }, t('projectDecisionsEmpty'))
            : h('ul', { key: 'list', className: 'wb-list wb-decisions' }, detail.decisions.map((entry) => h('li', {
              key: entry.id, 'data-testid': `decision-${entry.id}`,
            }, [
              h('div', { key: 'body' }, [
                h('strong', { key: 'title' }, entry.title),
                h('p', { key: 'decision', className: 'wb-pre' }, entry.decision),
                entry.rationale === '' ? null : h('p', {
                  key: 'why', className: 'wb-muted wb-small',
                }, `${t('decisionRationale')}: ${entry.rationale}`),
              ]),
              h('span', { key: 'time', className: 'wb-muted wb-small' }, shortTime(entry.createdAt)),
            ]))),
          h('div', { key: 'add', className: 'wb-form-card' }, [
            h('h3', { key: 'head', className: 'wb-form-head' }, t('decisionAddHeading')),
            h('label', { key: 'title', className: 'wb-form-field' }, [
              h('span', { key: 'label', className: 'wb-form-field-label' }, t('decisionTitle')),
              h('input', {
                key: 'input', className: 'wb-input',
                'aria-label': t('decisionTitle'), 'data-testid': 'decision-title',
                value: decisionDraft.title,
                onChange: (event) => setDecisionDraft({ ...decisionDraft, title: event.target.value }),
              }),
            ]),
            h('label', { key: 'decision', className: 'wb-form-field' }, [
              h('span', { key: 'label', className: 'wb-form-field-label' }, t('decisionText')),
              h('textarea', {
                key: 'input', className: 'wb-input wb-textarea', rows: 2,
                'aria-label': t('decisionText'), 'data-testid': 'decision-text',
                value: decisionDraft.decision,
                onChange: (event) => setDecisionDraft({ ...decisionDraft, decision: event.target.value }),
              }),
            ]),
            h('label', { key: 'rationale', className: 'wb-form-field' }, [
              h('span', { key: 'label', className: 'wb-form-field-label' }, t('decisionWhyLabel')),
              h('input', {
                key: 'input', className: 'wb-input',
                'aria-label': t('decisionWhyLabel'), 'data-testid': 'decision-rationale',
                value: decisionDraft.rationale,
                onChange: (event) => setDecisionDraft({ ...decisionDraft, rationale: event.target.value }),
              }),
            ]),
            h('div', { key: 'actions', className: 'wb-form-actions' }, h('button', {
              key: 'submit', type: 'button', className: 'wb-btn wb-btn-primary',
              'data-testid': 'decision-add',
              disabled: busy || decisionDraft.title.trim() === '' || decisionDraft.decision.trim() === '',
              onClick: () => run(async () => {
                await commands.recordProjectDecision({
                  projectId: project.id,
                  title: decisionDraft.title.trim(),
                  decision: decisionDraft.decision.trim(),
                  rationale: decisionDraft.rationale,
                })
                setDecisionDraft({ title: '', decision: '', rationale: '' })
              }, t('decisionRecorded')),
            }, t('addDecision'))),
          ]),
        ])
      } else if (tab === 'policy') {
        const linesOf = (value) => String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
        const autonomyOptions = ['manual', 'assisted', 'bounded_auto']
        const setPolicy = (patch) => setPolicyDraft((current) => ({ ...current, ...patch }))
        const narrowingField = (key, onKey, labelKey, testid, hintKey, enabledKey, placeholder) => h('div', {
          key, className: 'wb-field',
        }, [
          h('span', { key: 'label' }, t(labelKey)),
          h('label', { key: 'toggle', className: 'wb-field-inline' }, [
            h('input', {
              key: 'checkbox',
              type: 'checkbox',
              'data-testid': `${testid}-enabled`,
              checked: policyDraft[onKey],
              onChange: (event) => setPolicy({ [onKey]: event.target.checked }),
            }),
            h('span', { key: 'text' }, t(enabledKey)),
          ]),
          h('textarea', {
            key: 'input',
            className: 'wb-input wb-textarea',
            rows: 3,
            'data-testid': testid,
            placeholder,
            disabled: !policyDraft[onKey],
            value: policyDraft[key],
            onChange: (event) => setPolicy({ [key]: event.target.value }),
          }),
          h('span', { key: 'hint', className: 'wb-muted wb-small' }, t(hintKey)),
        ])
        panel = h('section', {
          key: 'policy', className: 'wb-section wb-context-panel', 'data-testid': 'project-policy',
          'aria-label': t('projectPolicy'),
        }, [
          h('p', { key: 'lead', className: 'wb-muted wb-small wb-context-lead' }, t('projectPolicyLead')),
          h('div', { key: 'form', className: 'wb-settings-fields' }, [
            h('label', { key: 'network', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyNetwork')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'project-policy-network',
                value: policyDraft.network,
                onChange: (event) => setPolicy({ network: event.target.value }),
              }, [
                h('option', { key: 'inherit', value: '' }, t('projectPolicyInherit')),
                h('option', { key: 'read', value: 'web-read' }, t('policyNetworkRead')),
                h('option', { key: 'full', value: 'web-full' }, t('policyNetworkFull')),
                h('option', { key: 'none', value: 'none' }, t('policyNetworkNone')),
              ]),
            ]),
            h('label', { key: 'max', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyCeiling')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'project-policy-max-autonomy',
                value: policyDraft.maxAutonomy,
                onChange: (event) => setPolicy({ maxAutonomy: event.target.value }),
              }, [
                h('option', { key: 'inherit', value: '' }, t('projectPolicyInherit')),
                ...autonomyOptions.map((autonomy) => h('option', { key: autonomy, value: autonomy },
                  t(AUTONOMY_LABELS[autonomy]))),
              ]),
            ]),
            h('label', { key: 'default', className: 'wb-field' }, [
              h('span', { key: 'label' }, t('policyDefault')),
              h('select', {
                key: 'select',
                className: 'wb-input wb-select',
                'data-testid': 'project-policy-default-autonomy',
                value: policyDraft.defaultAutonomy,
                onChange: (event) => setPolicy({ defaultAutonomy: event.target.value }),
              }, [
                h('option', { key: 'inherit', value: '' }, t('projectPolicyInherit')),
                ...autonomyOptions.map((autonomy) => h('option', { key: autonomy, value: autonomy },
                  t(AUTONOMY_LABELS[autonomy]))),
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
                'data-testid': 'project-policy-max-tool-calls',
                placeholder: t('projectPolicyInherit'),
                value: policyDraft.maxToolCalls,
                onChange: (event) => setPolicy({ maxToolCalls: event.target.value }),
              }),
              h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('projectPolicyMaxToolCallsHint')),
            ]),
            narrowingField('tools', 'toolsOn', 'policyToolsTitle', 'project-policy-tools',
              'projectPolicyToolsHint', 'projectPolicyToolsEnabled', 'read, write'),
            narrowingField('readRoots', 'readOn', 'policyReadRoots', 'project-policy-read-roots',
              'projectPolicyReadRootsHint', 'projectPolicyReadRootsEnabled', '/path/to/dir'),
            narrowingField('writeRoots', 'writeOn', 'policyWriteRoots', 'project-policy-write-roots',
              'projectPolicyWriteRootsHint', 'projectPolicyWriteRootsEnabled', '/path/to/dir'),
          ]),
          h('div', { key: 'actions', className: 'wb-context-actions' }, [
            policyDirty ? h('span', { key: 'dirty', className: 'wb-hint' }, t('unsavedChanges')) : null,
            h('button', {
              key: 'save',
              type: 'button',
              className: 'wb-btn wb-btn-primary',
              'data-testid': 'project-policy-save',
              disabled: busy || !policyDirty,
              onClick: () => run(() => commands.updateProjectPolicy({
                id: project.id,
                policy: {
                  tools: policyDraft.toolsOn ? linesOf(policyDraft.tools) : null,
                  readRoots: policyDraft.readOn ? linesOf(policyDraft.readRoots) : null,
                  writeRoots: policyDraft.writeOn ? linesOf(policyDraft.writeRoots) : null,
                  network: policyDraft.network === '' ? null : policyDraft.network,
                  defaultAutonomy: policyDraft.defaultAutonomy === '' ? null : policyDraft.defaultAutonomy,
                  maxAutonomy: policyDraft.maxAutonomy === '' ? null : policyDraft.maxAutonomy,
                  budget: policyDraft.maxToolCalls === '' ? null : { maxToolCalls: Number(policyDraft.maxToolCalls) },
                },
              }), t('projectPolicySaved'), true),
            }, t('projectPolicySave')),
          ]),
        ])
      } else {
        // The tab already names this panel; a heading repeating it said
        // nothing. The lead explains what the two fields are for instead.
        panel = h('section', {
          key: 'context', className: 'wb-section wb-context-panel', 'data-testid': 'project-context',
          'aria-label': t('projectContext'),
        }, [
          h('p', { key: 'lead', className: 'wb-muted wb-small wb-context-lead' }, t('projectContextLead')),
          h('div', { key: 'form', className: 'wb-context-form' }, [
            h('label', { key: 'brief', className: 'wb-field' }, h('span', null, t('nwBrief')),
              h('textarea', {
                className: 'wb-input wb-textarea', rows: 5, value: brief,
                'data-testid': 'project-brief-input',
                onChange: (event) => setBrief(event.target.value),
              })),
            h('label', { key: 'team', className: 'wb-field' }, h('span', null, t('teamContextField')),
              h('textarea', {
                className: 'wb-input wb-textarea', rows: 5, value: teamContext,
                'data-testid': 'project-team-context-input',
                placeholder: t('teamContextPlaceholder'),
                onChange: (event) => setTeamContext(event.target.value),
              })),
            h('div', { key: 'actions', className: 'wb-context-actions' }, [
              dirty ? h('span', { key: 'dirty', className: 'wb-hint' }, t('unsavedChanges')) : null,
              h('button', {
                key: 'save', type: 'button', className: 'wb-btn wb-btn-primary',
                'data-testid': 'project-context-save', disabled: busy || !dirty,
                onClick: () => run(() => commands.updateProjectContext({
                  id: project.id,
                  context: {
                    ...(detail.project.contextJson ?? {}),
                    brief,
                    teamContext,
                  },
                }), t('briefSaved')),
              }, t('saveBrief')),
            ]),
          ]),
        ])
      }

      return h('div', { className: 'wb-page', 'data-testid': 'project-home' }, [
        h('div', { key: 'head', className: 'wb-focus-head' }, [
          h('div', { key: 'title' }, [
            h('button', {
              key: 'back', type: 'button', className: 'wb-link', 'data-testid': 'project-back',
              onClick: onBack,
            }, `← ${t('projects')}`),
            h('h1', { key: 'h', className: 'wb-page-title' }, projectTitle(project, t)),
            h('p', { key: 'p', className: 'wb-muted' }, (() => {
              // The brief is the project's own description; an empty
              // `description` column must not make a project with a brief
              // look undescribed.
              const own = projectDescription(project, t)
              if (own !== '') return own
              const briefText = detail?.project.contextJson?.brief ?? project.contextJson?.brief ?? ''
              return briefText.trim() === '' ? t('projectNoDescription') : briefText
            })()),
          ]),
          h('div', { key: 'actions', className: 'wb-inline' }, [
            // On the brief tab itself this button pointed at the form already
            // on screen: a press that visibly did nothing. It stays as the
            // shortcut from every other tab, where it saves the tab hunt.
            tab === 'context'
              ? null
              : h('button', {
                key: 'brief', type: 'button', className: 'wb-btn wb-btn-small',
                'data-testid': 'project-edit-brief', onClick: () => setTab('context'),
              }, t('editBrief')),
            // Rename, archive and delete live in Settings; a project page that
            // never said so left the reader searching for them.
            onManage === undefined ? null : h('button', {
              key: 'manage', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
              'data-testid': 'project-manage', title: t('projectManageHint'),
              onClick: onManage,
            }, t('projectManage')),
            h('button', {
              key: 'new', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
              'data-testid': 'project-new-work', onClick: onNewWork,
            }, t('newWorkInProject')),
          ]),
        ]),
        tabNav,
        // Same shape as the Work Room's panels: the selected tab names it, and
        // its id is the one the tab's aria-controls promises.
        h('div', {
          key: 'panel',
          id: `project-panel-${tab}`,
          role: 'tabpanel',
          'aria-labelledby': `project-tab-${tab}`,
          className: 'wb-project-panel',
          'data-testid': `project-panel-${tab}`,
        }, panel),
      ])
    }

