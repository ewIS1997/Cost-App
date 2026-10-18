import { normalizeBoqCode } from './normalization.js'

export function itemKey(row, sheetId) {
  if (row?.sourceItemId) return `import:${row.sourceItemId}`
  if (typeof sheetId !== 'string' || !sheetId) throw new Error('A sheet ID is required for a legacy BOQ item identity.')
  return `legacy:${sheetId}:${normalizeBoqCode(row?.boqCode)}`
}

export function unassignedItemKey(item) {
  if (item?.sourceItemId) return `import:${item.sourceItemId}`
  if (typeof item?.id !== 'string' || !item.id) throw new Error('An unassigned item ID is required for a legacy BOQ item identity.')
  return `unassigned:${item.id}`
}

export function groupAssignedItems(rows = [], sheetId) {
  const groups = new Map()
  for (const row of rows) {
    const code = normalizeBoqCode(row.boqCode)
    if (!code && !row.sourceItemId) continue
    const key = itemKey(row, sheetId)
    const group = groups.get(key) ?? { id: key, sourceItemId: row.sourceItemId ?? null, code, rows: [] }
    group.rows.push(row)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function countAssignedBoqItems(rows = [], sheetId) {
  return groupAssignedItems(rows, sheetId).filter((group) => group.sourceItemId || group.code).length
}
