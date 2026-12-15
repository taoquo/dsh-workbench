/**
 * Diff review: git's three text outputs turned into the document the workbench
 * shows for review.
 *
 * The adapter runs `git diff --cached -M` three ways because each output
 * answers a different question: the patch has the lines, name-status has the
 * status and the order git chose, numstat has the counts without paying for the
 * lines. This module only reads text — no git, no fs, no clock — so the same
 * input always produces the same document and every case can be tested against
 * a hand-written patch.
 *
 * Nothing here throws. A patch that is truncated, hand-edited or not a diff at
 * all yields the files that could be read and no more.
 */

export const DIFF_LIMITS = Object.freeze({
  maxFileBytes: 2 * 1024 * 1024,
  maxFiles: 2000,
  maxLinesPerFile: 20000,
  // The whole document, as JSON. A diff is transferred up to 8 MB; a document
  // allowed to grow past that arrives cut in the middle and cannot be read at
  // all. This ceiling keeps a change set that is too large a shorter document
  // that still says what it left out.
  maxDocumentBytes: 6 * 1024 * 1024,
})

const SECTION_HEADER = 'diff --git '
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const STATUS_FIELD = /^([A-Za-z])(\d*)$/
const OLD_SIDE = '--- '
const NEW_SIDE = '+++ '
const RENAME_FROM = 'rename from '
const RENAME_TO = 'rename to '
const COPY_FROM = 'copy from '
const COPY_TO = 'copy to '
const NEW_FILE_MODE = 'new file mode '
const DELETED_FILE_MODE = 'deleted file mode '
const BINARY_NOTICE = 'Binary files '
const BINARY_NOTICE_END = ' differ'
const BINARY_PATCH = 'GIT binary patch'
const SIMPLE_ESCAPES = { a: 0x07, b: 0x08, t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d, '"': 0x22, '\\': 0x5c }

function limitOf(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function resolveLimits(limits) {
  const source = limits !== null && typeof limits === 'object' ? limits : {}
  return {
    maxFileBytes: limitOf(source.maxFileBytes, DIFF_LIMITS.maxFileBytes),
    maxFiles: limitOf(source.maxFiles, DIFF_LIMITS.maxFiles),
    maxLinesPerFile: limitOf(source.maxLinesPerFile, DIFF_LIMITS.maxLinesPerFile),
    maxDocumentBytes: limitOf(source.maxDocumentBytes, DIFF_LIMITS.maxDocumentBytes),
  }
}

/**
 * Decode a name git had to quote (`"a/pa\tth"`, `"a/\344\270\255.txt"`). Octal
 * escapes carry raw bytes, so they are collected as bytes and decoded as UTF-8;
 * that is how a non-ASCII name survives `core.quotePath`.
 */
function unquote(raw) {
  if (raw.length < 2 || raw[0] !== '"' || raw[raw.length - 1] !== '"') return raw
  const body = raw.slice(1, -1)
  const bytes = Buffer.allocUnsafe(body.length * 3)
  let size = 0
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (char !== '\\') {
      const code = body.codePointAt(index)
      if (code > 0xffff) index += 1
      size += bytes.write(String.fromCodePoint(code), size, 'utf8')
      continue
    }
    const escaped = body[index + 1]
    index += 1
    const simple = SIMPLE_ESCAPES[escaped]
    if (typeof simple === 'number') {
      bytes[size] = simple
      size += 1
      continue
    }
    const octal = /^[0-7]{1,3}/.exec(body.slice(index))
    if (octal && Number.parseInt(octal[0], 8) <= 0xff) {
      bytes[size] = Number.parseInt(octal[0], 8)
      size += 1
      index += octal[0].length - 1
      continue
    }
    // An escape git never writes: keep the character rather than lose it.
    if (escaped !== undefined) size += bytes.write(escaped, size, 'utf8')
  }
  return bytes.toString('utf8', 0, size)
}

