import { BOQ_CODE_LIMIT, DESCRIPTION_LIMIT, FILL_CELL_LIMIT, ROW_LIMIT, UNIT_LIMIT } from './constants.js'
import { createBlankRow, createId, normalizeBoqCode, normalizeText, parseNumeric } from './normalization.js'
import { normalizeReportDescription, writeReportDescription } from './reportDescriptions.js'
import { assertCostDraft } from './costRevisions.js'
import { validateProject, validateWorksheet } from './validation.js'

/** @typedef {{id: string, boqCode: string, description: string, unit: string, boqQty: string}} BoqEntryDraftRow */
/** @typedef {{rowId: string, field: string, code: string, message: string}} BoqEntryIssue */
export const BOQ_ENTRY_COLUMNS = [
  { key: 'boqCode', label: 'BOQ Code' },
  { key: 'description', label: 'BOQ Description' },
  { key: 'unit', label: 'Unit' },
  { key: 'boqQty', label: 'BOQ QTY' },
]

/** @returns {BoqEntryDraftRow} */
export function createBoqEntryRow() {
  return { id: createId(), boqCode: '', description: '', unit: '', boqQty: '' }
}

export const isBlankBoqEntryRow = (row) => BOQ_ENTRY_COLUMNS.every(({ key }) => !String(row[key] ?? '').trim())

export function withTrailingBoqEntryRow(rows) {
  if (!rows.length) return [createBoqEntryRow()]
  return rows.length < ROW_LIMIT && !isBlankBoqEntryRow(rows.at(-1)) ? [...rows, createBoqEntryRow()] : rows
}

export function editBoqEntryCell(rows, rowId, field, value) {
  if (!BOQ_ENTRY_COLUMNS.some(({ key }) => key === field)) throw new Error('Unknown BOQ entry column.')
  return withTrailingBoqEntryRow(rows.map((row) => row.id === rowId ? { ...row, [field]: value } : row))
}

const headerKey = (value) => String(value).toLowerCase().replace(/[^a-z]/g, '')
const isHeaderRow = (row) => row.length === 4
  && headerKey(row[0]) === 'boqcode'
  && ['boqdescription', 'description'].includes(headerKey(row[1]))
  && headerKey(row[2]) === 'unit'
  && ['boqqty', 'boqquantity'].includes(headerKey(row[3]))

/** Overlay an already parsed clipboard matrix atomically; never mutate the input draft. */
export function pasteBoqEntryMatrix(rows, matrix, startRow, startColumn) {
  if (!Number.isInteger(startRow) || startRow < 0 || startRow >= rows.length
    || !Number.isInteger(startColumn) || startColumn < 0 || startColumn >= 4) throw new Error('Select a BOQ entry cell before pasting.')
  if (!Array.isArray(matrix) || !matrix.length || matrix.some((row) => !Array.isArray(row) || !row.length)) throw new Error('The pasted range is empty or invalid.')
  if (matrix.reduce((sum, row) => sum + row.length, 0) > FILL_CELL_LIMIT) throw new Error(`A paste cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`)
  if (matrix.some((row) => startColumn + row.length > 4)) throw new Error('The pasted range extends beyond BOQ QTY. Copy only the four content columns.')
  if (startRow + matrix.length > ROW_LIMIT) throw new Error(`The draft cannot exceed ${ROW_LIMIT.toLocaleString()} rows.`)
  if (startColumn === 0 && matrix.some(isHeaderRow)) throw new Error('Copy content rows only; the BOQ column headers are already provided.')
  const next = [...rows]
  while (next.length < startRow + matrix.length) next.push(createBoqEntryRow())
  matrix.forEach((line, offset) => {
    const row = { ...next[startRow + offset] }
    line.forEach((value, column) => { row[BOQ_ENTRY_COLUMNS[startColumn + column].key] = String(value ?? '') })
    next[startRow + offset] = row
  })
  return withTrailingBoqEntryRow(next)
}

