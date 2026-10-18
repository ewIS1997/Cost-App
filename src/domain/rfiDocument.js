import { createId } from './normalization.js'

export const RFI_CELL_KEYS = Object.freeze(['inquiry', 'response'])
export const RFI_MAX_ROWS = 500
export const RFI_MAX_SHEETS = 20
export const RFI_DEFAULT_SHEET_NAME = 'RFI Register'
export const RFI_MAX_IMAGES_PER_ROW = 30
export const RFI_IMAGE_MAX_BYTES = 8 * 1024 * 1024
// A schema-1 row had three independent limits. Their combined upper bound
// plus migration separators must remain representable after conversion.
export const RFI_TEXT_MAX_BYTES_PER_CELL = 800 * 1024
export const RFI_IMAGE_WIDTH_MIN = 10
export const RFI_IMAGE_WIDTH_MAX = 100
export const RFI_RESPONSE_MAX_CHARACTERS = 64 * 1024
export const RFI_TABLE_MAX_ROWS = 100
export const RFI_TABLE_MAX_COLUMNS = 20
export const RFI_DEFAULT_COLUMN_WIDTHS = Object.freeze([9, 55, 36])
export const RFI_DEFAULT_HEADERS = Object.freeze({ inquiry: 'Technical Discrepancy / Inquiry', response: 'Client Response' })
const RFI_SCHEMA_3_DEFAULT_COLUMN_WIDTHS = Object.freeze([72, 650, 430])
const RFI_SCHEMA_3_COLUMN_WIDTH_LIMITS = Object.freeze([{ min: 52, max: 140 }, { min: 320, max: 1200 }, { min: 260, max: 900 }])
export const RFI_COLUMN_WIDTH_LIMITS = Object.freeze([{ min: 7, max: 15 }, { min: 35, max: 68 }, { min: 25, max: 58 }])
export const RFI_INQUIRY_TEXT_SIZES = Object.freeze(['small', 'medium', 'large'])
export const RFI_TEXT_COLOR_PALETTE = Object.freeze(['#18232d', '#c62828', '#ef6c00', '#2e7d32', '#1565c0', '#6a1b9a'])
export const RFI_HIGHLIGHT_PALETTE = Object.freeze(['#fff59d', '#c8e6c9', '#bbdefb', '#f8bbd0', '#ffe0b2'])
const MARKS = new Set(['bold', 'italic', 'underline', 'color', 'highlight', 'textSize'])
const COLOR = /^(#[\da-f]{3,8}|rgba?\([\d.%\s,]+\)|hsla?\([\d.%\s,]+\))$/i
const timestamp = () => new Date().toISOString()

export function createEmptyRfiCell() {
  return { blocks: [{ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [] }] } }] }
}

export function createEmptyRfiDocument(projectId, at = timestamp()) {
  return { projectId, schemaVersion: 6, revision: 0, sheets: [createEmptyRfiSheet(RFI_DEFAULT_SHEET_NAME)], updatedAt: at }
}

export function createEmptyRfiSheet(name = 'New sheet', id = createId()) {
  return { id, name, position: 0, columnWidths: [...RFI_DEFAULT_COLUMN_WIDTHS], headers: { ...RFI_DEFAULT_HEADERS }, rows: [] }
}

export function getRfiSheet(document, sheetId) {
  const sheet = document?.sheets?.find((item) => item.id === sheetId)
  if (!sheet) throw new Error('The selected RFI sheet no longer exists.')
  return sheet
}

export function updateRfiSheet(document, sheetId, updater) {
  const sheet = getRfiSheet(document, sheetId)
  return { ...document, sheets: document.sheets.map((item) => item.id === sheetId ? updater(sheet) : item) }
}

export function normalizeRfiSheetName(value) {
  const name = String(value ?? '').trim()
  const invalidCharacter = [...name].some((character) => character.charCodeAt(0) < 32 || '[]:*?/\\'.includes(character))
  if (!name || name.length > 31 || invalidCharacter || name.startsWith("'") || name.endsWith("'")) {
    throw new Error("Sheet names must be 1–31 characters and cannot contain []:*?/\\, control characters, or start/end with an apostrophe.")
  }
  return name
}

