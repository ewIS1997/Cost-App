import { SaxesParser } from 'saxes'
import { preflightXlsxArchive, readXlsxEntry, XLSX_ARCHIVE_LIMITS } from './xlsxArchivePreflight.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAX_EXCEL_COLUMN = 16384
const MAX_EXCEL_ROW = 1048576

function parseXml(text, onOpen, context = 'workbook XML') {
  const parser = new SaxesParser({ xmlns: false })
  let error = null
  parser.on('error', (cause) => { error = cause })
  parser.on('opentag', onOpen)
  parser.write(text).close()
  if (error) throw new Error(`${context} is malformed; no download was created.`, { cause: error })
}

function resolveWorksheetPath(workbookXml, relationshipsXml, sheetIndex, expectedName) {
  const sheets = [], relationships = new Map()
  parseXml(workbookXml, (tag) => {
    if (tag.name.split(':').at(-1) === 'sheet') sheets.push({ name: tag.attributes.name, relationshipId: tag.attributes['r:id'] })
  }, 'Saved workbook metadata XML')
  parseXml(relationshipsXml, (tag) => {
    if (tag.name.split(':').at(-1) === 'Relationship' && tag.attributes.Target && tag.attributes.Id) relationships.set(tag.attributes.Id, tag.attributes.Target)
  }, 'Saved workbook relationships XML')
  const sheet = sheets[sheetIndex]
  if (!sheet || sheet.name !== expectedName) throw new Error('The selected worksheet no longer matches the saved source metadata.')
  const target = relationships.get(sheet.relationshipId)
  if (!target || target.startsWith('/') || target.split('/').includes('..')) throw new Error('The selected worksheet relationship is invalid; no download was created.')
  const path = target.startsWith('xl/') ? target : `xl/${target.replace(/^\.\//, '')}`
  return path.replaceAll('\\', '/')
}

function scanTags(xml) {
  const tags = []
  for (let cursor = 0; cursor < xml.length;) {
    const start = xml.indexOf('<', cursor)
    if (start < 0) break
    if (xml.startsWith('<!--', start)) {
      const end = xml.indexOf('-->', start + 4)
      if (end < 0) throw new Error('Worksheet XML contains an unclosed comment.')
      cursor = end + 3; continue
    }
    if (xml.startsWith('<![CDATA[', start)) {
      const end = xml.indexOf(']]>', start + 9)
      if (end < 0) throw new Error('Worksheet XML contains an unclosed CDATA section.')
      cursor = end + 3; continue
    }
    if (xml.startsWith('<?', start)) {
      const end = xml.indexOf('?>', start + 2)
      if (end < 0) throw new Error('Worksheet XML contains an unclosed processing instruction.')
      cursor = end + 2; continue
    }
    let end = start + 1, quote = ''
    for (; end < xml.length; end += 1) {
      const character = xml[end]
      if (quote) { if (character === quote) quote = '' }
      else if (character === '"' || character === "'") quote = character
      else if (character === '>') break
    }
    if (end >= xml.length) throw new Error('Worksheet XML contains an incomplete tag.')
    const raw = xml.slice(start, end + 1)
    const close = /^<\s*\//.test(raw)
    const qualifiedName = raw.match(/^<\s*\/?\s*([^\s/>]+)/)?.[1]
    if (!qualifiedName) throw new Error('Worksheet XML contains an invalid tag.')
    tags.push({ start, end: end + 1, raw, qualifiedName, name: qualifiedName.split(':').at(-1), closing: close, selfClosing: /\/\s*>$/.test(raw) })
    cursor = end + 1
  }
  return tags
}

