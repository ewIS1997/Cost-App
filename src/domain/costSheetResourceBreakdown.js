import { getRowDerivedValues } from './calculations.js'
import { reportingUnitKey } from './costSheetReportingUnits.js'
import { serializeClipboardMatrix } from '../features/cost-grid/clipboard.js'

export const breakdownColumns = [
  ['boqCode', 'BOQ code'], ['description', 'Description'], ['resource', 'Resource'],
  ['cqbi', 'CQBI', true], ['unit', 'Resource unit'], ['cr', 'CR', true],
  ['rate', 'Rate', true], ['cost', 'Cost', true], ['boqQty', 'BOQ qty', true],
  ['boqUnit', 'BOQ unit'], ['totalCost', 'Total cost', true],
  ['worksheet', 'Worksheet'], ['lineNumber', 'Row', true], ['remark', 'Remark'],
]

export function buildResourceBreakdown(memberKeys, index, linked) {
  const groups = new Map()
  for (const key of memberKeys) {
    for (const { row, id, metadata, worksheet, lineNumber } of index.linesByResourceKey.get(key) ?? []) {
      const lines = groups.get(id) ?? []
      lines.push({
        ...row, ...getRowDerivedValues(row), worksheet, lineNumber,
        boqCode: row.boqCode || metadata?.boqCode, description: metadata?.description,
        boqUnit: metadata?.unit?.trim(), itemId: id,
      })
      groups.set(id, lines)
    }
  }
  const totals = new Map()
  for (const item of linked.items) {
    if (item.issues.length) continue
    const key = reportingUnitKey(item.unit)
    const total = totals.get(key) ?? { unit: item.unit, quantity: 0 }
    total.quantity += item.quantity
    totals.set(key, total)
  }
  const rows = [...groups.values()].flat()
  return { rows, subtotals: [...totals.values()], incompleteCost: rows.some((line) => line.totalCost === null) }
}

export function copyResourceBreakdownText(rows) {
  return serializeClipboardMatrix([
    breakdownColumns.map(([, title]) => title),
    ...rows.map((row) => breakdownColumns.map(([key, , numeric]) => {
      const value = row[key]
      if (numeric) return Number.isFinite(value) ? value : ''
      return /^\s*[=+@-]|^[\t\r]/.test(value) ? `'${value}` : value
    })),
  ])
}
