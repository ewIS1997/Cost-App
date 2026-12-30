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

/** Select exactly the displayed rectangle; no hidden rows or columns are included. */
export function reportAllVisibleSelection(rows, columns) {
  if (!rows.length || !columns.length) return null
  return { anchor: { rowId: rows[0].id, columnKey: columns[0].key }, extent: { rowId: rows.at(-1).id, columnKey: columns.at(-1).key } }
}

/** Build full-visible selection while leaving keyboard focus on its source cell. */
export function reportSelectAll(rows, columns, activeCell) {
  const selection = reportAllVisibleSelection(rows, columns)
  if (!selection) return null
  const active = resolveReportCell(activeCell, rows, columns)
  return { selection, activeCell: active ?? selection.anchor }
}

export function resolveReportCell(cell, rows, columns) {
  if (!rows.length || !columns.length) return null
  return rows.some((row) => row.id === cell?.rowId) && columns.some((column) => column.key === cell?.columnKey)
    ? { rowId: cell.rowId, columnKey: cell.columnKey }
    : { rowId: rows[0].id, columnKey: columns[0].key }
}

/** Excel-like Ctrl+Arrow: end of a populated run, or next populated cell across blanks. */
export function reportJumpIndex(values, start, direction) {
  if (!values.length || start < 0 || start >= values.length || ![-1, 1].includes(direction)) return start
  const filled = (value) => value !== null && value !== undefined && String(value).trim() !== ''
  let index = start + direction
  if (index < 0 || index >= values.length) return start
  const inRun = filled(values[start]) && filled(values[index])
  if (inRun) {
    while (index + direction >= 0 && index + direction < values.length && filled(values[index + direction])) index += direction
  } else {
    while (index + direction >= 0 && index + direction < values.length && !filled(values[index])) index += direction
  }
  return index
}

export function reportJumpCell(rows, columns, rowIndex, columnIndex, key, valueForCell) {
  const vertical = key === 'ArrowUp' || key === 'ArrowDown'
  const direction = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1
  const index = reportJumpIndex(vertical
    ? rows.map((row) => valueForCell(row, columns[columnIndex]))
    : columns.map((column) => valueForCell(rows[rowIndex], column)), vertical ? rowIndex : columnIndex, direction)
  return vertical ? { rowIndex: index, columnIndex } : { rowIndex, columnIndex: index }
}
