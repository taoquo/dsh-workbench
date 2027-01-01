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

    /** A line view of an Office or text artifact, or null for binary formats. */
    function comparableArtifactText(data) {
      if (data === null || data === undefined || data.available !== true) return null
      if (data.encoding === 'utf8' && typeof data.content === 'string') return data.content
      const preview = data.preview
      if (preview?.kind === 'office') {
        if (preview.format === 'docx') {
          return (preview.paragraphs ?? []).map((paragraph) => (
            paragraph.heading ? `${'#'.repeat(paragraph.heading)} ${paragraph.text}` : paragraph.text
          )).join('\n')
        }
        if (preview.format === 'pptx') {
          return (preview.slides ?? []).map((slide) => (
            `--- ${slide.number} ---\n${(slide.paragraphs ?? []).join('\n')}`
          )).join('\n\n')
        }
        if (preview.format === 'xlsx') {
          return (preview.sheets ?? []).map((sheet) => (
            `--- ${sheet.name} ---\n${(sheet.rows ?? []).map((row) => row.join('\t')).join('\n')}`
          )).join('\n\n')
        }
      }
      return null
    }

    /**
     * A line diff of two versions. Long documents keep the common prefix and
     * suffix and mark the changed middle as one block instead of building an
     * O(n*m) table that would freeze the dialog.
     */
    function diffArtifactLines(oldText, newText) {
      const a = String(oldText ?? '').replace(/\r\n/g, '\n').split('\n')
      const b = String(newText ?? '').replace(/\r\n/g, '\n').split('\n')
      let start = 0
      while (start < a.length && start < b.length && a[start] === b[start]) start += 1
      let endA = a.length
      let endB = b.length
      while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1 }
      const result = []
      for (let i = 0; i < start; i += 1) result.push({ type: 'same', text: a[i] })
      const midA = a.slice(start, endA)
      const midB = b.slice(start, endB)
      if (midA.length * midB.length > 4_000_000) {
        for (const line of midA) result.push({ type: 'del', text: line })
        for (const line of midB) result.push({ type: 'add', text: line })
      } else if (midA.length > 0 || midB.length > 0) {
        const rows = midA.length + 1
        const cols = midB.length + 1
        const table = new Int32Array(rows * cols)
        for (let i = midA.length - 1; i >= 0; i -= 1) {
          for (let j = midB.length - 1; j >= 0; j -= 1) {
            table[i * cols + j] = midA[i] === midB[j]
              ? table[(i + 1) * cols + (j + 1)] + 1
              : Math.max(table[(i + 1) * cols + j], table[i * cols + (j + 1)])
          }
        }
        let i = 0
        let j = 0
        while (i < midA.length && j < midB.length) {
          if (midA[i] === midB[j]) { result.push({ type: 'same', text: midA[i] }); i += 1; j += 1 }
          else if (table[(i + 1) * cols + j] >= table[i * cols + (j + 1)]) {
            result.push({ type: 'del', text: midA[i] }); i += 1
          } else { result.push({ type: 'add', text: midB[j] }); j += 1 }
        }
        while (i < midA.length) { result.push({ type: 'del', text: midA[i] }); i += 1 }
        while (j < midB.length) { result.push({ type: 'add', text: midB[j] }); j += 1 }
      }
      for (let i = endA; i < a.length; i += 1) result.push({ type: 'same', text: a[i] })
      return result
    }

    function OfficePreview({ preview, t }) {
      if (preview.tooLarge === true) {
        return h('p', { className: 'wb-muted', 'data-testid': 'office-too-large' },
          t('deliverableOfficeTooLarge'))
      }
      if (preview.unreadable === true) {
        return h('p', { className: 'wb-muted', 'data-testid': 'office-unreadable' },
          t('deliverableOfficeUnreadable'))
      }
      let content = null
      if (preview.format === 'docx') {
        const paragraphs = preview.paragraphs ?? []
        content = paragraphs.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted' }, t('deliverableOfficeEmpty'))
          : h('div', { key: 'doc', className: 'wb-office-doc' }, paragraphs.map((paragraph, index) => h(
            paragraph.heading ? `h${Math.min(6, paragraph.heading + 1)}` : 'p',
            {
              key: index,
              className: paragraph.heading
                ? `wb-office-heading wb-office-h${paragraph.heading}`
                : 'wb-office-para',
            },
            paragraph.text,
          )))
      } else if (preview.format === 'pptx') {
        const slides = preview.slides ?? []
        content = slides.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted' }, t('deliverableOfficeEmpty'))
          : h('div', { key: 'slides', className: 'wb-office-slides' }, slides.map((slide) => h('section', {
            key: slide.number, className: 'wb-office-slide', 'data-testid': `office-slide-${slide.number}`,
          }, [
            h('h4', { key: 'title', className: 'wb-office-slide-title' },
              fmt(t('deliverableOfficeSlide'), { n: String(slide.number) })),
            (slide.paragraphs ?? []).map((paragraph, index) => h('p', {
              key: index, className: 'wb-office-para',
            }, paragraph)),
          ])))
      } else if (preview.format === 'xlsx') {
        const sheets = preview.sheets ?? []
        const renderSheet = (sheet) => h('section', {
          key: sheet.name, className: 'wb-office-sheet', 'data-testid': `office-sheet-${sheet.name}`,
        }, [
          h('h4', { key: 'title', className: 'wb-office-sheet-title' },
            fmt(t('deliverableOfficeSheet'), { name: sheet.name })),
          h('div', { key: 'scroll', className: 'wb-office-table-wrap' }, [
            h('table', { key: 'table', className: 'wb-office-table' }, [
              h('tbody', { key: 'body' }, (sheet.rows ?? []).map((row, rowIndex) => h('tr', {
                key: rowIndex,
              }, row.map((cell, cellIndex) => h('td', { key: cellIndex }, cell))))),
            ]),
          ]),
        ])
        content = sheets.length === 0
          ? h('p', { key: 'empty', className: 'wb-muted' }, t('deliverableOfficeEmpty'))
          : h('div', { key: 'sheets', className: 'wb-office-sheets' }, sheets.map(renderSheet))
      }
      return h('div', { className: 'wb-office-preview', 'data-testid': 'deliverable-office' }, [
        content,
        preview.truncated === true
          ? h('p', { key: 'truncated', className: 'wb-muted wb-small' }, t('deliverableOfficeTruncated'))
          : null,
      ])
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
      const [versions, setVersions] = React.useState([])
      const [compareId, setCompareId] = React.useState(null)
      const [compareState, setCompareState] = React.useState({ loading: false, data: null, error: null })
      // Markdown is shown rendered by default; the source stays one click away
      // for anyone checking exact wording or a table's raw numbers.
      const [raw, setRaw] = React.useState(false)
      const modalRef = React.useRef(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose

      // A dialog with no field has nothing to autoFocus, so opening it left
      // focus on the button behind the backdrop: the dialog was announced
      // while the keyboard stayed on the page underneath it.
      const focused = React.useRef(false)
      React.useEffect(() => {
        const node = modalRef.current
        // Once, on open. A newer version of the same file can land while a
        // comment is being typed: the dialog stays, and so does the caret.
        if (focused.current || node === null || typeof node.focus !== 'function') return
        focused.current = true
        node.focus()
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
        let live = true
        setVersions([])
        setCompareId(null)
        setCompareState({ loading: false, data: null, error: null })
        if (typeof queries.artifactVersions !== 'function') return undefined
        queries.artifactVersions(artifact.id)
          .then((result) => {
            if (live) setVersions(Array.isArray(result?.versions) ? result.versions : [])
          })
          .catch(() => { if (live) setVersions([]) })
        return () => { live = false }
      }, [artifact.id])

      React.useEffect(() => {
        if (compareId === null) {
          setCompareState({ loading: false, data: null, error: null })
          return undefined
        }
        let live = true
        setCompareState({ loading: true, data: null, error: null })
        queries.artifact(compareId)
          .then((data) => { if (live) setCompareState({ loading: false, data, error: null }) })
          .catch((error) => { if (live) setCompareState({ loading: false, data: null, error }) })
        return () => { live = false }
      }, [compareId])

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
      const preview = data?.preview ?? null
      const isPdf = preview?.kind === 'pdf'
      const isOffice = preview?.kind === 'office'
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
      } else if (isPdf) {
        if (preview.tooLarge === true) {
          body = h('p', { className: 'wb-muted', 'data-testid': 'deliverable-pdf-toolarge' },
            t('deliverablePdfTooLarge'))
        } else if (preview.unreadable === true) {
          body = h('p', { className: 'wb-muted', 'data-testid': 'deliverable-pdf-unreadable' },
            t('deliverablePdfUnreadable'))
        } else {
          body = h('iframe', {
            className: 'wb-deliverable-pdf',
            title: t('deliverablePdfFrame'),
            'data-testid': 'deliverable-pdf',
            src: `data:application/pdf;base64,${data.content}`,
          })
        }
      } else if (isOffice) {
        body = h(OfficePreview, { preview, t })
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

      const comparableVersions = versions.filter((version) => version.id !== artifact.id)
      const compareVersion = comparableVersions.find((version) => version.id === compareId) ?? null
      let compareBody = null
      if (compareId !== null) {
        if (compareState.loading) {
          compareBody = h('p', { key: 'compare-loading', className: 'wb-muted' },
            t('deliverableVersionLoading'))
        } else if (compareState.error !== null) {
          compareBody = h('p', { key: 'compare-error', className: 'wb-error-text' },
            errorTitle(compareState.error, t))
        } else if (compareState.data === null || compareState.data.available !== true) {
          compareBody = h('p', {
            key: 'compare-unavailable', className: 'wb-muted',
            'data-testid': 'deliverable-compare-unavailable',
          }, t('deliverableVersionUnavailable'))
        } else {
          const oldText = comparableArtifactText(compareState.data)
          const newText = comparableArtifactText(data)
          if (oldText === null || newText === null) {
            compareBody = h('div', {
              key: 'compare-binary', className: 'wb-version-compare',
              'data-testid': 'deliverable-version-compare',
            }, h('p', null, fmt(t('deliverableVersionBinary'), {
              old: formatBytes(compareState.data.bytes ?? compareState.data.artifact?.size ?? 0),
              now: formatBytes(data.bytes ?? artifact.size ?? 0),
            })))
          } else {
            const lines = diffArtifactLines(oldText, newText)
            const adds = lines.filter((line) => line.type === 'add').length
            const dels = lines.filter((line) => line.type === 'del').length
            const shown = lines.slice(0, 1200)
            compareBody = h('div', {
              key: 'compare-text', className: 'wb-version-compare',
              'data-testid': 'deliverable-version-compare',
            }, [
              h('p', { key: 'summary', className: 'wb-muted wb-small', 'data-testid': 'version-diff-summary' },
                adds === 0 && dels === 0
                  ? t('deliverableVersionSame')
                  : fmt(t('deliverableVersionDiffSummary'), {
                    n: String(compareVersion?.sequence ?? ''),
                    add: String(adds),
                    del: String(dels),
                  })),
              h('div', { key: 'lines', className: 'wb-version-diff', role: 'group' }, shown.map(
                (line, index) => h('div', {
                  key: index,
                  className: `wb-version-line wb-version-line-${line.type}`,
                  'data-diff-type': line.type,
                }, [
                  h('span', { key: 'sign', className: 'wb-version-sign', 'aria-hidden': 'true' },
                    line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '),
                  h('span', { key: 'text', className: 'wb-version-text' }, line.text === '' ? ' ' : line.text),
                ]),
              )),
              lines.length > shown.length
                ? h('p', { key: 'more', className: 'wb-muted wb-small' },
                  fmt(t('deliverableVersionMore'), { n: String(lines.length - shown.length) }))
                : null,
            ])
          }
        }
        body = compareBody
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
          comparableVersions.length === 0 ? null : h('div', {
            key: 'versions', className: 'wb-version-bar', 'data-testid': 'deliverable-versions',
          }, [
            h('label', {
              key: 'label', className: 'wb-muted wb-small',
              htmlFor: `wb-version-select-${artifact.id}`,
            }, t('deliverableVersionCompare')),
            h('select', {
              key: 'select',
              id: `wb-version-select-${artifact.id}`,
              className: 'wb-select wb-version-select',
              'data-testid': 'deliverable-version-select',
              value: compareId ?? '',
              onChange: (event) => setCompareId(event.target.value === '' ? null : event.target.value),
            }, [
              h('option', { key: 'none', value: '' }, t('deliverableVersionNone')),
              ...comparableVersions.map((version) => h('option', {
                key: version.id, value: version.id,
              }, fmt(t('deliverableVersionOption'), {
                n: String(version.sequence), time: shortTime(version.createdAt, t),
              }))),
            ]),
            compareId === null ? null : h('button', {
              key: 'exit', type: 'button', className: 'wb-btn wb-btn-small wb-btn-quiet',
              'data-testid': 'deliverable-compare-close',
              onClick: () => setCompareId(null),
            }, t('deliverableVersionClose')),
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