/** One field at the start of `text`: up to the closing quote when quoted, otherwise all of it. */
function readToken(text) {
  if (text[0] !== '"') return { token: text, end: text.length }
  for (let index = 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1
      continue
    }
    if (text[index] === '"') return { token: text.slice(0, index + 1), end: index + 1 }
  }
  return { token: text, end: text.length }
}

/**
 * The name in a header line. Git quotes a name with unusual bytes and appends a
 * tab after a name with a space in the `---` / `+++` lines; neither belongs to
 * the path.
 */
function readPath(rest) {
  if (rest[0] === '"') return unquote(readToken(rest).token)
  return rest.endsWith('\t') ? rest.slice(0, -1) : rest
}

/** `a/x` from a `---` line: the prefix is git's, and `/dev/null` means the side does not exist. */
function readSide(rest, prefix) {
  const path = readPath(rest)
  if (path === '/dev/null') return null
  if (path === '') return undefined
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

function isSide(text, prefix) {
  return text === '/dev/null' || text.startsWith(prefix) || text.startsWith(`"${prefix}`)
}

/**
 * Split `<old><separator><new>` when either side may itself contain the
 * separator, which paths with spaces do. The split is anchored on the `a/` and
 * `b/` prefixes git adds, so it is only ambiguous for a name containing ` b/`;
 * then the pair naming the same file on both sides wins, which is every case
 * but a rename — and a rename says so in its own header lines.
 */
function splitPair(text, separator) {
  // A quoted side ends at its closing quote, so it can be read exactly.
  if (text[0] === '"') {
    const first = readToken(text)
    const rest = text.slice(first.end)
    if (rest.startsWith(separator)) {
      const second = readToken(rest.slice(separator.length))
      return [readSide(first.token, 'a/'), readSide(second.token, 'b/')]
    }
  }
  const pairs = []
  for (let at = text.indexOf(separator); at !== -1; at = text.indexOf(separator, at + 1)) {
    const left = text.slice(0, at)
    const right = text.slice(at + separator.length)
    if (isSide(left, 'a/') && isSide(right, 'b/')) pairs.push([left, right])
  }
  const chosen = pairs.find(([left, right]) => readSide(left, 'a/') === readSide(right, 'b/')) ?? pairs[0]
  if (chosen) return [readSide(chosen[0], 'a/'), readSide(chosen[1], 'b/')]
  const only = text.indexOf(separator)
  if (only === -1) return [undefined, undefined]
  return [readSide(text.slice(0, only), 'a/'), readSide(text.slice(only + separator.length), 'b/')]
}

function firstDefined(...values) {
  return values.find(value => value !== undefined)
}

function sumOf(list, key) {
  return list.reduce((total, item) => total + item[key], 0)
}

/** Offsets of every `diff --git ` line; anything before the first one is not a file. */
function findSections(patch) {
  const starts = []
  if (patch.startsWith(SECTION_HEADER)) starts.push(0)
  const needle = `\n${SECTION_HEADER}`
  for (let at = patch.indexOf(needle); at !== -1; at = patch.indexOf(needle, at + 1)) starts.push(at + 1)
  return starts
}

/**
 * One `diff --git` section. A section past a ceiling is still scanned for its
 * paths and counts — they are cheap and the review needs them — but its lines
 * are dropped, which is what `contentOmitted` tells the reader.
 */
function parseSection(text, limits) {
  const lines = text.split('\n')
  let storing = Buffer.byteLength(text, 'utf8') <= limits.maxFileBytes
  const hunks = []
  let headerOld
  let headerNew
  let oldSide
  let newSide
  let renamedFrom
  let renamedTo
  let binaryOld
  let binaryNew
  let added = false
  let deleted = false
  let binary = false
  let additions = 0
  let deletions = 0
  let bodyLines = 0
  let hunk = null
  let oldNo = 0
  let newNo = 0
  let oldLeft = 0
  let newLeft = 0

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (index === 0) {
      const sides = splitPair(line.slice(SECTION_HEADER.length), ' ')
      headerOld = sides[0]
      headerNew = sides[1]
      continue
    }
    // A well-formed hunk header always opens a hunk, even when the previous one
    // ran long; a body line can never start with `@@` because it carries a marker.
    const header = HUNK_HEADER.exec(line)
    if (header) {
      hunk = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      }
      oldNo = hunk.oldStart
      newNo = hunk.newStart
      oldLeft = hunk.oldLines
      newLeft = hunk.newLines
      if (storing) hunks.push(hunk)
      continue
    }
    // The header's own counts say where a hunk ends, which is what keeps a
    // deleted line like `--- a/x` inside the hunk it belongs to.
    if (oldLeft > 0 || newLeft > 0) {
      const marker = line[0]
      if (marker === '\\') continue
      if (marker !== ' ' && marker !== '+' && marker !== '-') continue
      bodyLines += 1
      if (bodyLines > limits.maxLinesPerFile) {
        storing = false
        hunks.length = 0
      }
      const type = marker === ' ' ? 'ctx' : marker === '+' ? 'add' : 'del'
      if (storing) {
        hunk.lines.push({
          type,
          oldNo: type === 'add' ? null : oldNo,
          newNo: type === 'del' ? null : newNo,
          text: line.slice(1),
        })
      }
      if (type === 'add') additions += 1
      else if (type === 'del') deletions += 1
      if (type !== 'add') {
        oldNo += 1
        oldLeft -= 1
      }
      if (type !== 'del') {
        newNo += 1
        newLeft -= 1
      }
      continue
    }
    if (line.startsWith(OLD_SIDE)) {
      if (oldSide === undefined) oldSide = readSide(line.slice(OLD_SIDE.length), 'a/')
    } else if (line.startsWith(NEW_SIDE)) {
      if (newSide === undefined) newSide = readSide(line.slice(NEW_SIDE.length), 'b/')
    } else if (line.startsWith(RENAME_FROM) || line.startsWith(COPY_FROM)) {
      if (renamedFrom === undefined) renamedFrom = readPath(line.slice(line.startsWith(RENAME_FROM) ? RENAME_FROM.length : COPY_FROM.length))
    } else if (line.startsWith(RENAME_TO) || line.startsWith(COPY_TO)) {
      if (renamedTo === undefined) renamedTo = readPath(line.slice(line.startsWith(RENAME_TO) ? RENAME_TO.length : COPY_TO.length))
    } else if (line.startsWith(NEW_FILE_MODE)) {
      // An empty added file has no `---` / `+++` lines to say which side is missing.
      added = true
    } else if (line.startsWith(DELETED_FILE_MODE)) {
      deleted = true
    } else if (line === BINARY_PATCH) {
      binary = true
      break
    } else if (line.startsWith(BINARY_NOTICE) && line.endsWith(BINARY_NOTICE_END)) {
      const sides = splitPair(line.slice(BINARY_NOTICE.length, -BINARY_NOTICE_END.length), ' and ')
      binaryOld = sides[0]
      binaryNew = sides[1]
      binary = true
      break
    }
  }

  // The sides, most explicit source first.
  const oldPath = firstDefined(oldSide, renamedFrom, binaryOld, headerOld)
  const newPath = firstDefined(newSide, renamedTo, binaryNew, headerNew)
  let status = 'M'
  if (newPath === null || deleted) status = 'D'
  else if (oldPath === null || added) status = 'A'
  else if (oldPath !== undefined && newPath !== undefined && oldPath !== newPath) status = 'R'
  return {
    path: newPath ?? oldPath ?? '',
    ...(status === 'R' ? { oldPath } : {}),
    status,
    additions: binary ? 0 : additions,
    deletions: binary ? 0 : deletions,
    binary,
    contentOmitted: !storing,
    hunks: binary || !storing ? [] : hunks,
  }
}

