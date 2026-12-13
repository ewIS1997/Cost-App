import { groupAssignedItems } from './boqItemIdentity.js'
import { ROW_LIMIT } from './constants.js'
import { createBlankRow } from './normalization.js'
import { writeReportRemark } from './reportRemarks.js'

function selectedGroups(draft, sheetId, keys) {
  const wanted = new Set(keys)
  const groups = groupAssignedItems(draft.rows, sheetId).filter(group => wanted.has(group.id))
  if (!groups.length || groups.length !== wanted.size) throw new Error('Select the BOQ items again. The selection has changed.')
  return groups
}

export function appendBulkRemark(draft, sheetId, keys, text) {
  if (!text.trim()) throw new Error('Enter a remark to append.')
  for (const { code, sourceItemId } of selectedGroups(draft, sheetId, keys)) {
    const previous = sourceItemId ? draft.reportItemText?.[sourceItemId]?.remark : draft.reportRemarks?.[code]
    writeReportRemark(draft, code, previous ? `${previous}\n${text}` : text, sourceItemId)
  }
}

export function insertBoqRows(draft, sheetId, keys) {
  const groups = selectedGroups(draft, sheetId, keys)
  if (draft.rows.length + groups.length > ROW_LIMIT) throw new Error(`A worksheet cannot contain more than ${ROW_LIMIT.toLocaleString()} rows.`)
  const additions = new Map()
  for (const { rows, code, sourceItemId } of groups) {
    const last = rows.at(-1)
    const row = { ...createBlankRow(), boqCode: code, boqQty: last.boqQty ?? null }
    if (sourceItemId) row.sourceItemId = sourceItemId
    additions.set(last.id, row)
  }
  draft.rows = draft.rows.flatMap(row => additions.has(row.id) ? [row, additions.get(row.id)] : [row])
  draft.sort = null
  return [...additions.values()].map(row => row.id)
}
