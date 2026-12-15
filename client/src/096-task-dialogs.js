    /** "Request changes" needs a reason; the reason is stored on every pending artifact. */
    /**
     * Revising the plan writes a new immutable revision; it never edits the old
     * one, and a running run keeps executing the revision it started on. The
     * workflow chosen here is what the next run follows.
     */
    function PlanRevisionDialog({ item, t, busy, act, onClose }) {
      const [workflows, setWorkflows] = React.useState([])
      const [workflowId, setWorkflowId] = React.useState('')
      const [summary, setSummary] = React.useState('')
      // Follow-up nodes are composed here, in the plan surface, not behind a
      // new top-level button. Each row is one downstream task; the gate says
      // when it may start relative to the node before it.
      const [chain, setChain] = React.useState([])
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      const titleId = 'wb-plan-revision-title'

      React.useEffect(() => {
        let live = true
        queries.workflows()
          .then((list) => { if (live) setWorkflows(list ?? []) })
          .catch(() => {})
        return () => { live = false }
      }, [])

      React.useEffect(() => {
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const opener = document.querySelector('[data-testid="revise-plan"]')
          if (opener !== null && typeof opener.focus === 'function') opener.focus()
        }
      }, [])

      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled])'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        // Focus can still be outside if the dialog opened without one; the
        // next Tab has to bring it in rather than continue behind.
        const outside = !root.contains(document.activeElement)
        if (event.shiftKey && (document.activeElement === first || outside)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (document.activeElement === last || outside)) {
          event.preventDefault()
          first.focus()
        }
      }

      const chainRows = chain.map((row) => ({ ...row, title: row.title.trim() }))
        .filter((row) => row.title !== '')
      const empty = workflowId === '' && summary.trim() === '' && chainRows.length === 0
      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal wb-modal-narrow',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'plan-revision-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('revisePlan')),
            h('button', {
              key: 'close', type: 'button', className: 'wb-modal-close',
              'aria-label': t('close'), onClick: onClose,
            }, '×'),
          ]),
          h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('planReviseHint')),
          h('label', { key: 'workflow', className: 'wb-field' }, [
            h('span', { key: 'label' }, t('workflow')),
            h('select', {
              key: 'select',
              className: 'wb-input',
              'data-testid': 'plan-revision-workflow',
              value: workflowId,
              onChange: (event) => setWorkflowId(event.target.value),
            }, [
              h('option', { key: 'router', value: '' }, t('planFollowRouter')),
              ...workflows.map((workflow) => h('option', {
                key: workflow.id, value: workflow.id,
              }, workflowLabel(workflow.id, t))),
            ]),
          ]),
          h('label', { key: 'summary', className: 'wb-field' }, [
            h('span', { key: 'label' }, t('planSummaryLabel')),
            h('textarea', {
              key: 'input',
              className: 'wb-input wb-textarea', rows: 3, autoFocus: true,
              'data-testid': 'plan-revision-summary',
              placeholder: t('planSummaryPlaceholder'),
              value: summary,
              onChange: (event) => setSummary(event.target.value),
            }),
          ]),
          h('section', { key: 'chain', className: 'wb-field wb-chain-editor' }, [
            h('span', { key: 'label' }, t('chainSection')),
            h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('chainHint')),
            ...chain.map((row, index) => h('div', {
              key: `chain-row-${index}`,
              className: 'wb-chain-row',
              'data-testid': `chain-row-${index}`,
            }, [
              h('input', {
                key: 'title',
                className: 'wb-input',
                'aria-label': t('chainNodeTitle'),
                placeholder: t('chainNodeTitle'),
                value: row.title,
                onChange: (event) => setChain((rows) => rows.map((entry, position) =>
                  (position === index ? { ...entry, title: event.target.value } : entry))),
              }),
              h('select', {
                key: 'gate',
                className: 'wb-input wb-select wb-edge-gate-select',
                'aria-label': t('gateLabel'),
                value: row.gate,
                onChange: (event) => setChain((rows) => rows.map((entry, position) =>
                  (position === index ? { ...entry, gate: event.target.value } : entry))),
              }, [
                h('option', { key: 'completed', value: 'completed' }, t('gateCompleted')),
                h('option', { key: 'accepted', value: 'accepted' }, t('gateAccepted')),
                h('option', { key: 'artifact', value: 'artifact' }, t('gateArtifact')),
              ]),
              h('button', {
                key: 'remove', type: 'button', className: 'wb-btn wb-btn-small',
                'aria-label': t('chainRemoveNode'),
                onClick: () => setChain((rows) => rows.filter((entry, position) => position !== index)),
              }, '×'),
            ])),
            h('button', {
              key: 'add', type: 'button', className: 'wb-btn wb-btn-small',
              'data-testid': 'chain-add-node',
              onClick: () => setChain((rows) => [...rows, { title: '', gate: 'accepted' }]),
            }, t('chainAddNode')),
          ]),
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', { key: 'cancel', type: 'button', className: 'wb-btn', onClick: onClose }, t('cancel')),
            h('button', {
              key: 'confirm', type: 'button', className: 'wb-btn wb-btn-primary',
              'data-testid': 'plan-revision-confirm',
              disabled: busy || empty,
              onClick: () => {
                // Closing before the answer arrived threw the revision away
                // when the server refused it (a stale revision, a cycle in the
                // chain): the dialog was gone and only a notice was left.
                act(() => commands.applyPlan({
                  id: item.id,
                  expectedRevision: item.revision,
                  summary: summary.trim() === '' ? undefined : summary.trim(),
                  workflowId: workflowId === '' ? undefined : workflowId,
                  patch: chainRows.length === 0 ? undefined : {
                    chain: {
                      nodes: chainRows.map((row, index) => ({ key: `n${index + 1}`, title: row.title })),
                      edges: chainRows.map((row, index) => ({
                        from: index === 0 ? 'self' : `n${index}`,
                        to: `n${index + 1}`,
                        gate: row.gate,
                      })),
                    },
                  },
                }), t('planRevised')).then((saved) => { if (saved === true) onClose() })
              },
            }, t('confirm')),
          ]),
        ]))
    }

    function ChangeRequestDialog({ item, artifact, t, busy, act, onClose }) {
      const [note, setNote] = React.useState('')
      // Sending work back and starting again are one decision, so the second
      // half is asked here instead of costing a second trip to the run panel.
      // On by default: a sent-back task is in progress and should be moving.
      const [rerun, setRerun] = React.useState(true)
      // The open comments on the artifact go to the executor with this note;
      // saying how many there are keeps "sent back" from looking like the note
      // is the whole message.
      const [openComments, setOpenComments] = React.useState(0)
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      const titleId = `wb-change-title-${item.id}`

      React.useEffect(() => {
        if (artifact == null) {
          setOpenComments(0)
          return undefined
        }
        let live = true
        queries.reviewComments(artifact.id)
          .then((list) => {
            if (live) setOpenComments((list ?? []).filter((comment) => comment.status === 'open').length)
          })
          .catch(() => { if (live) setOpenComments(0) })
        return () => { live = false }
      }, [artifact])

      React.useEffect(() => {
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const opener = document.querySelector('[data-testid="deliverable-changes"]')
          if (opener !== null && typeof opener.focus === 'function') opener.focus()
        }
      }, [])

      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), textarea:not([disabled]), input:not([disabled])'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        // Focus can still be outside if the dialog opened without one; the
        // next Tab has to bring it in rather than continue behind.
        const outside = !root.contains(document.activeElement)
        if (event.shiftKey && (document.activeElement === first || outside)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (document.activeElement === last || outside)) {
          event.preventDefault()
          first.focus()
        }
      }

      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal wb-modal-narrow',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'change-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('changeNoteTitle')),
            h('button', {
              key: 'close', type: 'button', className: 'wb-modal-close',
              'aria-label': t('close'), onClick: onClose,
            }, '×'),
          ]),
          h('label', { key: 'field', className: 'wb-field' }, h('span', null,
            artifact == null ? item.title : `${item.title} · ${artifact.uri.split('/').pop()}`,
            h('span', { className: 'wb-required', 'aria-hidden': 'true' }, ' *')),
            h('textarea', {
              className: 'wb-input wb-textarea', rows: 4, autoFocus: true,
              'data-testid': 'change-note-input',
              placeholder: t('changeNotePlaceholder'),
              value: note,
              onChange: (event) => setNote(event.target.value),
            })),
          openComments > 0 ? h('p', {
            key: 'comments', className: 'wb-muted wb-small', 'data-testid': 'change-dialog-comments',
          }, fmt(t('diffCommentsWillSend'), { n: String(openComments) })) : null,
          h('label', { key: 'rerun', className: 'wb-field wb-field-inline' }, [
            h('input', {
              key: 'toggle',
              type: 'checkbox',
              'data-testid': 'change-rerun',
              checked: rerun,
              onChange: (event) => setRerun(event.target.checked),
            }),
            h('span', { key: 'label' }, t('changeRerunLabel')),
          ]),
          h('p', {
            key: 'rerun-hint', className: 'wb-muted wb-small', 'data-testid': 'change-rerun-hint',
          }, t('changeRerunHint')),
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', { key: 'cancel', type: 'button', className: 'wb-btn', onClick: onClose }, t('cancel')),
            h('button', {
              key: 'confirm', type: 'button', className: 'wb-btn wb-btn-primary',
              'data-testid': 'change-confirm',
              disabled: busy || note.trim() === '',
              onClick: async () => {
                if (await act(() => commands.requestChanges({
                  id: item.id,
                  expectedRevision: item.revision,
                  note: note.trim(),
                  artifactId: artifact?.id,
                  rerun,
                }), (result) => (result?.rerunQueued === true
                  ? t('deliverableChangesSentRerun')
                  : t('deliverableChangesSent')))) onClose()
              },
            }, t('confirm')),
          ]),
        ]))
    }

    function EditTaskDialog({ item, projects, draft, setDraft, t, busy, act, onClose }) {
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      const titleId = 'wb-edit-title'
      const [askDiscard, setAskDiscard] = React.useState(false)
      // The discard question is its own layer: Escape there backs out of the
      // question (keep editing), like the create dialog does.
      const askDiscardRef = React.useRef(askDiscard)
      askDiscardRef.current = askDiscard

      // Escape closes like the report dialog, and the cleanup returns focus to
      // the header button that opened this dialog.
      React.useEffect(() => {
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const opener = document.querySelector('[data-testid="next-step-scope-mounts"]')
            ?? document.querySelector('[data-testid="task-edit"]')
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

      const set = (key) => (event) => setDraft({ ...draft, [key]: event.target.value })
      const title = draft.title.trim()
      const objective = draft.objective.trim()
      const titleBlank = title === ''
      const objectiveBlank = objective === ''
      const scopeLines = draft.scopeText.split('\n').map((line) => line.trim()).filter(Boolean)
      const exclusionLines = draft.exclusionsText.split('\n').map((line) => line.trim()).filter(Boolean)
      const mountLines = draft.mountsText.split('\n').map((line) => line.trim()).filter(Boolean)
      const initialDueDate = item.dueAt ? item.dueAt.slice(0, 10) : ''
      // Escape, the backdrop, × and 取消 all leave the same way. The create
      // dialog already asks before throwing typing away; this one discarded a
      // whole edit in silence.
      const requestClose = () => {
        if (dirty) { setAskDiscard(true); return }
        onClose()
      }
      closeRef.current = () => {
        if (askDiscardRef.current) { setAskDiscard(false); return }
        requestClose()
      }
      const dirty = draft.title !== item.title
        || draft.objective !== item.objective
        || draft.priority !== item.priority
        || draft.type !== item.type
        || draft.autonomy !== item.autonomy
        || draft.projectId !== item.projectId
        || scopeLines.join('\n') !== (item.scope ?? []).join('\n')
        || exclusionLines.join('\n') !== (item.exclusions ?? []).join('\n')
        || mountLines.join('\n') !== (item.mounts ?? [])
          .map((mount) => (typeof mount === 'string' ? mount : mount?.path)).filter(Boolean).join('\n')
        || draft.dueDate !== initialDueDate
      // Only a field the user actually cleared counts as an error; a task that
      // somehow arrived with a blank field must not greet the user with red.
      const missingEdited = (draft.title !== item.title && titleBlank)
        || (draft.objective !== item.objective && objectiveBlank)
      // setDraft runs only after the API accepts the edit, so a failure leaves
      // the dialog open with the user's text intact.
      const save = () => act(async () => {
        await commands.updateTask({
          id: item.id,
          expectedRevision: item.revision,
          patch: {
            title,
            objective,
            priority: draft.priority,
            type: draft.type,
            autonomy: draft.autonomy,
            projectId: draft.projectId,
            scope: scopeLines,
            exclusions: exclusionLines,
            mounts: mountLines.map((path) => ({ path, mode: 'read' })),
            dueAt: draft.dueDate === '' ? null : new Date(`${draft.dueDate}T00:00:00`).toISOString(),
          },
        })
        setDraft(null)
      }, t('taskUpdated'))

      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => {
          if (event.target === event.currentTarget) requestClose()
        },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal wb-modal-scroll',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'edit-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('editTaskTitle')),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'wb-modal-close',
              'aria-label': t('close'),
              onClick: requestClose,
            }, '×'),
          ]),
          h('label', { key: 'title-field', className: 'wb-field' }, h('span', null, t('titleField'),
            h('span', { className: 'wb-required', 'aria-hidden': 'true' }, ' *')),
            h('input', {
              className: 'wb-input', value: draft.title, onChange: set('title'),
              autoFocus: draft.mountsFocus !== true, 'data-testid': 'edit-title',
              'aria-required': 'true', required: true,
            })),
          h('label', { key: 'objective-field', className: 'wb-field' }, h('span', null, t('objectiveField'),
            h('span', { className: 'wb-required', 'aria-hidden': 'true' }, ' *')),
            h('textarea', {
              className: 'wb-input wb-textarea', rows: 3, value: draft.objective,
              onChange: set('objective'), 'data-testid': 'edit-objective',
              'aria-required': 'true', required: true,
            })),
          // The three answers about the work at a glance sit on one line, as
          // they do in the create dialog: two half-widths plus one stretched
          // across read as if priority belonged to a different question.
          h('div', { key: 'classify', className: 'wb-grid3' }, [
            h('label', { key: 'project-field', className: 'wb-field' }, h('span', null, t('projectField')),
              h('select', {
                className: 'wb-input', value: draft.projectId, onChange: set('projectId'),
                'data-testid': 'edit-project',
              }, (projects ?? []).map((project) => h('option', {
                key: project.id, value: project.id,
              }, project.status === 'archived'
                ? `${projectTitle(project, t)} · ${t('status_archived')}`
                : projectTitle(project, t))))),
            h('label', { key: 'type-field', className: 'wb-field' }, h('span', null, t('typeField')),
              h('select', {
                className: 'wb-input', value: draft.type, onChange: set('type'),
                'data-testid': 'edit-type',
              }, ['general', 'research', 'engineering', 'document', 'analysis', 'automation', 'review']
                .map((type) => h('option', {
                  key: type, value: type, title: type,
                }, typeLabel(type, t))))),
            h('label', { key: 'priority-field', className: 'wb-field' }, h('span', null, t('priorityField')),
              h('select', {
                className: 'wb-input', value: draft.priority, onChange: set('priority'),
                'data-testid': 'edit-priority',
              }, ['low', 'normal', 'high', 'urgent'].map((priority) => h('option', {
                key: priority, value: priority,
              }, localeRef(`priority_${priority}`))))),
          ]),
          // How the team may act, and by when: both are terms of execution.
          h('div', { key: 'execution', className: 'wb-grid2 wb-execution-grid' }, [
            h('label', { key: 'autonomy-field', className: 'wb-field' }, h('span', null, t('autonomyField')),
              h('select', {
                className: 'wb-input', value: draft.autonomy, onChange: set('autonomy'),
                'data-testid': 'edit-autonomy',
              }, ['manual', 'assisted', 'bounded_auto'].map((autonomy) => h('option', {
                key: autonomy, value: autonomy,
              }, t(AUTONOMY_LABELS[autonomy]))))),
            h('label', { key: 'due-field', className: 'wb-field' }, h('span', null, t('dueDateField')),
              h('input', {
                type: 'date', className: 'wb-input', value: draft.dueDate,
                onChange: set('dueDate'), 'data-testid': 'edit-due',
              })),
          ]),
          // In scope and out of scope are a contrast, and the create dialog
          // already reads that way; stacked full width they were two identical
          // empty boxes the eye had to keep apart by label alone.
          h('div', { key: 'bounds', className: 'wb-grid2' }, [
            h('label', { key: 'scope-field', className: 'wb-field' }, h('span', null,
              t('scope'), h('span', { className: 'wb-small' }, ` · ${t('onePerLine')}`)),
              h('textarea', {
                className: 'wb-input wb-textarea', rows: 3, value: draft.scopeText,
                onChange: set('scopeText'), 'data-testid': 'edit-scope',
              })),
            h('label', { key: 'exclusions-field', className: 'wb-field' }, h('span', null,
              t('exclusions'), h('span', { className: 'wb-small' }, ` · ${t('onePerLine')}`)),
              h('textarea', {
                className: 'wb-input wb-textarea', rows: 3, value: draft.exclusionsText,
                onChange: set('exclusionsText'), 'data-testid': 'edit-exclusions',
              })),
          ]),
          // Cross-workspace access is part of the task's execution contract,
          // so it is edited next to scope, not in a separate settings page.
          h('label', { key: 'mounts-field', className: 'wb-field' }, h('span', null,
            t('mountsLabel'), h('span', { className: 'wb-small' }, ` · ${t('onePerLine')}`)),
            h('textarea', {
              className: 'wb-input wb-textarea', rows: 2, value: draft.mountsText,
              onChange: set('mountsText'), 'data-testid': 'edit-mounts',
              autoFocus: draft.mountsFocus === true,
              placeholder: '/Users/you/Downloads',
            }),
            h('span', { key: 'hint', className: 'wb-muted wb-small' }, t('mountsHint'))),
          missingEdited ? h('p', {
            key: 'required',
            className: 'wb-result wb-error-text',
            role: 'alert',
            'data-testid': 'edit-required',
          }, t('editRequired')) : null,
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'wb-btn',
              'data-testid': 'task-edit-cancel',
              onClick: requestClose,
            }, t('cancel')),
            h('button', {
              key: 'save',
              type: 'button',
              className: 'wb-btn wb-btn-primary',
              'data-testid': 'task-edit-save',
              disabled: busy || !dirty || titleBlank || objectiveBlank,
              onClick: save,
            }, t('save')),
          ]),
          askDiscard ? h('div', {
            key: 'discard', className: 'wb-modal-actions wb-discard wb-modal-actions-note',
            role: 'alertdialog', 'aria-label': t('discardEditTitle'),
          }, [
            h('span', { key: 'body', className: 'wb-create-hint' },
              `${t('discardEditTitle')} ${t('discardEditBody')}`),
            h('button', {
              key: 'keep', type: 'button', className: 'wb-btn wb-btn-primary',
              'data-testid': 'edit-discard-keep', autoFocus: true,
              onClick: () => setAskDiscard(false),
            }, t('keepEditing')),
            h('button', {
              key: 'close', type: 'button', className: 'wb-btn',
              'data-testid': 'edit-discard-close', onClick: onClose,
            }, t('discardClose')),
          ]) : null,
        ]))
    }

    function ReportDialog({ assignment, assignmentId, t, onClose }) {
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      const titleId = `wb-report-title-${assignmentId}`

      // Escape closes like the create dialog, and the focus return lands on the
      // evidence button that opened this report.
      React.useEffect(() => {
        const handleKeyDown = (event) => {
          // Escape while the IME composes cancels the composition, not the dialog.
          if (event.key !== 'Escape' || event.isComposing) return
          event.preventDefault()
          closeRef.current()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
          document.removeEventListener('keydown', handleKeyDown)
          const opener = document.querySelector(`[data-testid="report-${assignmentId}"]`)
          if (opener !== null && typeof opener.focus === 'function') opener.focus()
        }
      }, [assignmentId])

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

      const meta = [
        'report.json',
        assignment?.stageId === undefined ? '' : stageLabel(assignment.stageId, t),
        roleLabel(assignment?.agentProfile, t),
      ].filter((part) => typeof part === 'string' && part !== '').join(' · ')
      const report = assignment?.report

      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      },
        h('div', {
          ref: modalRef,
          className: 'wb-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'data-testid': 'report-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('h2', { key: 'title', id: titleId }, t('executionReport')),
            h('button', {
              key: 'close',
              type: 'button',
              className: 'wb-modal-close',
              'aria-label': t('close'),
              onClick: onClose,
            }, '×'),
          ]),
          h('p', { key: 'meta', className: 'wb-muted wb-small' }, meta),
          report === null || report === undefined
            ? h('p', { key: 'missing', className: 'wb-muted' }, t('reportMissing'))
            : h('pre', {
                key: 'body',
                className: 'wb-report-json',
                'data-testid': 'report-body',
              }, JSON.stringify(report, null, 2)),
          h('div', { key: 'actions', className: 'wb-modal-actions' },
            h('button', {
              type: 'button',
              className: 'wb-btn',
              'data-testid': 'report-close',
              autoFocus: true,
              onClick: onClose,
            }, t('close'))),
        ]))
    }