/** `-z` output: NUL-terminated fields, never quoted, with nothing after the last NUL. */
function splitNul(text) {
  if (typeof text !== 'string' || text === '') return []
  const fields = text.split('\0')
  if (fields[fields.length - 1] === '') fields.pop()
  return fields
}

export function parseNameStatus(text) {
  const fields = splitNul(text)
  const rows = []
  for (let index = 0; index < fields.length; index += 1) {
    const status = STATUS_FIELD.exec(fields[index])
    if (!status) continue
    const letter = status[1]
    if (letter === 'R' || letter === 'C') {
      // A rename or copy carries both names: `R100\0old\0new\0`.
      const oldPath = fields[index + 1]
      const path = fields[index + 2]
      if (!oldPath || !path) continue
      rows.push({ status: letter, path, oldPath })
      index += 2
      continue
    }
    const path = fields[index + 1]
    if (!path) continue
    rows.push({ status: letter, path })
    index += 1
  }
  return rows
}

export function parseNumstat(text) {
  const fields = splitNul(text)
  const rows = []
  for (let index = 0; index < fields.length; index += 1) {
    const record = fields[index]
    const firstTab = record.indexOf('\t')
    const secondTab = firstTab === -1 ? -1 : record.indexOf('\t', firstTab + 1)
    if (secondTab === -1) continue
    const added = record.slice(0, firstTab)
    const deleted = record.slice(firstTab + 1, secondTab)
    const binary = added === '-' && deleted === '-'
    if (!binary && !(/^\d+$/.test(added) && /^\d+$/.test(deleted))) continue
    const row = {
      additions: binary ? 0 : Number(added),
      deletions: binary ? 0 : Number(deleted),
      path: record.slice(secondTab + 1),
      binary,
    }
    if (row.path !== '') {
      rows.push(row)
      continue
    }
    // An empty name field means a rename: both names follow as their own fields.
    const oldPath = fields[index + 1]
    const path = fields[index + 2]
    if (!oldPath || !path) continue
    rows.push({ ...row, path, oldPath })
    index += 2
  }
  return rows
}

