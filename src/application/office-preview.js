/**
 * A bounded, dependency-free preview of what an artifact contains.
 *
 * PDFs are handed to the browser's own viewer; Office Open XML packages
 * (`.docx`, `.pptx`, `.xlsx`) are ZIP archives of XML, so the text and the
 * tables inside them can be read without running any office software. The
 * parser only ever reads the handful of parts it needs, refuses oversized
 * entries before inflating them, and never writes an entry to disk: a file
 * uploaded by a run or a person is data, not a set of paths to extract.
 */

import { inflateRawSync } from 'node:zlib'

export const PREVIEW_LIMITS = Object.freeze({
  /** Base64 bytes returned for an inline PDF; larger files stay a download. */
  pdfBytes: 20 * 1024 * 1024,
  /** Largest Office package parsed for a preview. */
  packageBytes: 12 * 1024 * 1024,
  maxEntries: 2000,
  maxEntryBytes: 4 * 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
  maxParagraphs: 800,
  maxSlides: 100,
  maxSheets: 30,
  maxRows: 200,
  maxCols: 40,
  maxChars: 200_000,
})

const OFFICE_MIME = new Map([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
])

/** Which Office format an artifact claims to be, from its MIME type or file name. */
export function officeFormat(artifact) {
  const mime = String(artifact?.mime ?? '').toLowerCase().split(';')[0].trim()
  if (OFFICE_MIME.has(mime)) return OFFICE_MIME.get(mime)
  const uri = String(artifact?.uri ?? '')
  const match = /\.(docx|xlsx|pptx)$/i.exec(uri)
  return match === null ? null : match[1].toLowerCase()
}

function decodeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity) => {
    if (entity === 'amp') return '&'
    if (entity === 'lt') return '<'
    if (entity === 'gt') return '>'
    if (entity === 'quot') return '"'
    if (entity === 'apos') return "'"
    const code = entity[1] === 'x' || entity[1] === 'X'
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : whole
  })
}

function attr(attrs, name) {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(attrs)
  if (match === null) return null
  return decodeXml(match[2] ?? match[3] ?? '')
}

/** Read the ZIP central directory without trusting any size or offset it holds. */
function openZip(buffer) {
  const len = buffer.length
  if (len < 22 || buffer.readUInt32LE(0) !== 0x04034b50) return null
  let eocd = -1
  const stop = Math.max(0, len - 65_557)
  for (let i = len - 22; i >= stop; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLength = buffer.readUInt16LE(i + 20)
      if (i + 22 + commentLength === len) { eocd = i; break }
    }
  }
  if (eocd < 0) return null
  const entryCount = buffer.readUInt16LE(eocd + 10)
  const directorySize = buffer.readUInt32LE(eocd + 12)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (entryCount === 0xffff || directoryOffset === 0xffffffff || directoryOffset + directorySize > len) {
    return null
  }
  const entries = new Map()
  let pos = directoryOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (pos + 46 > len || buffer.readUInt32LE(pos) !== 0x02014b50) return null
    const method = buffer.readUInt16LE(pos + 10)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const nameLength = buffer.readUInt16LE(pos + 28)
    const extraLength = buffer.readUInt16LE(pos + 30)
    const commentLength = buffer.readUInt16LE(pos + 32)
    const localOffset = buffer.readUInt32LE(pos + 42)
    if (pos + 46 + nameLength > len) return null
    const name = buffer.subarray(pos + 46, pos + 46 + nameLength).toString('utf8')
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset })
    pos += 46 + nameLength + extraLength + commentLength
  }
  let spent = 0
  return {
    names: [...entries.keys()],
    read(name) {
      const entry = entries.get(name)
      if (entry === undefined) return null
      if (entry.uncompressedSize > PREVIEW_LIMITS.maxEntryBytes) return null
      const offset = entry.localOffset
      if (offset + 30 > len || buffer.readUInt32LE(offset) !== 0x04034b50) return null
      const nameLength = buffer.readUInt16LE(offset + 26)
      const extraLength = buffer.readUInt16LE(offset + 28)
      const start = offset + 30 + nameLength + extraLength
      const end = start + entry.compressedSize
      if (entry.compressedSize === 0xffffffff || end > len) return null
      if (entry.method === 0) {
        if (spent + entry.compressedSize > PREVIEW_LIMITS.maxTotalBytes) return null
        spent += entry.compressedSize
        return buffer.subarray(start, end)
      }
      if (entry.method !== 8) return null
      const room = Math.min(
        PREVIEW_LIMITS.maxEntryBytes,
        PREVIEW_LIMITS.maxTotalBytes - spent,
      )
      if (room <= 0) return null
      try {
        const inflated = inflateRawSync(buffer.subarray(start, end), { maxOutputLength: room })
        spent += inflated.length
        return inflated
      } catch {
        return null
      }
    },
  }
}