function attributes(tag) {
  const result = new Map()
  const body = tag.raw.slice(1, tag.raw.length - (tag.selfClosing ? 2 : 1)).replace(/^\s*[^\s/>]+/, '')
  const pattern = /([^\s=]+)\s*=\s*("([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')/g
  const decode = (value) => value.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
  for (const match of body.matchAll(pattern)) result.set(match[1], decode(match[3] ?? match[4] ?? ''))
  return result
}

function escapeXml(text) {
  const value = String(text)
  for (const character of value) {
    const codePoint = character.codePointAt(0)
    const isValidXmlCharacter = codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
      || (codePoint >= 0x20 && codePoint <= 0xd7ff)
      || (codePoint >= 0xe000 && codePoint <= 0xfffd)
      || (codePoint >= 0x10000 && codePoint <= 0x10ffff)
    if (!isValidXmlCharacter) throw new Error('Remark contains a character that cannot be represented in Excel worksheet XML.')
  }
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}

function columnNumber(letters) {
  let value = 0
  for (const letter of letters) value = value * 26 + letter.charCodeAt(0) - 64
  return value
}

function columnLetters(number) {
  let value = ''
  while (number > 0) {
    number -= 1
    value = String.fromCharCode(65 + number % 26) + value
    number = Math.floor(number / 26)
  }
  return value
}

function expandDimension(reference, coordinates) {
  const bounds = reference.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/)
  if (!bounds) throw new Error('Worksheet dimension is malformed; no download was created.')
  let minColumn = columnNumber(bounds[1]), minRow = Number(bounds[2])
  let maxColumn = columnNumber(bounds[3] ?? bounds[1]), maxRow = Number(bounds[4] ?? bounds[2])
  for (const { column, row } of coordinates) {
    minColumn = Math.min(minColumn, column); minRow = Math.min(minRow, row)
    maxColumn = Math.max(maxColumn, column); maxRow = Math.max(maxRow, row)
  }
  const first = `${columnLetters(minColumn)}${minRow}`, last = `${columnLetters(maxColumn)}${maxRow}`
  return first === last ? first : `${first}:${last}`
}

function makeCellXml(reference, oldStart, value, key, prefix = namespacePrefix(oldStart?.qualifiedName ?? '')) {
  let startTag
  const cellName = `${prefix ? `${prefix}:` : ''}c`
  const valueName = (name) => `${prefix ? `${prefix}:` : ''}${name}`
  if (oldStart) {
    const attrs = attributes(oldStart)
    attrs.delete('t')
    if (key === 'remark') attrs.set('t', 'inlineStr')
    const serialized = [...attrs].map(([name, attr]) => ` ${name}="${escapeXml(attr)}"`).join('')
    startTag = `<${oldStart.qualifiedName}${serialized}>`
  } else startTag = `<${cellName} r="${reference}"${key === 'remark' ? ' t="inlineStr"' : ''}>`
  const inner = key === 'remark'
    ? `<${valueName('is')}><${valueName('t')} xml:space="preserve">${escapeXml(value)}</${valueName('t')}></${valueName('is')}>`
    : `<${valueName('v')}>${String(value)}</${valueName('v')}>`
  return `${startTag}${inner}</${oldStart?.qualifiedName ?? cellName}>`
}

function namespacePrefix(qualifiedName) {
  const separator = qualifiedName.indexOf(':')
  return separator < 0 ? '' : qualifiedName.slice(0, separator)
}

function hasSupportedCellValueMarkup(inner) {
  const content = inner.trim()
  if (!content) return true
  return /^<((?:[A-Za-z_][\w.-]*:)?v)>[^<]*<\/\1>$/.test(content)
    || /^<((?:[A-Za-z_][\w.-]*:)?is)><((?:[A-Za-z_][\w.-]*:)?t)(?:\s+[^>]*)?>[^<]*<\/\2><\/\1>$/.test(content)
}

