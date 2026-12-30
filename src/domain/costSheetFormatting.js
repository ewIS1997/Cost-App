import { formatNumber } from './calculations.js'

export function roundCostSheetValueToHalf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const doubled = value * 2
  const rounded = Number.isFinite(doubled) ? Math.round(doubled) / 2 : value
  return rounded === 0 ? 0 : rounded
}

export function formatCostSheetHalfNumber(value, options = {}, row) {
  if (row?.reportingMeta) return formatNumber(value, { decimals: 6, useGrouping: options.useGrouping }) || '—'
  const rounded = roundCostSheetValueToHalf(value)
  return rounded === null ? '—' : formatNumber(rounded, { decimals: 1, useGrouping: options.useGrouping })
}
