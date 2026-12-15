    /**
     * Deliverable review. The body is fetched from the artifact endpoint at
     * open time (it can be up to 512 KB), so the room list stays cheap. Review
     * verdicts are commands: the dialog never edits `reviewStatus` locally.
     */
    // ── markdown preview ────────────────────────────────────────────────────
    // Deliverables are model-written markdown. Reading them as a <pre> made a
    // report look like a log file: tables lost their columns and headings had
    // no hierarchy. This renders the subset the reports actually use (headings,
    // lists, tables, quotes, code, links). It builds React nodes, never HTML
    // strings, so model text cannot inject markup; links are http(s) only.
    function mdInline(text, keyBase) {
      const nodes = []
      const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<>()）]+|\*[^*\n]+\*)/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index))
        const token = match[0]
        const key = `${keyBase}-${index}`
        index += 1
        if (token.startsWith('**')) nodes.push(h('strong', { key }, token.slice(2, -2)))
        else if (token.startsWith('`')) nodes.push(h('code', { key }, token.slice(1, -1)))
        else if (token.startsWith('[')) {
          const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token)
          nodes.push(h('a', {
            key, href: link[2], target: '_blank', rel: 'noreferrer noopener',
          }, link[1]))
        } else if (token.startsWith('http')) {
          // A bare URL in a report is a citation too; link it as one.
          const href = token.replace(/[.,;:!?]+$/, '')
          nodes.push(h('a', {
            key, href, target: '_blank', rel: 'noreferrer noopener',
          }, href))
          if (href !== token) nodes.push(token.slice(href.length))
        } else nodes.push(h('em', { key }, token.slice(1, -1)))
        last = match.index + token.length
      }
      if (last < text.length) nodes.push(text.slice(last))
      return nodes
    }

    /** Word count: one per CJK ideograph, one per Latin/number run. */
    function textWeight(text) {
      const source = String(text ?? '')
      const cjk = (source.match(/[㐀-鿿豈-﫿]/g) ?? []).length
      const rest = source.replace(/[㐀-鿿豈-﫿]/g, ' ')
      const latin = (rest.match(/[A-Za-z0-9][A-Za-z0-9'’._-]*/g) ?? []).length
      return cjk + latin
    }

    const listMarker = (line) => /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line)

    function renderMarkdown(text, testid, outline) {
      const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
      const blocks = []
      let i = 0
      let serial = 0
      let headingSerial = 0
      const nextKey = () => `${testid}-${serial++}`
      const headings = Array.isArray(outline) ? outline : null
      const isRow = (line) => /^\s*\|.*\|\s*$/.test(line)
      const isSeparator = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
      const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
      const alignOf = (row) => cells(row).map((cell) => {
        const left = cell.startsWith(':')
        const right = cell.endsWith(':')
        if (left && right) return 'center'
        if (right) return 'right'
        if (left) return 'left'
        return null
      })

      // Lists nest. Flattening them made a report's reasoning read as one long
      // run of sibling bullets, which was the main structural complaint.
      function parseList(start) {
        const first = listMarker(lines[start])
        const baseIndent = first[1].length
        const ordered = /\d/.test(first[2])
        const items = []
        let cursor = start
        while (cursor < lines.length) {
          const match = listMarker(lines[cursor])
          if (match === null) {
            // A wrapped continuation belongs to the item above it.
            if (items.length > 0 && lines[cursor].trim() !== '' && /^\s{2,}\S/.test(lines[cursor])) {
              items[items.length - 1].text += ` ${lines[cursor].trim()}`
              cursor += 1
              continue
            }
            break
          }
          if (match[1].length < baseIndent) break
          if (match[1].length > baseIndent) {
            const nested = parseList(cursor)
            if (items.length > 0) items[items.length - 1].children.push(nested.node)
            cursor = nested.next
            continue
          }
          if (/\d/.test(match[2]) !== ordered) break
          items.push({ text: match[3], children: [] })
          cursor += 1
        }
        const node = h(ordered ? 'ol' : 'ul', { key: nextKey(), className: 'wb-md-list' },
          items.map((item, n) => h('li', { key: n }, [
            ...mdInline(item.text, `${testid}-li-${serial}-${n}`),
            ...item.children,
          ])))
        return { node, next: cursor }
      }

      while (i < lines.length) {
        const line = lines[i]
        if (line.trim() === '') { i += 1; continue }
        if (/^```/.test(line.trim())) {
          const language = line.trim().slice(3).trim()
          const code = []
          i += 1
          while (i < lines.length && !/^```/.test(lines[i].trim())) { code.push(lines[i]); i += 1 }
          i += 1
          blocks.push(h('pre', {
            key: nextKey(), className: 'wb-md-code',
            ...(language === '' ? {} : { 'data-lang': language }),
          }, h('code', null, code.join('\n'))))
          continue
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading !== null) {
          const depth = heading[1].length
          const level = Math.min(depth + 1, 6)
          const id = `wb-md-h-${headingSerial}`
          headingSerial += 1
          const title = heading[2].replace(/[*`]/g, '').trim()
          if (headings !== null && depth <= 3 && title !== '') {
            headings.push({ id, depth, text: title })
          }
          blocks.push(h(`h${level}`, {
            key: nextKey(), id, className: 'wb-md-heading', 'data-depth': depth,
          }, mdInline(heading[2], nextKey())))
          i += 1
          continue
        }
        if (isRow(line) && i + 1 < lines.length && isSeparator(lines[i + 1])) {
          const head = cells(line)
          const aligns = alignOf(lines[i + 1])
          i += 2
          const rows = []
          while (i < lines.length && isRow(lines[i])) { rows.push(cells(lines[i])); i += 1 }
          blocks.push(h('div', { key: nextKey(), className: 'wb-md-table-wrap' },
            h('table', { className: 'wb-md-table' }, [
              h('thead', { key: 'head' }, h('tr', null, head.map((cell, column) => h('th', {
                key: `h${column}`,
                ...(aligns[column] === null || aligns[column] === undefined
                  ? {} : { style: { textAlign: aligns[column] } }),
              }, mdInline(cell, `th${column}`))))),
              h('tbody', { key: 'body' }, rows.map((row, rowIndex) => h('tr', { key: `r${rowIndex}` },
                row.map((cell, column) => h('td', {
                  key: `c${column}`,
                  ...(aligns[column] === null || aligns[column] === undefined
                    ? {} : { style: { textAlign: aligns[column] } }),
                }, mdInline(cell, `r${rowIndex}c${column}`)))))),
            ])))
          continue
        }
        if (listMarker(line) !== null) {
          const parsed = parseList(i)
          blocks.push(parsed.node)
          i = parsed.next
          continue
        }
        if (/^\s*>\s?/.test(line)) {
          const quote = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            quote.push(lines[i].replace(/^\s*>\s?/, ''))
            i += 1
          }
          blocks.push(h('blockquote', { key: nextKey(), className: 'wb-md-quote' },
            mdInline(quote.join(' '), nextKey())))
          continue
        }
        if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
          blocks.push(h('hr', { key: nextKey(), className: 'wb-md-hr' }))
          i += 1
          continue
        }
        const paragraph = []
        while (i < lines.length && lines[i].trim() !== ''
          && !/^(#{1,6})\s|^```|^\s*[-*+]\s+|^\s*\d+\.\s+|^\s*>\s?|^\s*\|/.test(lines[i])) {
          paragraph.push(lines[i].trim())
          i += 1
        }
        // An odd line that starts a block this renderer does not know must
        // still advance, or the loop would never end.
        if (paragraph.length === 0) { paragraph.push(line.trim()); i += 1 }
        blocks.push(h('p', { key: nextKey(), className: 'wb-md-p' },
          mdInline(paragraph.join(' '), nextKey())))
      }
      return h('div', { className: 'wb-md', 'data-testid': testid }, blocks)
    }

    /** A diff document from the server, or null when the body is not one. */
    function parseDiffDocument(text) {
      if (typeof text !== 'string' || text === '') return null
      try {
        const parsed = JSON.parse(text)
        return parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.files) ? parsed : null
      } catch {
        return null
      }
    }

    /** One value as a single-quoted shell word; a quote inside is closed, escaped and reopened. */
    function shellQuote(value) {
      return `'${String(value).replace(/'/g, "'\\''")}'`
    }

    /** How many lines of one file the diff shows before it offers to show the rest. */
    const DIFF_LINES_SHOWN = 500

    /** How many files the diff shows before it offers to load the next page. */
    const DIFF_FILES_SHOWN = 50

