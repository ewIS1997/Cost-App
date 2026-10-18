import { previewCellText } from './xlsxPreviewReader.js'

export const PREVIEW_GEOMETRY = Object.freeze({
  minColumnWidth: 8,
  maxColumnWidth: 800,
  minRowHeight: 12,
  defaultColumnWidth: 8.43,
  defaultRowHeight: 15,
  rowHeaderWidth: 64,
  excelColumnCharacterWidth: 7,
  excelColumnPadding: 5,
  pointsToPixels: 96 / 72,
})

export function normalizePreviewColumnWidth(width) {
  const value = Number(width)
  if (!Number.isFinite(value)) return normalizePreviewColumnWidth(PREVIEW_GEOMETRY.defaultColumnWidth)
  const pixels = Math.floor(value * PREVIEW_GEOMETRY.excelColumnCharacterWidth + PREVIEW_GEOMETRY.excelColumnPadding)
  return Math.min(PREVIEW_GEOMETRY.maxColumnWidth, Math.max(PREVIEW_GEOMETRY.minColumnWidth, pixels))
}

export function normalizePreviewRowHeight(height, fallback = PREVIEW_GEOMETRY.defaultRowHeight) {
  const value = Number(height)
  const fallbackValue = Number(fallback)
  const pixels = Number.isFinite(value) && value > 0 ? value : fallbackValue
  return Math.max(PREVIEW_GEOMETRY.minRowHeight, pixels * PREVIEW_GEOMETRY.pointsToPixels)
}

export function scalePreviewGeometry(value, zoom) {
  return value * Math.min(1.5, Math.max(0.7, zoom))
}

export function sumColumnWidths(prefixWidths, firstColumn, lastColumn) {
  if (!prefixWidths.length || firstColumn > lastColumn) return 0
  const start = Math.max(1, firstColumn)
  const end = Math.min(prefixWidths.length - 1, lastColumn)
  return end < start ? 0 : prefixWidths[end] - prefixWidths[start - 1]
}

export function createColumnWidthIndex(widths) {
  const prefix = new Float64Array(widths.length + 1)
  for (let index = 0; index < widths.length; index += 1) prefix[index + 1] = prefix[index] + widths[index]
  return prefix
}

export function estimateSmartColumnWidths({ worksheet, columns, liveCells, headerRow = null }) {
  if (!worksheet || !Array.isArray(columns) || columns.length === 0) return {}
  const widthsByColumn = new Map()
  const visible = new Set(columns)
  const measure = (column, value) => {
    if (!visible.has(column) || value === null || value === undefined) return
    const text = String(value)
    const longestLine = text.split('\n').reduce((longest, line) => Math.max(longest, line.length), 0)
    widthsByColumn.set(column, Math.max(widthsByColumn.get(column) ?? 0, longestLine))
  }

  for (const [rowNumber, row] of worksheet.rows ?? []) {
    for (const [column, cell] of row.cells ?? []) {
      const overlay = liveCells?.get(`${rowNumber}:${column}`)
      measure(column, overlay ? overlay.value : previewCellText(cell))
    }
  }
  for (const [address, overlay] of liveCells ?? []) {
    const separator = address.indexOf(':')
    const column = Number(address.slice(separator + 1))
    measure(column, overlay?.value)
  }
  if (headerRow) {
    const row = worksheet.rows.get(headerRow)
    for (const column of columns) {
      const overlay = liveCells?.get(`${headerRow}:${column}`)
      const cell = row?.cells.get(column)
      measure(column, overlay ? overlay.value : previewCellText(cell))
    }
  }

  return Object.fromEntries(columns.map((column) => {
    const longestLine = widthsByColumn.get(column) ?? 0
    const estimated = longestLine * 7 + 24
    return [column, Math.min(PREVIEW_GEOMETRY.maxColumnWidth, Math.max(48, estimated))]
  }))
}

function firstColumnEndingAfter(prefixWidths, offset) {
  let low = 0, high = prefixWidths.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (prefixWidths[middle + 1] <= offset) low = middle + 1
    else high = middle
  }
  return Math.min(low, prefixWidths.length - 1)
}