export function parseUnifiedDiff(patch, options = {}) {
  if (typeof patch !== 'string' || patch === '') return []
  const limits = resolveLimits(options)
  const starts = findSections(patch)
  return starts.map((start, index) => parseSection(patch.slice(start, starts[index + 1] ?? patch.length), limits))
}

/**
 * name-status can say more than the document's four statuses (`T` for a type
 * change, `C` for a copy). Anything that is not an addition, a deletion or a
 * rename is a change to a path that already existed.
 */
function normaliseStatus(status) {
  const letter = typeof status === 'string' && status !== '' ? status[0].toUpperCase() : 'M'
  return letter === 'A' || letter === 'D' || letter === 'R' ? letter : 'M'
}

/**
 * The sections that belong to one name-status row. A type change arrives as a
 * delete section plus an add section for the same path, so a row can own more
 * than one; matching on both names keeps a rename apart from the deletion of
 * the path it landed on.
 */
function sectionsFor(path, oldPath, sections) {
  const wanted = oldPath ?? null
  const exact = sections.filter(section => section.path === path && (section.oldPath ?? null) === wanted)
  return exact.length > 0 ? exact : sections.filter(section => section.path === path)
}

function statFor(path, oldPath, counts) {
  const wanted = oldPath ?? null
  const sameName = (entry, strict) => entry?.path === path
    && (!strict || (entry.oldPath ?? null) === wanted)
  return counts.find(entry => sameName(entry, true)) ?? counts.find(entry => sameName(entry, false))
}

/**
 * `indexed` is the section the caller already parsed for this row, when the
 * two outputs are known to list the same files in the same order; `sections`
 * is every section, for the lookup by name that a row needs when it is not.
 */
