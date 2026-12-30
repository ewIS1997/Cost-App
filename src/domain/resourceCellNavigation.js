export const RESOURCE_CELL_COLUMNS = Object.freeze(['resource', 'category', 'unit', 'boqQty', 'rate', 'resourceTotalCost', 'costPercentage', 'remark'])

export function moveResourceCell(visibleResourceKeys, focusedCell, key, shiftKey = false) {
  if (!focusedCell || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(key)) return null
  const rowIndex = visibleResourceKeys.indexOf(focusedCell.key)
  const columnIndex = RESOURCE_CELL_COLUMNS.indexOf(focusedCell.column)
  if (rowIndex < 0 || columnIndex < 0) return null

  let nextRow = rowIndex
  let nextColumn = columnIndex
  if (key === 'ArrowUp') nextRow -= 1
  if (key === 'ArrowDown') nextRow += 1
  if (key === 'ArrowLeft') nextColumn -= 1
  if (key === 'ArrowRight') nextColumn += 1
  if (key === 'Tab') {
    nextColumn += shiftKey ? -1 : 1
    if (nextColumn < 0) { nextRow -= 1; nextColumn = RESOURCE_CELL_COLUMNS.length - 1 }
    if (nextColumn >= RESOURCE_CELL_COLUMNS.length) { nextRow += 1; nextColumn = 0 }
  }
  if (nextRow < 0 || nextRow >= visibleResourceKeys.length || nextColumn < 0 || nextColumn >= RESOURCE_CELL_COLUMNS.length) return null
  return { key: visibleResourceKeys[nextRow], column: RESOURCE_CELL_COLUMNS[nextColumn] }
}