function assertUniqueSheetName(sheets, name, exceptId = null) {
  if (sheets.some((sheet) => sheet.id !== exceptId && sheet.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error(`An RFI sheet named “${name}” already exists.`)
}

export function createRfiSheet(document, value = 'New sheet') {
  if (document.sheets.length >= RFI_MAX_SHEETS) throw new Error(`An RFI workbook can contain up to ${RFI_MAX_SHEETS} sheets.`)
  const name = normalizeRfiSheetName(value)
  assertUniqueSheetName(document.sheets, name)
  const sheet = { ...createEmptyRfiSheet(name), position: document.sheets.length }
  return { document: { ...document, sheets: [...document.sheets, sheet] }, sheet }
}

export function renameRfiSheet(document, sheetId, value) {
  getRfiSheet(document, sheetId)
  const name = normalizeRfiSheetName(value)
  assertUniqueSheetName(document.sheets, name, sheetId)
  return updateRfiSheet(document, sheetId, (current) => ({ ...current, name }))
}

export function moveRfiSheet(document, sheetId, destination) {
  const sheets = [...document.sheets]
  const from = sheets.findIndex((sheet) => sheet.id === sheetId)
  if (from < 1 || !Number.isInteger(destination) || destination < 1 || destination >= sheets.length) return document
  const [sheet] = sheets.splice(from, 1)
  sheets.splice(destination, 0, sheet)
  return { ...document, sheets: sheets.map((item, position) => ({ ...item, position })) }
}

export function deleteRfiSheet(document, sheetId) {
  const sheet = getRfiSheet(document, sheetId)
  if (sheet.position === 0) throw new Error('The default RFI Register sheet cannot be deleted.')
  return { document: { ...document, sheets: document.sheets.filter((item) => item.id !== sheetId).map((item, position) => ({ ...item, position })) }, sheet }
}

export function getAllRfiRows(document) { return (document?.sheets ?? []).flatMap((sheet) => sheet.rows ?? []) }

export function displayedRfiSerial(row) {
  return row?.serialOverride == null ? String((row?.position ?? 0) + 1) : row.serialOverride
}
export function normalizeRfiSerial(value) { return String(value ?? '').trim().normalize('NFKC').toLocaleLowerCase() }

function assertUniqueSerials(rows) {
  const seen = new Set()
  for (const row of rows) {
    const serial = normalizeRfiSerial(displayedRfiSerial(row))
    if (!serial || seen.has(serial)) throw new Error(`Serial “${displayedRfiSerial(row)}” is already used. Change the custom serial before continuing.`)
    seen.add(serial)
  }
}

function withPositions(rows) { return rows.map((row, position) => ({ ...row, position })) }
function sheetForRowOperation(value) { return value?.sheets ? value.sheets[0] : value }
function replaceRowOperationSheet(original, changed) { return original?.sheets ? { ...original, sheets: original.sheets.map((sheet, index) => index === 0 ? changed : sheet) } : changed }
export function createRfiRow(document, at = timestamp()) {
  if (document?.sheets) {
    const result = createRfiRow(document.sheets[0], at)
    return { document: replaceRowOperationSheet(document, result.document), row: result.row }
  }
  if (document.rows.length >= RFI_MAX_ROWS) throw new Error(`An RFI document can contain up to ${RFI_MAX_ROWS} inquiries.`)
  const row = { id: createId(), serialOverride: null, position: document.rows.length, createdAt: at, updatedAt: at, cells: { inquiry: createEmptyRfiCell(), response: createEmptyRfiCell() } }
  return { document: { ...document, rows: [...document.rows, row] }, row }
}

export function insertRfiRow(document, row, index) {
  if (document?.sheets) return replaceRowOperationSheet(document, insertRfiRow(sheetForRowOperation(document), row, index))
  const insertion = Math.max(0, Math.min(document.rows.length, index))
  const rows = withPositions([...document.rows.slice(0, insertion), { ...row, serialOverride: null }, ...document.rows.slice(insertion)])
  assertUniqueSerials(rows)
  return { ...document, rows }
}

export function moveRfiRow(document, rowId, destination) {
  if (document?.sheets) return replaceRowOperationSheet(document, moveRfiRow(sheetForRowOperation(document), rowId, destination))
  const rows = [...document.rows], from = rows.findIndex((row) => row.id === rowId)
  if (from < 0 || !Number.isInteger(destination) || destination < 0 || destination >= rows.length) return document
  const [row] = rows.splice(from, 1); rows.splice(destination, 0, row)
  const reordered = withPositions(rows); assertUniqueSerials(reordered)
  return { ...document, rows: reordered }
}

export function duplicateRfiRowValue(document, rowId, at = timestamp()) {
  if (document?.sheets) {
    const result = duplicateRfiRowValue(sheetForRowOperation(document), rowId, at)
    return { document: replaceRowOperationSheet(document, result.document), row: result.row }
  }
  const source = document.rows.find((row) => row.id === rowId)
  if (!source) throw new Error('The RFI row to duplicate no longer exists.')
  if (document.rows.length >= RFI_MAX_ROWS) throw new Error(`An RFI document can contain up to ${RFI_MAX_ROWS} inquiries.`)
  const row = { ...structuredClone(source), id: createId(), serialOverride: null, position: source.position + 1, createdAt: at, updatedAt: at,
    cells: { ...structuredClone(source.cells), response: createEmptyRfiCell() } }
  const rows = [...document.rows.slice(0, row.position), row, ...document.rows.slice(row.position)]
  const nextRows = withPositions(rows); assertUniqueSerials(nextRows)
  return { document: { ...document, rows: nextRows }, row }
}

export function deleteRfiRow(document, rowId) {
  if (document?.sheets) return replaceRowOperationSheet(document, deleteRfiRow(sheetForRowOperation(document), rowId))
  const rows = withPositions(document.rows.filter((row) => row.id !== rowId))
  assertUniqueSerials(rows)
  return { ...document, rows }
}

export function setRfiRowSerial(document, rowId, value) {
  if (document?.sheets) return replaceRowOperationSheet(document, setRfiRowSerial(sheetForRowOperation(document), rowId, value))
  const serial = String(value ?? '').trim()
  if (!serial || serial.length > 40 || [...serial].some((character) => character.codePointAt(0) < 32)) throw new Error('Serial must contain 1–40 visible characters.')
  const rows = document.rows.map((row) => row.id === rowId ? { ...row, serialOverride: serial } : row)
  assertUniqueSerials(rows)
  return { ...document, rows }
}
export function clearRfiRowSerial(document, rowId) {
  if (document?.sheets) return replaceRowOperationSheet(document, clearRfiRowSerial(sheetForRowOperation(document), rowId))
  const rows = document.rows.map((row) => row.id === rowId ? { ...row, serialOverride: null } : row)
  assertUniqueSerials(rows)
  return { ...document, rows }
}

function validateRichDocument(doc, label, errors) {
  if (!doc || doc.type !== 'doc' || !Array.isArray(doc.content)) { errors.push(`${label} richText must be a document.`); return }
  if (Object.keys(doc).some((key) => !['type', 'content'].includes(key))) errors.push(`${label} richText contains unsupported document fields.`)
  let bytes
  try { bytes = new TextEncoder().encode(JSON.stringify(doc)).byteLength } catch { bytes = Infinity }
  if (bytes > RFI_TEXT_MAX_BYTES_PER_CELL) errors.push(`${label} rich text exceeds ${RFI_TEXT_MAX_BYTES_PER_CELL} bytes.`)
  if (!doc.content.length) errors.push(`${label} richText must contain at least one paragraph.`)
  for (const node of doc.content) {
    if (!node || node.type !== 'paragraph' || !Array.isArray(node.content ?? [])) { errors.push(`${label} contains an unsupported rich-text node.`); continue }
    if (Object.keys(node).some((key) => !['type', 'content'].includes(key))) errors.push(`${label} contains unsupported paragraph attributes.`)
    for (const child of node.content ?? []) {
      if (child?.type !== 'text' || typeof child.text !== 'string') { errors.push(`${label} contains an unsupported rich-text child.`); continue }
      if (Object.keys(child).some((key) => !['type', 'text', 'marks'].includes(key))) errors.push(`${label} contains unsupported text attributes.`)
      if (child.marks !== undefined && !Array.isArray(child.marks)) { errors.push(`${label} text marks must be an array.`); continue }
      for (const mark of child.marks ?? []) {
        if (!mark || !MARKS.has(mark.type)) { errors.push(`${label} contains an unsupported text mark.`); continue }
        if (Object.keys(mark).some((key) => !['type', 'attrs'].includes(key))) errors.push(`${label} contains unsupported mark fields.`)
        if (mark.type === 'color' || mark.type === 'highlight') {
          const color = mark.attrs?.color ?? mark.attrs?.backgroundColor
          if (typeof color !== 'string' || !COLOR.test(color) || /url\s*\(/i.test(color)) errors.push(`${label} contains an invalid text color.`)
          if (Object.keys(mark.attrs ?? {}).some((key) => !['color', 'backgroundColor'].includes(key))) errors.push(`${label} contains unsupported mark attributes.`)
        } else if (mark.type === 'textSize') {
          if (!RFI_INQUIRY_TEXT_SIZES.includes(mark.attrs?.size) || Object.keys(mark.attrs ?? {}).some((key) => key !== 'size')) errors.push(`${label} contains an invalid text size.`)
        } else if (mark.attrs && Object.keys(mark.attrs).length) errors.push(`${label} contains unsupported mark attributes.`)
      }
    }
  }
}

function validateAnnotation(annotation, label, errors) {
  const types = ['arrow', 'curved-arrow', 'revision-cloud', 'rectangle', 'circle', 'highlight', 'callout']
  if (!annotation || typeof annotation !== 'object' || !types.includes(annotation.type)) { errors.push(`${label} has an unsupported annotation type.`); return }
  if (typeof annotation.id !== 'string' || !annotation.id) errors.push(`${label} id is required.`)
  if (Object.keys(annotation).some((key) => !['id', 'type', 'geometry', 'color', 'strokeWidth', 'text'].includes(key)) || (annotation.type !== 'callout' && Object.hasOwn(annotation, 'text'))) errors.push(`${label} contains unsupported fields.`)
  if (typeof annotation.color !== 'string' || !/^#[\da-f]{6}$/i.test(annotation.color)) errors.push(`${label} color is invalid.`)
  if (!Number.isFinite(annotation.strokeWidth) || annotation.strokeWidth < 1 || annotation.strokeWidth > 12) errors.push(`${label} stroke width is invalid.`)
  const geometry = annotation.geometry
  if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) { errors.push(`${label} geometry is required.`); return }
  const allowed = ['arrow', 'curved-arrow'].includes(annotation.type) ? (annotation.type === 'arrow' ? ['start', 'end'] : ['start', 'end', 'control']) : annotation.type === 'callout' ? ['anchor', 'label'] : ['x', 'y', 'width', 'height']
  if (Object.keys(geometry).some((key) => !allowed.includes(key)) || allowed.some((key) => !Object.hasOwn(geometry, key))) errors.push(`${label} geometry does not match its annotation type.`)
  const point = (v) => v && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.y) && v.x >= 0 && v.x <= 1 && v.y >= 0 && v.y <= 1 && Object.keys(v).every((key) => ['x', 'y'].includes(key))
  if (['arrow', 'curved-arrow'].includes(annotation.type) && (!point(geometry.start) || !point(geometry.end) || (geometry.control && !point(geometry.control)))) errors.push(`${label} arrow points are invalid.`)
  else if (annotation.type === 'callout' && (!point(geometry.anchor) || !point(geometry.label))) errors.push(`${label} callout points are invalid.`)
  else if (['revision-cloud', 'rectangle', 'circle', 'highlight'].includes(annotation.type) && (!['x', 'y', 'width', 'height'].every((key) => Number.isFinite(geometry[key]) && geometry[key] >= 0 && geometry[key] <= 1) || geometry.x + geometry.width > 1 || geometry.y + geometry.height > 1)) errors.push(`${label} shape bounds are invalid.`)
  if (Object.values(geometry).flat(Infinity).some((value) => typeof value === 'number' && (!Number.isFinite(value) || value < 0 || value > 1))) errors.push(`${label} geometry must use normalized 0–1 coordinates.`)
  if (annotation.type === 'callout' && (typeof annotation.text !== 'string' || annotation.text.length > 240)) errors.push(`${label} callout text must be at most 240 characters.`)
}

function validateRfiTableRows(rows, label, errors) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > RFI_TABLE_MAX_ROWS) { errors.push(`${label} table must contain 1–${RFI_TABLE_MAX_ROWS} rows.`); return }
  let columns = null
  for (const [rowIndex, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length < 1 || row.length > RFI_TABLE_MAX_COLUMNS) { errors.push(`${label} table row ${rowIndex + 1} must contain 1–${RFI_TABLE_MAX_COLUMNS} cells.`); continue }
    if (columns === null) columns = row.length
    if (row.length !== columns) errors.push(`${label} table rows must have the same number of cells.`)
    for (const [columnIndex, cell] of row.entries()) validateRichDocument(cell, `${label} table row ${rowIndex + 1} cell ${columnIndex + 1}`, errors)
  }
}