function textOf(fragment) {
  return decodeXml(fragment.replace(/<[^>]*>/g, ''))
}

function docxPreview(zip) {
  const xml = zip.read('word/document.xml')
  if (xml === null) return { kind: 'office', format: 'docx', unreadable: true }
  const source = xml.toString('utf8')
  const paragraphs = []
  let chars = 0
  let truncated = false
  for (const match of source.matchAll(/<w:p(?=[\s>])[\s\S]*?<\/w:p>/g)) {
    if (paragraphs.length >= PREVIEW_LIMITS.maxParagraphs || chars >= PREVIEW_LIMITS.maxChars) {
      truncated = true
      break
    }
    const block = match[0]
    const style = /<w:pStyle\b[^>]*\bw:val="([^"]*)"/.exec(block)
    const styleName = style === null ? '' : style[1]
    let text = ''
    const token = /<w:(t|tab|br|cr)\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:\1>)/g
    for (const piece of block.matchAll(token)) {
      if (piece[1] === 't') text += decodeXml(piece[2] ?? '')
      else if (piece[1] === 'tab') text += '\t'
      else text += '\n'
    }
    text = text.trim()
    if (text === '') continue
    const headingMatch = /^Heading\s*([1-6])$/i.exec(styleName)
    const heading = headingMatch !== null ? Number(headingMatch[1]) : (styleName === 'Title' ? 1 : 0)
    const clipped = text.slice(0, PREVIEW_LIMITS.maxChars - chars)
    chars += clipped.length
    paragraphs.push(heading > 0 ? { text: clipped, heading } : { text: clipped })
  }
  return { kind: 'office', format: 'docx', paragraphs, truncated }
}

function pptxPreview(zip) {
  const slides = []
  let chars = 0
  let truncated = false
  const names = zip.names
    .map((name) => ({ name, match: /^ppt\/slides\/slide(\d+)\.xml$/.exec(name) }))
    .filter((entry) => entry.match !== null)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
  for (const { name, match } of names) {
    if (slides.length >= PREVIEW_LIMITS.maxSlides || chars >= PREVIEW_LIMITS.maxChars) {
      truncated = true
      break
    }
    const xml = zip.read(name)
    if (xml === null) continue
    const source = xml.toString('utf8')
    const paragraphs = []
    for (const para of source.matchAll(/<a:p(?=[\s>])[\s\S]*?<\/a:p>/g)) {
      if (paragraphs.length >= 60) { truncated = true; break }
      let text = ''
      for (const token of para[0].matchAll(/<a:(t|br)\b[^>]*?(?:\/>|>([\s\S]*?)<\/a:\1>)/g)) {
        if (token[1] === 't') text += decodeXml(token[2] ?? '')
        else text += '\n'
      }
      text = text.trim()
      if (text === '') continue
      const clipped = text.slice(0, PREVIEW_LIMITS.maxChars - chars)
      chars += clipped.length
      if (clipped.length < text.length) truncated = true
      paragraphs.push(clipped)
    }
    slides.push({ number: Number(match[1]), paragraphs })
  }
  return { kind: 'office', format: 'pptx', slides, truncated }
}

function columnIndex(ref) {
  const match = /^([A-Za-z]+)/.exec(ref ?? '')
  if (match === null) return 0
  let value = 0
  for (const char of match[1].toUpperCase()) value = value * 26 + (char.charCodeAt(0) - 64)
  return Math.max(0, value - 1)
}

