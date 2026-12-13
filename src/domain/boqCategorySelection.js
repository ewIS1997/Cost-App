import { itemKey } from './boqItemIdentity.js'
import { boqSummaryItemKey } from './boqCategories.js'
import { normalizeBoqCode } from './normalization.js'

export function costCategoryKeys({ selectedIds = [], visibleIds = [], rows = [], sheetId, clickedId = null }) {
  const visible = new Set(visibleIds)
  const byId = new Map(rows.map((row) => [row.id, row]))
  const selected = selectedIds.filter((id) => visible.has(id))
  const ids = clickedId === null ? selected : selected.includes(clickedId) ? selected : [clickedId]
  return [...new Set(ids.filter((id) => visible.has(id)).map((id) => byId.get(id))
    .filter((row) => row && (row.sourceItemId || normalizeBoqCode(row.boqCode)))
    .map((row) => itemKey(row, sheetId)))]
}

export function reportCategoryKeys(visibleRows = [], bounds = null, clickedId = null) {
  const selected = bounds ? visibleRows.slice(bounds.top, bounds.bottom + 1) : []
  const row = clickedId === null ? null : visibleRows.find((item) => item.id === clickedId)
  const targets = clickedId === null ? selected : selected.some((item) => item.id === clickedId) ? selected : row ? [row] : []
  return [...new Set(targets.map(boqSummaryItemKey))]
}
