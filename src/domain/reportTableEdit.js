import { BOQ_CODE_LIMIT, DESCRIPTION_LIMIT, FILL_CELL_LIMIT, ROW_LIMIT, REMARK_LIMIT, UNIT_LIMIT } from './constants.js'
import { normalizeBoqCode, normalizeText, createBlankRow, createId } from './normalization.js'
import { normalizeReportDescription } from './reportDescriptions.js'
import { normalizeReportRemark } from './reportRemarks.js'
import { applyParsedEdit, parseEdit } from '../features/cost-grid/gridEdit.js'
import { parseClipboardText } from '../features/cost-grid/clipboard.js'

export const REPORT_EDITABLE_KEYS = new Set(['sheetNumber', 'boqCode', 'description', 'boqQty', 'unit', 'remark'])

const rowGroup = (sheet, code) => sheet.data.rows.filter((row) => normalizeBoqCode(row.boqCode) === code)

function editableValue(key, value) {
  const text = String(value ?? '')
  if (key === 'sheetNumber') return normalizeText(text)
  if (key === 'boqCode') {
    const parsed = parseEdit('boqCode', text)
    if (parsed.error) throw new Error(parsed.error)
    return parsed.value
  }
  if (key === 'description') {
    const result = normalizeReportDescription(text)
    if (result.length > DESCRIPTION_LIMIT) throw new Error(`Description must be ${DESCRIPTION_LIMIT} characters or fewer.`)
    return result
  }
  if (key === 'remark') {
    const result = normalizeReportRemark(text)
    if (result.length > REMARK_LIMIT) throw new Error(`Remark must be ${REMARK_LIMIT} characters or fewer.`)
    return result
  }
  if (key === 'unit') {
    const parsed = parseEdit('unit', text)
    if (parsed.error) throw new Error(parsed.error)
    return parsed.value
  }
  if (key === 'boqQty') {
    const parsed = parseEdit('boqQty', text)
    if (parsed.error) throw new Error(parsed.error)
    return parsed
  }
  throw new Error(`Column ${key} cannot be edited in the Project Summary.`)
}