function xlsxPreview(zip) {
  const shared = []
  const sharedXml = zip.read('xl/sharedStrings.xml')
  if (sharedXml !== null) {
    for (const item of sharedXml.toString('utf8').matchAll(/<si(?=[\s>])[\s\S]*?<\/si>/g)) {
      let text = ''
      for (const piece of item[0].matchAll(/<t(?=[\s>])[^>]*>([\s\S]*?)<\/t>/g)) text += decodeXml(piece[1])
      shared.push(text)
    }
  }
  const rels = new Map()
  const relsXml = zip.read('xl/_rels/workbook.xml.rels')
  if (relsXml !== null) {
    for (const rel of relsXml.toString('utf8').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const id = attr(rel[1], 'Id')
      const target = attr(rel[1], 'Target')
      if (id !== null && target !== null) rels.set(id, target)
    }
  }
  const sheetDefs = []
  const workbookXml = zip.read('xl/workbook.xml')
  if (workbookXml !== null) {
    for (const sheet of workbookXml.toString('utf8').matchAll(/<sheet\b([^>]*)\/?>/g)) {
      const name = attr(sheet[1], 'name') ?? `Sheet${sheetDefs.length + 1}`
      const rid = attr(sheet[1], 'r:id')
      let target = rid === null ? null : rels.get(rid) ?? null
      if (target !== null) {
        target = target.startsWith('/') ? target.slice(1) : (target.startsWith('xl/') ? target : `xl/${target}`)
        target = target.replace(/^xl\/\.\.\//, '')
      }
      sheetDefs.push({ name, target })
    }
  }
  if (sheetDefs.length === 0) {
    const fallback = zip.names
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
      .sort()
      .map((name) => ({ name: name.split('/').pop(), target: name }))
    sheetDefs.push(...fallback)
  }
  const sheets = []
  let chars = 0
  let truncated = false
  for (const def of sheetDefs) {
    if (sheets.length >= PREVIEW_LIMITS.maxSheets) { truncated = true; break }
    if (def.target === null) continue
    const xml = zip.read(def.target)
    if (xml === null) continue
    const rows = []
    let sheetTruncated = false
    for (const rowMatch of xml.toString('utf8').matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      if (rows.length >= PREVIEW_LIMITS.maxRows) { sheetTruncated = true; break }
      const cells = []
      for (const cell of (rowMatch[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(cell[1], 'r') ?? ''
        const type = attr(cell[1], 't')
        const index = ref === '' ? cells.length : columnIndex(ref)
        if (index >= PREVIEW_LIMITS.maxCols) { sheetTruncated = true; continue }
        const body = cell[2] ?? ''
        let value = ''
        if (type === 'inlineStr') {
          for (const piece of body.matchAll(/<t(?=[\s>])[^>]*>([\s\S]*?)<\/t>/g)) value += decodeXml(piece[1])
        } else {
          const raw = /<v(?=[\s>])[^>]*>([\s\S]*?)<\/v>/.exec(body)
          const encoded = raw === null ? '' : decodeXml(raw[1])
          if (type === 's') value = shared[Number(encoded)] ?? ''
          else if (type === 'b') value = encoded === '1' ? 'TRUE' : 'FALSE'
          else value = encoded
        }
        while (cells.length < index) cells.push('')
        cells[index] = value
      }
      if (cells.some((cellValue) => cellValue !== '')) {
        const clipped = cells.slice(0, PREVIEW_LIMITS.maxCols)
        chars += clipped.join('').length
        rows.push(clipped)
      }
    }
    sheets.push(sheetTruncated ? { name: def.name, rows, truncated: true } : { name: def.name, rows })
    if (chars >= PREVIEW_LIMITS.maxChars) { truncated = true; break }
  }
  return { kind: 'office', format: 'xlsx', sheets, truncated }
}

/**
 * The preview descriptor for one artifact body, or `null` when the type has
 * no structured preview and the dialog should keep its plain text/image path.
 */
export function previewForArtifact(artifact, body) {
  if (body === null || body === undefined) return null
  const mime = String(artifact?.mime ?? '').toLowerCase().split(';')[0].trim()
  if (mime === 'application/pdf' || /\.pdf$/i.test(String(artifact?.uri ?? ''))) {
    if (body.length > PREVIEW_LIMITS.pdfBytes) return { kind: 'pdf', tooLarge: true }
    if (body.subarray(0, 5).toString('latin1') !== '%PDF-') return { kind: 'pdf', unreadable: true }
    return { kind: 'pdf' }
  }
  const format = officeFormat(artifact)
  if (format === null) return null
  if (body.length > PREVIEW_LIMITS.packageBytes) return { kind: 'office', format, tooLarge: true }
  try {
    const zip = openZip(body)
    if (zip === null) return { kind: 'office', format, unreadable: true }
    if (format === 'docx') return docxPreview(zip)
    if (format === 'pptx') return pptxPreview(zip)
    return xlsxPreview(zip)
  } catch {
    return { kind: 'office', format, unreadable: true }
  }
}