export function getVisibleColumnWindow(prefixWidths, scrollLeft, viewportWidth, overscan = 3, gutterWidth = 0) {
  const columnCount = Math.max(0, prefixWidths.length - 1)
  if (!columnCount) return { firstColumn: 0, lastColumn: -1, leftWidth: 0, visibleWidth: 0, rightWidth: 0 }
  const totalWidth = prefixWidths[columnCount]
  const startOffset = Math.max(0, Math.min(totalWidth, scrollLeft))
  const contentWidth = Math.max(0, viewportWidth - gutterWidth)
  const endOffset = Math.max(startOffset, Math.min(totalWidth, startOffset + contentWidth))
  const firstVisible = firstColumnEndingAfter(prefixWidths, startOffset)
  const lastVisible = Math.max(firstVisible, firstColumnEndingAfter(prefixWidths, Math.max(startOffset, endOffset - Number.EPSILON)))
  const firstColumn = Math.max(0, firstVisible - overscan)
  const lastColumn = Math.min(columnCount - 1, lastVisible + overscan)
  return {
    firstColumn,
    lastColumn,
    leftWidth: prefixWidths[firstColumn],
    visibleWidth: prefixWidths[lastColumn + 1] - prefixWidths[firstColumn],
    rightWidth: totalWidth - prefixWidths[lastColumn + 1],
  }
}

export function parseMergeRanges(worksheet) {
  return (worksheet.model.merges ?? []).map((range) => {
    const [firstAddress, lastAddress] = range.split(':')
    const first = worksheet.getCell(firstAddress)
    const last = worksheet.getCell(lastAddress)
    return { firstRow: first.row, firstColumn: first.col, lastRow: last.row, lastColumn: last.col, ownerAddress: first.address }
  }).sort((left, right) => left.firstRow - right.firstRow || left.firstColumn - right.firstColumn)
}

// Creates descriptors only for cells in the current row/column viewport.
// When a merge owner is clipped, its value is represented at the visible
// intersection, while preserving the original owner address for the label.
export function getVisibleMergeCells(merges, visibleRows, firstColumn, lastColumn, { includeRowSpan = false } = {}) {
  const visible = new Map()
  if (!visibleRows.length || lastColumn < firstColumn) return visible
  const visibleRowSet = new Set(visibleRows)
  const firstVisibleRow = visibleRows[0]
  const lastVisibleRow = visibleRows[visibleRows.length - 1]
  for (const merge of merges) {
    const row = Math.max(firstVisibleRow, merge.firstRow)
    const column = Math.max(firstColumn, merge.firstColumn)
    const endRow = Math.min(lastVisibleRow, merge.lastRow)
    const endColumn = Math.min(lastColumn, merge.lastColumn)
    if (row > endRow || column > endColumn || !visibleRowSet.has(row)) continue
    visible.set(`${row}:${column}`, {
      ownerAddress: merge.ownerAddress,
      sourceRow: merge.firstRow,
      sourceColumn: merge.firstColumn,
      columnSpan: endColumn - column + 1,
      ...(includeRowSpan ? { rowSpan: endRow - row + 1 } : {}),
    })
    for (const mergedRow of visibleRows) {
      if (mergedRow < row || mergedRow > endRow) continue
      for (let mergedColumn = column; mergedColumn <= endColumn; mergedColumn += 1) {
        if (mergedRow !== row || mergedColumn !== column) visible.set(`${mergedRow}:${mergedColumn}`, null)
      }
    }
  }
  return visible
}

// Projects source merges onto non-contiguous visible worksheet coordinates.
// Keys are visible row/column positions; descriptors retain the source owner.
export function projectVisibleMergeCells(merges, visibleRows, visibleColumns) {
  const projected = new Map()
  if (!visibleRows.length || !visibleColumns.length) return projected
  const firstVisibleAtOrAfter = (values, target) => {
    let low = 0, high = values.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (values[middle] < target) low = middle + 1
      else high = middle
    }
    return low
  }
  for (const merge of merges ?? []) {
    const firstRow = firstVisibleAtOrAfter(visibleRows, merge.firstRow)
    const lastRow = firstVisibleAtOrAfter(visibleRows, merge.lastRow + 1)
    const firstColumn = firstVisibleAtOrAfter(visibleColumns, merge.firstColumn)
    const lastColumn = firstVisibleAtOrAfter(visibleColumns, merge.lastColumn + 1)
    const rowPositions = Array.from({ length: Math.max(0, lastRow - firstRow) }, (_, index) => firstRow + index)
    const columnPositions = Array.from({ length: Math.max(0, lastColumn - firstColumn) }, (_, index) => firstColumn + index)
    if (!rowPositions.length || !columnPositions.length) continue
    const firstRowPosition = rowPositions[0], firstColumnPosition = columnPositions[0]
    projected.set(`${firstRowPosition}:${firstColumnPosition}`, {
      ownerAddress: merge.ownerAddress,
      sourceRow: merge.firstRow,
      sourceColumn: merge.firstColumn,
      columnSpan: columnPositions.length,
      rowSpan: rowPositions.length,
    })
    for (const rowPosition of rowPositions) for (const columnPosition of columnPositions) {
      if (rowPosition !== firstRowPosition || columnPosition !== firstColumnPosition) projected.set(`${rowPosition}:${columnPosition}`, null)
    }
  }
  return projected
}
