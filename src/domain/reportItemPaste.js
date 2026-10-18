import { BOQ_CODE_LIMIT, DESCRIPTION_LIMIT, FILL_CELL_LIMIT, ROW_LIMIT, UNIT_LIMIT } from './constants.js'
import { normalizeBoqCode, normalizeText, parseNumeric } from './normalization.js'
import { normalizeReportDescription } from './reportDescriptions.js'
import { parseClipboardText } from '../features/cost-grid/clipboard.js'

const normalizeHeader = (value) => String(value ?? '').trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
const headerAliases = new Map([
  ['sheet', 'sheet'], ['sheetname', 'sheet'], ['sheetnumber', 'sheet'],
  ['boqcode', 'boqCode'], ['bqcode', 'boqCode'],
  ['description', 'description'], ['boqdescription', 'description'], ['bqdescription', 'description'],
  ['boqqty', 'boqQty'], ['boqquantity', 'boqQty'], ['bqqty', 'boqQty'], ['bqquantity', 'boqQty'], ['quantity', 'boqQty'],
  ['unit', 'unit'],
])
const requiredFields = ['sheet', 'boqCode', 'description', 'boqQty']

const emptyResult = (message) => ({ items: [], errors: [message] })

export function parseReportItemPaste(text, sheets = []) {
  if (!String(text ?? '').trim()) return emptyResult('Paste rows with a header row: Sheet, BQ Code, Description, BQ Quantity, Unit.')

  let matrix
  try { matrix = parseClipboardText(text) }
  catch (error) { return emptyResult(`Could not read the pasted Excel range: ${error.message}`) }
  if (!matrix.length) return emptyResult('The pasted range is empty.')
  const cellCount = matrix.reduce((count, row) => count + row.length, 0)
  if (cellCount > FILL_CELL_LIMIT * 2) return emptyResult(`The pasted range cannot exceed ${(FILL_CELL_LIMIT * 2).toLocaleString()} cells.`)

  const fieldIndexes = new Map()
  const errors = []
  matrix[0].forEach((header, index) => {
    const field = headerAliases.get(normalizeHeader(header))
    if (!field) return
    if (fieldIndexes.has(field)) errors.push(`Header row has more than one column for ${field}.`)
    else fieldIndexes.set(field, index)
  })
  const missing = requiredFields.filter((field) => !fieldIndexes.has(field))
  if (missing.length) return { items: [], errors: [...errors, `Header row is missing required column${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`] }

  const sheetsByName = new Map()
  for (const sheet of sheets) {
    const key = normalizeText(sheet.name).toLocaleLowerCase()
    const matches = sheetsByName.get(key) ?? []
    matches.push(sheet)
    sheetsByName.set(key, matches)
  }
  const existingCodes = new Map()
  const existingCounts = new Map()
  for (const sheet of sheets) {
    existingCounts.set(sheet.id, sheet.data?.rows?.length ?? 0)
    existingCodes.set(sheet.id, new Set((sheet.data?.rows ?? []).map((row) => normalizeBoqCode(row.boqCode)).filter(Boolean)))
  }
  const seenCodes = new Set()
  const pendingCounts = new Map()
  const items = []
  const minimumRowWidth = Math.max(...[...requiredFields].map((field) => fieldIndexes.get(field) + 1))

  for (let index = 1; index < matrix.length; index++) {
    const row = matrix[index]
    if (row.every((value) => !String(value ?? '').trim())) continue
    const excelRow = index + 1
    if (row.length < minimumRowWidth || row.length > matrix[0].length) errors.push(`Excel row ${excelRow} has ${row.length} columns; expected between ${minimumRowWidth} and ${matrix[0].length}.`)

    const rawSheetName = normalizeText(row[fieldIndexes.get('sheet')])
    const sheetMatches = sheetsByName.get(rawSheetName.toLocaleLowerCase()) ?? []
    if (rawSheetName && sheetMatches.length !== 1) errors.push(`Excel row ${excelRow}: sheet "${rawSheetName}" ${sheetMatches.length ? 'is ambiguous' : 'does not exist in this project'}.`)
    const sheet = sheetMatches.length === 1 ? sheetMatches[0] : null

    const boqCode = normalizeBoqCode(row[fieldIndexes.get('boqCode')])
    if (!boqCode) errors.push(`Excel row ${excelRow}: BQ Code is required.`)
    else if (boqCode.length > BOQ_CODE_LIMIT) errors.push(`Excel row ${excelRow}: BQ Code exceeds the ${BOQ_CODE_LIMIT}-character limit.`)

    const description = normalizeReportDescription(row[fieldIndexes.get('description')])
    if (description.length > DESCRIPTION_LIMIT) errors.push(`Excel row ${excelRow}: Description exceeds the ${DESCRIPTION_LIMIT}-character limit.`)

    const quantity = parseNumeric(row[fieldIndexes.get('boqQty')])
    if (quantity.error || quantity.value === null) errors.push(`Excel row ${excelRow}: BQ Quantity ${quantity.error || 'is required.'}`)

    const unit = normalizeText(fieldIndexes.has('unit') ? row[fieldIndexes.get('unit')] : '')
    if (unit.length > UNIT_LIMIT) errors.push(`Excel row ${excelRow}: Unit exceeds the ${UNIT_LIMIT}-character limit.`)

    if (sheet && boqCode) {
      const itemKey = `${sheet.id}\u0000${boqCode}`
      if (existingCodes.get(sheet.id)?.has(boqCode)) errors.push(`Excel row ${excelRow}: BQ Code ${boqCode} already exists on sheet "${sheet.name}".`)
      else if (seenCodes.has(itemKey)) errors.push(`Excel row ${excelRow}: BQ Code ${boqCode} is duplicated on sheet "${sheet.name}" in the pasted range.`)
      seenCodes.add(itemKey)
      pendingCounts.set(sheet.id, (pendingCounts.get(sheet.id) ?? 0) + 1)
      if (existingCounts.get(sheet.id) + pendingCounts.get(sheet.id) > ROW_LIMIT) errors.push(`Excel row ${excelRow}: sheet "${sheet.name}" would exceed the ${ROW_LIMIT.toLocaleString()}-row limit.`)
    }

    items.push({ sheetId: sheet?.id ?? null, sheetName: rawSheetName, boqCode, description, boqQty: quantity.value, unit, excelRow })
  }

  if (!items.length && !errors.length) errors.push('The pasted range contains a header but no item rows.')
  return { items, errors }
}