function validatePatchedWorksheet(xml, targets) {
  const targetsByAddress = new Map(targets.map((target) => [target.address, target]))
  const targetCells = new Map()
  const rowIssues = new Map()
  const seenCells = new Set()
  const stack = []
  let row = null, cell = null

  for (const tag of scanTags(xml)) {
    if (!tag.closing) {
      const insideSheetData = stack.some((ancestor) => ancestor.name === 'sheetData')
      if (tag.name === 'row' && insideSheetData && !row) {
        row = { number: Number(attributes(tag).get('r')), lastColumn: 0, afterCells: false }
      } else if (row && stack.at(-1)?.row === row) {
        if (tag.name === 'c') {
          const address = attributes(tag).get('r')
          const match = address?.match(/^([A-Z]+)(\d+)$/)
          const column = match ? columnNumber(match[1]) : 0
          if (!match || Number(match[2]) !== row.number || column > MAX_EXCEL_COLUMN || seenCells.has(address) || column <= row.lastColumn || row.afterCells) {
            rowIssues.set(row.number, `Worksheet row ${row.number} has invalid cell coordinates or order.`)
          }
          if (address) seenCells.add(address)
          if (column) row.lastColumn = column
          cell = { address, start: tag.start, openEnd: tag.end, selfClosing: tag.selfClosing, qualifiedName: tag.qualifiedName }
          if (targetsByAddress.has(address)) targetCells.set(address, cell)
        } else row.afterCells = true
      }

      if (!tag.selfClosing) stack.push({ name: tag.name, row: tag.name === 'row' ? row : null, cell: tag.name === 'c' ? cell : null })
      else if (tag.name === 'row' && row) row = null
      else if (tag.name === 'c' && cell) cell = null
      continue
    }

    const active = stack.pop()
    if (!active || active.name !== tag.name) throw new Error('Generated worksheet XML has mismatched tags; no download was created.')
    if (active.name === 'c' && active.cell) {
      active.cell.closeStart = tag.start
      active.cell.end = tag.end
      cell = null
    }
    if (active.name === 'row' && active.row) row = null
  }

  const issues = []
  for (const target of targets) {
    const match = target.address.match(/^([A-Z]+)(\d+)$/)
    const rowNumber = Number(match?.[2])
    const structuralIssue = rowIssues.get(rowNumber)
    const found = targetCells.get(target.address)
    if (structuralIssue) {
      issues.push({ address: target.address, message: `${structuralIssue} No download was created.` })
      continue
    }
    if (!found || found.selfClosing) {
      issues.push({ address: target.address, message: `Generated worksheet is missing target cell ${target.address}.` })
      continue
    }
    const inner = xml.slice(found.openEnd, found.closeStart).trim()
    const value = target.key === 'rate' ? target.sellingUnitPrice : target.key === 'totalAmount' ? target.sellingTotalAmount : target.remark
    const prefix = namespacePrefix(found.qualifiedName)
    const valueName = (name) => `${prefix ? `${prefix}:` : ''}${name}`
    const expected = target.key === 'remark'
      ? `<${valueName('is')}><${valueName('t')} xml:space="preserve">${escapeXml(value)}</${valueName('t')}></${valueName('is')}>`
      : `<${valueName('v')}>${String(value)}</${valueName('v')}>`
    if (inner !== expected) issues.push({ address: target.address, message: `Generated target cell ${target.address} did not retain its intended value.` })
  }
  return issues
}

