    const TASK_RECIPES = [
      { id: 'research', type: 'research', titleKey: 'recipeResearchTitle', hintKey: 'recipeResearchHint', objectiveKey: 'recipeResearchObjective', acceptanceKey: 'recipeResearchAcceptance' },
      { id: 'bug', type: 'engineering', titleKey: 'recipeBugTitle', hintKey: 'recipeBugHint', objectiveKey: 'recipeBugObjective', acceptanceKey: 'recipeBugAcceptance' },
      { id: 'document', type: 'document', titleKey: 'recipeDocumentTitle', hintKey: 'recipeDocumentHint', objectiveKey: 'recipeDocumentObjective', acceptanceKey: 'recipeDocumentAcceptance' },
      { id: 'shipping', type: 'automation', titleKey: 'recipeShippingTitle', hintKey: 'recipeShippingHint', objectiveKey: 'recipeShippingObjective', acceptanceKey: 'recipeShippingAcceptance' },
      { id: 'investigation', type: 'analysis', titleKey: 'recipeInvestigationTitle', hintKey: 'recipeInvestigationHint', objectiveKey: 'recipeInvestigationObjective', acceptanceKey: 'recipeInvestigationAcceptance' },
      { id: 'report', type: 'general', titleKey: 'recipeReportTitle', hintKey: 'recipeReportHint', objectiveKey: 'recipeReportObjective', acceptanceKey: 'recipeReportAcceptance' },
    ]

    function CreateTask({ projects, t, busy, onClose, onCreate, defaultProjectId, defaultTitle }) {
      // Quick Delegate (⌘J) opens this same composer with the page's project
      // already selected; the field stays editable so the context is a default,
      // never a decision made for the user.
      const firstProject = defaultProjectId === undefined || defaultProjectId === ''
        ? (projects[0]?.id ?? '')
        : (projects.some((project) => project.id === defaultProjectId) ? defaultProjectId : (projects[0]?.id ?? ''))
      const [draft, setDraft] = React.useState({
        title: typeof defaultTitle === 'string' ? defaultTitle : '',
        objective: '',
        projectId: firstProject,
        type: 'general',
        priority: 'normal',
        acceptance: '',
        scope: '',
        exclusions: '',
      })
      // Two steps: state the intent, then confirm the brief the router derived
      // from it. Nothing is written until the second step is confirmed, so the
      // first step is a composition surface, not a half-created record.
      const [step, setStep] = React.useState(1)
      const [plan, setPlan] = React.useState(null)
      const [previewing, setPreviewing] = React.useState(false)
      const [previewError, setPreviewError] = React.useState(null)
      // Drafting turns the intent into the brief's other fields. It is a
      // separate request from the plan preview, so each says what it is
      // waiting for, and the source of the draft is shown where it lands.
      const [drafting, setDrafting] = React.useState(false)
      const [draftError, setDraftError] = React.useState(null)
      const [drafted, setDrafted] = React.useState(null)
      const [askDiscard, setAskDiscard] = React.useState(false)
      // Files the stages will be given. They are chosen in step two, beside the
      // brief they belong to, and are uploaded once the task exists.
      const [files, setFiles] = React.useState([])
      // External sources attached through a connector: a reference in the
      // stage brief, not a downloaded copy. Added after the task exists.
      const [sources, setSources] = React.useState([])
      const [sourceDraft, setSourceDraft] = React.useState({
        connector: 'web', uri: '', title: '', note: '',
      })
      const [sourceInvalid, setSourceInvalid] = React.useState(false)
      const fileInputRef = React.useRef(null)
      const modalRef = React.useRef(null)
      const titleRef = React.useRef(null)
      const objectiveRef = React.useRef(null)
      // The Focus composer derives a title from the first line of the brief.
      // The same task must not need one more field through this door: the
      // title follows the brief until the person edits the title themselves.
      const titleTouchedRef = React.useRef(
        typeof defaultTitle === 'string' && defaultTitle !== '',
      )
      // The discard bar takes over the footer the reader was using; closing it
      // has to put the cursor back where they were, not on <body>. The control
      // that opened the question unmounts with its row, so the footer's first
      // button — the same spot, one layer up — is the fallback.
      const wasAskingRef = React.useRef(false)
      const askOpenerRef = React.useRef(null)
      React.useEffect(() => {
        if (wasAskingRef.current && !askDiscard) {
          const back = askOpenerRef.current
          const row = modalRef.current === null ? null : modalRef.current.querySelector('.wb-modal-actions')
          const node = back !== null && back !== undefined && back !== document.body && back.isConnected
            ? back
            : (row === null ? modalRef.current : row.querySelector('button'))
          if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus()
        }
        wasAskingRef.current = askDiscard
      }, [askDiscard])
      // Changing step swaps the whole form. Without this the aria-modal dialog
      // dropped focus to <body>, so the next Tab started outside it and a
      // screen reader never heard that the brief had arrived.
      const shownStepRef = React.useRef(step)
      React.useEffect(() => {
        if (shownStepRef.current === step) return
        shownStepRef.current = step
        const node = step === 2 ? objectiveRef.current : titleRef.current
        if (node !== null && typeof node.focus === 'function') node.focus()
      }, [step])
      const set = (key) => (event) => setDraft({ ...draft, [key]: event.target.value })
      const lines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean)
      const acceptanceLines = lines(draft.acceptance)
      const stepOneValid = draft.title.trim() !== '' && draft.objective.trim() !== ''
      // Criteria are optional: leaving the field blank asks the workbench to
      // draft them from the brief.
      const valid = stepOneValid
      const pristine = draft.title === '' && draft.objective === ''
        && draft.acceptance === '' && draft.scope === '' && draft.exclusions === ''
        && files.length === 0 && sources.length === 0
        && sourceDraft.uri === '' && sourceDraft.title === '' && sourceDraft.note === ''
      // Closing a half-written brief is destructive, so a dirty dialog asks
      // first; a pristine one closes immediately, as Esc should.
      const requestClose = () => {
        if (pristine) { onClose(); return }
        askOpenerRef.current = document.activeElement
        setAskDiscard(true)
      }

      const goPreview = async () => {
        if (!stepOneValid) return
        setPreviewing(true)
        setPreviewError(null)
        try {
          const preview = await commands.previewPlan({
            title: draft.title.trim(),
            objective: draft.objective.trim(),
            type: draft.type,
          })
          setPlan(preview)
          setStep(2)
        } catch (cause) {
          setPreviewError(cause)
        } finally {
          setPreviewing(false)
        }
      }

      // Ask the workbench to write the brief from the intent, then show it in
      // step two where every field can be edited. What the person typed is
      // replaced only by what they asked for: the title stays theirs once
      // they have touched it, and a type they chose is not second-guessed.
      const goDraft = async () => {
        if (!stepOneValid || drafting || previewing) return
        setDrafting(true)
        setDraftError(null)
        try {
          const result = await commands.draftBrief({
            title: draft.title.trim(),
            objective: draft.objective.trim(),
            type: draft.type,
          })
          const brief = result?.brief ?? {}
          const next = {
            ...draft,
            objective: typeof brief.objective === 'string' && brief.objective.trim() !== ''
              ? brief.objective
              : draft.objective,
            scope: (Array.isArray(brief.scope) ? brief.scope : []).join('\n'),
            exclusions: (Array.isArray(brief.exclusions) ? brief.exclusions : []).join('\n'),
            acceptance: (Array.isArray(brief.acceptanceCriteria) ? brief.acceptanceCriteria : [])
              .map((entry) => (typeof entry === 'string' ? entry : entry?.description ?? ''))
              .filter((line) => line !== '')
              .join('\n'),
          }
          if (!titleTouchedRef.current && typeof brief.title === 'string' && brief.title.trim() !== '') {
            next.title = brief.title
          }
          if (typeof result?.type === 'string' && result.type !== '') next.type = result.type
          setDraft(next)
          setDrafted({
            by: result?.draftedBy === 'agent' ? 'agent' : 'auto',
            model: typeof result?.model === 'string' ? result.model : null,
          })
          setPreviewing(true)
          try {
            const preview = await commands.previewPlan({
              title: next.title.trim(),
              objective: next.objective.trim(),
              type: next.type,
            })
            setPlan(preview)
            setStep(2)
          } catch (cause) {
            setPreviewError(cause)
          } finally {
            setPreviewing(false)
          }
        } catch (cause) {
          setDraftError(cause)
        } finally {
          setDrafting(false)
        }
      }

      const submit = (start) => {
        const workflow = plan?.workflow ?? null
        onCreate({
          title: draft.title.trim(),
          objective: draft.objective.trim(),
          projectId: draft.projectId || undefined,
          type: draft.type,
          priority: draft.priority,
          acceptanceCriteria: acceptanceLines,
          scope: lines(draft.scope),
          exclusions: lines(draft.exclusions),
          workflowId: workflow === null ? undefined : workflow.id,
          planSummary: workflow === null
            ? null
            : `${workflow.title}: ${(workflow.stages ?? []).map((stage) => stage.title).join(' → ')}`,
          start,
          files: [...files],
          sources: [...sources],
        })
      }

      const addSourceFromDraft = () => {
        const uri = sourceDraft.uri.trim()
        if (uri === '') { setSourceInvalid(true); return }
        setSourceInvalid(false)
        setSources((previous) => {
          if (previous.some((entry) => entry.connector === sourceDraft.connector && entry.uri === uri)) {
            return previous
          }
          return [...previous, {
            connector: sourceDraft.connector,
            uri,
            title: sourceDraft.title.trim(),
            note: sourceDraft.note.trim(),
          }]
        })
        setSourceDraft({ connector: sourceDraft.connector, uri: '', title: '', note: '' })
      }

      // Keep the latest close handler without re-binding the listener on every
      // parent render; the cleanup restores focus to the button that opened it.
      // Escape steps back from the brief rather than discarding the intent.
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      const requestCloseRef = React.useRef(requestClose)
      requestCloseRef.current = requestClose
      const stepRef = React.useRef(step)
      stepRef.current = step
      const askDiscardRef = React.useRef(askDiscard)
      askDiscardRef.current = askDiscard
      React.useEffect(() => {
        const handleKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          // Escape backs out one layer at a time: the discard question first,
          // then the preview step, then the dialog itself.
          if (askDiscardRef.current) { setAskDiscard(false); return }
          if (stepRef.current === 2) setStep(1)
          else requestCloseRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const opener = document.querySelector('[data-testid="new-task"]')
          if (opener !== null && typeof opener.focus === 'function') opener.focus()
        }
      }, [])

      // Tabbing must cycle inside the dialog: leaving the last focusable wraps
      // to the first, and Shift+Tab from the first wraps to the last.
      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const active = document.activeElement
        if (event.shiftKey) {
          if (active === first || !root.contains(active)) {
            event.preventDefault()
            last.focus()
          }
        } else if (active === last || !root.contains(active)) {
          event.preventDefault()
          first.focus()
        }
      }

      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => {
          if (event.target === event.currentTarget) requestClose()
        },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'wb-create-title',
          'data-testid': 'create-dialog',
          tabIndex: -1,
          onKeyDown: (event) => {
            trapTab(event)
            // ⌘Enter submits the confirmed form from any field; in step one it
            // advances to the brief instead, which is the same intent.
            if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
            event.preventDefault()
            if (step === 1 && stepOneValid && !previewing) goPreview()
            else if (step === 2 && valid && !busy) submit(true)
          },
        },
          h('div', { className: 'wb-modal-head' }, [
            h('div', { key: 'titles' }, [
              h('h2', { key: 'title', id: 'wb-create-title' }, t('newTask')),
              // The step counter is the only thing that says the form changed;
              // as a live region it announces the move to the brief.
              h('p', {
                key: 'step', className: 'wb-modal-sub', 'data-testid': 'create-step',
                role: 'status',
              }, fmt(t('nwStepOf'), { current: step, total: 2 })),
            ]),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'wb-modal-close',
              'aria-label': t('close'),
              'data-testid': 'create-close',
              onClick: requestClose,
            }, '×'),
          ]),
          h('ol', { className: 'wb-steps', 'aria-label': t('newTask') }, [
            h('li', {
              key: 'intent',
              className: `wb-step${step === 1 ? ' wb-step-active' : ' wb-step-done'}`,
              'aria-current': step === 1 ? 'step' : undefined,
            }, [
              h('span', { key: 'n', className: 'wb-step-n', 'aria-hidden': 'true' }, '1'),
              h('span', { key: 'l' }, t('nwStepIntent')),
            ]),
            h('li', {
              key: 'brief',
              className: `wb-step${step === 2 ? ' wb-step-active' : ''}`,
              'aria-current': step === 2 ? 'step' : undefined,
            }, [
              h('span', { key: 'n', className: 'wb-step-n', 'aria-hidden': 'true' }, '2'),
              h('span', { key: 'l' }, t('nwStepBrief')),
            ]),
          ]),
          step === 1 ? [
            h('label', { key: 'title', className: 'wb-field' }, h('span', null, t('titleField'),
              h('span', { className: 'wb-required', 'aria-hidden': 'true' }, ' *')),
              h('input', {
                className: 'wb-input', value: draft.title,
                onChange: (event) => {
                  titleTouchedRef.current = true
                  setDraft({ ...draft, title: event.target.value })
                },
                ref: titleRef, autoFocus: true, 'data-testid': 'task-title-input',
                placeholder: t('nwTitlePlaceholder'),
                'aria-required': 'true', required: true,
              })),
            // The hint explains the field above it. As a plain child of the
            // 11px-gapped modal it sat exactly halfway between the textarea
            // and the three selects, reading as their caption instead.
            h('div', { key: 'objective', className: 'wb-field-stack' }, [
              h('label', { key: 'f', className: 'wb-field' }, h('span', null, t('objectiveField'),
                h('span', { className: 'wb-required', 'aria-hidden': 'true' }, ' *')),
                h('textarea', {
                  className: 'wb-input wb-textarea', rows: 4, value: draft.objective,
                  onChange: (event) => {
                    const value = event.target.value
                    setDraft((previous) => {
                      const next = { ...previous, objective: value }
                      if (!titleTouchedRef.current) {
                        const firstLine = value.split('\n')[0].trim()
                        next.title = firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine
                      }
                      return next
                    })
                  },
                  'data-testid': 'task-objective-input',
                  placeholder: t('nwObjectivePlaceholder'),
                  'aria-required': 'true', required: true,
                })),
              h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('nwIntentHint')),
              // Drafting is offered beside the intent, not instead of it: the
              // person still confirms every field in the next step.
              h('div', { key: 'draft', className: 'wb-attach-picker' }, [
                h('button', {
                  key: 'go', type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': 'task-draft-brief',
                  disabled: drafting || previewing || !stepOneValid,
                  'aria-busy': drafting ? 'true' : 'false',
                  onClick: goDraft,
                }, drafting ? t('nwDrafting') : t('nwDraftBrief')),
                h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('nwDraftHint')),
              ]),
            ]),
            // A recipe is a starting point, not a mode: it fills the same
            // fields the person would type, and every field stays editable.
            h('div', { key: 'recipes', className: 'wb-recipes', 'data-testid': 'create-recipes' }, [
              h('span', { key: 'label', className: 'wb-recipes-label' }, t('recipeLabel')),
              h('div', { key: 'chips', className: 'wb-recipe-chips' }, TASK_RECIPES.map((recipe) => h('button', {
                key: recipe.id,
                type: 'button',
                className: 'wb-recipe',
                'data-testid': `create-recipe-${recipe.id}`,
                onClick: () => setDraft({
                  ...draft,
                  title: t(recipe.titleKey),
                  objective: t(recipe.objectiveKey),
                  type: recipe.type,
                  acceptance: t(recipe.acceptanceKey),
                }),
              }, [
                h('strong', { key: 'title' }, t(recipe.titleKey)),
                h('span', { key: 'hint', className: 'wb-recipe-hint' }, t(recipe.hintKey)),
              ]))),
            ]),
            // Three selects of the same weight sit on one line. Two in a half
            // row and the third stretched across the full width read as if
            // priority belonged to a different field group.
            h('div', { key: 'grid', className: 'wb-grid3' },
              h('label', { className: 'wb-field' }, h('span', null, t('projectField')),
                h('select', { className: 'wb-input', value: draft.projectId, onChange: set('projectId'),
                  'data-testid': 'task-project-select' },
                  // An archived project cannot receive new work; listing it
                  // here offered a choice the server would refuse to honour.
                  projects.filter((project) => project.status !== 'archived')
                    .map((project) => h('option', {
                      key: project.id, value: project.id,
                    }, projectTitle(project, t))))),
              h('label', { className: 'wb-field' }, h('span', null, t('typeField')),
                h('select', { className: 'wb-input', value: draft.type, onChange: set('type'),
                  'data-testid': 'task-type-select' },
                  ['general', 'research', 'engineering', 'document', 'analysis', 'automation', 'review']
                    .map((type) => h('option', { key: type, value: type, title: type }, typeLabel(type, t))))),
              h('label', { className: 'wb-field' }, h('span', null, t('priorityField')),
                h('select', { className: 'wb-input', value: draft.priority, onChange: set('priority'),
                  'data-testid': 'task-priority-select' },
                  ['low', 'normal', 'high', 'urgent']
                    .map((priority) => h('option', { key: priority, value: priority }, localeRef(`priority_${priority}`)))))),
            previewError === null ? null : h('p', {
              key: 'preview-error', className: 'wb-create-hint', role: 'alert',
            }, errorTitle(previewError, t)),
            draftError === null ? null : h('p', {
              key: 'draft-error', className: 'wb-create-hint', role: 'alert',
              'data-testid': 'create-draft-error',
            }, errorTitle(draftError, t)),
            // The confirm replaces the footer instead of stacking beside it:
            // two sticky bars shared the bottom edge on a phone and the form's
            // buttons sat behind the question, still reachable by Tab.
            askDiscard ? null : h('div', { key: 'actions', className: 'wb-modal-actions wb-modal-actions-note' },
              // Step 2 explains its disabled primary button; step 1 did not,
              // so a half-filled form answered 「整理成 Brief」 with a dead
              // button and no sentence saying what was still missing.
              stepOneValid ? null : h('span', {
                className: 'wb-create-hint', 'data-testid': 'create-step1-hint',
              }, t('nwNeedStepOne')),
              h('button', { type: 'button', className: 'wb-btn', onClick: requestClose }, t('cancel')),
              h('button', {
                type: 'button',
                className: 'wb-btn wb-btn-primary',
                'data-testid': 'task-preview-submit',
                disabled: previewing || !stepOneValid,
                'aria-busy': previewing ? 'true' : 'false',
                onClick: goPreview,
              }, previewing ? t('nwPreviewing') : t('nwNext'))),
          ] : [
            // Who wrote the brief is said where the brief appears: a draft is
            // a starting point, and a person must know whether a model or a
            // rule wrote it before they rely on it.
            drafted === null ? null : h('p', {
              key: 'drafted', className: 'wb-muted wb-small', role: 'status',
              'data-testid': 'create-drafted-by',
            }, drafted.by === 'agent'
              ? (drafted.model === null ? t('nwDraftedByAgent') : fmt(t('nwDraftedByAgentModel'), { model: drafted.model }))
              : t('nwDraftedByAuto')),
            h('div', { key: 'plan', className: 'wb-plan-card', 'data-testid': 'create-plan' }, [
              h('div', { key: 'route', className: 'wb-plan-route' }, [
                h('span', { key: 'label', className: 'wb-plan-label' }, t('nwRoute')),
                h('strong', { key: 'name' },
                  plan?.workflow === null || plan?.workflow === undefined
                    ? t('none')
                    : workflowLabel(plan.workflow.id, t)),
                plan?.route?.reason === undefined || plan.route.reason === null
                  ? null
                  : h('span', { key: 'reason', className: 'wb-muted wb-small' },
                    routeReasonText(plan.route.reason, t)),
              ]),
              // Only when nobody chose a type: the brief is routed as the type
              // the rules read from it, and the agent confirms or corrects
              // that when the task is created.
              plan?.typeSource === 'heuristic'
                ? h('div', { key: 'type', className: 'wb-plan-route' }, [
                  h('span', { key: 'label', className: 'wb-plan-label' }, t('nwTypeGuess')),
                  h('strong', { key: 'name', title: plan.typeReason ?? plan.type }, typeLabel(plan.type, t)),
                  h('span', { key: 'reason', className: 'wb-muted wb-small' }, t('nwTypeGuessHint')),
                ])
                : null,
              h('ol', { key: 'stages', className: 'wb-plan-stages' },
                (plan?.workflow?.stages ?? []).map((stage, index) => h('li', {
                  key: stage.id, className: 'wb-plan-stage', 'data-stage': stage.id,
                }, [
                  h('span', { key: 'n', className: 'wb-stage-n', 'aria-hidden': 'true' }, String(index + 1)),
                  h('span', { key: 'body', className: 'wb-stage-body' }, [
                    h('strong', { key: 't' }, stageLabel(stage.title, t)),
                    // The roster names this profile 发布管理 and its abilities
                    // 读取 · 执行 · 发布 elsewhere; the plan was the one place
                    // that printed the runtime tokens instead.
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
                ]))),
              h('p', { key: 'note', className: 'wb-muted wb-small' }, t('nwRouterNote')),
            ]),
            h('label', { key: 'objective', className: 'wb-field' }, h('span', null, t('nwObjectiveLabel')),
              h('textarea', {
                className: 'wb-input wb-textarea', rows: 3, value: draft.objective,
                onChange: set('objective'), 'data-testid': 'task-objective-edit',
                ref: objectiveRef,
              })),
            h('div', { key: 'grid', className: 'wb-grid2' },
              h('label', { className: 'wb-field' }, h('span', null, t('nwScopeLabel')),
                h('textarea', {
                  className: 'wb-input wb-textarea', rows: 3, value: draft.scope,
                  onChange: set('scope'), 'data-testid': 'task-scope-input',
                })),
              h('label', { className: 'wb-field' }, h('span', null, t('nwExclusionsLabel')),
                h('textarea', {
                  className: 'wb-input wb-textarea', rows: 3, value: draft.exclusions,
                  onChange: set('exclusions'), 'data-testid': 'task-exclusions-input',
                }))),
            // Writing the rubric was the second job this form handed back to
            // the person. The brief already says what done looks like, so the
            // field is now optional and marked as such.
            h('div', { key: 'acceptance', className: 'wb-field-stack' }, [
              h('label', { key: 'f', className: 'wb-field' }, h('span', null, t('acceptanceField')),
                h('textarea', {
                  className: 'wb-input wb-textarea', rows: 4, value: draft.acceptance,
                  onChange: set('acceptance'), placeholder: t('acceptancePlaceholder'),
                  'data-testid': 'task-acceptance-input',
                })),
              h('p', { key: 'hint', className: 'wb-muted wb-small', 'data-testid': 'create-criteria-hint' },
                t('nwCriteriaAutoHint')),
            ]),
            // Files the stage will need are chosen here, where the brief is
            // confirmed: they are part of what the stage is told, so they
            // belong to the same confirmation.
            h('div', { key: 'attachments', className: 'wb-field-stack', 'data-testid': 'create-attachments' }, [
              h('div', { key: 'f', className: 'wb-field' }, [
                h('span', { key: 'label' }, t('nwAttachments')),
                h('div', { key: 'picker', className: 'wb-attach-picker' }, [
                  h('button', {
                    key: 'choose', type: 'button', className: 'wb-btn wb-btn-small',
                    'data-testid': 'create-attach-choose',
                    onClick: () => fileInputRef.current?.click(),
                  }, t('nwAddFiles')),
                  h('input', {
                    key: 'input', ref: fileInputRef, type: 'file', multiple: true,
                    className: 'wb-sr-only', 'data-testid': 'create-attach-input',
                    onChange: (event) => {
                      const chosen = Array.from(event.target.files ?? [])
                      // The same file picked twice is one file.
                      setFiles((previous) => {
                        const seen = new Set(previous.map((file) => `${file.name}:${file.size}`))
                        return [
                          ...previous,
                          ...chosen.filter((file) => !seen.has(`${file.name}:${file.size}`)),
                        ]
                      })
                      event.target.value = ''
                    },
                  }),
                  h('span', {
                    key: 'count', className: 'wb-muted wb-small', 'data-testid': 'create-attach-count',
                  }, files.length === 0 ? t('nwNoFiles') : fmt(t('nwFilesChosen'), { count: files.length })),
                ]),
              ]),
              h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('nwAttachmentsHint')),
              files.length === 0 ? null : h('ul', { key: 'list', className: 'wb-attach-list' },
                files.map((file, index) => h('li', {
                  key: `${file.name}:${file.size}:${index}`, className: 'wb-attach-item',
                  'data-testid': `create-attach-item-${index}`,
                }, [
                  h('span', { key: 'name', className: 'wb-row-title', title: file.name }, file.name),
                  h('span', { key: 'size', className: 'wb-muted wb-small' }, formatBytes(file.size)),
                  h('button', {
                    key: 'remove', type: 'button', className: 'wb-btn wb-btn-small',
                    'aria-label': `${t('nwRemoveFile')} ${file.name}`,
                    'data-testid': `create-attach-remove-${index}`,
                    onClick: () => setFiles((previous) => previous.filter((_, position) => position !== index)),
                  }, t('nwRemoveFile')),
                ]))),
            ]),
            h('div', { key: 'sources', className: 'wb-field-stack', 'data-testid': 'create-sources' }, [
              h('div', { key: 'f', className: 'wb-field' }, h('span', { key: 'label' }, t('nwSources'))),
              h('div', { key: 'form', className: 'wb-source-form' }, [
                h('select', {
                  key: 'connector', className: 'wb-input wb-source-connector',
                  'data-testid': 'create-source-connector',
                  'aria-label': t('nwSourceConnector'),
                  value: sourceDraft.connector,
                  onChange: (event) => setSourceDraft({ ...sourceDraft, connector: event.target.value }),
                }, ['web', 'feed', 'repo'].map((connector) => h('option', {
                  key: connector, value: connector,
                }, t(`sourceConnector_${connector}`)))),
                h('input', {
                  key: 'uri', className: 'wb-input wb-source-uri',
                  'data-testid': 'create-source-uri',
                  'aria-label': t('nwSourceUri'),
                  placeholder: t('nwSourceUriPlaceholder'),
                  value: sourceDraft.uri,
                  onChange: (event) => {
                    setSourceInvalid(false)
                    setSourceDraft({ ...sourceDraft, uri: event.target.value })
                  },
                }),
                h('input', {
                  key: 'title', className: 'wb-input wb-source-title',
                  'data-testid': 'create-source-title',
                  'aria-label': t('sourceTitleLabel'),
                  placeholder: t('nwSourceTitle'),
                  value: sourceDraft.title,
                  onChange: (event) => setSourceDraft({ ...sourceDraft, title: event.target.value }),
                }),
                h('input', {
                  key: 'note', className: 'wb-input wb-source-note',
                  'data-testid': 'create-source-note',
                  'aria-label': t('sourceNoteLabel'),
                  placeholder: t('nwSourceNote'),
                  value: sourceDraft.note,
                  onChange: (event) => setSourceDraft({ ...sourceDraft, note: event.target.value }),
                }),
                h('button', {
                  key: 'add', type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': 'create-source-add', onClick: addSourceFromDraft,
                }, t('nwSourceAdd')),
              ]),
              sourceInvalid ? h('p', {
                key: 'invalid', className: 'wb-error-text', role: 'alert',
                'data-testid': 'create-source-error',
              }, t('nwSourceInvalid')) : null,
              h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('nwSourcesHint')),
              h('span', {
                key: 'count', className: 'wb-muted wb-small', 'data-testid': 'create-source-count',
              }, sources.length === 0
                ? t('nwNoSources')
                : fmt(t('nwSourcesChosen'), { count: sources.length })),
              sources.length === 0 ? null : h('ul', { key: 'list', className: 'wb-source-list' },
                sources.map((source, index) => h('li', {
                  key: `${source.connector}:${source.uri}:${index}`, className: 'wb-source-item',
                  'data-testid': `create-source-item-${index}`,
                }, [
                  h('span', { key: 'kind', className: 'wb-source-pill' },
                    t(`sourceConnector_${source.connector}`)),
                  h('span', { key: 'uri', className: 'wb-row-title', title: source.uri },
                    source.title === '' ? source.uri : `${source.title} — ${source.uri}`),
                  source.note === '' ? null : h('span', {
                    key: 'note', className: 'wb-muted wb-small',
                  }, source.note),
                  h('button', {
                    key: 'remove', type: 'button', className: 'wb-btn wb-btn-small',
                    'data-testid': `create-source-remove-${index}`,
                    'aria-label': `${t('nwSourceRemove')} ${source.title || source.uri}`,
                    onClick: () => setSources((previous) => previous.filter((_, position) => position !== index)),
                  }, t('nwSourceRemove')),
                ]))),
            ]),
            askDiscard ? null : h('div', { key: 'actions', className: 'wb-modal-actions wb-modal-actions-note' },
              valid ? null : h('span', {
                className: 'wb-create-hint', 'data-testid': 'create-hint',
              }, t('nwNeedStepOne')),
              h('button', {
                type: 'button', className: 'wb-btn', 'data-testid': 'create-back',
                onClick: () => setStep(1),
              }, t('nwBack')),
              h('button', {
                type: 'button', className: 'wb-btn', 'data-testid': 'task-create-draft',
                disabled: busy || !stepOneValid, onClick: () => submit(false),
              }, t('nwCreateDraft')),
              h('button', {
                type: 'button',
                className: 'wb-btn wb-btn-primary',
                'data-testid': 'task-create-submit',
                disabled: busy || !valid,
                onClick: () => submit(true),
              }, t('nwCreateStart'))),
          ],
          askDiscard ? h('div', {
            key: 'discard', className: 'wb-modal-actions wb-discard wb-modal-actions-note', role: 'alertdialog',
            'aria-label': t('discardTitle'),
          }, [
            h('span', { key: 'body', className: 'wb-create-hint' },
              `${t('discardTitle')} ${t('discardBody')}`),
            // The filled button was 放弃并关闭: the one action that throws the
            // typing away was the one the eye landed on. The safe choice keeps
            // the fill and the focus; discarding stays a plain button.
            h('button', {
              key: 'keep', type: 'button', className: 'wb-btn wb-btn-primary', 'data-testid': 'discard-keep',
              autoFocus: true, onClick: () => setAskDiscard(false),
            }, t('keepEditing')),
            h('button', {
              key: 'close', type: 'button', className: 'wb-btn',
              'data-testid': 'discard-close', onClick: onClose,
            }, t('discardClose')),
          ]) : null))
    }