function fileForRow(row, sections, counts, indexed = undefined) {
  const path = typeof row?.path === 'string' ? row.path : ''
  const oldPath = typeof row?.oldPath === 'string' ? row.oldPath : undefined
  // Equal counts mean git listed the same files in the same order in both
  // outputs, so section i is row i's — as long as it names the same file. One
  // that does not is looked up by name instead, so the review never shows one
  // file's lines under another file's name.
  const own = indexed !== undefined && indexed.path === path && (indexed.oldPath ?? null) === (oldPath ?? null)
    ? [indexed]
    : sectionsFor(path, oldPath, sections)
  const stat = statFor(path, oldPath, counts)
  const binary = Boolean(stat?.binary) || own.some(section => section.binary)
  return {
    path,
    ...(oldPath === undefined ? {} : { oldPath }),
    status: normaliseStatus(row?.status),
    additions: binary ? 0 : stat ? stat.additions : sumOf(own, 'additions'),
    deletions: binary ? 0 : stat ? stat.deletions : sumOf(own, 'deletions'),
    binary,
    contentOmitted: own.length === 0 || own.some(section => section.contentOmitted),
    hunks: own.flatMap(section => section.hunks),
  }
}

/** Where each `diff --git` section begins and ends; anything before the first one is not a file. */
function sectionBounds(patch) {
  const starts = findSections(patch)
  return starts.map((start, index) => ({ start, end: starts[index + 1] ?? patch.length }))
}

/** Does this section belong to this name-status row, by both of its names? */
function sectionIsRow(section, row) {
  return section.path === (typeof row?.path === 'string' ? row.path : '')
    && (section.oldPath ?? null) === (typeof row?.oldPath === 'string' ? row.oldPath : null)
}

export function buildDiffDocument({ base, branch, generatedAt, patch, nameStatus, numstat, tree, limits } = {}) {
  const resolved = resolveLimits(limits)
  const text = typeof patch === 'string' ? patch : ''
  const bounds = sectionBounds(text)
  const rows = Array.isArray(nameStatus) && nameStatus.length > 0 ? nameStatus : null
  const counts = Array.isArray(numstat) ? numstat : []
  const total = rows?.length ?? bounds.length
  // When the two outputs list the same files in the same order, a file's
  // section is parsed when its turn comes and a change set far past the
  // ceiling costs no more memory than the part that is kept. Otherwise every
  // section is parsed once and each row finds its own by name.
  const inStep = rows === null || rows.length === bounds.length
  let everySection = inStep ? null : parseUnifiedDiff(text, resolved)
  const files = []
  let used = 0
  let cutByBytes = false
  for (let index = 0; index < total && files.length < resolved.maxFiles; index += 1) {
    const bound = bounds[index]
    let file
    if (rows === null) {
      if (bound === undefined) continue
      file = parseSection(text.slice(bound.start, bound.end), resolved)
    } else {
      const section = inStep && bound !== undefined
        ? parseSection(text.slice(bound.start, bound.end), resolved)
        : undefined
      if (section !== undefined && sectionIsRow(section, rows[index])) {
        file = fileForRow(rows[index], [], counts, section)
      } else {
        // The two outputs disagree about the order: one parse of everything,
        // then every row finds its own section by name.
        everySection ??= parseUnifiedDiff(text, resolved)
        file = fileForRow(rows[index], everySection, counts)
      }
    }
    const size = Buffer.byteLength(JSON.stringify(file), 'utf8')
    // The first file is always kept: a change set of one large file is still
    // the thing the reviewer asked to see.
    if (files.length > 0 && used + size > resolved.maxDocumentBytes) {
      cutByBytes = true
      break
    }
    used += size
    files.push(file)
  }
  const document = {
    base: base ?? null,
    branch: branch ?? null,
    // The tree this diff describes. A commit of exactly this tree is a commit
    // of exactly what is shown here.
    tree: tree ?? null,
    generatedAt: generatedAt ?? null,
    stats: {
      files: files.length,
      additions: sumOf(files, 'additions'),
      deletions: sumOf(files, 'deletions'),
    },
    files,
  }
  // Without this the missing files would read as a run that changed nothing.
  if (total > files.length) {
    document.truncated = true
    document.truncatedReason = cutByBytes ? 'bytes' : 'files'
    document.omittedFiles = total - files.length
  }
  return document
}
