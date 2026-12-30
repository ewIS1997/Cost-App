import { DEFAULT_FILTER } from './constants.js'
import { parseNumeric } from './normalization.js'

const NUMERIC_FIELDS = new Set(['totalQuantity', 'averageCost', 'unitCost', 'totalCost'])
const FILTER_FIELDS = new Set(['name', 'unit', ...NUMERIC_FIELDS])
export const COST_SHEET_FILTER_COLUMNS = Object.freeze({
  material: [
    { key: 'name', label: 'Resource name', numeric: false },
    { key: 'unit', label: 'Unit', numeric: false },
    { key: 'totalQuantity', label: 'Total Quantity', numeric: true },
    { key: 'averageCost', label: 'Average Cost', numeric: true },
    { key: 'totalCost', label: 'Total Cost', numeric: true },
  ],
  fabrication: [
    { key: 'name', label: 'Resource name', numeric: false },
    { key: 'unit', label: 'Unit', numeric: false },
    { key: 'totalQuantity', label: 'Total Quantity', numeric: true },
    { key: 'unitCost', label: 'Unit Cost', numeric: true },
    { key: 'totalCost', label: 'Total Cost', numeric: true },
  ],
})

export function getCostSheetFilterValue(row, key) {
  return key === 'name' ? row?.name ?? '' : row?.[key] ?? null
}

export function normalizeCostSheetFilters(filters = {}) {
  return Object.fromEntries(Object.entries(filters)
    .filter(([key, filter]) => FILTER_FIELDS.has(key) && filter && typeof filter === 'object')
    .map(([key, filter]) => [key, {
      ...DEFAULT_FILTER,
      ...filter,
      selected: filter.selected === null || filter.selected === undefined ? null : Array.isArray(filter.selected) ? [...filter.selected] : null,
      min: filter.min ?? '',
      max: filter.max ?? '',
    }]))
}

function parseBound(value) {
  if (value === '' || value === null || value === undefined) return { value: null, error: '' }
  const result = parseNumeric(value)
  return result.error || result.value === null || !Number.isFinite(result.value)
    ? { value: null, error: 'Enter a finite number.' }
    : { value: result.value, error: '' }
}

export function validateCostSheetFilter(filter, numeric = false) {
  if (!numeric) return { valid: true, value: { ...DEFAULT_FILTER, ...filter, min: '', max: '' } }
  const min = parseBound(filter?.min)
  const max = parseBound(filter?.max)
  if (min.error || max.error) return { valid: false, error: min.error || max.error }
  if (min.value !== null && max.value !== null && min.value > max.value) return { valid: false, error: 'Minimum must not exceed maximum.' }
  return { valid: true, value: { ...DEFAULT_FILTER, ...filter, min: min.value ?? '', max: max.value ?? '' } }
}

function isBlank(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

function conditionMatches(value, filter, numeric) {
  const condition = filter.condition
  if (!condition) return true
  if (condition === 'isBlank') return isBlank(value)
  if (condition === 'isNotBlank') return !isBlank(value)
  if (isBlank(value)) return false

  const actualText = String(value).toLocaleLowerCase()
  const targetText = String(filter.conditionValue ?? '').toLocaleLowerCase()
  if (condition === 'contains') return actualText.includes(targetText)
  if (condition === 'notContains') return !actualText.includes(targetText)
  if (condition === 'startsWith') return actualText.startsWith(targetText)
  if (condition === 'endsWith') return actualText.endsWith(targetText)
  if (condition === 'equals' || condition === 'notEquals') {
    const equal = numeric
      ? Number.isFinite(Number(value)) && !parseBound(filter.conditionValue).error && Number(value) === parseBound(filter.conditionValue).value
      : actualText === targetText
    return condition === 'notEquals' ? !equal : equal
  }
  if (!numeric) return false

  const actual = Number(value)
  const first = parseBound(filter.conditionValue)
  if (!Number.isFinite(actual) || first.error || first.value === null) return false
  if (condition === 'between') {
    const second = parseBound(filter.conditionValue2)
    if (second.error || second.value === null) return false
    const low = Math.min(first.value, second.value)
    const high = Math.max(first.value, second.value)
    return actual >= low && actual <= high
  }
  if (condition === 'gt') return actual > first.value
  if (condition === 'gte') return actual >= first.value
  if (condition === 'lt') return actual < first.value
  if (condition === 'lte') return actual <= first.value
  return false
}

export function costSheetFilterIsActive(filters = {}) {
  return Object.values(normalizeCostSheetFilters(filters)).some((filter) => (
    String(filter.search ?? '').trim()
    || Array.isArray(filter.selected)
    || filter.condition
    || (filter.min !== '' && filter.min !== null)
    || (filter.max !== '' && filter.max !== null)
  ))
}

function matchesFilter(row, key, filter) {
  const numeric = NUMERIC_FIELDS.has(key)
  const value = getCostSheetFilterValue(row, key)
  const search = String(filter.search ?? '').trim().toLocaleLowerCase()
  if (search && !String(value ?? '').toLocaleLowerCase().includes(search)) return false
  if (Array.isArray(filter.selected) && !filter.selected.includes(String(value ?? ''))) return false
  if (!conditionMatches(value, filter, numeric)) return false

  if (numeric && (filter.min !== '' && filter.min !== null || filter.max !== '' && filter.max !== null)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false
    const min = parseBound(filter.min)
    const max = parseBound(filter.max)
    if (min.error || max.error) return false
    if (min.value !== null && value < min.value) return false
    if (max.value !== null && value > max.value) return false
  }
  return true
}

export function applyCostSheetFilters(rows = [], filters = {}) {
  const active = normalizeCostSheetFilters(filters)
  return rows.filter((row) => Object.entries(active).every(([key, filter]) => matchesFilter(row, key, filter)))
}

export function costSheetAvailableRows(rows = [], filters = {}, excludedKey) {
  return applyCostSheetFilters(rows, Object.fromEntries(Object.entries(filters).filter(([key]) => key !== excludedKey)))
}
