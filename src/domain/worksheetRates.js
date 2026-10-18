import { setNumericEditValue } from './numericExpressions.js'

export function updateWorksheetRowRate(data, rowId, rate, expression = null) {
  const row = data.rows.find((item) => item.id === rowId)
  if (!row) throw new Error('The edited row is no longer available.')
  setNumericEditValue(row, 'rate', { value: rate, expression })
}