/** Normalize project occupancy once, independent of resource-row multiplicity. */
export function indexProjectBoqCodes(sheets = [], unassignedItems = []) {
  const index = new Map()
  const add = (value, location) => {
    const code = normalizeBoqCode(value)
    if (!code) return
    if (!index.has(code)) index.set(code, new Set())
    index.get(code).add(location)
  }
  for (const sheet of sheets) for (const row of sheet.data.rows) add(row.boqCode, sheet.name)
  for (const item of unassignedItems) {
    add(item.boqCode, 'Unassigned')
    for (const row of item.rows ?? []) add(row.boqCode, 'Unassigned')
  }
  return index
}

/** Validate raw strings without changing the editable draft. */
export function validateBoqEntryDraft(rows, occupiedCodes = new Map()) {
  const items = []
  /** @type {BoqEntryIssue[]} */
  const issues = []
  const counts = new Map()
  const populated = rows.filter((row) => !isBlankBoqEntryRow(row))
  for (const row of populated) {
    const code = normalizeBoqCode(row.boqCode)
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  for (const row of populated) {
    const addIssue = (field, code, message) => issues.push({ rowId: row.id, field, code, message })
    const boqCode = normalizeBoqCode(row.boqCode)
    const description = normalizeReportDescription(row.description)
    const unit = normalizeText(row.unit)
    const quantity = parseNumeric(row.boqQty)
    if (!boqCode) addIssue('boqCode', 'required', 'BOQ Code is required.')
    if (boqCode.length > BOQ_CODE_LIMIT) addIssue('boqCode', 'length', `BOQ Code must be ${BOQ_CODE_LIMIT} characters or fewer.`)
    if (description.length > DESCRIPTION_LIMIT) addIssue('description', 'length', `Description must be ${DESCRIPTION_LIMIT} characters or fewer.`)
    if (unit.length > UNIT_LIMIT) addIssue('unit', 'length', `Unit must be ${UNIT_LIMIT} characters or fewer.`)
    if (quantity.error || quantity.value === null) addIssue('boqQty', 'quantity', quantity.error ?? 'BOQ QTY is required.')
    if (boqCode && counts.get(boqCode) > 1) addIssue('boqCode', 'duplicate', `BOQ code ${boqCode} is repeated in this draft. Correct it before adding items.`)
    if (boqCode && occupiedCodes.has(boqCode)) addIssue('boqCode', 'duplicate', `BOQ code ${boqCode} already exists in ${[...occupiedCodes.get(boqCode)].join(', ')}. Correct it before adding items.`)
    items.push({ draftRowId: row.id, boqCode, description, unit, boqQty: quantity.value })
  }
  return { items, issues }
}

/** Plan one append, retaining all existing rows, metadata and imported identities. */
export function planBoqEntryAppend({ project, sheets, rows, destinationSheetId }) {
  if (!project?.id) throw new Error('An active project is required.')
  assertCostDraft(project)
  const destination = sheets.find((sheet) => sheet.id === destinationSheetId && sheet.projectId === project.id)
  if (!destination) throw new Error('The destination worksheet no longer exists. Choose a Cost Load sheet.')
  if (rows.length > ROW_LIMIT) throw new Error(`The draft cannot exceed ${ROW_LIMIT.toLocaleString()} rows.`)
  const { items, issues } = validateBoqEntryDraft(rows, indexProjectBoqCodes(sheets, project.unassignedItems))
  if (issues.length) throw new Error(issues[0].message)
  if (!items.length) throw new Error('Enter at least one BOQ item.')
  if (destination.data.rows.length + items.length > ROW_LIMIT) throw new Error(`Worksheet "${destination.name}" would exceed ${ROW_LIMIT.toLocaleString()} rows.`)
  const nextSheet = structuredClone(destination)
  for (const item of items) {
    nextSheet.data.rows.push({ ...createBlankRow(), boqCode: item.boqCode, unit: item.unit, boqQty: item.boqQty })
    writeReportDescription(nextSheet.data, item.boqCode, item.description)
  }
  const nextSheets = sheets.map((sheet) => sheet.id === destination.id ? nextSheet : sheet)
  const errors = [...validateWorksheet(nextSheet.data), ...validateProject(project, nextSheets)]
  if (errors.length) throw new Error(errors[0])
  return { sheet: nextSheet, count: items.length }
}
