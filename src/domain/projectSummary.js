import { getRowDerivedValues } from './calculations.js'
import { normalizeBoqCode } from './normalization.js'
import { unassignedItemKey } from './boqItemIdentity.js'

const includeEveryRow = () => true

export const isPopulatedProjectRow = (row) => Boolean(
  normalizeBoqCode(row.boqCode)
  || String(row.resource ?? '').trim()
  || String(row.unit ?? '').trim()
  || String(row.remark ?? '').trim()
  || [row.cqbi, row.cr, row.rate, row.boqQty].some((value) => value !== null && value !== undefined),
)

export function countMissingProjectInputs(sheets = [], unassignedItems = []) {
  let missingCostCount = 0
  let missingQuantityCount = 0
  function countRows(rows) {
    for (const row of rows ?? []) {
      if (!isPopulatedProjectRow(row)) continue
      const { cost, boqQty } = getRowDerivedValues(row)
      if (cost == null) missingCostCount++
      if (boqQty == null) missingQuantityCount++
    }
  }
  for (const sheet of sheets) countRows(sheet.data?.rows)
  for (const item of unassignedItems) countRows(item?.rows)
  return { missingCostCount, missingQuantityCount }
}

export function summarizeProject(sheets = [], unassignedItems = [], { includeCostRow = includeEveryRow } = {}) {
  let total = 0
  let rowCount = 0
  let missingCostCount = 0
  let missingQuantityCount = 0

  const sheetSummaries = sheets.map((sheet) => {
    let sheetTotal = 0
    let sheetRowCount = 0
    let sheetMissingCostCount = 0
    let sheetMissingQuantityCount = 0
    let sheetIncompleteCount = 0
    const groups = new Map()

    for (const row of sheet.data?.rows ?? []) {
      if (!isPopulatedProjectRow(row)) continue
      const values = getRowDerivedValues(row)
      const code = normalizeBoqCode(row.boqCode) || ''
      const identity = row.sourceItemId ? `import:${row.sourceItemId}` : `legacy:${sheet.id}:${code}`
      if (!groups.has(identity)) groups.set(identity, { id: identity, sourceItemId: row.sourceItemId ?? null, code, rowCount: 0, total: 0, missingCostCount: 0, missingQuantityCount: 0, incompleteCount: 0 })
      const group = groups.get(identity)
      const hasCost = values.cost !== null
      const hasQuantity = values.boqQty !== null
      const hasTotal = values.totalCost !== null
      sheetRowCount += 1
      rowCount += 1
      group.rowCount += 1
      if (includeCostRow(row) && hasCost && hasQuantity && hasTotal) {
        sheetTotal += values.totalCost
        group.total += values.totalCost
      }
      if (!hasCost) { sheetMissingCostCount += 1; missingCostCount += 1; group.missingCostCount += 1 }
      if (!hasQuantity) { sheetMissingQuantityCount += 1; missingQuantityCount += 1; group.missingQuantityCount += 1 }
      if (!hasCost || !hasQuantity) { sheetIncompleteCount += 1; group.incompleteCount += 1 }
    }

    const boqGroups = [...groups.values()]
    total += sheetTotal
    return { id: sheet.id, name: sheet.name, total: sheetTotal, rowCount: sheetRowCount, missingCostCount: sheetMissingCostCount, missingQuantityCount: sheetMissingQuantityCount, incompleteCount: sheetIncompleteCount, boqGroups }
  })
  let unassignedTotal = 0, unassignedRowCount = 0, unassignedMissingCostCount = 0, unassignedMissingQuantityCount = 0
  const unassignedGroups = new Map()
  for (const item of unassignedItems) {
    if (!item?.rows?.length) continue
    const code = normalizeBoqCode(item.boqCode)
    const identity = unassignedItemKey(item)
    if (!unassignedGroups.has(identity)) unassignedGroups.set(identity, { id: identity, sourceItemId: item.sourceItemId ?? null, code, rowCount: 0, total: 0, missingCostCount: 0, missingQuantityCount: 0, incompleteCount: 0 })
    const group = unassignedGroups.get(identity)
    for (const row of item.rows) {
      if (!isPopulatedProjectRow(row)) continue
      const values = getRowDerivedValues(row), hasCost = values.cost !== null, hasQuantity = values.boqQty !== null, hasTotal = values.totalCost !== null
      unassignedRowCount++; group.rowCount++
      if (includeCostRow(row) && hasCost && hasQuantity && hasTotal) { unassignedTotal += values.totalCost; group.total += values.totalCost }
      if (!hasCost) { unassignedMissingCostCount++; group.missingCostCount++ }
      if (!hasQuantity) { unassignedMissingQuantityCount++; group.missingQuantityCount++ }
      if (!hasCost || !hasQuantity) group.incompleteCount++
    }
  }
  total += unassignedTotal
  // Count coded BOQ groups per sheet. Reusing a code on another sheet represents
  // another sheet-level BOQ item and should contribute to the displayed metric.
  const boqItemCount = sheetSummaries.reduce((count, sheet) => count + sheet.boqGroups.filter((group) => group.code).length, 0) + unassignedItems.filter((item) => normalizeBoqCode(item.boqCode)).length
  const unassignedIncompleteCount = [...unassignedGroups.values()].reduce((sum, group) => sum + group.incompleteCount, 0)

  return {
    total,
    sheetCount: sheets.length,
    rowCount: rowCount + unassignedRowCount,
    boqItemCount,
    missingCostCount: missingCostCount + unassignedMissingCostCount,
    missingQuantityCount: missingQuantityCount + unassignedMissingQuantityCount,
    incompleteCount: sheetSummaries.reduce((sum, sheet) => sum + sheet.incompleteCount, 0) + unassignedIncompleteCount,
    sheets: sheetSummaries,
    ...(unassignedItems.length ? { unassigned: { id: 'unassigned', name: 'Unassigned', total: unassignedTotal, rowCount: unassignedRowCount, missingCostCount: unassignedMissingCostCount, missingQuantityCount: unassignedMissingQuantityCount, incompleteCount: unassignedIncompleteCount, boqGroups: [...unassignedGroups.values()] } } : {}),
  }
}
