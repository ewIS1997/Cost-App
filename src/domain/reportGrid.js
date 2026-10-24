export function reportSelectionBounds(selection, rows, columns) {
  if (!selection) return null
  const rowIndexes = new Map(rows.map((row, index) => [row.id, index]))
  const columnIndexes = new Map(columns.map((column, index) => [column.key, index]))
  const anchorRow = rowIndexes.get(selection.anchor.rowId) ?? -1
  const extentRow = rowIndexes.get(selection.extent.rowId) ?? -1
  const anchorColumn = columnIndexes.get(selection.anchor.columnKey) ?? -1
  const extentColumn = columnIndexes.get(selection.extent.columnKey) ?? -1
  if ([anchorRow, extentRow, anchorColumn, extentColumn].some((index) => index < 0)) return null
  return {
    top: Math.min(anchorRow, extentRow), bottom: Math.max(anchorRow, extentRow),
    left: Math.min(anchorColumn, extentColumn), right: Math.max(anchorColumn, extentColumn),
  }
}

export function reportClipboardMatrix(rows, columns, bounds, getValue) {
  if (!bounds) return []
  return rows.slice(bounds.top, bounds.bottom + 1).map((row) =>
    columns.slice(bounds.left, bounds.right + 1).map((column) => getValue(row, column)))
}