/** Build a complete, validated edit operation. Nothing is mutated until the caller commits it. */
export function planReportTablePaste({ text, matrix, rows, columns, startRow, startColumn, sheets, unassignedItems = [] }) {
  const values = matrix ?? parseClipboardText(text)
  if (!values.length) throw new Error('The pasted range is empty.')
  const cellCount = values.reduce((sum, row) => sum + row.length, 0)
  if (cellCount > FILL_CELL_LIMIT) throw new Error(`A paste cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`)
  if (startColumn + Math.max(...values.map((row) => row.length)) > columns.length) throw new Error('The pasted range extends beyond the last Report column.')
  const targetRows = [...rows]
  const newCount = Math.max(0, startRow + values.length - targetRows.length)
  if (unassignedItems.reduce((sum, item) => sum + item.rows.length, 0) + newCount > ROW_LIMIT) throw new Error(`The unassigned list cannot exceed ${ROW_LIMIT.toLocaleString()} resource rows.`)

  const drafts = new Map()
  const getDraft = (targetIndex) => {
    const row = targetRows[targetIndex]
    if (!row) {
      const id = createId(), resource = createBlankRow()
      const item = { id, boqCode: '', description: '', remark: '', rows: [resource], attachmentSheetId: null, attachmentCode: '' }
      const draft = { id, source: null, sheetId: null, item, isNew: true }
      drafts.set(`new:${id}`, draft)
      targetRows[targetIndex] = { id: `unassigned:${id}`, unassignedId: id, sheetId: 'unassigned', boqCode: '', sheet: 'Unassigned' }
      return draft
    }
    if (row.unassignedId && drafts.has(`new:${row.unassignedId}`)) return drafts.get(`new:${row.unassignedId}`)
    const key = row.unassignedId ? `unassigned:${row.unassignedId}` : row.sourceItemId ? `import:${row.sourceItemId}` : `${row.sheetId}:${normalizeBoqCode(row.boqCode)}`
    if (drafts.has(key)) return drafts.get(key)
    if (row.unassignedId) {
      const item = unassignedItems.find((candidate) => candidate.id === row.unassignedId)
      if (!item) throw new Error('An unassigned item changed before the paste could be applied.')
      const draft = { id: item.id, sourceItemId: item.sourceItemId ?? null, source: { kind: 'unassigned', item }, sheetId: null, item: structuredClone(item) }
      drafts.set(key, draft)
      return draft
    }
    const sheet = sheets.find((candidate) => candidate.id === row.sheetId)
    if (!sheet) throw new Error('A worksheet changed before the paste could be applied.')
    const code = normalizeBoqCode(row.boqCode)
    const sourceRows = row.sourceItemId ? sheet.data.rows.filter((item) => item.sourceItemId === row.sourceItemId) : rowGroup(sheet, code).filter((item) => !item.sourceItemId)
    if (!sourceRows.length) throw new Error(`BQ item ${code || '(unassigned)'} no longer exists on ${sheet.name}.`)
    const sourceItemId = sourceRows[0]?.sourceItemId
    const itemText = sourceItemId ? sheet.data.reportItemText?.[sourceItemId] : null
    const draft = { id: null, sourceItemId, source: { kind: 'sheet', sheet, code, rows: sourceRows }, sheetId: sheet.id, item: { boqCode: code, description: itemText?.description ?? sheet.data.reportDescriptions?.[code] ?? '', remark: itemText?.remark ?? sheet.data.reportRemarks?.[code] ?? '', ...(sourceItemId ? { sourceItemId } : {}), rows: structuredClone(sourceRows), attachmentSheetId: sheet.id, attachmentCode: code } }
    drafts.set(key, draft)
    return draft
  }

  values.forEach((line, rowOffset) => line.forEach((value, columnOffset) => {
    const column = columns[startColumn + columnOffset]
    if (!REPORT_EDITABLE_KEYS.has(column.key)) throw new Error(`${column.label} is calculated or read-only and cannot be pasted.`)
    const draft = getDraft(startRow + rowOffset)
    const parsed = editableValue(column.key, value)
    if (column.key === 'sheetNumber') {
      draft.destinationSheetName = parsed
    } else if (column.key === 'description' || column.key === 'remark') draft.item[column.key] = parsed
    else if (column.key === 'boqQty') {
      for (const row of draft.item.rows) applyParsedEdit(row, column.key, parsed)
    } else {
      if (column.key === 'boqCode') draft.item.boqCode = parsed
      for (const row of draft.item.rows) row[column.key] = parsed
    }
  }))

  const nextSheets = new Map(sheets.map((sheet) => [sheet.id, structuredClone(sheet)]))
  const workingRows = new Map(sheets.map((sheet) => [sheet.id, [...sheet.data.rows]]))
  const sourcePositions = new Map()
  let nextUnassigned = structuredClone(unassignedItems)
  const moves = []
  // Vacate every edited worksheet item before resolving destinations. This allows
  // multi-row pastes to move items between sheets without order-dependent clashes.
  for (const draft of drafts.values()) {
    if (draft.source?.kind !== 'sheet') continue
    const rows = workingRows.get(draft.source.sheet.id)
    const sourceIds = new Set(draft.source.rows.map((row) => row.id))
    const positions = []
    rows.forEach((row, index) => { if (sourceIds.has(row.id)) { positions.push(index); rows[index] = null } })
    sourcePositions.set(draft, positions)
    const data = nextSheets.get(draft.source.sheet.id).data
    if (draft.sourceItemId) { if (data.reportItemText) delete data.reportItemText[draft.sourceItemId] }
    else { delete data.reportDescriptions?.[draft.source.code]; delete data.reportRemarks?.[draft.source.code] }
  }
  for (const draft of drafts.values()) {
    const item = draft.item
    if (item.boqCode.length > BOQ_CODE_LIMIT || item.rows.some((row) => row.unit.length > UNIT_LIMIT)) throw new Error('The BQ Code or Unit exceeds its allowed length.')
    const sourceVisibleRow = targetRows.find((row) => row.unassignedId === draft.id || (draft.source?.kind === 'sheet' && row.sheetId === draft.source.sheet.id && (draft.sourceItemId ? row.sourceItemId === draft.sourceItemId : !row.sourceItemId && normalizeBoqCode(row.boqCode) === draft.source.code)))
    const sheetValue = draft.destinationSheetName ?? (sourceVisibleRow?.unassignedId ? '' : sourceVisibleRow?.sheet)
    const desiredName = normalizeText(sheetValue)
    const destination = desiredName ? sheets.find((sheet) => normalizeText(sheet.name).toLocaleLowerCase() === desiredName.toLocaleLowerCase()) : null
    if (desiredName && !destination) throw new Error(`Sheet "${desiredName}" does not exist in this project.`)
    const sourceSheet = draft.source?.kind === 'sheet' ? draft.source.sheet : null

    if (!destination) {
      if (!draft.id) draft.id = createId()
      item.id = draft.id
      item.boqCode = normalizeBoqCode(item.boqCode)
      item.attachmentSheetId ??= sourceSheet?.id ?? draft.source?.item.attachmentSheetId ?? null
      item.attachmentCode ||= sourceSheet ? draft.source.code : draft.source?.item.attachmentCode ?? ''
      if (draft.source?.kind === 'unassigned') nextUnassigned = nextUnassigned.filter((entry) => entry.id !== draft.id)
      nextUnassigned.push(item)
      continue
    }

    const code = normalizeBoqCode(item.boqCode)
    if (!code) throw new Error('Enter a BQ Code before assigning an item to a sheet.')
    const target = nextSheets.get(destination.id)
    const destinationRows = workingRows.get(destination.id)
    const sameGroup = sourceSheet?.id === destination.id && (draft.sourceItemId ? draft.sourceItemId === item.sourceItemId : draft.source.code === code)
    if (destinationRows.some((row) => row && !row.sourceItemId && normalizeBoqCode(row.boqCode) === code) && !sameGroup) throw new Error(`BQ Code ${code} already exists on sheet "${destination.name}".`)
    if (draft.source?.kind === 'unassigned') nextUnassigned = nextUnassigned.filter((entry) => entry.id !== draft.id)
    const sourceItemId = draft.sourceItemId ?? item.sourceItemId ?? null
    for (const row of item.rows) { row.boqCode = code; if (sourceItemId) row.sourceItemId = sourceItemId }
    if (sourceSheet?.id === destination.id) {
      const positions = sourcePositions.get(draft) ?? []
      item.rows.forEach((row, index) => {
        const position = positions[index]
        if (position === undefined) destinationRows.push(row)
        else destinationRows[position] = row
      })
    } else destinationRows.push(...item.rows)
    if (sourceItemId) {
      target.data.reportItemText ??= {}
      if (item.description || item.remark) target.data.reportItemText[sourceItemId] = { description: item.description, remark: item.remark }
      else delete target.data.reportItemText[sourceItemId]
    } else {
      target.data.reportDescriptions ??= {}
      target.data.reportRemarks ??= {}
      if (item.description) target.data.reportDescriptions[code] = item.description
      else delete target.data.reportDescriptions[code]
      if (item.remark) target.data.reportRemarks[code] = item.remark
      else delete target.data.reportRemarks[code]
    }
    if (item.attachmentSheetId && (item.attachmentSheetId !== destination.id || normalizeBoqCode(item.attachmentCode) !== code)) moves.push({ fromSheetId: item.attachmentSheetId, fromCode: item.attachmentCode, toSheetId: destination.id, toCode: code, rowIds: item.rows.map((row) => row.id) })
  }

  for (const sheet of nextSheets.values()) {
    sheet.data.rows = workingRows.get(sheet.id).filter(Boolean)
    if (sheet.data.rows.length > ROW_LIMIT) throw new Error(`Sheet "${sheet.name}" would exceed ${ROW_LIMIT.toLocaleString()} rows.`)
  }
  return { sheets: [...nextSheets.values()], unassignedItems: nextUnassigned, attachmentMoves: moves, editedItemCount: drafts.size }
}
