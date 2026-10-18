export function filterValuesForColumn(rows, filters, columnKey, getVisibleRowIds) {
  const otherFilters = Object.fromEntries(
    Object.entries(filters ?? {}).filter(([key, filter]) => key !== columnKey && filter),
  )
  if (!Object.keys(otherFilters).length) return rows
  const visibleIds = new Set(getVisibleRowIds(rows, otherFilters))
  return rows.filter((row) => visibleIds.has(row.id))
}

export function selectionForSearch(values, search) {
  const query = search.trim().toLocaleLowerCase()
  if (!query) return new Set()
  return new Set(values.filter((value) => (value || '(Blanks)').toLocaleLowerCase().includes(query)))
}

export function buildAppliedSelection(searchSelection, currentSelection, addCurrentSelection) {
  const selected = new Set(searchSelection)
  if (addCurrentSelection && Array.isArray(currentSelection)) {
    currentSelection.forEach((value) => selected.add(value))
  }
  return [...selected]
}
