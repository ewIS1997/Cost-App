/** Keep filtered membership/order as identities while resolving current row values. */
export function resolveVisibleRows(rows, visibleIds) {
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  return visibleIds.map((id) => rowsById.get(id)).filter(Boolean)
}

export function hasActiveFilters(filters = {}) {
  return Object.values(filters).some((filter) => filter && (filter.search || filter.condition || filter.selected !== null))
}

/** Add newly-created matching rows while retaining captured membership for existing rows. */
export function reconcileNewVisibleIds({ rows, knownIds, visibleIds, filters, sort }) {
  const currentIds = new Set(rows.map((row) => row.id))
  const known = new Set(knownIds)
  const retained = visibleIds.filter((id) => currentIds.has(id))
  const newRows = rows.filter((row) => !known.has(row.id))
  const matchingNewIds = projectVisibleRowIds(newRows, filters)
  const included = new Set([...retained, ...matchingNewIds])
  const orderedIds = reportVisibleRowIds(rows, {}, sort)
  return {
    knownIds: [...currentIds],
    visibleIds: orderedIds.filter((id) => included.has(id)),
  }
}

/** Reconcile only identities changed by Undo/Redo against the current criteria. */
export function reconcileHistoryVisibleIds({ rows, visibleIds, affectedIds, filters, sort, getValue }) {
  if (!hasActiveFilters(filters)) return sortVisibleRowIds(rows, rows.map((row) => row.id), sort, getValue)
  const affected = new Set(affectedIds)
  const currentRows = new Map(rows.map((row) => [row.id, row]))
  const retained = visibleIds.filter((id) => !affected.has(id) && currentRows.has(id))
  const candidates = rows.filter((row) => affected.has(row.id))
  const matching = projectVisibleRowIds(candidates, filters)
  return sortVisibleRowIds(rows, [...retained, ...matching], sort, getValue)
}

/** Sort only the rows already present in a filtered snapshot. */
export function sortVisibleRowIds(rows, visibleIds, sort, getValue) {
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  const existingIds = visibleIds.filter((id) => rowsById.has(id))
  if (!sort) {
    const sourcePosition = new Map(rows.map((row, index) => [row.id, index]))
    return existingIds.sort((left, right) => sourcePosition.get(left) - sourcePosition.get(right))
  }
  const direction = sort.direction === 'desc' ? -1 : 1
  return existingIds
    .map((id, index) => ({ id, index, value: getValue(rowsById.get(id)) }))
    .sort((a, b) => {
      const aBlank = a.value == null || a.value === ''
      const bBlank = b.value == null || b.value === ''
      if (aBlank !== bBlank) return aBlank ? 1 : -1
      if (aBlank) return a.index - b.index
      const order = typeof a.value === 'number' && typeof b.value === 'number'
        ? a.value - b.value
        : String(a.value).localeCompare(String(b.value), undefined, { sensitivity: 'base', numeric: true })
      return order * direction || a.index - b.index
    })
    .map(({ id }) => id)
}
import { projectVisibleRowIds } from '../../domain/projection.js'
import { reportVisibleRowIds } from '../../domain/reportOrdering.js'