export function normalizeRfiColumnWidths(widths) {
  if (!Array.isArray(widths) || widths.length !== 3) throw new Error('RFI column widths must contain Serial, Inquiry, and Response widths.')
  const normalized = widths.map((width, index) => {
    const { min, max } = RFI_COLUMN_WIDTH_LIMITS[index]
    if (!Number.isFinite(width)) throw new Error('RFI column width must be a finite number.')
    return Math.round(Math.max(min, Math.min(max, width)))
  })
  let delta = 100 - normalized.reduce((sum, width) => sum + width, 0)
  for (const index of [1, 2, 0]) {
    if (!delta) break
    const { min, max } = RFI_COLUMN_WIDTH_LIMITS[index]
    const capacity = delta > 0 ? max - normalized[index] : normalized[index] - min
    const adjustment = Math.sign(delta) * Math.min(Math.abs(delta), capacity)
    normalized[index] += adjustment
    delta -= adjustment
  }
  if (delta) throw new Error('RFI column proportions cannot be fitted within the allowed bounds.')
  return normalized
}

export function adjustRfiColumnBoundary(widths, boundary, delta) {
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > 1 || !Number.isFinite(delta)) throw new Error('Invalid RFI column boundary resize.')
  const current = normalizeRfiColumnWidths(widths)
  const leftLimit = RFI_COLUMN_WIDTH_LIMITS[boundary]
  const rightLimit = RFI_COLUMN_WIDTH_LIMITS[boundary + 1]
  const minDelta = Math.max(leftLimit.min - current[boundary], current[boundary + 1] - rightLimit.max)
  const maxDelta = Math.min(leftLimit.max - current[boundary], current[boundary + 1] - rightLimit.min)
  const change = Math.max(minDelta, Math.min(maxDelta, Math.round(delta)))
  const next = [...current]
  next[boundary] += change
  next[boundary + 1] -= change
  return next
}

