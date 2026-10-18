export function reportSelectionBounds(selection, rows, columns) {
  if (!selection) return null
  const anchorRow = rows.findIndex((row) => row.id === selection.anchor.rowId)
  const extentRow = rows.findIndex((row) => row.id === selection.extent.rowId)
  const anchorColumn = columns.findIndex((column) => column.key === selection.anchor.columnKey)
  const extentColumn = columns.findIndex((column) => column.key === selection.extent.columnKey)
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
