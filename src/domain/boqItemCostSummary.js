import { getRowDerivedValues } from './calculations.js'
import { normalizeBoqCode } from './normalization.js'

const includeEveryRow = () => true

export function summarizeBoqItemCosts(rows = [], { includeCostRow = includeEveryRow, itemKey } = {}) {
  const summaries = new Map()
  for (const row of rows) {
    const code = normalizeBoqCode(row.boqCode)
    if (!code) continue
    const key = itemKey ? itemKey(row) : code
    if (!summaries.has(key)) summaries.set(key, { code, totalCost: 0, maxBoqQty: null })
    const summary = summaries.get(key)
    const totalCost = getRowDerivedValues(row).totalCost
    if (includeCostRow(row) && typeof totalCost === 'number' && Number.isFinite(totalCost)) summary.totalCost += totalCost
    if (typeof row.boqQty === 'number' && Number.isFinite(row.boqQty)) {
      summary.maxBoqQty = summary.maxBoqQty === null ? row.boqQty : Math.max(summary.maxBoqQty, row.boqQty)
    }
  }
  for (const summary of summaries.values()) {
    summary.unitCost = summary.maxBoqQty !== null && summary.maxBoqQty !== 0
      ? summary.totalCost / summary.maxBoqQty
      : null
    if (!Number.isFinite(summary.unitCost)) summary.unitCost = null
  }
  return summaries
}
