import { BOQ_COLUMN_FIELDS, columnLetterToNumber, columnNumberToLetter, normalizeBoqMapping } from './boqWorkbookParse.js'

export const DEFAULT_BOQ_MAPPING = Object.freeze(Object.fromEntries(BOQ_COLUMN_FIELDS.map((field) => [field.key, field.defaultValue])))

export function normalizeBoqColumn(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null
  return columnNumberToLetter(columnLetterToNumber(String(value)))
}

export function assignBoqColumn(mapping, fieldKey, column) {
  if (!BOQ_COLUMN_FIELDS.some((field) => field.key === fieldKey)) throw new Error('Choose a valid BOQ field before mapping a column.')
  const normalizedColumn = normalizeBoqColumn(column)
  const conflict = normalizedColumn === null ? null : Object.entries(mapping).find(([key, value]) => {
    if (key === fieldKey || !value) return false
    try { return normalizeBoqColumn(value) === normalizedColumn } catch { return false }
  })
  if (conflict) return { mapping, conflictField: BOQ_COLUMN_FIELDS.find((field) => field.key === conflict[0])?.label ?? conflict[0] }
  return { mapping: { ...mapping, [fieldKey]: normalizedColumn }, conflictField: null }
}

export function updateBoqMappingValue(mapping, fieldKey, value) {
  const raw = String(value ?? '').trim()
  if (!raw) return { mapping: { ...mapping, [fieldKey]: null }, conflictField: null }
  try { return assignBoqColumn(mapping, fieldKey, raw) }
  catch { return { mapping: { ...mapping, [fieldKey]: raw }, conflictField: null } }
}

export function linkBoqFieldToColumn(mapping, column, fieldKey) {
  const next = { ...mapping }
  const currentField = Object.entries(next).find(([, mappedColumn]) => mappedColumn === column)?.[0]
  if (!fieldKey) {
    if (currentField) next[currentField] = null
    return { mapping: next, conflictField: null }
  }
  const field = BOQ_COLUMN_FIELDS.find((candidate) => candidate.key === fieldKey)
  if (!field) return { mapping, conflictField: 'Choose a valid BOQ field.' }
  const assignedColumn = next[fieldKey]
  if (assignedColumn && assignedColumn !== column) return { mapping, conflictField: `${field.label} is already linked to column ${assignedColumn}.` }
  if (currentField) next[currentField] = null
  next[fieldKey] = column
  return { mapping: next, conflictField: null }
}

export function validateBoqColumnSelection(mapping) {
  return normalizeBoqMapping(mapping)
}

export function getBoqPreviewColumnCount(bounds, mapping) {
  const mappedColumnCount = Object.values(mapping).filter(Boolean).reduce((maximum, value) => {
    try { return Math.max(maximum, columnLetterToNumber(value)) } catch { return maximum }
  }, 7)
  return Math.min(16384, Math.max(bounds?.lastColumn ?? 0, mappedColumnCount))
}
