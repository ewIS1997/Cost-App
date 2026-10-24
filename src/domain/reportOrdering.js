import { projectVisibleRowIds } from './projection.js'
/** Apply report filters and ordering while preserving the supplied row objects. */
export function createVisibleReportSummaryRows(rows, filters, sort) {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return reportVisibleRowIds(rows, filters, sort).map((id) => byId.get(id)).filter(Boolean)
}

/** Filter and sort report rows without moving items between their sheet groups. */
export function reportVisibleRowIds(rows = [], filters = {}, sort = null) {
  const rowsBySheet = new Map()
  for (const row of rows) {
    const sheetId = row.sheetId ?? ''
    const group = rowsBySheet.get(sheetId) ?? []
    group.push(row)
    rowsBySheet.set(sheetId, group)
  }

  return [...rowsBySheet.values()].flatMap((group) => projectVisibleRowIds(group, filters, sort))
}
