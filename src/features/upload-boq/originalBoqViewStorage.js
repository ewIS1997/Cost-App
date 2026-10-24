import { BOQ_ROW_FILTERS } from './boqWorksheetView.js'

export const ORIGINAL_BOQ_VIEW_VERSION = 1
export const ORIGINAL_BOQ_DEFAULT_ZOOM = 1

export function originalBoqViewStorageKey(projectId, worksheetIndex, workbookId = null) {
  if (!projectId || !Number.isSafeInteger(Number(worksheetIndex)) || Number(worksheetIndex) < 0) return null
  return `original-boq-view:v${ORIGINAL_BOQ_VIEW_VERSION}:${encodeURIComponent(String(projectId))}:${encodeURIComponent(String(workbookId ?? 'legacy'))}:${Number(worksheetIndex)}`
}

function validRange(range) {
  if (!range || !Number.isSafeInteger(range.first) || !Number.isSafeInteger(range.last) || range.first < 1 || range.last < range.first) return null
  return { first: range.first, last: range.last, label: range.first === range.last ? String(range.first) : `${range.first}:${range.last}` }
}

function validColumnFilters(filters) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) return {}
  const result = {}
  for (const [columnText, filter] of Object.entries(filters)) {
    const column = Number(columnText)
    if (!Number.isSafeInteger(column) || column < 1 || !filter || typeof filter !== 'object') continue
    const normalized = {}
    if (Array.isArray(filter.selected)) normalized.selected = filter.selected.filter((value) => typeof value === 'string')
    if (typeof filter.condition === 'string') normalized.condition = filter.condition
    if (typeof filter.conditionValue === 'string') normalized.conditionValue = filter.conditionValue
    if (typeof filter.conditionValue2 === 'string') normalized.conditionValue2 = filter.conditionValue2
    if (typeof filter.search === 'string') normalized.search = filter.search
    if (Object.keys(normalized).length) result[column] = normalized
  }
  return result
}

export function normalizeOriginalBoqView(value, defaults, worksheet = null) {
  const source = value && typeof value === 'object' ? value : {}
  const filters = new Set(BOQ_ROW_FILTERS.map(({ value: name }) => name))
  const maxRow = worksheet?.rowCount ?? Number.MAX_SAFE_INTEGER
  const maxColumn = worksheet?.columnCount ?? Number.MAX_SAFE_INTEGER
  const clampCoordinate = (coordinate, maximum) => Number.isSafeInteger(Number(coordinate)) && Number(coordinate) > 0 ? Math.min(maximum, Number(coordinate)) : 1
  const columnWidths = {}
  if (source.columnWidths && typeof source.columnWidths === 'object' && !Array.isArray(source.columnWidths)) {
    for (const [columnText, width] of Object.entries(source.columnWidths)) {
      const column = Number(columnText), numericWidth = Number(width)
      if (Number.isSafeInteger(column) && column >= 1 && column <= maxColumn && Number.isFinite(numericWidth)) columnWidths[column] = Math.min(800, Math.max(48, numericWidth))
    }
  }
  const smartColumnWidths = {}
  if (source.smartColumnWidths && typeof source.smartColumnWidths === 'object' && !Array.isArray(source.smartColumnWidths)) {
    for (const [columnText, width] of Object.entries(source.smartColumnWidths)) {
      const column = Number(columnText), numericWidth = Number(width)
      if (Number.isSafeInteger(column) && column >= 1 && column <= maxColumn && Number.isFinite(numericWidth)) smartColumnWidths[column] = Math.min(800, Math.max(48, numericWidth))
    }
  }
  const hiddenColumns = Array.isArray(source.hiddenColumns)
    ? [...new Set(source.hiddenColumns.map(Number).filter((column) => Number.isSafeInteger(column) && column >= 1 && column <= maxColumn))]
    : defaults.hiddenColumns
  const headerRow = source.headerRow === null ? null : source.headerRow === undefined ? defaults.headerRow : clampCoordinate(source.headerRow, maxRow)
  const positionSource = source.position && typeof source.position === 'object' ? source.position : {}
  const offset = (number) => Number.isFinite(Number(number)) ? Math.max(0, Number(number)) : 0
  const manualRange = validRange(source.manualRange)
  return {
    ...defaults,
    filter: filters.has(source.filter) ? source.filter : defaults.filter,
    search: typeof source.search === 'string' ? source.search : defaults.search,
    hiddenRanges: Array.isArray(source.hiddenRanges) ? source.hiddenRanges.map(validRange).filter(Boolean).filter((range) => range.first <= maxRow && range.last <= maxRow) : defaults.hiddenRanges,
    manualRange: manualRange && manualRange.last <= maxRow ? manualRange : null,
    hiddenColumns,
    headerRow: Number.isSafeInteger(Number(headerRow)) && Number(headerRow) > maxRow ? maxRow : headerRow,
    columnFilters: validColumnFilters(source.columnFilters),
    columnWidths,
    smartColumnWidths,
    smartWidth: typeof source.smartWidth === 'boolean' ? source.smartWidth : defaults.smartWidth,
    smartWrap: typeof source.smartWrap === 'boolean' ? source.smartWrap : defaults.smartWrap,
    zoom: Number.isFinite(Number(source.zoom)) ? Math.min(1.5, Math.max(0.7, Number(source.zoom))) : (defaults.zoom ?? ORIGINAL_BOQ_DEFAULT_ZOOM),
    smartSearch: typeof source.smartSearch === 'string' ? source.smartSearch : '',
    position: {
      row: clampCoordinate(positionSource.row, maxRow),
      column: clampCoordinate(positionSource.column, maxColumn),
      rowOffset: offset(positionSource.rowOffset),
      columnOffset: offset(positionSource.columnOffset),
    },
  }
}

export function readOriginalBoqView(storageKey, defaults, storage) {
  if (!storageKey) return null
  try {
    storage ??= globalThis.localStorage
    if (!storage) return null
    const serialized = storage.getItem(storageKey)
    if (!serialized) return null
    const saved = JSON.parse(serialized)
    if (saved?.version !== ORIGINAL_BOQ_VIEW_VERSION) return null
    return normalizeOriginalBoqView(saved.view, defaults)
  } catch {
    return null
  }
}

export function writeOriginalBoqView(storageKey, view, defaults, storage) {
  if (!storageKey) return false
  try {
    storage ??= globalThis.localStorage
    if (!storage) return false
    storage.setItem(storageKey, JSON.stringify({ version: ORIGINAL_BOQ_VIEW_VERSION, view: normalizeOriginalBoqView(view, defaults) }))
    return true
  } catch {
    return false
  }
}

export function clearOriginalBoqView(storageKey, storage) {
  if (!storageKey) return false
  try {
    storage ??= globalThis.localStorage
    if (!storage) return false
    storage.removeItem(storageKey)
    return true
  } catch {
    return false
  }
}
