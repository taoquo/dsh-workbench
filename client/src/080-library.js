    function methodPhases(list) {
      const groups = new Map()
      for (const entry of list ?? []) {
        const phase = typeof entry?.phase === 'string' && entry.phase !== '' ? entry.phase : 'other'
        const bucket = groups.get(phase)
        if (bucket === undefined) groups.set(phase, [entry])
        else bucket.push(entry)
      }
      return [...groups.entries()]
    }

    function LibraryPage({ library, t, openSkill, onOpenSkill, stale, onRetry }) {
      const skills = library?.skills ?? []
      const [principles, setPrinciples] = React.useState(null)
      const [principlesOpen, setPrinciplesOpen] = React.useState(false)
      // The method library is its own read model: the playbooks a pack ships,
      // including the ones no workflow manifest points at yet. Each one can be
      // opened to read the text the stage would be given.
      const [methods, setMethods] = React.useState(null)
      const [methodsError, setMethodsError] = React.useState(null)
      const [methodsReload, setMethodsReload] = React.useState(0)
      const [openMethod, setOpenMethod] = React.useState(null)
      // The always-present toggle under the preview; the head's 收起原则 hands
      // focus back here, because that head control is the one that disappears.
      const principlesToggleRef = React.useRef(null)
      // A pack row and a skill row looked the same: same two columns, same
      // hover tint, same pointer cursor. The skill opened a detail and the
      // pack did nothing, so a click on it was answered with silence.
      const [openPack, setOpenPack] = React.useState(null)
      const detailRef = React.useRef(null)
      const detailTitleRef = React.useRef(null)
      const skillRowRefs = React.useRef({})
      const lastOpenRef = React.useRef(null)
      const skill = openSkill === null
        ? null
        : (skills.find((entry) => (entry.id ?? entry.name) === openSkill) ?? null)
      // The detail card opens above the list; on a phone the tapped row can sit
      // below the viewport edge, so opening it must move the eye to the card.
      // Focus goes with the eye: the card is inserted before the list, so a
      // reader who pressed Enter on a row would otherwise tab into the next
      // row and never reach 「关闭」. The card's title takes focus, and closing
      // hands it back to the row that opened the card.
      React.useEffect(() => {
        if (openSkill !== null) {
          lastOpenRef.current = openSkill
          if (detailRef.current !== null) detailRef.current.scrollIntoView({ block: 'nearest' })
          const focusTitle = () => {
            const title = detailTitleRef.current
            if (title !== null && typeof title.focus === 'function') title.focus({ preventScroll: true })
          }
          // A skill can also be opened from ⌘K, whose unmount cleanup puts
          // focus back on its own opener. That cleanup runs in the same
          // passive-effect flush as this effect, so focusing here would lose
          // the race; a zero-delay timer lands the keyboard on the card.
          const timer = typeof setTimeout === 'function' ? setTimeout(focusTitle, 0) : null
          if (timer === null) focusTitle()
          return () => {
            if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer)
          }
        }
        const back = lastOpenRef.current === null ? null : skillRowRefs.current[lastOpenRef.current]
        lastOpenRef.current = null
        if (back !== null && back !== undefined && back.isConnected
          && typeof back.focus === 'function') back.focus()
        return undefined
        // Opening from ⌘K switches to this tab before the library read lands,
        // so the first run finds no card to focus. The lookup resolving is the
        // moment the title exists.
      }, [openSkill, skill === null])
      React.useEffect(() => {
        let live = true
        queries.principles()
          .then((value) => { if (live) setPrinciples(value) })
          .catch(() => { if (live) setPrinciples({ available: false, content: '' }) })
        return () => { live = false }
      }, [])
      React.useEffect(() => {
        let live = true
        queries.playbooks()
          .then((value) => {
            if (!live) return
            setMethods(Array.isArray(value?.playbooks) ? value.playbooks : [])
            setMethodsError(null)
          })
          .catch((cause) => { if (live) { setMethods(null); setMethodsError(cause) } })
        return () => { live = false }
      }, [methodsReload])
      // Runtime metadata is English. A skill the panel knows is described in
      // the panel's own language; an unknown one keeps the runtime text rather
      // than showing a blank.
      const skillText = (entry, field) => dictLabel(
        `skill${field === 'whenToUse' ? 'When' : 'Desc'}_${entry.name ?? entry.id ?? ''}`,
        typeof entry[field] === 'string' ? entry[field] : '',
        t,
      )
      // The row that opened this card is labelled in the panel's language, so
      // the card must not switch back to the runtime handle: a reader who
      // clicked 架构设计 should not land on 「技能详情 · architect」. The handle
      // stays available as a fact row, for anyone invoking it from a shell.
      const skillName = (entry) => entry.name ?? entry.id ?? String(entry)
      const skillLabel = (entry) => dictLabel(`skillTitle_${skillName(entry)}`, skillName(entry), t)

      return h('div', { className: 'wb-page', 'data-testid': 'library-page' }, [
        h('div', { key: 'head', className: 'wb-focus-head' }, [
          h('div', { key: 'title' }, [
            h('h1', { key: 'h', className: 'wb-page-title' }, t('library')),
            h('p', { key: 'p', className: 'wb-muted' }, t('libraryIntro')),
          ]),
        ]),
        stale === undefined || stale === null ? null : h('div', {
          key: 'stale', className: 'wb-banner', 'data-testid': 'library-stale',
        }, [
          h('div', { key: 'body', className: 'wb-banner-body' }, [
            h('strong', { key: 'title' }, stale),
            h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('staleList')),
          ]),
          h('button', {
            key: 'retry', type: 'button', className: 'wb-btn', onClick: onRetry,
          }, t('retry')),
        ]),
        skill === null ? null : h('section', {
          key: 'skill-detail', ref: detailRef, className: 'wb-section wb-skill-detail',
          id: 'library-skill-detail', 'aria-labelledby': 'library-skill-detail-title',
          'data-testid': 'library-skill-detail',
          // Escape is how this panel's neighbours (palette, dialogs) dismiss.
          // Without it, Escape dropped focus to <body> and left the card open.
          onKeyDown: (event) => {
            if (event.key !== 'Escape' || event.isComposing) return
            event.stopPropagation()
            onOpenSkill(null)
          },
        }, [
          h('div', { key: 'head', className: 'wb-section-title' }, [
            h('h2', {
              key: 'title', id: 'library-skill-detail-title', tabIndex: -1, ref: detailTitleRef,
            }, `${t('librarySkillDetail')} · ${skillLabel(skill)}`),
            h('button', {
              key: 'close', type: 'button', className: 'wb-btn wb-btn-small',
              onClick: () => onOpenSkill(null),
            }, t('close')),
          ]),
          h('div', { key: 'state', className: 'wb-inline' }, [
            h('span', { key: 'chip', className: 'wb-review-chip wb-review-accepted' }, t('libraryEnabled')),
            h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('libraryEnableHint')),
          ]),
          // Prose gets prose, not a dump of runtime field names: description
          // and when-to-use read as two short sections; provider and
          // invocation stay as facts.
          h('div', { key: 'body', className: 'wb-skill-body' }, [
            h('section', { key: 'about', className: 'wb-skill-field' }, [
              h('h3', { key: 'h' }, t('skillAbout')),
              h('p', { key: 'p' }, skillText(skill, 'description')),
            ]),
            typeof skill.whenToUse !== 'string' || skill.whenToUse === ''
              ? null
              : h('section', { key: 'when', className: 'wb-skill-field' }, [
                h('h3', { key: 'h' }, t('skillWhen')),
                h('p', { key: 'p' }, skillText(skill, 'whenToUse')),
              ]),
            h('dl', { key: 'facts', className: 'wb-facts wb-skill-facts' }, [
              skillLabel(skill) === skillName(skill) ? null : h('div', { key: 'id' }, [
                h('dt', { key: 'k' }, t('skillIdentifier')),
                h('dd', { key: 'v' }, skillName(skill)),
              ]),
              h('div', { key: 'source' }, [
                h('dt', { key: 'k' }, t('skillSource')),
                h('dd', { key: 'v' }, [
                  skill.provider ?? '',
                  skill.source === 'bundled' ? t('skillSourceBundled') : (skill.source ?? ''),
                ].filter((part) => part !== '').join(' · ')),
              ]),
              h('div', { key: 'invoke' }, [
                h('dt', { key: 'k' }, t('skillInvocation')),
                h('dd', { key: 'v' }, [
                  skill.invocation?.modelInvocable === true ? t('skillModelInvocable') : null,
                  skill.invocation?.userInvocable === true ? t('skillUserInvocable') : null,
                ].filter(Boolean).join(' · ') || '—'),
              ]),
            ]),
          ]),
        ]),
        h('section', { key: 'skills', className: 'wb-section', 'data-testid': 'library-skills' }, [
          h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null,
            t('librarySkills'), ' ',
            h('span', { className: 'wb-count' }, String(skills.length)))),
          skills.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted' }, t('librarySkillsEmpty'))
            : h('ul', { key: 'list', className: 'wb-list wb-lib-list' }, skills.map((entry, index) => {
              const skillKey = entry.id ?? entry.name ?? index
              const skillId = entry.name ?? entry.id ?? String(entry)
              return h('li', {
                key: skillKey,
              }, h('button', {
                type: 'button',
                className: `wb-row wb-skill-row${openSkill === skillKey ? ' wb-skill-row-open' : ''}`,
                'aria-expanded': openSkill === skillKey ? 'true' : 'false',
                // The detail panel exists only while a row is open, so only
                // that row names it.
                'aria-controls': openSkill === skillKey ? 'library-skill-detail' : undefined,
                'data-testid': `library-skill-${skillKey}`,
                ref: (node) => { skillRowRefs.current[skillKey] = node },
                // The handle still matters — it is what an invocation spells —
                // so it stays on the button as its tooltip and in the detail
                // header. The row itself speaks the page's language.
                title: skillId,
                // A pack row toggles; a skill row used to stay open on a second
                // click, so two rows in the same list answered the same gesture
                // differently.
                onClick: () => onOpenSkill(openSkill === skillKey ? null : skillKey),
              }, [
              h('span', { key: 'name', className: 'wb-row-title wb-skill-name' },
                dictLabel(`skillTitle_${skillId}`, skillId, t)),
              entry.description === undefined
                ? null
                : h('span', {
                  key: 'desc', className: 'wb-muted wb-small wb-skill-desc',
                }, skillText(entry, 'description')),
              // Hover underline is invisible on touch; a chevron says "opens".
              h('span', { key: 'go', className: 'wb-lib-go', 'aria-hidden': 'true' }, '›'),
              ]))
            })),
        ]),
        h('section', { key: 'methods', className: 'wb-section', 'data-testid': 'library-methods' }, [
          h('div', { key: 'head', className: 'wb-section-title' }, [
            h('h2', { key: 'h' }, t('libraryMethods'), ' ',
              h('span', { className: 'wb-count' }, String((methods ?? []).length))),
            methodsError === null ? null : h('button', {
              key: 'retry', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'library-methods-retry',
              onClick: () => setMethodsReload((value) => value + 1),
            }, t('retry')),
          ]),
          h('p', { key: 'intro', className: 'wb-muted wb-small' }, t('libraryMethodsIntro')),
          methodsError !== null
            ? h('p', {
              key: 'failed', className: 'wb-error-text wb-small',
              'data-testid': 'library-methods-error',
              title: String(methodsError?.message ?? methodsError),
            }, t('libraryMethodsLoadFailed'))
            : methods === null
              ? h('p', { key: 'loading', className: 'wb-muted' }, t('loading'))
              : methods.length === 0
                ? h('p', { key: 'empty', className: 'wb-muted' }, t('libraryMethodsEmpty'))
                : h('div', { key: 'groups' }, methodPhases(methods).map(([phase, entries]) => h('div', {
                  key: phase, className: 'wb-method-phase', 'data-testid': `library-method-phase-${phase}`,
                }, [
                  h('h3', { key: 'phase', className: 'wb-method-phase-title' }, stageLabel(phase, t)),
                  h('ul', { key: 'list', className: 'wb-list wb-lib-list' }, entries.map((entry) => {
                    const open = openMethod === entry.id
                    const referencedBy = Array.isArray(entry.referencedBy) ? entry.referencedBy : []
                    return h('li', {
                      key: entry.id, 'data-testid': `library-method-${entry.id}`,
                    }, [
                      h('button', {
                        key: 'row',
                        type: 'button',
                        className: `wb-row wb-method-row${open ? ' wb-method-row-open' : ''}`,
                        'aria-expanded': open ? 'true' : 'false',
                        'aria-controls': open ? `method-body-${entry.id}` : undefined,
                        'data-testid': `library-method-toggle-${entry.id}`,
                        onClick: () => setOpenMethod(open ? null : entry.id),
                      }, [
                        h('span', { key: 'title', className: 'wb-row-title wb-playbook-name' },
                          entry.title ?? entry.id),
                        h('span', { key: 'meta', className: 'wb-method-meta' }, [
                          h('span', { key: 'summary', className: 'wb-muted wb-small' },
                            entry.summary ?? ''),
                          h('span', { key: 'refs', className: 'wb-muted wb-small' },
                            referencedBy.length === 0
                              ? t('playbookUnreferenced')
                              : fmt(t('playbookReferencedBy'), { names: referencedBy.join(t('listJoin')) })),
                        ]),
                        h('span', { key: 'go', className: 'wb-method-toggle' },
                          open ? t('playbookHide') : t('playbookShow')),
                      ]),
                      open ? h('div', {
                        key: 'body', id: `method-body-${entry.id}`,
                        className: 'wb-method-body', 'data-testid': `library-method-body-${entry.id}`,
                      }, h('article', { className: 'wb-doc-article' },
                        renderMarkdown(entry.content ?? '', `method-${entry.id}`, null))) : null,
                    ])
                  })),
                ]))),
        ]),
        h('section', { key: 'playbooks', className: 'wb-section', 'data-testid': 'library-playbooks' }, [
          h('div', { key: 'head', className: 'wb-section-title' }, h('h2', null,
            t('libraryPacks'), ' ',
            h('span', { className: 'wb-count' }, String((library?.playbooks ?? []).length)))),
          (library?.playbooks ?? []).length === 0
            ? h('p', { key: 'empty', className: 'wb-muted' }, t('libraryPlaybooksEmpty'))
            : h('ul', { key: 'list', className: 'wb-list wb-lib-list' }, library.playbooks.map((playbook) => {
              const stages = playbook.stages ?? []
              const open = openPack === playbook.id
              return h('li', {
                key: playbook.id, 'data-testid': `library-playbook-${playbook.id}`,
              }, [
                h('button', {
                  key: 'row',
                  type: 'button',
                  className: `wb-row wb-playbook-row${open ? ' wb-playbook-row-open' : ''}`,
                  'aria-expanded': open ? 'true' : 'false',
                  // The stage list is created on expand; a closed pack has
                  // nothing for the reference to point at.
                  'aria-controls': open ? `playbook-stages-${playbook.id}` : undefined,
                  'data-testid': `library-playbook-toggle-${playbook.id}`,
                  onClick: () => setOpenPack(open ? null : playbook.id),
                }, [
                  h('span', { key: 'title', className: 'wb-row-title wb-playbook-name' }, workflowLabel(playbook.title, t)),
                  h('span', { key: 'meta', className: 'wb-muted wb-small' },
                    `${countLabel(stages.length, 'libraryStagesOne', 'libraryStages', t)} · ${stages.map((stage) => stageLabel(stage.title, t)).join(' → ')}`),
                  h('span', { key: 'go', className: 'wb-lib-go', 'aria-hidden': 'true' }, '›'),
                ]),
                // The summary line names the stages; the expanded list adds
                // what the one-line version has no room for — who runs each
                // stage and what it is allowed to do.
                open ? h('ol', {
                  key: 'stages', id: `playbook-stages-${playbook.id}`,
                  className: 'wb-plan-stages wb-pack-stages',
                }, stages.map((stage, index) => h('li', {
                  key: stage.id, className: 'wb-plan-stage',
                }, [
                  h('span', { key: 'n', className: 'wb-stage-n', 'aria-hidden': 'true' }, String(index + 1)),
                  h('span', { key: 'body', className: 'wb-stage-body' }, [
                    h('strong', { key: 't' }, stageLabel(stage.title, t)),
                    h('span', { key: 'meta', className: 'wb-muted wb-small' },
                      [
                        stage.agentProfile ? roleLabel(stage.agentProfile, t) : '',
                        (stage.capabilities ?? []).map((capability) => capabilityLabel(capability, t))
                          .filter((label) => label !== '').join(' · '),
                        // The stage prompt now carries this checklist, so the
                        // plan says which method the stage will follow.
                        typeof stage.playbook === 'string' && stage.playbook !== ''
                          ? fmt(t('nwPlaybookLabel'), { name: stage.playbook })
                          : '',
                      ].filter((part) => part !== '').join(' · ')),
                  ]),
                ]))) : null,
              ])
            })),
        ]),
        h('section', { key: 'principles', className: 'wb-section', 'data-testid': 'library-principles' }, [
          // The path is where the text came from, not part of its title: inside
          // the h2 a screen reader announced the heading as
          // 「原则 packs/core/PRINCIPLES.md」. It stays visible beside the
          // heading, in the row's own group.
          // The expanded text is 2,098px tall. Its only way back was the toggle
          // below it, which moved 1,838px down the moment it was pressed; a
          // reader who wanted to stop had to scroll the whole document to find
          // it. The open state also puts a 收起原则 at the section's own head.
          h('div', { key: 'head', className: 'wb-section-title' }, [
            h('div', { key: 'title', className: 'wb-title-group' }, [
              h('h2', { key: 'h' }, t('libraryPrinciples')),
              principles?.path === undefined ? null : h('span', {
                key: 'path', className: 'wb-muted wb-small wb-section-path',
                // The chip ellipsizes when the row is narrow (English 390 keeps
                // 89 of its 186px); the file's real path stays available.
                title: principles.path,
              }, principles.path),
            ]),
            principles?.available === true && principlesOpen ? h('button', {
              key: 'collapse', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'principles-collapse-top', 'aria-controls': 'principles-body',
              onClick: () => {
                setPrinciplesOpen(false)
                // This control leaves the page with the open text. The preview's
                // own toggle never leaves, so focus goes there instead of <body>.
                const focusPreviewToggle = () => {
                  const node = principlesToggleRef.current
                  if (node !== null && typeof node.focus === 'function') node.focus({ preventScroll: true })
                }
                if (typeof setTimeout === 'function') setTimeout(focusPreviewToggle, 0)
              },
            }, t('principlesCollapse')) : null,
          ]),
          principles === null
            ? h('p', { key: 'loading', className: 'wb-muted' }, t('loading'))
            : principles.available !== true
              ? h('p', { key: 'empty', className: 'wb-muted' }, t('libraryPrinciplesEmpty'))
              : h('div', { key: 'text', className: `wb-principles${principlesOpen ? ' wb-principles-open' : ''}` }, [
                h('div', { key: 'body', id: 'principles-body', className: 'wb-principles-body', 'data-testid': 'principles-text' },
                  principlesToNodes(principles.content, t)),
                h('button', {
                  key: 'toggle', type: 'button', className: 'wb-btn wb-btn-small wb-principles-toggle',
                  ref: principlesToggleRef,
                  'data-testid': 'principles-toggle', 'aria-expanded': principlesOpen ? 'true' : 'false',
                  'aria-controls': 'principles-body',
                  onClick: () => setPrinciplesOpen((open) => !open),
                }, principlesOpen
                  ? t('principlesCollapse')
                  : fmt(t('principlesExpand'), { n: principlesRules(principles.content) })),
              ]),
        ]),
        h(TriggersSection, { key: 'triggers', t }),
      ])
    }

