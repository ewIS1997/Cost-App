import { formatNumber } from '../../domain/calculations.js'

export const reportNumber = (value, decimals, preferences) => formatNumber(value, {
  decimals,
  useGrouping: preferences?.useGrouping,
}) || '—'

export const reportCost = (value, preferences) => value === null || value === undefined
  ? '—'
  : `${reportNumber(value, preferences?.costDecimals, preferences)}${preferences?.currencyLabel ? ` ${preferences.currencyLabel}` : ''}`

export const reportRate = (row, preferences) => row.rateStatus === 'consistent'
  ? reportCost(row.rate, preferences)
  : row.rateStatus === 'multiple' ? 'Multiple rates' : row.rateStatus === 'missing' ? 'Missing rate' : 'Partially missing'

export const reportShare = (value, preferences) => value === null ? '—' : `${reportNumber(value, 2, preferences)}%`

export const reportDateLabel = (date) => new Date(date).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })

export const hasPositiveCategoryChart = (report) => report.knownCost > 0 && report.categories.every(({ knownCost }) => knownCost >= 0)
