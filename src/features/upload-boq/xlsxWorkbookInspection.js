import ExcelJS from 'exceljs'
import { preflightXlsxArchive, preflightXlsxDefinedNames, readXlsxEntry, XLSX_ARCHIVE_LIMITS } from './xlsxArchivePreflight.js'
import { writeXlsxZip } from './xlsxZipWriter.js'

const decoder = new TextDecoder('utf-8', { fatal: true })
const WORKBOOK_XML_PATH = 'xl/workbook.xml'
const IMAGE_PART = /^xl\/(?:media|drawings)\//i

function inspectionEntry(entry, decoder) {
  if (/^xl\/worksheets\/[^/]+\.xml$/i.test(entry.path)) {
    const xml = decoder.decode(entry.data)
    return new TextEncoder().encode(xml.replace(/<(?:\w+:)?drawing\b[^>]*\/?\s*>/g, ''))
  }
  if (/^xl\/worksheets\/_rels\/[^/]+\.xml\.rels$/i.test(entry.path)) {
    const xml = decoder.decode(entry.data)
    return new TextEncoder().encode(xml.replace(/<Relationship\b(?=[^>]*\bTarget\s*=\s*(['"])[^'"]*(?:drawing|media)[^'"]*\1)[^>]*\/?\s*>/gi, ''))
  }
  return entry.data
}

function xmlTagEnd(xml, start) {
  let quote = ''
  for (let index = start + 1; index < xml.length; index += 1) {
    const character = xml[index]
    if (quote) { if (character === quote) quote = '' }
    else if (character === '"' || character === "'") quote = character
    else if (character === '>') return index + 1
  }
  throw new Error('Workbook XML contains an incomplete tag.')
}

function stripDefinedNames(xml) {
  const edits = []
  const stack = []
  let start = 0
  while (start < xml.length) {
    const open = xml.indexOf('<', start)
    if (open < 0) break
    if (xml.startsWith('<!--', open)) {
      const end = xml.indexOf('-->', open + 4)
      if (end < 0) throw new Error('Workbook XML contains an unclosed comment.')
      start = end + 3; continue
    }
    if (xml.startsWith('<![CDATA[', open)) {
      const end = xml.indexOf(']]>', open + 9)
      if (end < 0) throw new Error('Workbook XML contains an unclosed CDATA section.')
      start = end + 3; continue
    }
    if (xml.startsWith('<?', open) || xml.startsWith('<!', open)) {
      start = xmlTagEnd(xml, open); continue
    }
    const end = xmlTagEnd(xml, open)
    const raw = xml.slice(open, end)
    const closing = /^<\s*\//.test(raw)
    const name = raw.match(/^<\s*\/?\s*([^\s/>]+)/)?.[1]
    if (!name) throw new Error('Workbook XML contains an invalid tag.')
    const localName = name.split(':').at(-1)
    const selfClosing = /\/\s*>$/.test(raw)
    if (closing) {
      const active = stack.pop()
      if (!active || active.name !== name) throw new Error('Workbook XML has mismatched tags.')
      if (active.remove) edits.push({ start: active.start, end })
    } else if (!selfClosing) {
      const isWorkbookNames = localName === 'definedNames' && stack.length === 1 && stack[0].name.split(':').at(-1) === 'workbook'
      stack.push({ name, start: open, remove: isWorkbookNames })
    } else if (localName === 'definedNames' && stack.length === 1 && stack[0].name.split(':').at(-1) === 'workbook') {
      edits.push({ start: open, end })
    }
    start = end
  }
  if (stack.length) throw new Error('Workbook XML contains unclosed tags.')
  if (!edits.length) return xml
  let result = xml
  for (const edit of edits.reverse()) result = result.slice(0, edit.start) + result.slice(edit.end)
  return result
}

async function createInspectionCopy(bytes, archive, { removeDrawings = false } = {}) {
  const byPath = new Map()
  for (const entry of archive.entries) {
    if (byPath.has(entry.path)) throw new Error(`Workbook contains duplicate ZIP part “${entry.path}”; safe inspection cannot continue.`)
    byPath.set(entry.path, entry)
  }
  const workbookEntry = byPath.get(WORKBOOK_XML_PATH)
  const workbookXml = decoder.decode(await readXlsxEntry(bytes, workbookEntry, XLSX_ARCHIVE_LIMITS.maxWorkbookXmlUncompressedBytes))
  const sanitizedXml = new TextEncoder().encode(stripDefinedNames(workbookXml))
  const entries = []
  for (const entry of archive.entries) {
    if (removeDrawings && IMAGE_PART.test(entry.path)) continue
    const data = entry.path === WORKBOOK_XML_PATH
      ? sanitizedXml
      : await readXlsxEntry(bytes, entry, XLSX_ARCHIVE_LIMITS.maxTotalUncompressedBytes)
    const normalized = removeDrawings && entry.path !== WORKBOOK_XML_PATH
      ? inspectionEntry({ path: entry.path, data }, decoder)
      : data
    entries.push({ path: entry.path, data: normalized })
  }
  const copy = writeXlsxZip(entries)
  const checked = preflightXlsxArchive(copy)
  await preflightXlsxDefinedNames(copy, checked.workbookXml)
  return copy
}

export async function loadXlsxWorkbookForInspection(bytes) {
  const archive = preflightXlsxArchive(bytes)
  const names = await preflightXlsxDefinedNames(bytes, archive.workbookXml, XLSX_ARCHIVE_LIMITS, { allowExcess: true })
  const hasDrawings = archive.entries.some((entry) => IMAGE_PART.test(entry.path))
  const inspectionBytes = names.definedNameCount > XLSX_ARCHIVE_LIMITS.maxDefinedNames || hasDrawings
    ? await createInspectionCopy(bytes, archive, { removeDrawings: hasDrawings })
    : bytes
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(inspectionBytes)
  } catch (cause) {
    throw new Error('This workbook could not be loaded safely for BOQ inspection.', { cause })
  }
  if (!workbook.worksheets.length) throw new Error('The workbook contains no worksheets.')
  return { workbook, definedNameCount: names.definedNameCount, usedInspectionCopy: inspectionBytes !== bytes }
}
