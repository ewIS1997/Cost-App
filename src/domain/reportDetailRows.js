import { getRowDerivedValues } from './calculations.js'
import { normalizeBoqCode } from './normalization.js'
import { hasNamedResource } from './resourceEligibility.js'

/** Build the read-only Resource Detail projection for a report scope. */
export function createReportDetailRows(sheets = [], unassignedItems = [], scope = 'all') {
  const sheetRows = scope === 'unassigned' ? [] : sheets
    .filter((sheet) => scope === 'all' || sheet.id === scope)
    .flatMap((sheet) => (sheet.data?.rows ?? []).filter(hasNamedResource).map((row) => ({
      id: `sheet:${sheet.id}:${row.id}`,
      sheetId: sheet.id,
      sheet: sheet.name,
      boqCode: normalizeBoqCode(row.boqCode),
      row,
      derived: getRowDerivedValues(row),
    })))

  if (scope !== 'all' && scope !== 'unassigned') return sheetRows

  const unassignedRows = unassignedItems.flatMap((item) => (item.rows ?? []).filter(hasNamedResource).map((row) => ({
    id: `unassigned:${item.id}:${row.id}`,
    sheetId: 'unassigned',
    sheet: 'Items needing a sheet',
    boqCode: normalizeBoqCode(row.boqCode) || normalizeBoqCode(item.boqCode),
    row,
    derived: getRowDerivedValues(row),
  })))

  return [...sheetRows, ...unassignedRows]
}