function patchWorksheet(xml, targets, { inspectOnly = false } = {}) {
  parseXml(xml, () => {}, 'Saved worksheet XML')
  const edits = []
  const tags = scanTags(xml)
  const rows = new Map()
  const cells = new Map()
  const cellsByRow = new Map()
  const dimensions = []
  const stack = []
  let row = null, cell = null
  for (const tag of tags) {
    if (!tag.closing) {
      const node = { ...tag, end: tag.end }
      if (tag.name === 'dimension') dimensions.push(tag)
      const insideSheetData = stack.some((ancestor) => ancestor.name === 'sheetData')
      if (tag.name === 'row' && insideSheetData && !row) {
        const rowNum = Number(attributes(tag).get('r'))
        if (!Number.isSafeInteger(rowNum) || rowNum < 1 || rowNum > MAX_EXCEL_ROW || rows.has(rowNum)) throw new Error('Worksheet has an unsupported or duplicate row structure; no download was created.')
        row = { start: tag.start, openEnd: tag.end, closeStart: null, end: tag.end, number: rowNum, selfClosing: tag.selfClosing, qualifiedName: tag.qualifiedName, insertionBoundary: null, lastCellColumn: 0, structureIssue: '' }
        rows.set(rowNum, row)
      } else if (row && stack.at(-1)?.row === row && tag.name !== 'c' && !row.insertionBoundary) {
        row.insertionBoundary = tag.start
      } else if (tag.name === 'c' && row && !cell && stack.at(-1)?.row === row) {
        const ref = attributes(tag).get('r')
        const coordinate = ref?.match(/^([A-Z]+)(\d+)$/)
        if (!coordinate || Number(coordinate[2]) !== row.number || columnNumber(coordinate[1]) > MAX_EXCEL_COLUMN || Number(coordinate[2]) > MAX_EXCEL_ROW) throw new Error('Worksheet has a cell with an invalid or misplaced coordinate; no download was created.')
        if (cells.has(ref)) throw new Error(`Worksheet contains duplicate cell ${ref}; no download was created.`)
        const targetColumn = columnNumber(coordinate[1])
        if (row.insertionBoundary) row.structureIssue = `Worksheet row ${row.number} contains a cell after a non-cell element.`
        if (targetColumn <= row.lastCellColumn) row.structureIssue = `Worksheet row ${row.number} contains cells outside ascending column order.`
        row.lastCellColumn = targetColumn
        cell = { start: tag.start, openEnd: tag.end, closeStart: tag.end, end: tag.end, reference: ref, row: row.number, column: targetColumn, startTag: tag, selfClosing: tag.selfClosing }
        cells.set(ref, cell)
        const rowCells = cellsByRow.get(row.number) ?? []
        rowCells.push(cell)
        cellsByRow.set(row.number, rowCells)
      }
      if (!tag.selfClosing) stack.push({ name: tag.name, node, row: tag.name === 'row' ? row : null, cell: tag.name === 'c' ? cell : null })
      else if (tag.name === 'row' && row) { row = null }
      else if (tag.name === 'c' && cell) { cell = null }
      continue
    }
    const active = stack.pop()
    if (!active || active.name !== tag.name) throw new Error('Worksheet XML has mismatched tags; no download was created.')
    if (active.name === 'c' && active.cell) { active.cell.closeStart = tag.start; active.cell.end = tag.end; cell = null }
    if (active.name === 'row' && active.row) { active.row.closeStart = tag.start; active.row.end = tag.end; row = null }
  }
  const insertedCoordinates = []
  const targetErrors = []
  const acceptedTargets = []
  const seenTargets = new Set()
  for (const target of targets) {
    try {
      const match = target.address.match(/^([A-Z]+)(\d+)$/)
      if (!match) throw new Error(`Invalid target coordinate ${target.address}.`)
      if (seenTargets.has(target.address)) throw new Error(`Duplicate target cell ${target.address}.`)
      seenTargets.add(target.address)
      const targetRow = Number(match[2]), targetColumn = columnNumber(match[1])
      const existing = cells.get(target.address)
      const value = target.key === 'rate' ? target.sellingUnitPrice : target.key === 'totalAmount' ? target.sellingTotalAmount : target.remark
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`Target ${target.address} has a non-finite price.`)
      const targetWorksheetRow = rows.get(targetRow)
      if (targetWorksheetRow?.structureIssue) throw new Error(`${targetWorksheetRow.structureIssue} No download was created.`)
      if (existing) {
        const inner = xml.slice(existing.openEnd, existing.closeStart)
        if (!hasSupportedCellValueMarkup(inner)) throw new Error(`Target ${target.address} has unsupported cell markup; no download was created.`)
        edits.push({ start: existing.start, end: existing.end, text: makeCellXml(target.address, existing.startTag, value, target.key) })
      } else {
        if (!targetWorksheetRow || targetWorksheetRow.selfClosing) throw new Error(`Target row ${targetRow} is absent or structurally unsupported; no download was created.`)
        const following = (cellsByRow.get(targetRow) ?? []).find((candidate) => candidate.column > targetColumn)
        const insertionPoint = following?.start ?? targetWorksheetRow.insertionBoundary ?? targetWorksheetRow.closeStart
        if (insertionPoint === null) throw new Error(`Target row ${targetRow} is malformed; no download was created.`)
        insertedCoordinates.push({ column: targetColumn, row: targetRow })
        edits.push({ start: insertionPoint, end: insertionPoint, column: targetColumn, text: makeCellXml(target.address, null, value, target.key, namespacePrefix(targetWorksheetRow.qualifiedName)) })
      }
      acceptedTargets.push(target)
    } catch (error) {
      targetErrors.push({ address: target.address, message: error.message })
    }
  }
  if (insertedCoordinates.length && dimensions.length > 1) throw new Error('Worksheet contains multiple dimension declarations; no download was created.')
  if (insertedCoordinates.length && dimensions.length === 1) {
    const dimension = dimensions[0]
    const attrs = attributes(dimension)
    const currentRef = attrs.get('ref')
    if (!currentRef) throw new Error('Worksheet dimension has no range; no download was created.')
    const expanded = expandDimension(currentRef, insertedCoordinates)
    if (expanded !== currentRef) {
      const refAttribute = /\bref\s*=\s*(["'])[^"']*\1/
      if (!refAttribute.test(dimension.raw)) throw new Error('Worksheet dimension could not be updated safely.')
      const replacement = dimension.raw.replace(refAttribute, (attribute) => attribute.replace(/(["'])[^"']*\1$/, (_whole, quote) => `${quote}${expanded}${quote}`))
      edits.push({ start: dimension.start, end: dimension.end, text: replacement })
    }
  }
  if (targetErrors.length && !inspectOnly) throw new Error(targetErrors[0].message)
  // Apply replacements before insertions at the same original offset. Insertions
  // are then prepended in descending column order, leaving cells ascending in XML.
  edits.sort((a, b) => b.start - a.start || b.end - a.end || (b.column ?? 0) - (a.column ?? 0))
  let result = xml
  for (const edit of edits) result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
  parseXml(result, () => {}, 'Generated worksheet XML')
  targetErrors.push(...validatePatchedWorksheet(result, acceptedTargets))
  if (inspectOnly) return targetErrors
  if (targetErrors.length) throw new Error(targetErrors[0].message)
  return result
}

export function inspectWorksheetTargetCompatibility(xml, targets) {
  return patchWorksheet(xml, targets, { inspectOnly: true })
}

export function patchWorksheetXml(xml, targets) {
  return patchWorksheet(xml, targets)
}

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function writeZip(entries) {
  const centralParts = []
  const prepared = entries.map(({ path, data }) => ({ path, data, name: encoder.encode(path), checksum: crc32(data) }))
  const localSize = prepared.reduce((sum, entry) => sum + 30 + entry.name.length + entry.data.length, 0)
  let localOffset = 0
  const output = new Uint8Array(localSize + prepared.reduce((sum, entry) => sum + 46 + entry.name.length, 0) + 22)
  for (const { data, name, checksum } of prepared) {
    const localView = new DataView(output.buffer, localOffset, 30)
    localView.setUint32(0, 0x04034b50, true); localView.setUint16(4, 20, true); localView.setUint16(6, 0x0800, true)
    localView.setUint16(8, 0, true); localView.setUint32(14, checksum, true); localView.setUint32(18, data.length, true); localView.setUint32(22, data.length, true)
    localView.setUint16(26, name.length, true); output.set(name, localOffset + 30); output.set(data, localOffset + 30 + name.length)
    const central = new Uint8Array(46 + name.length)
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true); centralView.setUint16(4, 20, true); centralView.setUint16(6, 20, true)
    centralView.setUint16(8, 0x0800, true); centralView.setUint16(10, 0, true); centralView.setUint32(16, checksum, true)
    centralView.setUint32(20, data.length, true); centralView.setUint32(24, data.length, true); centralView.setUint16(28, name.length, true)
    centralView.setUint32(42, localOffset, true); central.set(name, 46); centralParts.push(central)
    localOffset += 30 + name.length + data.length
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22), endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true); endView.setUint16(8, entries.length, true); endView.setUint16(10, entries.length, true)
  endView.setUint32(12, centralSize, true); endView.setUint32(16, localOffset, true)
  let offset = localOffset
  for (const part of [...centralParts, end]) { output.set(part, offset); offset += part.length }
  return output.buffer
}

async function readTargetWorksheet(blob, metadata) {
  const buffer = await blob.arrayBuffer()
  const archive = preflightXlsxArchive(buffer)
  if (archive.entryCount > XLSX_ARCHIVE_LIMITS.maxEntries) throw new Error('Workbook has too many ZIP entries for safe export.')
  const byPath = new Map()
  for (const entry of archive.entries) {
    if (byPath.has(entry.path)) throw new Error(`Workbook contains duplicate ZIP part “${entry.path}”; no download was created.`)
    byPath.set(entry.path, entry)
  }
  const workbookXml = decoder.decode(await readXlsxEntry(buffer, archive.workbookXml, XLSX_ARCHIVE_LIMITS.maxWorkbookXmlUncompressedBytes))
  const relEntry = byPath.get('xl/_rels/workbook.xml.rels')
  const relXml = decoder.decode(await readXlsxEntry(buffer, relEntry, XLSX_ARCHIVE_LIMITS.maxWorkbookXmlUncompressedBytes))
  const worksheetPath = resolveWorksheetPath(workbookXml, relXml, metadata.selectedSheetIndex, metadata.selectedSheetName)
  const worksheetEntry = byPath.get(worksheetPath)
  if (!worksheetEntry) throw new Error('The selected worksheet XML is missing; no download was created.')
  const worksheetXml = decoder.decode(await readXlsxEntry(buffer, worksheetEntry, XLSX_ARCHIVE_LIMITS.maxWorksheetUncompressedBytes))
  return { buffer, archive, byPath, worksheetPath, worksheetXml }
}

function getPlanTargets(exportPlan) {
  return exportPlan.entries.filter((entry) => entry.exportStatus === 'ready')
    .flatMap((entry) => entry.targets.map((target) => ({
      ...target,
      sellingUnitPrice: entry.sellingUnitPrice,
      sellingTotalAmount: entry.sellingTotalAmount,
      remark: entry.remark,
    })))
}

export async function assessBoqArchiveTargets(blob, metadata, exportPlan) {
  const { worksheetXml } = await readTargetWorksheet(blob, metadata)
  const targets = getPlanTargets(exportPlan)
  return inspectWorksheetTargetCompatibility(worksheetXml, targets)
}

export async function createPatchedBoqArchive(blob, metadata, exportPlan) {
  const { buffer, archive, byPath, worksheetPath, worksheetXml } = await readTargetWorksheet(blob, metadata)
  const writes = getPlanTargets(exportPlan)
  const contents = new Map()
  for (const entry of archive.entries) contents.set(entry.path, await readXlsxEntry(buffer, entry, XLSX_ARCHIVE_LIMITS.maxTotalUncompressedBytes))
  contents.set(worksheetPath, encoder.encode(patchWorksheet(worksheetXml, writes)))
  const zipEntries = archive.entries.map((entry) => ({ path: entry.path, data: contents.get(entry.path) }))
  const outputBuffer = writeZip(zipEntries)
  const outputArchive = preflightXlsxArchive(outputBuffer)
  if (outputArchive.entryCount !== archive.entryCount || outputArchive.entries.some((entry) => !byPath.has(entry.path))) throw new Error('Generated workbook failed safe archive validation; no download was created.')
  return { buffer: outputBuffer, mimeType: MIME }
}
