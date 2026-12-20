    // ── rooms ──────────────────────────────────────────────────────────────
    // The task room has five tabs and used to build all five on every render.
    // Each tab is now its own component, so the four that are closed cost
    // nothing, and `props` is the room context TaskDetail hands down: every
    // value, setter and callback that tab reads.

    function roomPanel(id, children) {
      return h('div', {
        key: id,
        id: `room-panel-${id}`,
        role: 'tabpanel',
        'aria-labelledby': `room-tab-${id}`,
        className: 'wb-room-panel',
        'data-testid': `room-panel-${id}`,
      }, children)
    }

    // Every tab shares the same two-column frame so switching tabs never
    // changes the reading measure or moves the left edge.
    function roomLayout(id, children, rail) {
      return h('div', {
        key: id, className: 'wb-room-layout', 'data-testid': `room-layout-${id}`,
      }, [roomPanel(id, children), rail])
    }

    function BriefRoom(props) {
      const { detail, t, act, busy, showNotice, item, roomClosed, openEvidence, editingCriteria, canAddCriteria, setRoomTab, guidance, setGuidance, openAttachment, setOpenAttachment, attachmentInputRef, scopeBlock, exclusionBlock, factsRail, openCriteriaEditor, criteriaEditor } = props
      const [sourceDraft, setSourceDraft] = React.useState({
        connector: 'web', uri: '', title: '', note: '',
      })
      const [sourceInvalid, setSourceInvalid] = React.useState(false)
      React.useEffect(() => {
        setSourceDraft({ connector: 'web', uri: '', title: '', note: '' })
        setSourceInvalid(false)
      }, [item.id])
      const addSource = async (event) => {
        event.preventDefault()
        const uri = sourceDraft.uri.trim()
        if (uri === '') { setSourceInvalid(true); return }
        setSourceInvalid(false)
        const added = await act(() => commands.addTaskSource({
          workItemId: item.id,
          connector: sourceDraft.connector,
          uri,
          title: sourceDraft.title.trim() === '' ? undefined : sourceDraft.title.trim(),
          note: sourceDraft.note.trim() === '' ? undefined : sourceDraft.note.trim(),
        }), t('sourceAdded'))
        if (added) setSourceDraft({ connector: sourceDraft.connector, uri: '', title: '', note: '' })
      }
      const summaryBlock = h('section', { key: 'objective' }, [
        h('h3', { key: 'objective-title' }, t('objective')),
        h('p', { key: 'objective-text', className: 'wb-pre' }, item.objective),
        ...scopeBlock,
        ...exclusionBlock,
      ])
      // The Brief said what the work is for but not what "done" means; the
      // criteria only existed two tabs away. They are shown here, and — since
      // this is the page that defines the work — edited here too; the verdicts
      // stay on the evidence tab.
      // When the work is waiting on a verdict, the strip above already says
      // 「团队已提交，等你验收 · 逐条判定验收标准」 and carries the way there. On
      // that state the block below repeated the same button (only it had a
      // stray arrow) and the same sentence a third time, 180px lower.
      const bannerOffersVerdicts = item.status === 'awaiting_review'
      // A finished task has nothing left to judge: the same link now opens the
      // record rather than inviting a verdict.
      const evidenceLink = `${item.status === 'completed' ? t('viewEvidence') : t('openEvidence')} →`
      const briefCriteriaBlock = h('section', {
        key: 'brief-criteria', className: 'wb-brief-criteria-block',
        'data-testid': 'brief-criteria',
      }, [
        // The way to the verdicts used to be a muted button at the foot of
        // the block, one line under a caption in the same colour: it read as
        // the end of the note rather than as the section's action. Every
        // other section puts its action at the heading's right.
        h('div', { key: 'head', className: 'wb-section-title' }, [
          h('h3', { key: 'title' }, t('acceptance')),
          // An empty list has one useful action: fill it. With criteria on
          // the page the reason to leave is the verdicts, so that link stays,
          // next to the one that edits the list it sits on.
          h('span', { key: 'actions', className: 'wb-head-actions' }, editingCriteria
            ? null
            : item.acceptanceCriteria.length === 0
              ? (canAddCriteria
                ? [h('button', {
                    key: 'add', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
                    'data-testid': 'brief-add-criteria', onClick: openCriteriaEditor,
                  }, t('addCriteria'))]
                : [h('button', {
                    key: 'evidence', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
                    'data-testid': 'brief-to-evidence', onClick: () => setRoomTab('evidence'),
                  }, evidenceLink)])
              : [
                  canAddCriteria ? h('button', {
                    key: 'edit', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
                    'data-testid': 'brief-edit-criteria', onClick: openCriteriaEditor,
                  }, t('editCriteria')) : null,
                  bannerOffersVerdicts ? null : h('button', {
                    key: 'evidence', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
                    'data-testid': 'brief-to-evidence', onClick: () => setRoomTab('evidence'),
                  }, evidenceLink),
                ]),
        ]),
        editingCriteria
          ? criteriaEditor
          : item.acceptanceCriteria.length === 0
            ? h('p', { key: 'empty', className: 'wb-muted' }, t('noCriteria'))
            : h('ul', { key: 'list', className: 'wb-brief-criteria' },
              item.acceptanceCriteria.map((criterion) => h('li', {
                key: criterion.id, 'data-testid': `brief-criterion-${criterion.id}`,
              }, [
                h('span', { key: 'text', className: 'wb-brief-criterion-text' }, criterion.description),
                criterion.source !== undefined && criterion.source !== 'human' ? h('span', {
                  key: 'auto', className: 'wb-pill wb-tone-muted wb-criterion-auto',
                  title: t('criteriaAutoHint'), 'data-testid': `criterion-auto-${criterion.id}`,
                }, t('criteriaAuto')) : null,
                h('span', {
                  key: 'status', className: 'wb-pill', 'data-status': criterion.status,
                }, criterionStatusText(criterion.status, t)),
                canAddCriteria ? h('button', {
                  key: 'required',
                  type: 'button',
                  className: 'wb-criterion-required wb-criterion-toggle',
                  'data-testid': `criterion-toggle-${criterion.id}`,
                  title: fmt(t('criterionToggleAria'), {
                    description: criterion.description,
                    state: criterion.required ? t('criteriaRequired') : t('criteriaOptional'),
                  }),
                  'aria-label': fmt(t('criterionToggleAria'), {
                    description: criterion.description,
                    state: criterion.required ? t('criteriaRequired') : t('criteriaOptional'),
                  }),
                  disabled: busy,
                  onClick: () => toggleCriterion(criterion),
                }, criterion.required ? t('criteriaRequired') : t('criteriaOptional'))
                  : h('span', { key: 'required', className: 'wb-criterion-required' },
                    criterion.required ? t('criteriaRequired') : t('criteriaOptional')),
              ]))),
        editingCriteria || item.acceptanceCriteria.length === 0 || bannerOffersVerdicts
          ? null : h('p', {
            key: 'hint', className: 'wb-muted wb-small',
          }, t('briefCriteriaHint')),
      ])
      // The editor can add and remove criteria, but it cannot say which are
      // optional. The row itself is the shortest place to flip that flag, and
      // sending the whole list back unchanged keeps ids and verdicts.
      const toggleCriterion = (criterion) => {
        const nextRequired = !criterion.required
        return act(() => commands.updateTask({
          id: item.id,
          expectedRevision: item.revision,
          acceptanceCriteria: item.acceptanceCriteria.map((entry) => ({
            id: entry.id,
            description: entry.description,
            required: entry.id === criterion.id ? nextRequired : entry.required,
            ...(entry.verifierType === undefined ? {} : { verifierType: entry.verifierType }),
          })),
        }), nextRequired ? t('criterionNowRequired') : t('criterionNowOptional'))
      }
      const sendGuidance = (event) => {
        event.preventDefault()
        const text = guidance.trim()
        if (text === '') return
        const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
        const entry = `[${stamp}] ${text}`
        act(async () => {
          await commands.updateTask({
            id: item.id,
            expectedRevision: item.revision,
            patch: { context: [item.context ?? '', entry].filter((part) => part !== '').join('\n\n') },
          })
          setGuidance('')
        }, t('roomGuideSent'))
      }
      const guidanceBlock = h('section', { key: 'guide', className: 'wb-section wb-guide' }, [
        h('h3', { key: 'title' }, t('roomGuideTitle')),
        h('form', { key: 'form', className: 'wb-guide-form', onSubmit: sendGuidance }, [
          h('textarea', {
            key: 'input',
            className: 'wb-input wb-textarea',
            'data-testid': 'room-guide-input',
            'aria-label': t('roomGuideTitle'),
            placeholder: t('roomGuidePlaceholder'),
            rows: 2,
            value: guidance,
            onChange: (event) => setGuidance(event.target.value),
          }),
          // The note says what the field does, so it sits under the field
          // while the reader is still writing — not below the button, where
          // it described something already sent.
          h('p', { key: 'hint', className: 'wb-muted wb-small wb-guide-hint' }, t('roomGuideHint')),
          h('button', {
            key: 'send', type: 'submit', className: 'wb-btn wb-btn-small',
            'data-testid': 'room-guide-send', disabled: busy || guidance.trim() === '',
          }, t('roomGuideSend')),
        ]),
        typeof item.context === 'string' && item.context.trim() !== ''
          ? h('p', {
            key: 'context', className: 'wb-muted wb-small wb-context-preview',
            'data-testid': 'room-context', title: item.context,
          }, item.context)
          : null,
      ])
      // Attachments are what the person handed the task, not what it produced.
      // They belong to the Brief, beside the objective they explain, and every
      // stage of the task is given them with its brief.
      const attachments = detail.attachments ?? []
      const uploadAttachments = (fileList) => act(async () => {
        const failed = []
        for (const file of Array.from(fileList ?? [])) {
          try {
            await commands.attachFile({
              workItemId: item.id,
              name: file.name,
              mime: file.type === '' ? undefined : file.type,
              contentBase64: await fileToBase64(file),
            })
          } catch (cause) {
            failed.push(file.name)
          }
        }
        if (failed.length > 0) {
          showNotice?.(fmt(t('attachmentUploadFailed'), { names: failed.join(t('listJoin')) }), 10000, null, {
            tone: 'error',
          })
        }
        return failed
      }, (failed) => (failed.length > 0 ? null : t('attachmentAdded')))
      const toggleAttachment = async (attachment) => {
        if (openAttachment !== null && openAttachment.id === attachment.id) {
          setOpenAttachment(null)
          return
        }
        setOpenAttachment({ id: attachment.id, loading: true })
        try {
          const content = await queries.artifact(attachment.id)
          setOpenAttachment({ id: attachment.id, loading: false, ...content })
        } catch (cause) {
          setOpenAttachment({ id: attachment.id, loading: false, failed: true })
        }
      }
      const attachmentRow = (attachment) => {
        const open = openAttachment !== null && openAttachment.id === attachment.id
        // Only formats every browser draws are shown inline; anything else is
        // listed by name and opened from its path.
        const image = /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(String(attachment.mime ?? ''))
        const unavailable = h('p', {
          key: 'preview', className: 'wb-muted wb-small', 'data-testid': `attachment-unavailable-${attachment.id}`,
        }, t('attachmentPreviewFailed'))
        let preview = null
        if (open) {
          if (open.loading === true) {
            preview = h('p', { key: 'preview', className: 'wb-muted wb-small' }, t('loading'))
          } else if (open.failed === true || open.available !== true) {
            preview = unavailable
          } else if (open.encoding === 'utf8') {
            preview = h('pre', {
              key: 'preview', className: 'wb-attachment-text', 'data-testid': `attachment-text-${attachment.id}`,
            }, open.content)
          } else if (image) {
            preview = h('img', {
              key: 'preview', className: 'wb-attachment-image', alt: attachment.name,
              src: `data:${attachment.mime};base64,${open.content}`,
              'data-testid': `attachment-image-${attachment.id}`,
            })
          } else {
            preview = unavailable
          }
        }
        return h('li', {
          key: attachment.id, className: 'wb-attachment', 'data-testid': `attachment-${attachment.id}`,
        }, [
          h('div', { key: 'head', className: 'wb-attachment-head' }, [
            h('span', {
              key: 'name', className: 'wb-row-title', title: attachment.path ?? attachment.name,
            }, attachment.name),
            h('span', { key: 'meta', className: 'wb-muted wb-small' },
              `${attachment.mime} · ${formatBytes(attachment.size)}`),
            h('button', {
              key: 'open', type: 'button', className: 'wb-btn wb-btn-small',
              'aria-expanded': open ? 'true' : 'false',
              'data-testid': `attachment-preview-${attachment.id}`,
              onClick: () => toggleAttachment(attachment),
            }, open ? t('attachmentHide') : t('attachmentPreview')),
            roomClosed ? null : h('button', {
              key: 'remove', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
              'data-testid': `attachment-remove-${attachment.id}`,
              onClick: () => act(
                () => commands.removeAttachment({ id: attachment.id }),
                t('attachmentRemoved'),
              ),
            }, t('attachmentRemove')),
          ]),
          open && open.truncated === true ? h('p', {
            key: 'cut', className: 'wb-muted wb-small',
          }, t('attachmentTruncated')) : null,
          preview,
        ])
      }
      const attachmentsBlock = attachments.length === 0 && roomClosed ? null : h('section', {
        key: 'attachments', className: 'wb-section', 'data-testid': 'attachments',
      }, [
        h('div', { key: 'head', className: 'wb-attachment-head' }, [
          h('h3', { key: 'title' }, t('attachmentsTitle')),
          roomClosed ? null : h('button', {
            key: 'add', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
            'data-testid': 'attachment-add',
            onClick: () => attachmentInputRef.current?.click(),
          }, t('attachmentAdd')),
          roomClosed ? null : h('input', {
            key: 'input', ref: attachmentInputRef, type: 'file', multiple: true,
            className: 'wb-sr-only', 'data-testid': 'attachment-input',
            onChange: (event) => {
              const chosen = event.target.files
              if (chosen !== null && chosen.length > 0) uploadAttachments(chosen)
              event.target.value = ''
            },
          }),
        ]),
        attachments.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted wb-small' }, t('attachmentsEmpty'))
          : h('ul', { key: 'list', className: 'wb-attachments' }, attachments.map(attachmentRow)),
      ])
      // External sources attached through a connector: references the brief
      // carries to every stage. Nothing is fetched here; the network policy
      // decides whether a stage may open them.
      const sources = detail.sources ?? []
      const sourcesBlock = h('section', {
        key: 'sources', className: 'wb-section', 'data-testid': 'sources',
      }, [
        h('div', { key: 'head', className: 'wb-section-title' }, [
          h('h3', { key: 'title' }, t('sourcesTitle')),
          h('span', { key: 'count', className: 'wb-count' }, String(sources.length)),
        ]),
        h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('sourcesHint')),
        sources.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted wb-small' }, t('sourcesEmpty'))
          : h('ul', { key: 'list', className: 'wb-sources' }, sources.map((source) => {
            const openable = /^(https?|ssh|git):\/\//i.test(source.uri)
            return h('li', {
              key: source.id, className: 'wb-source-row', 'data-testid': `source-${source.id}`,
            }, [
              h('span', { key: 'kind', className: 'wb-source-pill' },
                t(`sourceConnector_${source.connector}`)),
              h('span', { key: 'body', className: 'wb-source-body' }, [
                openable
                  ? h('a', {
                    key: 'title', className: 'wb-row-title wb-source-link', href: source.uri,
                    target: '_blank', rel: 'noopener noreferrer', title: source.uri,
                  }, source.title)
                  : h('span', { key: 'title', className: 'wb-row-title', title: source.uri }, source.title),
                h('span', { key: 'uri', className: 'wb-muted wb-small wb-source-uri' }, source.uri),
                typeof source.note === 'string' && source.note !== '' ? h('span', {
                  key: 'note', className: 'wb-muted wb-small',
                }, source.note) : null,
              ]),
              openable ? h('a', {
                key: 'open', className: 'wb-btn wb-btn-small', href: source.uri,
                target: '_blank', rel: 'noopener noreferrer',
                'data-testid': `source-open-${source.id}`,
              }, t('sourceOpen')) : null,
              roomClosed ? null : h('button', {
                key: 'remove', type: 'button', className: 'wb-btn wb-btn-small', disabled: busy,
                'data-testid': `source-remove-${source.id}`,
                onClick: () => act(
                  () => commands.removeTaskSource({ id: source.id }),
                  t('sourceRemoved'),
                ),
              }, t('attachmentRemove')),
            ])
          })),
        roomClosed ? null : h('form', { key: 'form', className: 'wb-source-form', onSubmit: addSource }, [
          h('select', {
            key: 'connector', className: 'wb-input wb-source-connector',
            'data-testid': 'source-connector', 'aria-label': t('nwSourceConnector'),
            value: sourceDraft.connector,
            onChange: (event) => setSourceDraft({ ...sourceDraft, connector: event.target.value }),
          }, ['web', 'feed', 'repo'].map((connector) => h('option', {
            key: connector, value: connector,
          }, t(`sourceConnector_${connector}`)))),
          h('input', {
            key: 'uri', className: 'wb-input wb-source-uri', 'data-testid': 'source-uri',
            'aria-label': t('sourceUriLabel'), placeholder: t('nwSourceUriPlaceholder'),
            value: sourceDraft.uri,
            onChange: (event) => {
              setSourceInvalid(false)
              setSourceDraft({ ...sourceDraft, uri: event.target.value })
            },
          }),
          h('input', {
            key: 'title', className: 'wb-input wb-source-title', 'data-testid': 'source-title',
            'aria-label': t('sourceTitleLabel'), placeholder: t('sourceTitlePlaceholder'),
            value: sourceDraft.title,
            onChange: (event) => setSourceDraft({ ...sourceDraft, title: event.target.value }),
          }),
          h('input', {
            key: 'note', className: 'wb-input wb-source-note', 'data-testid': 'source-note',
            'aria-label': t('sourceNoteLabel'), placeholder: t('sourceNotePlaceholder'),
            value: sourceDraft.note,
            onChange: (event) => setSourceDraft({ ...sourceDraft, note: event.target.value }),
          }),
          h('button', {
            key: 'add', type: 'submit', className: 'wb-btn wb-btn-small',
            'data-testid': 'source-add', disabled: busy,
          }, t('nwSourceAdd')),
        ]),
        sourceInvalid ? h('p', {
          key: 'invalid', className: 'wb-error-text', role: 'alert', 'data-testid': 'source-error',
        }, t('nwSourceInvalid')) : null,
      ])
      return roomLayout('brief', [
        h('section', { key: 'brief-card', className: 'wb-section wb-brief-card' },
          [summaryBlock, briefCriteriaBlock]),
        attachmentsBlock,
        sourcesBlock,
        guidanceBlock,
      ], factsRail)
    }

    function ProgressRoom(props) {
      const { detail, items, t, act, busy, item, setRejecting, setConfirmingApproval, setConfirmCancelRun, setAbandoningRun, showAllActivity, setShowAllActivity, commandText, setCommandText, commandMode, setCommandMode, factsRail, runs, activeRun, pendingApprovals, canStartRun, canInterrupt, stageTitle } = props
      // Why a merge did not happen, per run. A refusal is an answer about the
      // main working tree, not a failed request, so it stays on the row the
      // person clicked rather than passing in a notice.
      const [mergeNotes, setMergeNotes] = React.useState({})
      // A context receipt is bookkeeping for one stage; the receipt itself is
      // shown wherever that stage is read. In the activity feed it was one
      // opaque line per stage that pushed every human decision off the list.
      const { events, collapsed } = collapseDuplicateEvents(
        (detail.events ?? []).filter((event) => event.type !== 'assignment.context'),
      )
      const visibleEvents = showAllActivity ? events : events.slice(0, 10)
      const criterionName = (id) => item.acceptanceCriteria
        .find((criterion) => criterion.id === id)?.description ?? id
      const workItemName = (id) => (items ?? [])
        .find((candidate) => candidate.id === id)?.title ?? id
      const resolveEvent = { criterion: criterionName, workItem: workItemName }
      // A log is organised the way a log is: the day is said once, and a row
      // only carries a clock when the clock has moved. The events in this room
      // arrive in bursts — 53 of them inside one minute — and every row used
      // to print the same `11月19日 01:04` down the right edge, so the column
      // that was supposed to say "when" said nothing at all.
      const activityRows = () => {
        const rows = []
        let lastDay = null
        let lastClock = null
        for (const event of visibleEvents) {
          const at = new Date(event.occurredAt)
          const day = localDayKey(at)
          if (day !== lastDay) {
            rows.push(h('li', { key: `day-${day}`, className: 'wb-day-row' },
              h('span', { className: 'wb-day-divider' }, dayLabel(at, t))))
            lastDay = day
            lastClock = null
          }
          const actor = actorLabel(event.actor, t)
          const label = eventText(event, t, resolveEvent)
          // A verification event already names the verifier inside its text.
          const namesActor = label.endsWith(actor) || label.endsWith(`${actor}）`)
          const suffix = actor === '' || namesActor ? '' : ` · ${actor}`
          const clock = clockTime(event.occurredAt)
          // A row without a clock still has one: the whole row carries the
          // full stamp as its tooltip, so grouping costs nothing on the rare
          // occasion you need the exact minute of a specific line.
          //
          // Every line used to be the same grey sentence, so the one verdict
          // that failed sat between three that passed with nothing to tell
          // them apart. The dot carries the event's outcome, and a criterion
          // verdict keeps the same coloured word the evidence tab uses.
          const verdict = event.type === 'work_item.criterion_verified'
            ? (event.payload?.status ?? 'pending')
            : null
          rows.push(h('li', {
            key: event.id, title: shortTime(event.occurredAt), 'data-tone': eventTone(event) ?? undefined,
          }, [
            h('span', { key: 'dot', className: 'wb-dot' }),
            verdict === null
              ? h('span', { key: 'text', className: 'wb-event-text' }, `${label}${suffix}`)
              : h('span', { key: 'text', className: 'wb-event-text' }, [
                  criterionName(event.payload?.criterionId ?? '—'),
                  ' · ',
                  h('span', {
                    key: 'verdict', className: 'wb-verdict', 'data-status': verdict,
                  }, criterionStatusText(verdict, t)),
                  suffix,
                ]),
            clock === lastClock
              ? null
              : h('span', { key: 'time', className: 'wb-muted' }, clock),
          ]))
          lastClock = clock
        }
        return rows
      }
      const activity = h('section', { className: 'wb-section' }, [
        // Every other counted heading on this page (交付物 4, 收件箱 3) puts the
        // number in the same pill; this one joined it to the title with a dot,
        // so the same fact had two shapes one tab apart.
        h('h3', { key: 'title' }, [
          t('activity'),
          h('span', { key: 'n', className: 'wb-count' }, String(events.length)),
        ]),
        h('ul', { key: 'list', className: 'wb-timeline wb-activity-feed' }, activityRows()),
        collapsed === 0 ? null : h('p', {
          key: 'collapsed', className: 'wb-muted wb-small', 'data-testid': 'activity-collapsed',
        }, fmt(t('activityDuplicatesMerged'), { count: collapsed })),
        events.length > 10
          ? h('button', {
              key: 'toggle',
              type: 'button',
              className: 'wb-btn wb-btn-small wb-activity-toggle',
              'data-testid': 'activity-toggle',
              onClick: () => setShowAllActivity(!showAllActivity),
            }, showAllActivity
              ? t('activityCollapse')
              : fmt(t('activityShowAll'), { count: events.length }))
          : null,
      ])
      const commandBlock = activeRun === null ? null : h('div', {
        key: 'commands', className: 'wb-command-block', 'data-testid': 'command-block',
      }, [
        h('h4', { key: 'title' }, t('commands')),
        h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('commandsHint')),
        (detail.commands ?? []).length === 0 ? null : h('ul', {
          key: 'list', className: 'wb-list wb-command-list',
        }, (detail.commands ?? []).slice(0, 5).map((command) => h('li', {
          key: command.id, 'data-testid': `command-row-${command.id}`,
        }, [
          h('span', { key: 'body', className: 'wb-row-title' }, command.body),
          h('span', { key: 'meta', className: 'wb-muted wb-small' },
            `${command.interrupt === true ? t('commandInterruptShort')
              : command.mode === 'steer' ? t('commandSteer') : t('commandQueue')} · ${
              command.status === 'pending' ? t('commandPending') : t('commandConsumed')
            } · ${shortTime(command.createdAt)}`),
        ]))),
        h('div', { key: 'form', className: 'wb-command-form' }, [
          h('textarea', {
            key: 'body',
            className: 'wb-input wb-textarea',
            rows: 2,
            value: commandText,
            placeholder: t('commandPlaceholder'),
            'data-testid': 'command-body',
            onChange: (event) => setCommandText(event.target.value),
          }),
          h('div', { key: 'row', className: 'wb-inline' }, [
            h('select', {
              key: 'mode',
              className: 'wb-input',
              value: commandMode,
              'data-testid': 'command-mode',
              'aria-label': t('commandMode'),
              onChange: (event) => setCommandMode(event.target.value),
            }, [
              h('option', { key: 'queue', value: 'queue' }, t('commandQueue')),
              h('option', { key: 'steer', value: 'steer' }, t('commandSteer')),
              // Only a runtime that can abort a turn is offered the option.
              canInterrupt ? h('option', { key: 'interrupt', value: 'interrupt' }, t('commandInterrupt')) : null,
            ]),
            h('button', {
              key: 'send',
              type: 'button',
              className: 'wb-btn wb-btn-small wb-btn-primary',
              disabled: busy || commandText.trim() === '',
              'data-testid': 'command-send',
              onClick: () => act(async () => {
                const interrupt = commandMode === 'interrupt' && canInterrupt
                const sent = await commands.sendCommand({
                  workItemId: item.id,
                  body: commandText.trim(),
                  mode: interrupt || commandMode === 'queue' ? 'queue' : 'steer',
                  interrupt,
                })
                setCommandText('')
                return sent
              }, (sent) => (sent?.steered === true
                ? (sent.interrupt === true ? t('commandInterrupted') : t('commandSteered'))
                : t('commandQueued'))),
            }, t('sendCommand')),
          ]),
        ]),
      ])
      const execution = h('section', { className: 'wb-section', 'data-testid': 'execution' }, [
        h('div', { key: 'head', className: 'wb-section-head' }, [
          h('h3', { key: 'title' }, t('execution')),
          h('div', { key: 'actions', className: 'wb-inline' }, [
            canStartRun ? h('button', {
              key: 'start',
              type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
              'data-testid': 'start-run', disabled: busy,
              onClick: () => act(
                () => commands.startRun({ workItemId: item.id }),
                (result) => (result?.blocked === true ? t('workspaceScopeNotice') : t('runStarted')),
              ),
            }, t('startRun')) : null,
            // Pause is a real state change (live assignments are canceled, the
            // grant revoked), so it only appears where the API accepts it.
            activeRun !== null && (activeRun.status === 'running' || activeRun.status === 'waiting_approval')
              ? h('button', {
                key: 'pause',
                type: 'button', className: 'wb-btn wb-btn-small',
                'data-testid': 'pause-run', disabled: busy,
                onClick: () => act(() => commands.pauseRun({ runId: activeRun.id }), t('runPaused')),
              }, t('pauseRun')) : null,
            activeRun !== null && activeRun.status === 'paused'
              ? h('button', {
                key: 'resume',
                type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
                'data-testid': 'resume-run', disabled: busy,
                onClick: () => act(() => commands.resumeRun({ runId: activeRun.id }), t('runResumed')),
              }, t('resumeRun')) : null,
            activeRun === null ? null : h('button', {
              key: 'cancel',
              // Canceling throws away the run's remaining work, so it sits beside
              // Pause only by position, not by weight.
              type: 'button', className: 'wb-btn wb-btn-small wb-btn-danger',
              'data-testid': 'cancel-run', disabled: busy,
              onClick: () => setConfirmCancelRun(true),
            }, t('cancelRun')),
          ]),
        ]),
        activeRun === null && runs.length > 0
          ? h('p', {
              key: 'no-run', className: 'wb-muted wb-small wb-section-note',
              'data-testid': 'room-no-run',
            }, t('roomNoRun'))
          : null,
        runs.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted' }, t('noRuns'))
          : h('ul', { key: 'runs', className: 'wb-list' }, runs.map((run) => {
            const duration = durationText(
              run.startedAt ?? run.createdAt,
              run.finishedAt ?? run.updatedAt ?? run.endedAt,
              t,
            )
            // A run that wanted a worktree and could not have one says so in
            // its own row: "nothing changed" is the fact a reader needs before
            // the deliverable, not a detail buried in the stream.
            const isolation = run.isolation ?? null
            const degraded = isolation?.kind === 'none' && Array.isArray(isolation.degraded)
              && isolation.degraded.length > 0 ? isolation : null
            // A read-only run in a repository reads a snapshot: the commit it
            // was taken at, and nothing else. It has no branch and nothing to
            // commit or merge, so its row says that instead of the worktree's.
            const snapshot = isolation?.kind === 'snapshot' ? isolation : null
            const workspace = detail.runWorkspace?.runId === run.id ? detail.runWorkspace : null
            const workspaceTerminal = !['running', 'waiting_approval', 'paused'].includes(run.status)
            // How the commit of the accepted work is going. Accepted work that
            // is not on the branch yet must not look finished.
            const commitState = workspace === null ? null : detail.workspaceCommit ?? null
            const commit = workspace?.commit ?? null
            // The workspace gave up committing after its retries: the accepted
            // work is still in the directory and the server now refuses to
            // delete it without `force`. The row offers both ways out — try
            // the commit again, or say explicitly that the work is abandoned.
            const commitFailed = workspace?.status === 'commit_failed'
            // Archiving deletes the worktree and keeps the branch, so the
            // merge a person still owes the accepted work outlives the
            // directory: a removed workspace with a commit keeps its hint.
            const settled = workspace !== null && ['committed', 'removed'].includes(workspace.status)
            const mergeCommand = !settled || !commit?.sha
              ? null
              : `git -C ${shellQuote(workspace.repoRoot)} merge ${shellQuote(workspace.branch)}`
            // That a run was merged is the server's record, so the row still
            // says so after a reload. The branch is never pushed: merging
            // brings it into whatever branch the main working tree is on.
            const merged = (detail.events ?? []).find((event) => event.type === 'run.merged'
              && event.payload?.runId === run.id) ?? null
            // Only an accepted change set can be merged. Work that was sent
            // back after its commit keeps the branch and the manual command.
            const runDiff = (detail.artifacts ?? []).find((artifact) => artifact.uri === `workbench://run/${run.id}/diff.json`)
            const mergeNote = mergeNotes[run.id] ?? null
            const canMerge = mergeCommand !== null && merged === null && mergeNote?.done !== true
              && (runDiff === undefined || runDiff.reviewStatus === 'accepted')
            return h('li', { key: run.id },
              h('div', { className: 'wb-run' }, [
                h('div', { key: 'top', className: 'wb-run-top' }, [
                  h('span', { key: 'wf', className: 'wb-run-title', title: run.definitionId },
                    workflowLabel(run.definitionId, t)),
                  h('span', {
                    key: 'status', className: `wb-run-status wb-run-${run.status}`,
                    'data-testid': `run-status-${run.id}`, 'data-run-status': run.status,
                  }, localeRef(`runStatus_${run.status}`) ?? run.status),
                  h('span', { key: 'route', className: 'wb-muted wb-small', title: run.routeReason ?? undefined },
                    `${t('routeReason')} · ${routeReasonText(run.routeReason, t) || '—'}`),
                  h('span', { key: 'time', className: 'wb-muted wb-small' }, shortTime(run.startedAt ?? run.createdAt)),
                  duration === '' ? null : h('span', {
                    key: 'duration', className: 'wb-muted wb-small',
                    'data-testid': `run-duration-${run.id}`,
                  }, fmt(t('runDuration'), { duration })),
                ]),
                degraded === null ? null : h('p', {
                  key: 'degraded', className: 'wb-run-note', 'data-testid': `run-degraded-${run.id}`,
                }, fmt(t('runDegraded'), { reason: t(`degraded_${degraded.reason}`) })),
                snapshot === null ? null : h('div', {
                  key: 'snapshot', className: 'wb-run-workspace',
                  'data-testid': `run-snapshot-${run.id}`,
                }, [
                  h('span', {
                    key: 'base', className: 'wb-muted wb-small', title: workspace?.path ?? undefined,
                  }, fmt(t('runSnapshot'), { sha: String(workspace?.baseCommit ?? '').slice(0, 7) })),
                  h('span', {
                    key: 'status', className: 'wb-muted wb-small',
                    'data-testid': `run-snapshot-status-${run.id}`,
                  }, t(`runWorkspaceStatus_${workspace?.status ?? 'removed'}`)),
                ]),
                workspace === null || snapshot !== null ? null : h('div', {
                  key: 'workspace', className: 'wb-run-workspace',
                  'data-testid': `run-workspace-${run.id}`,
                }, [
                  h('span', {
                    key: 'branch', className: 'wb-muted wb-small', title: workspace.path,
                  }, fmt(t('runWorkspaceBranch'), { branch: workspace.branch })),
                  h('span', {
                    key: 'status', className: 'wb-muted wb-small',
                    'data-testid': `run-workspace-status-${run.id}`,
                  }, t(`runWorkspaceStatus_${workspace.status}`)),
                  settled || commit?.sha ? h('span', {
                    key: 'commit', className: 'wb-muted wb-small',
                    'data-testid': `run-workspace-commit-${run.id}`,
                    title: commit?.message ?? undefined,
                  }, commit?.sha ? fmt(t('diffCommitDone'), { sha: String(commit.sha).slice(0, 7) })
                    : t('diffCommitNoChanges')) : null,
                  commitState?.status === 'pending' && workspace.status === 'ready' ? h('span', {
                    key: 'pending', className: 'wb-muted wb-small',
                    'data-testid': `run-workspace-commit-pending-${run.id}`,
                  }, t('diffCommitPending')) : null,
                  commitState?.status === 'failed' ? h('span', {
                    key: 'failed', className: 'wb-error-text wb-small',
                    'data-testid': `run-workspace-commit-failed-${run.id}`,
                    title: commitState.lastError ?? undefined,
                  }, t('diffCommitFailed')) : null,
                  commitState?.status === 'failed' ? h('button', {
                    key: 'retry', type: 'button', className: 'wb-btn wb-btn-small',
                    'data-testid': `run-workspace-commit-retry-${run.id}`, disabled: busy,
                    onClick: () => act(
                      () => commands.retryOutbox({ id: commitState.id }),
                      t('diffCommitRetryQueued'),
                    ),
                  }, t('diffCommitRetry')) : null,
                  // A workspace that exhausted its commit retries carries the
                  // reason on the row itself. Nothing here is inferred: the
                  // server wrote `commit_failed` and the error string.
                  commitFailed ? h('span', {
                    key: 'commit-failed', className: 'wb-error-text wb-small',
                    'data-testid': `run-workspace-commit-failed-workspace-${run.id}`,
                  }, typeof workspace.error === 'string' && workspace.error !== ''
                    ? workspace.error
                    : t('runWorkspaceStatus_commit_failed')) : null,
                  commitFailed ? h('button', {
                    key: 'commit-retry', type: 'button', className: 'wb-btn wb-btn-small',
                    'data-testid': `run-workspace-retry-commit-${run.id}`, disabled: busy,
                    onClick: () => act(
                      () => commands.retryWorkspaceCommit({ runId: run.id }),
                      t('retryWorkspaceCommitDone'),
                    ),
                  }, t('retryWorkspaceCommit')) : null,
                  commitFailed ? h('button', {
                    key: 'commit-abandon', type: 'button',
                    className: 'wb-btn wb-btn-small wb-btn-danger',
                    'data-testid': `run-workspace-abandon-${run.id}`, disabled: busy,
                    onClick: () => setAbandoningRun(run.id),
                  }, t('abandonWorkspace')) : null,
                  // The plain 删除工作树 is not offered for a workspace whose
                  // commit failed: the server answers 409 without `force`, and
                  // a button that cannot work is worse than the one above that
                  // says what it will do.
                  commitFailed || workspace.status === 'removed' || !workspaceTerminal ? null : h('button', {
                    key: 'remove',
                    type: 'button', className: 'wb-btn wb-btn-small',
                    'data-testid': `run-workspace-remove-${run.id}`, disabled: busy,
                    onClick: () => act(
                      () => commands.cleanupWorkspace({ runId: run.id }),
                      t('workspaceCleanupQueued'),
                    ),
                  }, t('removeWorkspace')),
                ]),
                // Accepting is not merging, and merging is still the person's
                // decision: the button runs the merge only when git can do it
                // without losing anything, and the command stays on the row
                // for everything else.
                mergeCommand === null ? null : h('div', {
                  key: 'merge', className: 'wb-run-merge', 'data-testid': `run-workspace-merge-${run.id}`,
                }, [
                  merged === null ? null : h('span', {
                    key: 'merged', className: 'wb-muted wb-small',
                    'data-testid': `run-workspace-merged-${run.id}`,
                  }, fmt(t('mergeDoneRow'), {
                    branch: merged.payload?.into ?? '',
                    sha: String(merged.payload?.sha ?? '').slice(0, 7),
                  })),
                  canMerge ? h('button', {
                    key: 'merge-btn', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
                    'data-testid': `run-workspace-merge-btn-${run.id}`, disabled: busy,
                    onClick: () => act(
                      () => commands.mergeRun({ runId: run.id }),
                      (result) => {
                        const outcome = mergeOutcome(result, t)
                        setMergeNotes((notes) => {
                          const next = { ...notes }
                          if (outcome === null) delete next[run.id]
                          else next[run.id] = outcome
                          return next
                        })
                        return outcome === null ? fmt(t('mergeDone'), { branch: result.into }) : null
                      },
                    ),
                  }, t('mergeRunButton')) : null,
                  merged !== null ? null : h('span', {
                    key: 'label', className: 'wb-muted wb-small',
                  }, t('diffMergeHint')),
                  merged !== null ? null : h('code', {
                    key: 'command', className: 'wb-run-merge-cmd',
                  }, mergeCommand),
                  merged !== null ? null : h(CopyButton, {
                    key: 'copy', text: mergeCommand, t, testid: `run-workspace-merge-copy-${run.id}`,
                  }),
                  mergeNote === null ? null : h('p', {
                    key: 'note',
                    className: `wb-small ${mergeNote.tone === 'error' ? 'wb-error-text' : 'wb-muted'}`,
                    'data-testid': `run-workspace-merge-note-${run.id}`,
                    title: mergeNote.detail ?? undefined,
                  }, mergeNote.text),
                ]),
                h(RunStages, {
                  key: `stages-${run.id}`, runId: run.id, revision: item.revision,
                  live: run.status === 'running' || run.status === 'waiting_approval', t,
                }),
                h(RunActivity, {
                  key: `activity-${run.id}`,
                  runId: run.id,
                  live: run.status === 'running' || run.status === 'waiting_approval',
                  footer: activeRun !== null && run.id === activeRun.id ? commandBlock : null,
                  t,
                }),
              ]))
          })),
        pendingApprovals.length === 0 ? null : h('div', { key: 'approvals' }, [
          h('h4', { key: 'title' }, t('pendingApprovals')),
          h('ul', { key: 'list', className: 'wb-list' }, pendingApprovals.map((approval) => {
            const expiry = expiryText(approval, t)
            return h('li', {
              key: approval.id, className: 'wb-approval',
            }, [
              h('div', { key: 'body', className: 'wb-approval-body' }, [
                h('span', { key: 'type', className: 'wb-approval-type', title: approval.actionType },
                  approvalActionLabel(approval.actionType, t)),
                h('span', { key: 'summary', className: 'wb-row-title', title: approval.summary }, approval.summary),
                h('span', { key: 'meta', className: 'wb-muted wb-small' },
                  `${actorLabel(approval.requestedBy, t)} · ${shortTime(approval.createdAt)}`),
                expiry === null ? null : h('span', {
                  key: 'expiry',
                  className: `wb-muted wb-small${approvalExpired(approval) ? ' wb-error-text' : ''}`,
                  'data-testid': `approval-expiry-${approval.id}`,
                }, expiry),
              ]),
              h('div', { key: 'actions', className: 'wb-inline' }, [
                h('button', {
                  key: 'approve',
                  type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
                  'data-testid': `approve-${approval.id}`, disabled: busy,
                  onClick: () => setConfirmingApproval(approval),
                }, t('approveAndExecute')),
                h('button', {
                  key: 'reject',
                  type: 'button', className: 'wb-btn wb-btn-small',
                  'data-testid': `reject-${approval.id}`, disabled: busy,
                  onClick: () => setRejecting(approval),
                }, t('reject')),
              ]),
            ])
          })),
        ]),
      ])
      // --- Work Room -------------------------------------------------------
      // Five questions in a fixed order. Nothing was deleted when the room was
      // reorganised: Brief, Progress, Deliverables, Evidence and Plan each own
      // the blocks that answer them, so a reader never scans the whole page.
      // With no live run there is no phase to draw, and the sentence that says
      // so belongs to the run list it describes: floated between the next-step
      // card and 执行 it read as a stray paragraph about nothing on screen.
      const phaseBlock = activeRun === null
        ? null
        : h(RunPhase, {
          key: 'phase', runId: activeRun.id, revision: item.revision,
          live: activeRun.status === 'running' || activeRun.status === 'waiting_approval', t,
        })
      const stageRows = detail.stageRuns ?? []
      const upcoming = stageRows.find((row) => row.status === 'pending')
        ?? stageRows.filter((row) => row.status !== 'completed').at(-1)
        ?? null
      const milestone = activeRun === null ? null : h('div', {
        key: 'milestone', className: 'wb-milestone', 'data-testid': 'room-milestone',
      }, [
        h('span', { key: 'run', className: `wb-run-status wb-run-${activeRun.status}`,
          'data-run-status': activeRun.status },
        localeRef(`runStatus_${activeRun.status}`)),
        h('span', { key: 'label', className: 'wb-muted wb-small' }, t('roomNext')),
        h('strong', { key: 'next', 'data-testid': 'room-next-milestone' },
          upcoming === null
            ? t('nextMilestoneNone')
            : stageLabel(stageTitle.get(upcoming.stageId)?.title ?? upcoming.stageId, t)),
        upcoming === null ? null : h('span', { key: 'owner', className: 'wb-muted wb-small' },
          roleLabel(stageTitle.get(upcoming.stageId)?.agentProfile, t)),
      ])
      return roomLayout('progress', [milestone, phaseBlock, execution, activity], factsRail)
    }

    function DeliverablesRoom(props) {
      const { detail, t, item, roomClosed, simulatedRuntime, openEvidence, assignmentById, setRoomTab, setPreviewArtifact, factsRail, artifactOrigin } = props
      // A real stage writes its text as deliverable.md and its receipt as
      // report.json. The receipt is created last, so newest-first would put it
      // above the answer; keep receipts at the end of their stage's pair.
      const artifacts = [...(detail.artifacts ?? [])].sort((left, right) => {
        const rank = (artifact) => (artifact.mime === 'application/json'
          && /\/report\.json$/.test(artifact.uri) ? 1 : 0)
        return rank(left) - rank(right)
      })
      // A task run entirely by the simulator keeps its warning after the
      // profile switches to a real runtime: those receipts are still receipts.
      const allReportsSimulated = artifacts.length > 0
        && artifacts.every((artifact) => assignmentById.get(artifact.assignmentId)?.report?.runtime === 'local')
      // Same shape as every other empty surface: a title, one sentence of why,
      // and the way out. The action used to be labelled 「证据」 — the word on
      // the tab directly above it — so it read as a third tab rather than the
      // jump to the verdicts it is; the Brief room already names that jump
      // 「去证据页判定 →」, and one action should not have two names.
      // One run writes a markdown answer per stage plus one JSON receipt per
      // stage. Asking a human to accept all eight made review cost more than
      // the work. The result of the run is the last stage's markdown; the rest
      // is process material and receipts, folded and readable but not a queue.
      const isReceipt = (artifact) => artifact.role === 'receipt'
        || (artifact.mime === 'application/json' && /\/report\.json$/.test(artifact.uri))
      const mainAssignmentId = artifacts.find((artifact) => artifact.id === item.latestReportId)?.assignmentId ?? null
      // The backend names the one review unit. Older rows without a role fall
      // back to the previous "final report of the last stage" rule.
      const mainArtifact = artifacts.find((artifact) => artifact.role === 'primary')
        ?? artifacts.filter((artifact) => !isReceipt(artifact)).find((artifact) => mainAssignmentId !== null
          && artifact.assignmentId === mainAssignmentId)
        ?? artifacts.find((artifact) => !isReceipt(artifact))
        ?? null
      const receiptArtifacts = artifacts.filter((artifact) => artifact !== mainArtifact && isReceipt(artifact))
      const processArtifacts = artifacts.filter((artifact) => artifact !== mainArtifact
        && !receiptArtifacts.includes(artifact))
      const deliverableRow = (artifact, { receipt = false } = {}) => h('li', {
        key: artifact.id,
        className: `wb-row-static wb-deliverable${receipt ? ' wb-deliverable-receipt' : ''}`,
        'data-testid': `artifact-${artifact.id}`,
      }, [
        h('div', { key: 'body', className: 'wb-deliverable-body' }, [
          // Four deliverables can share one file name; the stage is what
          // tells them apart, so it stays on the line but steps back.
          h('span', { key: 'uri', className: 'wb-row-title', title: artifact.uri },
            artifactOrigin(artifact) === null
              ? artifact.uri.split('/').pop()
              : [
                  h('span', { key: 'stage', className: 'wb-deliverable-origin' },
                    `${artifactOrigin(artifact)} · `),
                  artifact.uri.split('/').pop(),
                ]),
          h('span', { key: 'meta', className: 'wb-muted wb-small wb-deliverable-meta' },
            `${artifact.mime} · ${formatBytes(artifact.size)} · v${artifact.version}`),
          // Evidence must not wear a "pending review" chip: that is what made
          // eight files look like eight decisions. Only primary does.
          artifact.role !== 'primary'
            ? h('span', {
                key: 'review',
                className: `wb-review-chip ${receipt ? 'wb-review-receipt' : 'wb-review-support'}`,
              }, receipt ? t('artifactReceipt') : t('artifactSupport'))
            : h('span', {
                key: 'review', className: `wb-review-chip wb-review-${artifact.reviewStatus}`,
                'data-review-status': artifact.reviewStatus,
              }, reviewStatusLabel(artifact.reviewStatus, t)),
          artifact.reviewNote ? h('span', {
            key: 'note', className: 'wb-muted wb-small wb-deliverable-note',
            'data-testid': `artifact-note-${artifact.id}`,
          }, artifact.reviewNote) : null,
        ]),
        h('div', { key: 'actions', className: 'wb-inline' }, [
          h('span', { key: 'time', className: 'wb-muted wb-small' }, shortTime(artifact.createdAt)),
          h('button', {
            key: 'preview', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': `preview-${artifact.id}`,
            onClick: () => setPreviewArtifact(artifact),
          }, t('deliverablePreview')),
        ]),
      ])
      const deliverablesBlock = artifacts.length === 0
        ? h(EmptyState, {
          key: 'empty',
          testid: 'deliverables-empty',
          title: t('deliverablesEmpty'),
          body: t('deliverablesHint'),
          action: h('button', {
            key: 'evidence', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'deliverables-to-evidence', onClick: () => setRoomTab('evidence'),
          }, `${t('openEvidence')} →`),
        })
        : h('section', {
          key: 'list', className: 'wb-section wb-deliverables-section', 'data-testid': 'deliverables',
        }, [
          h('div', { key: 'head', className: 'wb-section-title' }, [
            h('h2', { key: 'h' }, t('roomDeliverables')),
            h('span', { key: 'count', className: 'wb-count' }, String(artifacts.length)),
          ]),
          // The preview dialog's three actions are disabled on a closed task;
          // the list says why before the dialog is even opened.
          roomClosed ? h('p', {
            key: 'closed', className: 'wb-muted wb-small',
            'data-testid': 'room-closed-note-deliverables',
          }, t('roomClosedReadOnly')) : null,
          // The list is where a review starts, so it says what to do with a
          // row before the reader has to guess from one word on a button.
          item.status === 'awaiting_review' ? h('p', {
            key: 'review-hint', className: 'wb-muted wb-small',
            'data-testid': 'deliverables-review-hint',
          }, t('deliverablesReviewHint')) : null,
          simulatedRuntime || allReportsSimulated ? h('p', {
            key: 'sim-hint', className: 'wb-sim-note',
            'data-testid': 'deliverables-simulated-hint',
          }, t('deliverablesSimulatedHint')) : null,
          mainArtifact === null ? null : h('div', {
            key: 'main', className: 'wb-deliverable-primary', 'data-testid': 'deliverable-main',
          }, [
            h('h3', { key: 'title', className: 'wb-deliverable-primary-title' }, t('deliverableMain')),
            h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('deliverableMainHint')),
            h('ul', { key: 'rows', className: 'wb-list wb-deliverables' },
              [deliverableRow(mainArtifact)]),
          ]),
          processArtifacts.length === 0 ? null : h('details', {
            key: 'process', className: 'wb-deliverables-more', 'data-testid': 'deliverable-process',
          }, [
            h('summary', { key: 'sum' }, fmt(t('deliverableProcess'), { n: processArtifacts.length })),
            h('ul', { key: 'rows', className: 'wb-list wb-deliverables' },
              processArtifacts.map((artifact) => deliverableRow(artifact))),
          ]),
          receiptArtifacts.length === 0 ? null : h('details', {
            key: 'receipts', className: 'wb-deliverables-more', 'data-testid': 'deliverable-receipts',
          }, [
            h('summary', { key: 'sum' }, fmt(t('deliverableReceipts'), { n: receiptArtifacts.length })),
            h('ul', { key: 'rows', className: 'wb-list wb-deliverables' },
              receiptArtifacts.map((artifact) => deliverableRow(artifact, { receipt: true }))),
          ]),
        ])
      // Every review decision, in order: what was decided, by whom, when, and
      // which run's work it judged. A deliverable row shows only the current
      // verdict; a review that went back and forth is read here.
      const rounds = detail.reviewRounds ?? []
      // The run is named by its start time, the same stamp its row in the
      // Progress room carries, so the two can be matched without an ordinal
      // that a truncated run list would get wrong.
      const roundRun = (round) => {
        if (typeof round.runId !== 'string' || round.runId === '') return ''
        const run = (detail.runs ?? []).find((entry) => entry.id === round.runId)
        return run === undefined
          ? round.runId
          : fmt(t('reviewRoundRun'), { time: shortTime(run.createdAt, t) })
      }
      const roundsBlock = rounds.length === 0 ? null : h('section', {
        key: 'rounds', className: 'wb-section', 'data-testid': 'review-rounds',
      }, [
        h('div', { key: 'head', className: 'wb-section-title' }, [
          h('h3', { key: 'title' }, t('reviewRoundsTitle')),
          h('span', { key: 'count', className: 'wb-count' }, String(rounds.length)),
        ]),
        h('ol', { key: 'list', className: 'wb-timeline' }, rounds.map((round) => {
          const accepted = round.decision === 'accepted'
          const note = reviewNoteText(round.note, t)
          const run = roundRun(round)
          const reviewer = actorLabel(round.reviewer, t)
          return h('li', {
            key: round.id,
            className: 'wb-verification',
            'data-state': accepted ? 'passed' : 'failed',
            'data-testid': `review-round-${round.round}`,
            'data-decision': round.decision,
            title: shortTime(round.createdAt, t),
          }, [
            h('span', { key: 'dot', className: 'wb-dot' }),
            h('span', { key: 'body', className: 'wb-verification-body' }, [
              h('span', { key: 'text', className: 'wb-event-text' }, [
                fmt(t('reviewRoundNumber'), { n: round.round }),
                ' · ',
                h('span', {
                  key: 'decision', className: `wb-pill ${accepted ? 'wb-tone-ok' : 'wb-tone-warn'}`,
                }, reviewStatusLabel(round.decision, t)),
                reviewer === '' ? null : ` · ${reviewer}`,
                run === '' ? null : ` · ${run}`,
              ].filter((part) => part !== null)),
              note === '' ? null : h('span', {
                key: 'note', className: 'wb-muted wb-verification-note', title: round.note ?? undefined,
              }, note),
            ]),
            h('span', { key: 'time', className: 'wb-muted wb-small' }, shortTime(round.createdAt, t)),
          ])
        })),
      ])
      return roomLayout('deliverables', [deliverablesBlock, roundsBlock], factsRail)
    }

    function EvidenceRoom(props) {
      const { detail, t, act, busy, item, roomClosed, verdictsReadOnly, notes, setNotes, setReportAssignment, setConfirmVerify, autoReviewState, setAutoReviewState, showAllVerifications, setShowAllVerifications, openEvidence, onAutoCompleted, setOpenEvidence, editingCriteria, canAddCriteria, factsRail, openCriteriaEditor, criteriaEditor, giveVerdict, verifications, visibleVerifications } = props
      // A failed criterion is not a dead end: it means the work goes back for
      // rework, and the room should say so where the verdict was given.
      const failedCriteria = item.acceptanceCriteria.filter((criterion) => criterion.status === 'failed')
      const canRework = failedCriteria.length > 0 && item.status !== 'in_progress'
        && (detail.nextStatuses ?? []).includes('in_progress')
      const failedHint = failedCriteria.length === 0 ? null : h('div', {
        key: 'failed-hint',
        className: 'wb-failed-hint',
        role: 'note',
        'data-testid': 'criteria-failed-hint',
      }, [
        h('span', { key: 'text' }, countLabel(failedCriteria.length, 'criteriaFailedHintOne', 'criteriaFailedHint', t)),
        canRework ? h('button', {
          key: 'rework',
          type: 'button',
          className: 'wb-btn wb-btn-small',
          'data-testid': 'criteria-rework',
          disabled: busy,
          onClick: () => act(() => commands.transition({
            id: item.id, to: 'in_progress', expectedRevision: item.revision,
          }), t('transitioned')),
        }, t('backToWork')) : null,
      ])
      // A verdict before any execution is a verdict with nothing behind it:
      // the task is still `ready`, yet the evidence page would show 已通过.
      const neverRan = (detail.runs ?? []).length === 0 && (detail.artifacts ?? []).length === 0
      const askVerdict = (criterion, status) => {
        if (neverRan) setConfirmVerify({ criterion, status })
        else giveVerdict(criterion, status)
      }
      // A second agent reads the final report against the criteria. It never
      // accepts a deliverable and never completes a task on its own here; the
      // verdicts it suggests are one click away from being applied.
      const autoReviewEvent = (detail.events ?? []).find((event) => event.type === 'work_item.auto_reviewed') ?? null
      const autoVerdicts = autoReviewState.result?.verdicts ?? autoReviewEvent?.payload?.verdicts ?? []
      const autoSummary = autoReviewState.result?.summary ?? autoReviewEvent?.payload?.summary ?? null
      const autoApplied = autoReviewState.result?.applied === true || autoReviewEvent?.payload?.applied === true
      // "Pending" is not a decision: there is nothing to apply when every
      // recommendation is inconclusive.
      const autoDecisive = autoVerdicts.some((verdict) => verdict.status === 'passed' || verdict.status === 'failed')
      const canAutoReview = item.status === 'awaiting_review' && (detail.runs ?? []).length > 0
      const runAutoReview = () => {
        if (autoReviewState.busy) return
        setAutoReviewState({ busy: true, result: null })
        act(async () => {
          try {
            const result = await commands.autoReview({ id: item.id })
            setAutoReviewState({ busy: false, result })
            return result
          } catch (error) {
            setAutoReviewState({ busy: false, result: null })
            throw error
          }
        })
      }
      const applyAutoReview = () => act(() => commands.applyAutoReview({
        id: item.id, expectedRevision: item.revision,
      }), (result) => {
        // Applying a recommendation can close the task; the undo travels
        // with the confirmation, as it does for the other automatic closes.
        if (result?.status === 'completed') onAutoCompleted?.()
        return t('autoReviewApplied')
      })
      const autoReviewPanel = !canAutoReview && autoVerdicts.length === 0 ? null : h('section', {
        className: 'wb-section wb-auto-review', 'data-testid': 'auto-review',
      }, [
        h('div', { key: 'head', className: 'wb-section-title' }, [
          h('h3', { key: 'title' }, t('autoReviewTitle')),
          autoVerdicts.length === 0 ? null : h('span', {
            key: 'state', className: `wb-pill ${autoApplied ? 'wb-tone-ok' : 'wb-tone-muted'}`,
          }, autoApplied ? t('autoReviewAppliedChip') : t('autoReviewSuggested')),
        ]),
        h('p', { key: 'hint', className: 'wb-muted wb-small' }, t('autoReviewHint')),
        autoSummary === null ? null : h('p', {
          key: 'summary', className: 'wb-auto-summary', 'data-testid': 'auto-review-summary',
        }, fmt(t('autoReviewSummary'), { text: autoSummary })),
        autoVerdicts.length === 0 ? null : h('ul', {
          key: 'verdicts', className: 'wb-list', 'data-testid': 'auto-review-verdicts',
        }, autoVerdicts.map((verdict) => {
          const criterion = item.acceptanceCriteria.find((entry) => entry.id === verdict.criterionId)
          const tone = verdict.status === 'passed' ? 'ok' : verdict.status === 'failed' ? 'warn' : 'muted'
          return h('li', { key: verdict.criterionId, className: 'wb-row-static wb-auto-verdict' }, [
            h('span', { key: 'criterion', className: 'wb-row-title' },
              criterion?.description ?? verdict.criterionId),
            h('span', { key: 'status', className: `wb-pill wb-tone-${tone}` },
              // These are the verdicts the review agent suggested, not the
              // criteria's current state: a human may have judged a criterion
              // after this snapshot, so the pill must say 建议.
              fmt(t('autoReviewVerdict'), { status: criterionStatusText(verdict.status, t) })),
            verdict.reason ? h('span', { key: 'reason', className: 'wb-muted wb-small' },
              verdict.reason) : null,
          ])
        })),
        h('div', { key: 'actions', className: 'wb-inline' }, [
          canAutoReview ? h('button', {
            key: 'run', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'auto-review-run', disabled: busy || autoReviewState.busy,
            onClick: runAutoReview,
          }, autoReviewState.busy ? t('autoReviewRunning')
            : (autoVerdicts.length === 0 ? t('autoReviewRun') : t('autoReviewRerun'))) : null,
          autoDecisive && !autoApplied && item.status === 'awaiting_review' ? h('button', {
            key: 'apply', type: 'button', className: 'wb-btn wb-btn-small wb-btn-primary',
            'data-testid': 'auto-review-apply', disabled: busy || autoReviewState.busy,
            onClick: applyAutoReview,
          }, t('autoReviewApply')) : null,
        ]),
      ])
      const criteriaSection = h('section', { className: 'wb-section' }, [
        // This page judges the criteria but does not own their wording: the
        // only way to the editor was to remember it lives on the Brief, and
        // a verdict you cannot re-read before giving it is a dead end. The
        // editor opens here — same action, same words as the Brief's — so a
        // criterion that turns out to be badly put is one click from fixed.
        // An empty list already offers "添加标准" as its one action, so the
        // heading only carries this one when there is a list to edit.
        h('div', { key: 'head', className: 'wb-section-title' }, [
          h('h3', { key: 'title' }, t('acceptance')),
          canAddCriteria && !editingCriteria && item.acceptanceCriteria.length > 0
            ? h('span', { key: 'actions', className: 'wb-head-actions' }, [
                h('button', {
                  key: 'edit', type: 'button',
                  className: 'wb-btn wb-btn-small wb-btn-quiet',
                  'data-testid': 'evidence-edit-criteria',
                  onClick: openCriteriaEditor,
                }, t('editCriteria')),
              ])
            : null,
        ]),
        // The buttons stay visible — the record of what was judged is part of
        // reading an archived task — but they cannot rewrite it.
        verdictsReadOnly ? h('div', {
          key: 'closed', className: 'wb-inline', 'data-testid': 'room-closed-note',
        }, [
          h('p', { key: 'text', className: 'wb-muted wb-small' },
            t(roomClosed ? 'roomClosedReadOnly' : 'roomCompletedReadOnly')),
          roomClosed ? null : h('button', {
            key: 'reopen', type: 'button',
            className: 'wb-btn wb-btn-small wb-btn-quiet',
            'data-testid': 'room-reopen', disabled: busy,
            onClick: () => act(() => commands.reopenWorkItem({
              id: item.id, expectedRevision: item.revision,
            }), t('workReopened')),
          }, t('reopenWork')),
        ]) : null,
        !verdictsReadOnly && neverRan ? h('p', {
          key: 'never-ran', className: 'wb-muted wb-small',
          'data-testid': 'evidence-never-ran',
        }, t('evidenceNeverRan')) : null,
        item.acceptanceCriteria.length === 0
          ? h('div', { key: 'empty' }, [
              h('p', { key: 'text', className: 'wb-muted' }, t('noCriteria')),
              canAddCriteria
                ? editingCriteria
                  ? criteriaEditor
                  : h('button', {
                      key: 'add',
                      type: 'button',
                      className: 'wb-btn wb-btn-small',
                      'data-testid': 'add-criteria',
                      onClick: openCriteriaEditor,
                    }, t('addCriteria'))
                : null,
            ])
          : editingCriteria
            ? criteriaEditor
            : h('ul', { key: 'list', className: 'wb-criteria' }, item.acceptanceCriteria.map((criterion) => h('li', { key: criterion.id }, [
            h('div', { key: 'main', className: 'wb-criterion-main' }, [
              // Same verdict, same pill as the Brief tab: this row used to
              // render its own uppercase chip in full ink, so 待验证 was the
              // heaviest thing on the line here and a light tinted pill one
              // tab away. The order stays verdict-first — this is the page
              // where you scan down the column of verdicts.
              h('span', {
                key: 'state',
                className: 'wb-pill',
                'data-status': criterion.status,
                title: criterionStatusText(criterion.status),
              }, criterionStatusText(criterion.status)),
              // "Required" belongs to the verdict, not to the action column:
              // parked at the far right it stacked directly above 标记失败 and
              // read as a header for the buttons.
              h('span', { key: 'required', className: 'wb-criterion-required' },
                criterion.required ? t('criteriaRequired') : t('criteriaOptional')),
              criterion.source !== undefined && criterion.source !== 'human' ? h('span', {
                key: 'auto', className: 'wb-pill wb-tone-muted wb-criterion-auto',
                title: t('criteriaAutoHint'), 'data-testid': `criterion-auto-${criterion.id}`,
              }, t('criteriaAuto')) : null,
              h('span', { key: 'text', className: 'wb-criterion-text' }, criterion.description),
            ]),
            // The recommendation sits with the thing it is about. Reading a
            // verdict and scrolling up to learn what the reviewer thought of
            // that very criterion was the main cost of the two-panel layout.
            (() => {
              const suggestion = autoVerdicts.find((entry) => entry.criterionId === criterion.id)
              if (suggestion === undefined || autoApplied || criterion.status !== 'pending') return null
              const tone = suggestion.status === 'passed' ? 'ok'
                : suggestion.status === 'failed' ? 'warn' : 'muted'
              return h('div', {
                key: 'auto-suggest',
                className: 'wb-auto-suggest',
                'data-testid': `auto-suggest-${criterion.id}`,
              }, [
                h('span', { key: 'label', className: `wb-pill wb-tone-${tone}` },
                  fmt(t('autoSuggest'), { status: criterionStatusText(suggestion.status) })),
                suggestion.reason ? h('span', {
                  key: 'reason', className: 'wb-muted wb-small wb-auto-suggest-reason',
                  title: suggestion.reason,
                }, suggestion.reason) : null,
              ])
            })(),
            h('div', { key: 'actions', className: 'wb-criterion-actions' }, [
              h('input', {
                key: 'note',
                className: 'wb-input wb-note',
                'data-testid': `note-${criterion.id}`,
                'aria-label': fmt(t('evidenceNoteFor'), { criterion: criterion.description }),
                placeholder: t('evidenceOptional'),
                value: notes[criterion.id] ?? criterion.note ?? '',
                readOnly: verdictsReadOnly,
                onChange: (event) => setNotes({ ...notes, [criterion.id]: event.target.value }),
              }),
              h('button', {
                key: 'pass',
                type: 'button', className: 'wb-btn wb-btn-small wb-btn-pass', disabled: busy || verdictsReadOnly,
                'data-testid': `verify-${criterion.id}-passed`,
                onClick: () => askVerdict(criterion, 'passed'),
              }, t('markPassed')),
              h('button', {
                key: 'fail',
                type: 'button', className: 'wb-btn wb-btn-small wb-btn-fail', disabled: busy || verdictsReadOnly,
                'data-testid': `verify-${criterion.id}-failed`,
                onClick: () => askVerdict(criterion, 'failed'),
              }, t('markFailed')),
            ]),
          ]))),
      ])
      return roomLayout('evidence', [
        h('p', { key: 'intro', className: 'wb-muted wb-small' }, t('evidenceIntro')),
        autoReviewPanel,
        criteriaSection,
        failedHint,
        verifications.length === 0 ? null : h('div', { key: 'verifications' }, [
    h('h4', { key: 'title' }, t('verifications')),
    h('ul', { key: 'list', className: 'wb-timeline' }, visibleVerifications.map((entry) => {
      const criterion = item.acceptanceCriteria.find((candidate) => candidate.id === entry.criterionId)
      // The verdict used to be one more word in a joined sentence, in
      // the same ink as the criterion and the name. A record column is
      // read by outcome — which entries failed — so the verdict keeps
      // its own span and its status colour, and the dot takes it too.
      const criterionText = criterion?.description ?? entry.criterionId ?? '—'
      const verdictText = criterionStatusText(entry.status, t)
      const actorText = actorLabel(entry.verifier, t)
      const summary = verificationSummaryText(entry.summary, t)
      const evidence = Array.isArray(entry.evidence)
        ? entry.evidence.filter((path) => typeof path === 'string' && path !== '')
        : []
      const evidenceExpanded = openEvidence[entry.id] === true
      const shownEvidence = evidenceExpanded ? evidence : evidence.slice(0, 2)
      const verdictState = entry.status ?? 'pending'
      return h('li', {
        key: entry.id, className: 'wb-verification', 'data-state': verdictState,
      }, [
        h('span', { key: 'dot', className: 'wb-dot' }),
        h('span', { key: 'body', className: 'wb-verification-body' }, [
          h('span', { key: 'text', className: 'wb-event-text' }, [
            criterionText,
            ' · ',
            h('span', {
              key: 'verdict', className: 'wb-verdict', 'data-status': verdictState,
            }, verdictText),
            actorText === '' ? null : ' · ',
            actorText === '' ? null : actorText,
          ].filter((part) => part !== null)),
          summary === '' ? null : h('span', {
            key: 'summary', className: 'wb-muted wb-verification-note', title: entry.summary,
          }, summary),
          // The toggle lives outside the ellipsised line. Inside it, the
          // line's own `overflow:hidden` swallowed the button at 390 —
          // the control was painted past the clip edge, so a phone had
          // no way to open the folded paths at all.
          evidence.length === 0 ? null : h('span', {
            key: 'evidence-row',
            className: `wb-evidence-row${evidenceExpanded ? ' wb-evidence-row-open' : ''}`,
          }, [
          h('span', {
            key: 'evidence',
            className: `wb-muted wb-evidence${evidenceExpanded ? ' wb-evidence-open' : ''}`,
            title: evidence.join('、'),
          }, [
            ...shownEvidence.flatMap((path, index) => {
              const assignmentId = reportEvidenceId(path)
              const token = assignmentId === null
                ? evidenceToken(path, t)
                : h('button', {
                    key: `report-${assignmentId}-${index}`,
                    type: 'button',
                    className: 'wb-evidence-link',
                    'data-testid': `report-${assignmentId}`,
                    onClick: () => setReportAssignment(assignmentId),
                  }, evidenceToken(path, t))
              return index === 0 ? [token] : ['、', token]
            }),
          ].filter((node) => node !== null)),
          // Two paths read at a glance; the rest open in place for a
          // finger, a keyboard, or a hoverless screen.
          evidence.length > 2
            ? h('button', {
                key: 'more',
                type: 'button',
                className: 'wb-evidence-more',
                'data-testid': `evidence-toggle-${entry.id}`,
                'aria-expanded': evidenceExpanded ? 'true' : 'false',
                'aria-label': evidenceExpanded
                  ? t('evidenceCollapse')
                  : fmt(t('evidenceShowMore'), { count: evidence.length - 2 }),
                onClick: () => setOpenEvidence((prev) => ({
                  ...prev, [entry.id]: !evidenceExpanded,
                })),
              }, evidenceExpanded ? '−' : `+${evidence.length - 2}`)
            : null,
          ].filter((node) => node !== null)),
        ]),
        h('span', { key: 'time', className: 'wb-muted' }, shortTime(entry.createdAt)),
      ])
    })),
    verifications.length > 6
      ? h('button', {
          key: 'toggle',
          type: 'button',
          className: 'wb-btn wb-btn-small wb-activity-toggle',
          'data-testid': 'verification-toggle',
          onClick: () => setShowAllVerifications(!showAllVerifications),
        }, showAllVerifications
          ? t('activityCollapse')
          : fmt(t('activityShowAll'), { count: verifications.length }))
      : null,
  ]),
      ], factsRail)
    }

    function PlanRoom(props) {
      const { detail, t, act, busy, item, depTarget, setDepTarget, depQuery, setDepQuery, depCandidates, depMatches, expandedRevision, setExpandedRevision, setRevisingPlan, factsRail } = props
      const dependencyList = detail.dependencies.length === 0
        ? h('p', { className: 'wb-muted wb-small' }, t('noDependencies'))
        : h('ul', { className: 'wb-list' }, detail.dependencies.map((dep) => h('li', {
          key: dep.id, className: 'wb-row-static',
        }, [
          h('span', { key: 'status', className: 'wb-status-slot' },
            h(StatusPill, { status: dep.status })),
          h('span', { key: 'title', className: 'wb-row-title', title: dep.title }, dep.title),
          // What this edge waits for, and whether it is satisfied right now.
          h('label', { key: 'gate', className: 'wb-edge-gate' }, [
            h('span', { key: 'label', className: 'wb-muted wb-small' }, t('gateLabel')),
            h('select', {
              key: 'select',
              className: 'wb-input wb-select wb-edge-gate-select',
              'data-testid': `dependency-gate-${dep.id}`,
              value: dep.gate ?? 'completed',
              disabled: busy,
              onChange: (event) => act(() => commands.updateDependency({
                workItemId: item.id,
                dependsOnId: dep.id,
                expectedRevision: item.revision,
                gate: event.target.value,
              }), t('dependencyUpdated')),
            }, [
              h('option', { key: 'completed', value: 'completed' }, t('gateCompleted')),
              h('option', { key: 'accepted', value: 'accepted' }, t('gateAccepted')),
              h('option', { key: 'artifact', value: 'artifact' }, t('gateArtifact')),
            ]),
          ]),
          dep.met === false ? h('span', {
            key: 'met', className: 'wb-review-chip wb-review-pending',
            'data-testid': `dependency-unmet-${dep.id}`,
          }, t('dependencyUnmet')) : null,
          h('button', {
            key: 'remove', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': `remove-dependency-${dep.id}`, disabled: busy,
            'aria-label': t('removeDependency'),
            onClick: () => act(() => commands.removeDependency({
              workItemId: item.id, dependsOnId: dep.id, expectedRevision: item.revision,
            }), t('dependencyRemoved')),
          }, t('removeDependency')),
        ])))
      const dependentList = detail.dependents.length === 0
        ? h('p', { className: 'wb-muted wb-small' }, t('noDependents'))
        : h('ul', { className: 'wb-list' }, detail.dependents.map((dep) => h('li', {
          key: dep.id, className: 'wb-row-static',
        }, [
          h('span', { key: 'status', className: 'wb-status-slot' },
            h(StatusPill, { status: dep.status })),
          h('span', { key: 'title', className: 'wb-row-title', title: dep.title }, dep.title),
        ])))
      const dependencyPicker = depCandidates.length === 0
        ? h('p', { className: 'wb-muted' }, t('noDependencyCandidates'))
        : h('div', { className: 'wb-dependency-picker' }, [
            h('input', {
              key: 'filter',
              className: 'wb-input wb-dependency-filter',
              'data-testid': 'dependency-filter',
              'aria-label': t('filterTasks'),
              placeholder: t('filterTasks'),
              value: depQuery,
              onChange: (event) => {
                setDepQuery(event.target.value)
                // A selection hidden by the filter must never be submitted.
                setDepTarget('')
              },
            }),
            h('div', { key: 'controls', className: 'wb-inline' }, [
              h('select', {
                key: 'target',
                className: 'wb-input wb-select',
                'data-testid': 'dependency-select',
                'aria-label': t('chooseTask'),
                value: depTarget,
                onChange: (event) => setDepTarget(event.target.value),
              }, [
                h('option', { key: 'placeholder', value: '' }, t('chooseTask')),
                ...depMatches.map((candidate) => h('option', {
                  key: candidate.id, value: candidate.id, title: candidate.title,
                }, `${candidate.title} · ${statusLabel(candidate.status, t)} · ${shortTime(candidate.updatedAt)}`)),
              ]),
              h('button', {
                key: 'add',
                type: 'button',
                className: 'wb-btn wb-btn-small',
                'data-testid': 'add-dependency',
                disabled: busy || depTarget === '',
                onClick: () => act(async () => {
                  await commands.dependency({
                    workItemId: item.id,
                    dependsOnId: depTarget,
                    expectedRevision: item.revision,
                  })
                  setDepTarget('')
                }, t('dependencyAdded')),
              }, t('addDependency')),
            ]),
            // Filtering to nothing left the select holding only its
            // placeholder and the add button disabled, with no word anywhere
            // about why: the reader could not tell a misspelt word from an
            // empty candidate list. The count also answers "did my word
            // narrow it?" while there are still matches to choose from.
            depQuery.trim() === ''
              ? null
              : depMatches.length === 0
                ? h('p', {
                  key: 'nomatch', className: 'wb-muted wb-small wb-dependency-hint',
                  role: 'status', 'data-testid': 'dependency-no-match',
                }, t('noDependencyMatches'))
                : h('p', {
                  key: 'count', className: 'wb-muted wb-small wb-dependency-hint',
                  role: 'status', 'data-testid': 'dependency-match-count',
                }, countLabel(depMatches.length, 'dependencyMatchCountOne', 'dependencyMatchCount', t)),
          ])
      const dependencyGrid = h('div', { className: 'wb-grid2 wb-dependency-grid' }, [
        h('section', { key: 'dependencies', className: 'wb-section' }, [
          h('h3', { key: 'title' }, t('dependencies')),
          dependencyList,
          dependencyPicker,
        ]),
        h('section', { key: 'dependents', className: 'wb-section' }, [
          h('h3', { key: 'title' }, t('dependents')),
          dependentList,
        ]),
      ])
      // A plan revision is immutable; the list is the history of what was
      // agreed, and each row names the workflow it bound the work to.
      // A revision is the promise "this is what the run executes", so it has to
      // be readable, not just numbered: the fields it froze are one click away.
      const runsByRevision = new Map(
        (detail.runs ?? []).filter((run) => run.planRevisionId != null)
          .map((run) => [run.planRevisionId, run]))
      const canRevisePlan = item.status !== 'archived' && item.status !== 'canceled'
      const revisionDetails = (revision) => {
        const patch = revision.patch ?? {}
        const criteria = Array.isArray(patch.acceptanceCriteria) && patch.acceptanceCriteria.length > 0
          ? patch.acceptanceCriteria.map((criterion) => criterion.description ?? criterion)
          : item.acceptanceCriteria.map((criterion) => criterion.description)
        const scope = Array.isArray(patch.scope) && patch.scope.length > 0 ? patch.scope : item.scope
        const exclusions = Array.isArray(patch.exclusions) && patch.exclusions.length > 0
          ? patch.exclusions : item.exclusions
        const run = runsByRevision.get(revision.id) ?? null
        const row = (key, label, value, testid) => h('div', {
          key, className: 'wb-revision-row', 'data-testid': testid,
        }, [
          h('dt', { key: 'k', className: 'wb-muted wb-small' }, label),
          h('dd', { key: 'v' }, value),
        ])
        return h('dl', { key: 'details', className: 'wb-revision-details' }, [
          row('objective', t('objective'), patch.objective ?? item.objective, 'revision-objective'),
          row('workflow', t('workflow'),
            patch.workflowId ? workflowLabel(patch.workflowId, t) : t('planFollowRouter'), 'revision-workflow'),
          row('scope', t('scope'), (scope ?? []).length === 0 ? t('none') : scope.join('、'), 'revision-scope'),
          row('exclusions', t('exclusions'),
            (exclusions ?? []).length === 0 ? t('none') : exclusions.join('、'), 'revision-exclusions'),
          row('criteria', t('acceptance'),
            criteria.length === 0 ? t('none') : criteria.join('、'), 'revision-criteria'),
          row('run', t('revisionRun'),
            run === null ? t('revisionNoRun') : `${run.id} · ${statusLabel(run.status, t)}`, 'revision-run'),
          row('by', t('revisionBy'), actorLabel(revision.createdBy, t), 'revision-by'),
        ])
      }
      const planRevisionSection = h('section', {
        key: 'plan-revisions', className: 'wb-section', 'data-testid': 'plan-revisions',
      }, [
        h('div', { key: 'head', className: 'wb-section-head' }, [
          h('h3', { key: 'title' }, t('planRevisions')),
          canRevisePlan ? h('button', {
            key: 'revise', type: 'button', className: 'wb-btn wb-btn-small',
            'data-testid': 'revise-plan', disabled: busy,
            onClick: () => setRevisingPlan(true),
          }, t('revisePlan')) : null,
        ]),
        (detail.planRevisions ?? []).length === 0
          ? h('p', { key: 'empty', className: 'wb-muted' }, t('planRevisionEmpty'))
          : h('ol', { key: 'list', className: 'wb-timeline' }, detail.planRevisions.map((revision) => {
            const open = expandedRevision === revision.id
            return h('li', {
              key: revision.id, 'data-testid': `plan-revision-${revision.revisionNo}`,
              className: 'wb-revision-item',
            }, [
              h('span', { key: 'dot', className: 'wb-dot' }),
              h('span', { key: 'body', className: 'wb-revision-body' }, [
                h('span', { key: 'text', className: 'wb-event-text' }, [
                  h('strong', { key: 'n' }, fmt(t('planRevisionNo'), { n: revision.revisionNo })),
                  revision.summary === null || revision.summary === undefined || revision.summary === ''
                    ? null
                    : ` · ${revision.summary}`,
                  revision.patch?.workflowId
                    ? ` · ${workflowLabel(revision.patch.workflowId, t)}`
                    : null,
                ]),
                open ? h('div', { key: 'details', id: `revision-details-${revision.id}` },
                  revisionDetails(revision)) : null,
              ]),
              // The toggle reads as row chrome, so it sits with the timestamp
              // instead of pushing a second line under every revision. On a
              // phone the pair drops to its own line rather than squeezing the
              // summary into a three-line column.
              h('span', { key: 'meta', className: 'wb-revision-meta' }, [
                h('button', {
                  key: 'toggle',
                  type: 'button',
                  className: 'wb-link-button wb-revision-toggle',
                  'data-testid': `plan-revision-${revision.revisionNo}-toggle`,
                  'aria-expanded': open ? 'true' : 'false',
                  // The detail block is rendered on expand only.
                  'aria-controls': open ? `revision-details-${revision.id}` : undefined,
                  onClick: () => setExpandedRevision(open ? null : revision.id),
                }, open ? t('revisionHide') : t('revisionShow')),
                h('span', { key: 'time', className: 'wb-muted' }, shortTime(revision.createdAt)),
              ]),
            ])
          })),
      ])
      return roomLayout('plan', [
        h('p', { key: 'intro', className: 'wb-muted wb-small' }, t('planIntro')),
        planRevisionSection,
        dependencyGrid,
      ], factsRail)
    }