export function validateRfiDocument(document, expectedProjectId = document?.projectId) {
  const errors = []
  if (!document || typeof document !== 'object' || Array.isArray(document)) return ['RFI document must be an object.']
  if (typeof document.projectId !== 'string' || !document.projectId || document.projectId !== expectedProjectId) errors.push('RFI document projectId is invalid.')
  if (document.schemaVersion !== 6) errors.push('RFI document schemaVersion must be 6.')
  if (!Number.isInteger(document.revision) || document.revision < 0) errors.push('RFI document revision is invalid.')
  if (!Array.isArray(document.sheets) || document.sheets.length < 1 || document.sheets.length > RFI_MAX_SHEETS) return [...errors, `RFI document must contain 1–${RFI_MAX_SHEETS} sheets.`]
  if (!Number.isFinite(Date.parse(document.updatedAt))) errors.push('RFI document updatedAt is invalid.')
  if (Object.keys(document).some((key) => !['projectId', 'schemaVersion', 'revision', 'sheets', 'updatedAt'].includes(key))) errors.push('RFI document contains unsupported fields.')
  const sheetIds = new Set(), sheetNames = new Set(), ids = new Set(), imagesSeen = new Set()
  document.sheets.forEach((sheet, sheetIndex) => {
    const sheetLabel = `RFI sheet ${sheetIndex + 1}`
    if (!sheet || typeof sheet !== 'object') { errors.push(`${sheetLabel} must be an object.`); return }
    if (typeof sheet.id !== 'string' || !sheet.id || sheetIds.has(sheet.id)) errors.push(`${sheetLabel} ID is missing or duplicated.`)
    sheetIds.add(sheet.id)
    let name = ''
    try { name = normalizeRfiSheetName(sheet.name) } catch (reason) { errors.push(`${sheetLabel}: ${reason.message}`) }
    if (name && sheetNames.has(name.toLocaleLowerCase())) errors.push(`${sheetLabel} name is duplicated.`)
    if (name) sheetNames.add(name.toLocaleLowerCase())
    if (sheet.position !== sheetIndex) errors.push(`${sheetLabel} position must be ${sheetIndex}.`)
    if (sheetIndex === 0 && sheet.position !== 0) errors.push('The first RFI sheet must remain in the protected first position.')
    if (Object.keys(sheet).some((key) => !['id', 'name', 'position', 'columnWidths', 'headers', 'rows'].includes(key))) errors.push(`${sheetLabel} contains unsupported fields.`)
    if (!sheet.headers || typeof sheet.headers !== 'object' || Object.keys(sheet.headers).some((key) => !['inquiry', 'response'].includes(key))) errors.push(`${sheetLabel} headers are invalid.`)
    else for (const key of ['inquiry', 'response']) if (typeof sheet.headers[key] !== 'string' || !sheet.headers[key].trim() || sheet.headers[key].length > 100) errors.push(`${sheetLabel} ${key} header must contain 1–100 characters.`)
    if (!Array.isArray(sheet.columnWidths) || sheet.columnWidths.length !== 3 || sheet.columnWidths.some((width, index) => !Number.isInteger(width) || width < RFI_COLUMN_WIDTH_LIMITS[index].min || width > RFI_COLUMN_WIDTH_LIMITS[index].max) || sheet.columnWidths.reduce((sum, width) => sum + width, 0) !== 100) errors.push(`${sheetLabel} column percentages are invalid or do not total 100%.`)
    if (!Array.isArray(sheet.rows) || sheet.rows.length > RFI_MAX_ROWS) { errors.push(`${sheetLabel} must contain 0–${RFI_MAX_ROWS} rows.`); return }
    const serials = new Set()
    sheet.rows.forEach((row, index) => {
    const label = `${sheetLabel} row ${index + 1}`
    if (!row || typeof row !== 'object') { errors.push(`${label} must be an object.`); return }
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) errors.push(`${label} id is missing or duplicated.`); else ids.add(row.id)
    if (row.position !== index) errors.push(`${label} position must be ${index}.`)
    if (row.serialOverride !== null && (typeof row.serialOverride !== 'string' || !row.serialOverride.trim() || row.serialOverride !== row.serialOverride.trim() || row.serialOverride.length > 40 || [...row.serialOverride].some((c) => c.codePointAt(0) < 32))) errors.push(`${label} custom serial must contain 1–40 trimmed visible characters or be null.`)
    const serial = normalizeRfiSerial(displayedRfiSerial(row)); if (!serial || serials.has(serial)) errors.push(`${label} displayed serial is blank or duplicated.`); serials.add(serial)
    if (Object.keys(row).some((key) => !['id', 'serialOverride', 'position', 'createdAt', 'updatedAt', 'cells'].includes(key))) errors.push(`${label} contains unsupported fields.`)
    for (const key of ['createdAt', 'updatedAt']) if (!Number.isFinite(Date.parse(row[key]))) errors.push(`${label} ${key} is invalid.`)
    if (!row.cells || typeof row.cells !== 'object' || Object.keys(row.cells).some((key) => !RFI_CELL_KEYS.includes(key)) || RFI_CELL_KEYS.some((key) => !row.cells[key])) { errors.push(`${label} cells must contain inquiry and response.`); return }
    let images = 0
    for (const cellKey of RFI_CELL_KEYS) {
      const cell = row.cells[cellKey]
      const cellLabel = `${label} ${cellKey}`
      if (!cell || !Array.isArray(cell.blocks)) { errors.push(`${cellLabel} blocks are invalid.`); continue }
      if (Object.keys(cell).some((key) => key !== 'blocks')) errors.push(`${cellLabel} contains unsupported fields.`)
      let bytes = 0
      for (const block of cell.blocks) {
      if (block?.type === 'text') {
        if (Object.keys(block).some((key) => !['type', 'richText'].includes(key))) errors.push(`${cellLabel} text block contains unsupported fields.`)
        validateRichDocument(block.richText, cellLabel, errors)
        try { bytes += new TextEncoder().encode(JSON.stringify(block.richText)).byteLength } catch { bytes = Infinity }
      } else if (block?.type === 'image') {
        if (Object.keys(block).some((key) => !['type', 'imageId', 'displayWidth', 'alignment', 'annotations'].includes(key))) errors.push(`${cellLabel} image block contains unsupported fields.`)
        images++
        if (typeof block.imageId !== 'string' || !block.imageId) errors.push(`${cellLabel} image id is invalid.`)
        if (imagesSeen.has(block.imageId)) errors.push(`${label} image is referenced more than once.`); imagesSeen.add(block.imageId)
        if (!Number.isFinite(block.displayWidth) || block.displayWidth < RFI_IMAGE_WIDTH_MIN || block.displayWidth > RFI_IMAGE_WIDTH_MAX) errors.push(`${cellLabel} image width is invalid.`)
        if (block.alignment !== undefined && !['left', 'center', 'right'].includes(block.alignment)) errors.push(`${cellLabel} image alignment is invalid.`)
        if (!Array.isArray(block.annotations)) errors.push(`${cellLabel} image annotations are invalid.`)
        else { const annotationIds = new Set(); block.annotations.forEach((a, i) => { validateAnnotation(a, `${cellLabel} annotation ${i + 1}`, errors); if (annotationIds.has(a?.id)) errors.push(`${cellLabel} has duplicate annotation IDs.`); annotationIds.add(a?.id) }) }
      } else if (block?.type === 'table') {
        if (Object.keys(block).some((key) => !['type', 'rows', 'displayWidth'].includes(key))) errors.push(`${cellLabel} table block contains unsupported fields.`)
        if (!Number.isFinite(block.displayWidth) || block.displayWidth < 40 || block.displayWidth > 100) errors.push(`${cellLabel} pasted table width must be between 40 and 100 percent.`)
        validateRfiTableRows(block.rows, cellLabel, errors)
        try { bytes += new TextEncoder().encode(JSON.stringify(block.rows)).byteLength } catch { bytes = Infinity }
      } else errors.push(`${cellLabel} contains an unsupported block.`)
      }
      if (bytes > RFI_TEXT_MAX_BYTES_PER_CELL) errors.push(`${cellLabel} text exceeds ${RFI_TEXT_MAX_BYTES_PER_CELL} bytes in total.`)
    }
    if (images > RFI_MAX_IMAGES_PER_ROW) errors.push(`${label} exceeds ${RFI_MAX_IMAGES_PER_ROW} images.`)
    })
  })
  return errors
}

