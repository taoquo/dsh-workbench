    /** Copies a command; without clipboard access it selects the text instead. */
    function CopyButton({ text, t, testid }) {
      const [copied, setCopied] = React.useState(false)
      const timer = React.useRef(null)
      React.useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current) }, [])
      const copy = async () => {
        try {
          if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
            throw new Error('no clipboard')
          }
          await navigator.clipboard.writeText(text)
          setCopied(true)
          timer.current = setTimeout(() => setCopied(false), 1500)
        } catch {
          const node = document.querySelector(`[data-testid="${testid}"]`)?.previousElementSibling
          if (node !== null && node !== undefined && typeof window.getSelection === 'function') {
            const range = document.createRange()
            range.selectNodeContents(node)
            const selection = window.getSelection()
            selection.removeAllRanges()
            selection.addRange(range)
          }
        }
      }
      return h('button', {
        type: 'button',
        className: 'wb-btn wb-btn-small wb-btn-quiet',
        'data-testid': testid,
        onClick: copy,
      }, copied ? t('diffCopied') : t('diffCopy'))
    }

    /** A heading someone recognises: the task names the document, the file is provenance. */
    function artifactTitle({ artifact, item, t }) {
      const file = artifact.uri.split('/').pop()
      const task = typeof item?.title === 'string' && item.title.trim() !== '' ? item.title.trim() : null
      if (task === null) return file
      return /\/report\.json$/.test(artifact.uri) ? `${t('deliverableReportTitle')} · ${task}` : task
    }

    function DeliverableDialog({
      artifact, item, origin, simulatedRuntime, t, busy, act, onAutoCompleted, onRequestChanges, onClose,
    }) {
      // Saving into the project's knowledge or changing a review verdict are
      // writes; a closed task's deliverables are read-only history.
      const closed = item.status === 'archived' || item.status === 'canceled'
      // One delivery, one decision: support material and receipts can be
      // read and saved, but not accepted or sent back on their own.
      const reviewable = artifact.role === 'primary'
      const [state, setState] = React.useState({ loading: true, data: null, error: null })
      // Markdown is shown rendered by default; the source stays one click away
      // for anyone checking exact wording or a table's raw numbers.
      const [raw, setRaw] = React.useState(false)
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose

      // A dialog with no field has nothing to autoFocus, so opening it left
      // focus on the button behind the backdrop: the dialog was announced
      // while the keyboard stayed on the page underneath it.
      React.useEffect(() => {
        const node = modalRef.current
        if (node !== null && typeof node.focus === 'function') node.focus()
      }, [artifact.id])

      React.useEffect(() => {
        setRaw(false)
      }, [artifact.id])

      React.useEffect(() => {
        let live = true
        queries.artifact(artifact.id)
          .then((data) => { if (live) setState({ loading: false, data, error: null }) })
          .catch((cause) => { if (live) setState({ loading: false, data: null, error: cause }) })
        return () => { live = false }
      }, [artifact.id])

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
          const opener = document.querySelector(`[data-testid="preview-${artifact.id}"]`)
          if (opener !== null && typeof opener.focus === 'function') opener.focus()
        }
      }, [artifact.id])

      // Tab stays inside the dialog, like every other modal in the room.
      const trapTab = (event) => {
        if (event.key !== 'Tab') return
        const root = modalRef.current
        if (root === null) return
        const focusable = Array.from(root.querySelectorAll(
          'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), a[href]'))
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

      const data = state.data
      // A simulator report carries `runtime: "local"` in its own body, so the
      // record stays honest even after the runtime setting changes. Before the
      // body arrives, a report.json under a local runtime is still a receipt.
      const simulatedReport = React.useMemo(() => {
        const text = data?.content
        if (typeof text !== 'string' || !/json/i.test(artifact.mime ?? '')) return false
        try {
          const parsed = JSON.parse(text)
          return parsed !== null && typeof parsed === 'object' && parsed.runtime === 'local'
        } catch {
          return false
        }
      }, [data, artifact.mime])
      const simulated = simulatedReport
        || (simulatedRuntime === true && /\/report\.json$/.test(artifact.uri))
      const isImage = artifact.mime?.startsWith('image/') === true && data?.encoding === 'base64'
      const isMarkdown = artifact.mime === 'text/markdown' || /\.md$/i.test(artifact.uri)
      // A run that changed files delivers its diff as the primary artifact. It
      // is reviewed as files and lines with comments on them, not as JSON.
      const diffArtifact = /\/diff\.json$/.test(artifact.uri) && artifact.mime === 'application/json'
      const diffDocument = React.useMemo(() => (
        diffArtifact ? parseDiffDocument(data?.content) : null
      ), [data, artifact.uri, artifact.mime])
      const isDiff = diffDocument !== null
      // A change set the panel cannot read — the transfer was cut at its size
      // ceiling, or the file is not a diff document at all — is still a change
      // set. Raw JSON was never an answer: nobody reviews eight megabytes of
      // it, and a wall of it hides the fact that nothing was reviewed.
      const diffUnreadable = diffArtifact && !isDiff && state.error === null
        && data !== null && data.available === true
      let body
      if (state.loading) body = h('p', { className: 'wb-muted' }, t('loading'))
      else if (state.error !== null) body = h('p', { className: 'wb-error-text' }, errorTitle(state.error, t))
      else if (data === null || data.available !== true) {
        body = h('p', { className: 'wb-muted', 'data-testid': 'deliverable-no-content' },
          t('deliverableNoContent'))
      } else if (isImage) {
        body = h('img', {
          className: 'wb-deliverable-image',
          alt: artifact.uri.split('/').pop(),
          src: `data:${artifact.mime};base64,${data.content}`,
        })
      } else if (isMarkdown) {
        // Read it as a document, not a text box: an outline rail, a reading
        // measure and a stat line are what turn 4,000 words of model output
        // into something a person can review in one pass.
        const outline = []
        const article = raw ? null : renderMarkdown(data.content, 'deliverable-content', outline)
        body = h('div', { key: 'markdown', className: 'wb-md-preview' }, [
          h('div', { key: 'bar', className: 'wb-md-bar' }, [
            h('span', { key: 'label', className: 'wb-doc-stat' }, raw
              ? [h('span', { key: 'raw', className: 'wb-muted wb-small' }, t('deliverableRaw'))]
              : [
                  h('span', { key: 'words', className: 'wb-doc-stat-strong' },
                    fmt(t('docMetaWords'), { n: textWeight(data.content).toLocaleString() })),
                  outline.length === 0 ? null : h('span', {
                    key: 'sep', className: 'wb-doc-stat-sep', 'aria-hidden': 'true',
                  }, '·'),
                  outline.length === 0 ? null : h('span', { key: 'sections' },
                    fmt(t('docMetaSections'), { n: String(outline.length) })),
                ]),
            h('button', {
              key: 'toggle', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
              'data-testid': 'deliverable-raw-toggle',
              'aria-pressed': raw ? 'true' : 'false',
              onClick: () => setRaw(!raw),
            }, raw ? t('deliverableRich') : t('deliverableRaw')),
          ]),
          raw
            ? h('pre', {
              key: 'raw', className: 'wb-deliverable-content', 'data-testid': 'deliverable-content',
            }, data.content)
            : h('div', { key: 'rich', className: 'wb-doc' }, [
              h('article', { key: 'article', className: 'wb-doc-article' }, article),
              outline.length < 2 ? null : h('aside', {
                key: 'outline', className: 'wb-doc-outline', 'aria-label': t('docOutline'),
              }, [
                h('p', { key: 'title', className: 'wb-doc-outline-title' }, t('docOutline')),
                h('ul', { key: 'list', className: 'wb-doc-outline-list' }, outline.map((entry) => h('li', {
                  key: entry.id,
                  className: `wb-doc-outline-item wb-doc-outline-depth-${entry.depth}`,
                }, h('button', {
                  type: 'button', className: 'wb-doc-outline-link', title: entry.text,
                  onClick: () => {
                    const root = modalRef.current
                    const target = root === null ? null : root.querySelector(`#${entry.id}`)
                    if (target !== null && typeof target.scrollIntoView === 'function') {
                      target.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
                    }
                  },
                }, entry.text)))),
              ]),
            ]),
        ])
      } else if (isDiff) {
        body = h(DiffView, { artifact, document: diffDocument, item, t, busy, act })
      } else if (diffUnreadable) {
        body = h('p', {
          className: 'wb-muted', 'data-testid': 'deliverable-unreadable',
        }, t('diffTooLarge'))
      } else {
        body = h('pre', {
          className: 'wb-deliverable-content', 'data-testid': 'deliverable-content',
        }, data.content)
      }

      return h('div', {
        className: 'wb-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', {
          ref: modalRef,
          className: isDiff ? 'wb-modal wb-modal-wide wb-modal-diff' : 'wb-modal wb-modal-wide',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': `wb-deliverable-title-${artifact.id}`,
          'data-testid': 'deliverable-dialog',
          tabIndex: -1,
          onKeyDown: trapTab,
        }, [
          h('div', { key: 'head', className: 'wb-modal-head' }, [
            h('div', { key: 'titles' }, [
              // The task names the document; the file name is provenance, not
              // a title. A person reviewing "deliverable.md" learns nothing.
              h('h2', { key: 'title', id: `wb-deliverable-title-${artifact.id}` },
                isDiff ? `${t('diffTitle')} · ${item.title}` : artifactTitle({ artifact, item, t })),
              h('p', { key: 'meta', className: 'wb-muted wb-small', 'data-testid': 'deliverable-meta' },
                [artifact.uri.split('/').pop(), artifact.mime,
                  `${formatBytes(artifact.size)} · v${artifact.version} · ${shortTime(artifact.createdAt)}`]
                  .filter(Boolean).join(' · ')),
            ]),
            h('button', {
              key: 'close', type: 'button', className: 'wb-modal-close',
              'aria-label': t('close'), 'data-testid': 'deliverable-close', onClick: onClose,
            }, '×'),
          ]),
          h('div', { key: 'review', className: 'wb-inline' }, [
            reviewable ? h('span', {
              key: 'chip', className: `wb-review-chip wb-review-${artifact.reviewStatus}`,
              'data-review-status': artifact.reviewStatus,
            }, reviewStatusLabel(artifact.reviewStatus, t))
              : h('span', {
                  key: 'chip',
                  className: `wb-review-chip ${artifact.role === 'receipt' ? 'wb-review-receipt' : 'wb-review-support'}`,
                }, artifact.role === 'receipt' ? t('artifactReceipt') : t('artifactSupport')),
            artifact.reviewNote ? h('span', { key: 'note', className: 'wb-muted wb-small' },
              artifact.reviewNote) : null,
          ]),
          reviewable ? null : h('p', {
            key: 'evidence-note', className: 'wb-muted wb-small',
            'data-testid': 'deliverable-not-reviewable',
          }, t('artifactNotReviewable')),
          simulated ? h('div', {
            key: 'simulated', className: 'wb-sim-note',
            role: 'note', 'data-testid': 'deliverable-simulated',
          }, [
            h('strong', { key: 'title' }, t('simulatedArtifactTitle')),
            h('span', { key: 'body' }, t('simulatedArtifactBody')),
          ]) : null,
          h('div', { key: 'body', className: 'wb-deliverable-preview' }, [
            body,
            // Nothing was shown, so there is no "first part" to point at.
            data?.truncated === true && !diffUnreadable
              ? h('p', { key: 'truncated', className: 'wb-muted wb-small' }, t('deliverableTruncated'))
              : null,
          ]),
          isDiff && reviewable ? h('p', {
            key: 'accept-hint', className: 'wb-muted wb-small', 'data-testid': 'deliverable-accept-hint',
          }, fmt(t('diffAcceptHint'), { branch: diffDocument.branch ?? '' })) : null,
          h('div', { key: 'actions', className: 'wb-modal-actions' }, [
            // A diff is not a document to keep in a project's knowledge; it is
            // the change set of one run, reviewed here and committed to a branch.
            isDiff ? null : h('button', {
              key: 'save', type: 'button', className: 'wb-btn',
              'data-testid': 'deliverable-save', disabled: busy || closed || simulated,
              title: simulated ? t('simulatedArtifactTitle') : undefined,
              onClick: () => act(() => commands.saveArtifact({
                id: artifact.id,
                projectId: item.projectId ?? undefined,
                // The pointer keeps the stage in its title, so the project's
                // knowledge list never shows five entries all called report.json.
                title: origin == null
                  ? artifact.uri.split('/').pop()
                  : `${origin} · ${artifact.uri.split('/').pop()}`,
              }), t('deliverableSaved')),
            }, t('deliverableSave')),
            reviewable ? h('button', {
              key: 'changes', type: 'button', className: 'wb-btn',
              'data-testid': 'deliverable-changes',
              disabled: busy || closed || artifact.reviewStatus !== 'pending',
              onClick: onRequestChanges,
            }, t('deliverableChanges')) : null,
            reviewable ? h('button', {
              key: 'accept', type: 'button', className: 'wb-btn wb-btn-primary',
              'data-testid': 'deliverable-accept',
              disabled: busy || closed || simulated || artifact.reviewStatus === 'accepted',
              title: simulated ? t('simulatedArtifactTitle') : undefined,
              // Closing before the command resolves lost the failure: the
              // dialog was gone and only an off-screen banner said why.
              onClick: async () => {
                let completed = false
                const accepted = await act(
                  () => commands.acceptDeliverable({ id: artifact.id }),
                  (result) => {
                    // Accepting the last open half closes the task; the
                    // undo travels with the confirmation.
                    completed = result?.completed === true
                    return t('deliverableAccepted')
                  },
                )
                if (!accepted) return
                if (completed) onAutoCompleted?.()
                onClose()
              },
            }, t('deliverableAccept')) : null,
          ]),
        ]))
    }

