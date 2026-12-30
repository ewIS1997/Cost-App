import { applyCostSheetFilters, COST_SHEET_FILTER_COLUMNS, normalizeCostSheetFilters, validateCostSheetFilter } from './costSheetFilters.js'

const keyFor = (projectId) => `project-cost-sheet-session-view-v1:${projectId}`
const textConditions = new Set(['', 'contains', 'notContains', 'equals', 'notEquals', 'startsWith', 'endsWith', 'isBlank', 'isNotBlank'])
const numberConditions = new Set(['', 'equals', 'notEquals', 'gt', 'gte', 'lt', 'lte', 'between', 'isBlank', 'isNotBlank'])
export const emptyCostSheetSessionView = () => ({ filters: { material: {}, fabrication: {} }, hideZeroCost: false })

export function normalizeCostSheetSessionView(value) {
  const result = emptyCostSheetSessionView()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  if (value.mode === 'management') result.mode = 'management'
  if (value.inactiveFilters) result.inactiveFilters = normalizeCostSheetSessionView({ filters: value.inactiveFilters }).filters
  for (const table of ['material', 'fabrication']) {
    const input = value.filters?.[table]
    if (!input || typeof input !== 'object' || Array.isArray(input)) continue
    const allowed = new Map(COST_SHEET_FILTER_COLUMNS[table].map((column) => [column.key, column.numeric]))
    for (const [key, filter] of Object.entries(normalizeCostSheetFilters(input))) {
      if (!allowed.has(key)) continue
      const selected = filter.selected === null || Array.isArray(filter.selected) && filter.selected.every((item) => typeof item === 'string')
        ? filter.selected : null
      const clean = {
        search: typeof filter.search === 'string' ? filter.search : '',
        condition: (allowed.get(key) ? numberConditions : textConditions).has(filter.condition) ? filter.condition : '',
        conditionValue: typeof filter.conditionValue === 'string' ? filter.conditionValue : '',
        conditionValue2: typeof filter.conditionValue2 === 'string' ? filter.conditionValue2 : '',
        selected,
        min: filter.min,
        max: filter.max,
      }
      const validation = validateCostSheetFilter(clean, allowed.get(key))
      if (validation.valid) result.filters[table][key] = validation.value
    }
  }
  result.hideZeroCost = value.hideZeroCost === true
  return result
}

export function switchCostSheetMode(view, mode) {
  if ((view.mode ?? 'engineering') === mode) return view
  return { ...view, mode, filters: view.inactiveFilters ?? emptyCostSheetSessionView().filters, inactiveFilters: view.filters }
}

export function readCostSheetSessionView(storage, projectId) {
  if (!storage || !projectId) return emptyCostSheetSessionView()
  try { return normalizeCostSheetSessionView(JSON.parse(storage.getItem(keyFor(projectId)) || 'null')) }
  catch { return emptyCostSheetSessionView() }
}

export function writeCostSheetSessionView(storage, projectId, view) {
  if (!storage || !projectId) return
  try { storage.setItem(keyFor(projectId), JSON.stringify(normalizeCostSheetSessionView(view))) }
  catch { /* Session storage is optional. */ }
}

export function costSheetDisplayRows(rows, filters = {}, hideZeroCost = false) {
  return applyCostSheetFilters(rows.filter((row) => !hideZeroCost || row.totalCost !== 0), filters)
}

export function selectableCostSheetResourceKeys(rows, groups = []) {
  const grouped = new Set(groups.flatMap((group) => group.memberKeys))
  return rows.filter((row) => row.rowId.startsWith('resource:') && !grouped.has(row.key)).map((row) => row.key)
}

export function reconcileCostSheetSelection(selectedKeys, eligibleKeys) {
  const eligible = new Set(eligibleKeys)
  return selectedKeys.filter((key) => eligible.has(key))
}