/** Losslessly move schema-1 cells into the new single rich inquiry cell. */
export function migrateRfiDocumentV1(document) {
  if (!document || document.schemaVersion !== 1) throw new Error('Expected an RFI schema-version-1 document.')
  const rows = document.rows.map((row) => {
    const blocks = []
    const headings = { issue: 'Issue / Technical discrepancy', details: 'Supporting details / references', inquiry: 'Inquiry / proposed action' }
    for (const key of ['issue', 'details', 'inquiry']) {
      const source = row.cells?.[key]?.blocks ?? []
      const hasContent = source.some((block) => block.type === 'image'
        || (block.type === 'text' && block.richText?.content?.some((paragraph) => paragraph.content?.some((node) => typeof node.text === 'string' && node.text.length > 0))))
      if (!hasContent) continue
      blocks.push({ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${headings[key]}:`, marks: [{ type: 'bold' }] }] }] } })
      // Once a section has content, retain its full block sequence including
      // intentional empty paragraphs adjacent to images or text.
      blocks.push(...structuredClone(source))
    }
    const oldRef = String(row.ref ?? '')
    const generated = /^RFI-(\d+)$/i.exec(oldRef)
    return { id: row.id, position: row.position, createdAt: row.createdAt, updatedAt: row.updatedAt,
      serialOverride: generated ? null : oldRef.trim(), cells: { inquiry: { blocks: blocks.length ? blocks : createEmptyRfiCell().blocks } } }
  })
  // Legacy references can be custom RFI-### values; ensure every displayed
  // serial is unique by making a collision-causing automatic serial explicit.
  const used = new Set()
  for (const row of rows) {
    const normalized = normalizeRfiSerial(displayedRfiSerial(row))
    if (used.has(normalized)) {
      let n = rows.length + 1
      while (used.has(normalizeRfiSerial(String(n)))) n++
      row.serialOverride = String(n)
      used.add(normalizeRfiSerial(row.serialOverride))
    } else used.add(normalized)
  }
  return { projectId: document.projectId, schemaVersion: 2, revision: document.revision, rows, updatedAt: document.updatedAt }
}

export function validateRfiDocumentV1(document, expectedProjectId = document?.projectId) {
  const errors = []
  if (!document || typeof document !== 'object' || Array.isArray(document)) return ['Legacy RFI document must be an object.']
  if (document.schemaVersion !== 1 || document.projectId !== expectedProjectId || typeof document.projectId !== 'string') errors.push('Legacy RFI document identity or schemaVersion is invalid.')
  if (!Number.isInteger(document.revision) || document.revision < 0 || !Number.isInteger(document.nextRefNumber) || document.nextRefNumber < 1) errors.push('Legacy RFI revision or nextRefNumber is invalid.')
  if (!Number.isFinite(Date.parse(document.updatedAt)) || !Array.isArray(document.rows) || document.rows.length > RFI_MAX_ROWS) errors.push('Legacy RFI timestamps or rows are invalid.')
  if (Object.keys(document).some((key) => !['projectId', 'schemaVersion', 'revision', 'nextRefNumber', 'updatedAt', 'rows'].includes(key))) errors.push('Legacy RFI document contains unsupported fields.')
  for (const [index, row] of (document.rows ?? []).entries()) {
    if (!row || typeof row !== 'object' || Object.keys(row).some((key) => !['id', 'ref', 'position', 'createdAt', 'updatedAt', 'cells'].includes(key))) { errors.push(`Legacy RFI row ${index + 1} has unsupported fields.`); continue }
    if (!row.cells || Object.keys(row.cells).some((key) => !['issue', 'details', 'inquiry'].includes(key)) || ['issue', 'details', 'inquiry'].some((key) => !row.cells[key])) { errors.push(`Legacy RFI row ${index + 1} cells are invalid.`); continue }
    for (const key of ['issue', 'details', 'inquiry']) {
      const cell = row.cells[key]
      if (!cell || !Array.isArray(cell.blocks) || Object.keys(cell).some((field) => field !== 'blocks')) { errors.push(`Legacy RFI row ${index + 1} ${key} cell is invalid.`); continue }
    }
  }
  if (!errors.length) errors.push(...validateRfiDocumentV2(migrateRfiDocumentV1(document), expectedProjectId))
  return errors
}

export function migrateRfiDocumentV2(document) {
  if (!document || document.schemaVersion !== 2) throw new Error('Expected an RFI schema-version-2 document.')
  const converted = {
    projectId: document.projectId,
    schemaVersion: 3,
    revision: document.revision,
    columnWidths: [...RFI_SCHEMA_3_DEFAULT_COLUMN_WIDTHS],
    rows: document.rows.map((row) => ({ ...structuredClone(row), clientResponse: '' })),
    updatedAt: document.updatedAt,
  }
  return converted
}

export function validateRfiDocumentV2(document, expectedProjectId = document?.projectId) {
  if (!document || typeof document !== 'object' || document.schemaVersion !== 2) return ['Legacy RFI schema-version-2 document is invalid.']
  if (Object.keys(document).some((key) => !['projectId', 'schemaVersion', 'revision', 'rows', 'updatedAt'].includes(key))) return ['Legacy RFI schema-version-2 document contains unsupported fields.']
  if (document.rows?.some((row) => Object.hasOwn(row ?? {}, 'clientResponse'))) return ['Legacy RFI schema-version-2 row contains unsupported fields.']
  return validateRfiDocumentV5(migrateRfiDocumentV4(migrateRfiDocumentV3(migrateRfiDocumentV2(document))), expectedProjectId)
}

export function migrateRfiDocumentV3(document) {
  if (!document || document.schemaVersion !== 3) throw new Error('Expected an RFI schema-version-3 document.')
  const oldWidths = Array.isArray(document.columnWidths) && document.columnWidths.length === 3 ? document.columnWidths : RFI_SCHEMA_3_DEFAULT_COLUMN_WIDTHS
  const total = oldWidths.reduce((sum, width) => sum + (Number.isFinite(width) && width > 0 ? width : 0), 0)
  const proportions = total > 0 ? oldWidths.map((width) => Math.round(width / total * 100)) : [...RFI_DEFAULT_COLUMN_WIDTHS]
  const columnWidths = normalizeRfiColumnWidths(proportions)
  return {
    projectId: document.projectId,
    schemaVersion: 4,
    revision: document.revision,
    columnWidths,
    rows: document.rows.map((row) => ({
      ...structuredClone(row),
      cells: { inquiry: { blocks: row.cells.inquiry.blocks.map((block) => block.type === 'table' && block.displayWidth === undefined ? { ...block, displayWidth: 100 } : block) } },
    })),
    updatedAt: document.updatedAt,
  }
}

function responseTextCell(value) {
  const content = String(value ?? '').split(/\r\n|\r|\n/).map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }))
  return { blocks: [{ type: 'text', richText: { type: 'doc', content: content.length ? content : [{ type: 'paragraph', content: [] }] } }] }
}

export function migrateRfiDocumentV4(document) {
  if (!document || document.schemaVersion !== 4) throw new Error('Expected an RFI schema-version-4 document.')
  return {
    projectId: document.projectId,
    schemaVersion: 5,
    revision: document.revision,
    columnWidths: [...document.columnWidths],
    headers: { ...RFI_DEFAULT_HEADERS },
    rows: document.rows.map((row) => {
      const { clientResponse, ...fields } = structuredClone(row)
      return { ...fields, cells: { inquiry: row.cells.inquiry, response: responseTextCell(clientResponse) } }
    }),
    updatedAt: document.updatedAt,
  }
}

export function migrateRfiDocumentV5(document) {
  if (!document || document.schemaVersion !== 5) throw new Error('Expected an RFI schema-version-5 document.')
  return {
    projectId: document.projectId,
    schemaVersion: 6,
    revision: document.revision,
    sheets: [{ id: createId(), name: RFI_DEFAULT_SHEET_NAME, position: 0, columnWidths: [...document.columnWidths], headers: { ...document.headers }, rows: structuredClone(document.rows) }],
    updatedAt: document.updatedAt,
  }
}

export function validateRfiDocumentV5(document, expectedProjectId = document?.projectId) {
  if (!document || typeof document !== 'object' || document.schemaVersion !== 5) return ['Legacy RFI schema-version-5 document is invalid.']
  if (Object.keys(document).some((key) => !['projectId', 'schemaVersion', 'revision', 'columnWidths', 'headers', 'rows', 'updatedAt'].includes(key))) return ['Legacy RFI schema-version-5 document contains unsupported fields.']
  const migrated = migrateRfiDocumentV5(document)
  return validateRfiDocument({ ...migrated, sheets: migrated.sheets.map((sheet) => ({ ...sheet, id: 'legacy-validation-sheet' })) }, expectedProjectId)
}

export function validateRfiDocumentV4(document, expectedProjectId = document?.projectId) {
  if (!document || typeof document !== 'object' || document.schemaVersion !== 4) return ['Legacy RFI schema-version-4 document is invalid.']
  if (Object.keys(document).some((key) => !['projectId', 'schemaVersion', 'revision', 'columnWidths', 'rows', 'updatedAt'].includes(key))) return ['Legacy RFI schema-version-4 document contains unsupported fields.']
  if (document.rows?.some((row) => !row || typeof row.clientResponse !== 'string' || row.clientResponse.length > RFI_RESPONSE_MAX_CHARACTERS || !row.cells?.inquiry || Object.keys(row.cells).some((key) => key !== 'inquiry'))) return ['Legacy RFI schema-version-4 rows are invalid.']
  return validateRfiDocumentV5(migrateRfiDocumentV4(document), expectedProjectId)
}

export function normalizeRfiHeaders(headers) {
  const next = { ...RFI_DEFAULT_HEADERS }
  for (const key of ['inquiry', 'response']) {
    const value = String(headers?.[key] ?? '').trim()
    if (!value || value.length > 100) throw new Error('Column headers must contain 1–100 characters.')
    next[key] = value
  }
  return next
}

export function validateRfiDocumentV3(document, expectedProjectId = document?.projectId) {
  if (!document || typeof document !== 'object' || document.schemaVersion !== 3) return ['Legacy RFI schema-version-3 document is invalid.']
  if (Object.keys(document).some((key) => !['projectId', 'schemaVersion', 'revision', 'columnWidths', 'rows', 'updatedAt'].includes(key))) return ['Legacy RFI schema-version-3 document contains unsupported fields.']
  if (!Array.isArray(document.columnWidths) || document.columnWidths.length !== 3 || document.columnWidths.some((width, index) => !Number.isInteger(width) || width < RFI_SCHEMA_3_COLUMN_WIDTH_LIMITS[index].min || width > RFI_SCHEMA_3_COLUMN_WIDTH_LIMITS[index].max)) return ['Legacy RFI schema-version-3 column widths are invalid.']
  return validateRfiDocumentV5(migrateRfiDocumentV4(migrateRfiDocumentV3(document)), expectedProjectId)
}

export function collectRfiImageIds(document) { return getAllRfiRows(document).flatMap((row) => RFI_CELL_KEYS.flatMap((key) => (row.cells?.[key]?.blocks ?? []).filter((block) => block.type === 'image').map((block) => block.imageId))) }
function extractRichDocumentText(document) { return (document?.content ?? []).map((paragraph) => (paragraph.content ?? []).map((node) => node.text ?? '').join('')).join('\n') }
export function extractRfiCellPlainText(cell) {
  return (cell?.blocks ?? []).flatMap((block) => {
    if (block.type === 'text') return [extractRichDocumentText(block.richText)]
    if (block.type === 'table') return block.rows.map((row) => row.map(extractRichDocumentText).join('\t')).join('\n')
    return []
  }).join('\n')
}
export function extractRfiPlainText(document) { return getAllRfiRows(document).flatMap((row) => RFI_CELL_KEYS.map((key) => extractRfiCellPlainText(row.cells?.[key]))).filter(Boolean).join('\n') }
