import { DESCRIPTION_LIMIT, FILL_CELL_LIMIT, REMARK_LIMIT } from './constants.js'
import { normalizeReportDescription } from './reportDescriptions.js'
import { normalizeReportRemark } from './reportRemarks.js'
import { parseClipboardText } from '../features/cost-grid/clipboard.js'

export const REPORT_EDITABLE_KEYS = new Set(['description', 'remark'])

/** Validate a spreadsheet paste as a complete text-only update; never creates rows. */
export function planReportTablePaste({ text, matrix, rows, columns, startRow, startColumn }) {
  const values = matrix ?? parseClipboardText(text)
  if (!values.length || !values.some((line) => line.length)) throw new Error('The pasted range is empty.')
  const cellCount = values.reduce((sum, line) => sum + line.length, 0)
  if (cellCount > FILL_CELL_LIMIT) throw new Error(`A paste cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`)
  if (!Number.isInteger(startRow) || !Number.isInteger(startColumn) || startRow < 0 || startColumn < 0) throw new Error('Select a Report cell before pasting.')
  const width = Math.max(...values.map((line) => line.length))
  if (startColumn + width > columns.length) throw new Error('The pasted range extends beyond the last visible Report column.')
  if (startRow + values.length > rows.length) throw new Error('The pasted range extends beyond the last existing Report row.')

  const edits = []
  values.forEach((line, rowOffset) => line.forEach((value, columnOffset) => {
    const column = columns[startColumn + columnOffset]
    if (!column || !REPORT_EDITABLE_KEYS.has(column.key)) throw new Error(`${column?.label ?? 'This'} column is read-only and cannot be pasted into.`)
    const row = rows[startRow + rowOffset]
    if (!row?.id) throw new Error('A target Report row is no longer available.')
    const textValue = String(value ?? '')
    const normalized = column.key === 'description' ? normalizeReportDescription(textValue) : normalizeReportRemark(textValue)
    const limit = column.key === 'description' ? DESCRIPTION_LIMIT : REMARK_LIMIT
    if (normalized.length > limit) throw new Error(`${column.label} must be ${limit} characters or fewer.`)
    edits.push({ rowId: row.id, columnKey: column.key, value: normalized })
  }))
  return edits
}
