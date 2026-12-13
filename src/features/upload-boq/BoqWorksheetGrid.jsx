import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Filter } from 'lucide-react'
import { BOQ_COLUMN_FIELDS, readBoqCodeCell } from './boqWorkbookParse.js'
import { createColumnWidthIndex, getVisibleColumnWindow, getVisibleMergeCells, normalizePreviewColumnWidth, normalizePreviewRowHeight, PREVIEW_GEOMETRY, projectVisibleMergeCells, scalePreviewGeometry, sumColumnWidths } from './boqPreviewLayout.js'
import { previewCellText, previewColumnLetter } from './xlsxPreviewReader.js'
import { ColumnValueFilter } from './ColumnValueFilter.jsx'

function mappedPreviewText(cell, isBoqCode) {
  if (!isBoqCode) return previewCellText(cell)
  const result = readBoqCodeCell({ value: cell?.value, numFmt: cell?.style?.numberFormat })
  return result.classification === 'valid' ? result.display : previewCellText(cell)
}

function safeColor(value) {
  if (typeof value !== 'string') return undefined
  if (/^#[0-9a-f]{6}$/i.test(value)) return value
  if (/^[0-9a-f]{8}$/i.test(value)) return `#${value.slice(-6)}`
  return undefined
}

function cellStyle(style = {}, zoom = 1) {
  const borders = style.border ?? {}
  const alignment = style.alignment ?? {}
  const fontFamily = /^[\w ,-]+$/.test(style.fontFamily ?? '') ? style.fontFamily : undefined
  return {
    fontFamily,
    fontSize: Number.isFinite(style.fontSize) ? `${Math.max(7, Math.min(48, style.fontSize)) * (96 / 72) * zoom}px` : undefined,
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    textDecoration: [style.underline ? 'underline' : '', style.strike ? 'line-through' : ''].filter(Boolean).join(' ') || undefined,
    color: safeColor(style.color),
    backgroundColor: safeColor(style.backgroundColor),
    textAlign: ['left', 'center', 'right', 'justify'].includes(alignment.horizontal) ? alignment.horizontal : undefined,
    verticalAlign: alignment.vertical === 'center' ? 'middle' : ['top', 'middle', 'bottom'].includes(alignment.vertical) ? alignment.vertical : undefined,
    whiteSpace: alignment.wrapText ? 'pre-wrap' : 'pre',
    borderTop: borderCss(borders.topStyle ?? borders.top?.style, borders.topColor ?? borders.top?.color?.argb),
    borderRight: borderCss(borders.rightStyle ?? borders.right?.style, borders.rightColor ?? borders.right?.color?.argb),
    borderBottom: borderCss(borders.bottomStyle ?? borders.bottom?.style, borders.bottomColor ?? borders.bottom?.color?.argb),
    borderLeft: borderCss(borders.leftStyle ?? borders.left?.style, borders.leftColor ?? borders.left?.color?.argb),
  }
}

function borderCss(style, color) {
  if (!style) return undefined
  const lineStyle = style.includes('dash') || style === 'dotted' ? 'dashed' : style === 'double' ? 'double' : 'solid'
  const thickness = ['thick', 'medium', 'mediumDashed', 'mediumDashDot', 'mediumDashDotDot'].includes(style) ? 2 : 1
  return `${thickness}px ${lineStyle} ${safeColor(color) ?? 'var(--line)'}`
}

export function BoqWorksheetGrid({ worksheet, mapping = {}, onMappingChange, headerRow, onHeaderRowChange, zoom = 1, disabled = false, mode = 'mapping', mappingColumnCount = null, liveCells, viewRows = null, viewColumns = null, jumpToColumn = null, jumpToMatch = null, viewRevision = 0, columnWidths = {}, onColumnWidthChange, smartWrap = false, matches = [], activeMatchIndex = -1, columnFilters = {}, onOpenColumnFilter, onCloseColumnFilter, onColumnFilterChange, columnFilterValues = {}, savedPosition = null, onPositionChange, positionKey = '' }) {
  const mappingMode = mode === 'mapping'
  const viewportRef = useRef(null)
  const previousZoomRef = useRef(zoom)
  const [viewport, setViewport] = useState({ left: 0, width: 1000 })
  const [filterMenu, setFilterMenu] = useState(null)
  const restoredPositionKey = useRef('')
  const positionTimer = useRef(null)
  const previousColumnLayout = useRef(null)
  const filterTriggerRef = useRef(null)
  const closeFilterMenu = useCallback(() => {
    setFilterMenu(null)
    onCloseColumnFilter?.()
    if (filterTriggerRef.current?.isConnected) filterTriggerRef.current.focus({ preventScroll: true })
  }, [onCloseColumnFilter])
  const sourceColumnCount = mappingMode ? Math.max(worksheet?.columnCount ?? 0, mappingColumnCount ?? 0) : worksheet?.columnCount ?? 0
  const sourceRowCount = worksheet?.rowCount ?? 0
  const visibleColumnSources = useMemo(() => viewColumns ?? Array.from({ length: sourceColumnCount }, (_, index) => index + 1), [viewColumns, sourceColumnCount])
  const visibleColumnSet = useMemo(() => new Set(visibleColumnSources), [visibleColumnSources])
  const liveCellsByRow = useMemo(() => {
    const byRow = new Map()
    for (const [address, overlay] of liveCells ?? []) {
      const separator = address.indexOf(':')
      const row = Number(address.slice(0, separator)), column = Number(address.slice(separator + 1))
      if (!byRow.has(row)) byRow.set(row, new Map())
      byRow.get(row).set(column, overlay)
    }
    return byRow
  }, [liveCells])
  const columnCount = visibleColumnSources.length
  const rowCount = viewRows?.count ?? sourceRowCount
  const widthIndex = useMemo(() => createColumnWidthIndex(visibleColumnSources.map((sourceColumn) => columnWidths[sourceColumn] ? scalePreviewGeometry(columnWidths[sourceColumn], zoom) : scalePreviewGeometry(normalizePreviewColumnWidth(worksheet.columns[sourceColumn] ?? worksheet.defaultColumnWidth ?? PREVIEW_GEOMETRY.defaultColumnWidth), zoom))), [worksheet, visibleColumnSources, zoom, columnWidths])
  const columnWindow = getVisibleColumnWindow(widthIndex, viewport.left, viewport.width, 3, PREVIEW_GEOMETRY.rowHeaderWidth * zoom)
  const visibleColumnPositions = Array.from({ length: Math.max(0, columnWindow.lastColumn - columnWindow.firstColumn + 1) }, (_, index) => columnWindow.firstColumn + index)
  const columns = visibleColumnPositions.map((position) => visibleColumnSources[position])
  // TanStack Virtual returns a mutable instance; use it directly in this renderer.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => viewportRef.current,
    estimateSize: (index) => {
      const sourceRow = viewRows?.at(index) ?? index + 1
      const base = scalePreviewGeometry(normalizePreviewRowHeight(worksheet.rows.get(sourceRow)?.height, worksheet.defaultRowHeight), zoom)
      if (!smartWrap || mappingMode) return base
      const row = worksheet.rows.get(sourceRow)
      let needed = 1
      const rowValues = new Map()
      for (const [column, cell] of row?.cells ?? []) if (visibleColumnSet.has(column)) rowValues.set(column, liveCells?.get(`${sourceRow}:${column}`)?.value ?? previewCellText(cell))
      for (const [column, overlay] of liveCellsByRow.get(sourceRow) ?? []) if (visibleColumnSet.has(column)) rowValues.set(column, overlay.value ?? '')
      for (const [column, text] of rowValues) {
        if (!text) continue
        const pxWidth = (columnWidths[column] ?? normalizePreviewColumnWidth(worksheet.columns[column] ?? worksheet.defaultColumnWidth ?? PREVIEW_GEOMETRY.defaultColumnWidth)) * zoom
        const charsPerLine = Math.max(4, Math.floor((pxWidth - 14) / (7 * zoom)))
        needed = Math.max(needed, String(text).split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0))
      }
      return Math.max(base, Math.min(160 * zoom, needed * 19 * zoom + 8 * zoom))
    },
    overscan: 10,
  })

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return undefined
    const capturePosition = () => {
      const virtualItems = virtualizer.getVirtualItems()
      const firstItem = virtualItems.find((item) => item.start <= element.scrollTop && item.end > element.scrollTop) ?? virtualItems[0]
      const row = firstItem ? viewRows?.at(firstItem.index) : 1
      const firstColumn = getVisibleColumnWindow(widthIndex, element.scrollLeft, element.clientWidth, 0, PREVIEW_GEOMETRY.rowHeaderWidth * zoom).firstColumn
      onPositionChange?.({ row: row ?? 1, column: visibleColumnSources[firstColumn] ?? 1, rowOffset: Math.max(0, element.scrollTop - (firstItem?.start ?? element.scrollTop)), columnOffset: Math.max(0, element.scrollLeft - widthIndex[firstColumn]) })
    }
    const update = () => {
      setViewport({ left: element.scrollLeft, width: element.clientWidth })
      if (mappingMode || !onPositionChange || !viewRows) return
      if (positionTimer.current) window.clearTimeout(positionTimer.current)
      positionTimer.current = window.setTimeout(capturePosition, 180)
    }
    const saveOnPageHide = () => {
      if (positionTimer.current) window.clearTimeout(positionTimer.current)
      if (!mappingMode && onPositionChange && viewRows) capturePosition()
    }
    if (previousZoomRef.current !== zoom) {
      element.scrollLeft *= zoom / previousZoomRef.current
      previousZoomRef.current = zoom
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    window.addEventListener('pagehide', saveOnPageHide)
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => { element.removeEventListener('scroll', update); window.removeEventListener('pagehide', saveOnPageHide); observer.disconnect() }
  }, [worksheet, zoom, mappingMode, onPositionChange, viewRows, virtualizer, widthIndex, visibleColumnSources])

  useEffect(() => { virtualizer.measure() }, [virtualizer, worksheet, zoom, viewRows, columnWidths, smartWrap, liveCells])

  useEffect(() => {
    const previous = previousColumnLayout.current
    previousColumnLayout.current = { widthIndex, columns: visibleColumnSources }
    const element = viewportRef.current
    if (mappingMode || !previous || !element) return
    let oldPosition = 0
    while (oldPosition < previous.columns.length - 1 && previous.widthIndex[oldPosition + 1] <= element.scrollLeft) oldPosition += 1
    const sourceColumn = previous.columns[oldPosition]
    let nextPosition = visibleColumnSources.indexOf(sourceColumn)
    if (nextPosition < 0) nextPosition = visibleColumnSources.findIndex((column) => column > sourceColumn)
    if (nextPosition < 0) nextPosition = 0
    const offset = Math.max(0, element.scrollLeft - previous.widthIndex[oldPosition])
    element.scrollLeft = widthIndex[nextPosition] + offset
    setViewport({ left: element.scrollLeft, width: element.clientWidth })
  }, [mappingMode, widthIndex, visibleColumnSources])

  useEffect(() => () => { if (positionTimer.current) window.clearTimeout(positionTimer.current) }, [])

  useEffect(() => {
    if (!viewportRef.current) return
    viewportRef.current.scrollTop = 0
    viewportRef.current.scrollLeft = 0
    setFilterMenu(null)
    onCloseColumnFilter?.()
  }, [viewRevision, onCloseColumnFilter])

  useEffect(() => {
    if (mappingMode || !positionKey || !savedPosition || !viewportRef.current || !viewRows?.count || !visibleColumnSources.length || restoredPositionKey.current === positionKey) return
    const savedRowIndex = viewRows.indexOf(savedPosition.row)
    const savedColumnIndex = visibleColumnSources.indexOf(savedPosition.column)
    const rowIndex = savedRowIndex >= 0 ? savedRowIndex : 0
    const columnIndex = savedColumnIndex >= 0 ? savedColumnIndex : 0
    if (rowIndex > 0) virtualizer.scrollToIndex(rowIndex, { align: 'start' })
    requestAnimationFrame(() => {
      const element = viewportRef.current
      if (!element) return
      const rowOffset = virtualizer.getOffsetForIndex(rowIndex, 'start')?.[0] ?? 0
      element.scrollTop = Math.max(0, rowOffset + Number(savedPosition.rowOffset || 0))
      element.scrollLeft = Math.max(0, widthIndex[columnIndex] + Number(savedPosition.columnOffset || 0))
      setViewport({ left: element.scrollLeft, width: element.clientWidth })
      restoredPositionKey.current = positionKey
    })
  }, [mappingMode, positionKey, savedPosition, viewRows, visibleColumnSources, virtualizer, widthIndex])

  useEffect(() => {
    if (!jumpToMatch || !viewportRef.current || !viewRows) return
    const rowIndex = viewRows.indexOf(jumpToMatch.row)
    const columnPosition = visibleColumnSources.indexOf(jumpToMatch.column)
    if (columnPosition < 0 || rowIndex < 0 && jumpToMatch.row !== headerRow) return
    if (rowIndex >= 0) virtualizer.scrollToIndex(rowIndex, { align: 'center' })
    viewportRef.current.scrollLeft = Math.max(0, widthIndex[columnPosition] - PREVIEW_GEOMETRY.rowHeaderWidth * zoom)
    setViewport({ left: viewportRef.current.scrollLeft, width: viewportRef.current.clientWidth })
  }, [jumpToMatch, viewRows, visibleColumnSources, widthIndex, virtualizer, zoom, headerRow])

  useEffect(() => {
    const column = typeof jumpToColumn === 'number' ? jumpToColumn : jumpToColumn?.column
    if (!Number.isInteger(column) || column < 1) return
    const visiblePosition = visibleColumnSources.indexOf(column)
    if (visiblePosition >= 0 && viewportRef.current) viewportRef.current.scrollLeft = widthIndex[visiblePosition]
  }, [jumpToColumn, visibleColumnSources, widthIndex])

  const matchesByAddress = useMemo(() => new Map(matches.map((match, index) => [`${match.row}:${match.column}`, index])), [matches])
  if (!worksheet || !rowCount && !headerRow || !columnCount) return <div className="boq-preview-empty" role="status">Choose a worksheet with populated cells to preview.</div>
  const virtualRows = virtualizer.getVirtualItems()
  const visibleRows = virtualRows.map((item) => viewRows?.at(item.index) ?? item.index + 1)
  const merges = viewRows || viewColumns
    ? projectVisibleMergeCells(worksheet.merges, visibleRows, columns)
    : getVisibleMergeCells(worksheet.merges, visibleRows, columnWindow.firstColumn + 1, columnWindow.lastColumn + 1, { includeRowSpan: true })
  const gutterWidth = scalePreviewGeometry(PREVIEW_GEOMETRY.rowHeaderWidth, zoom)
  const totalGridWidth = widthIndex[columnCount] + gutterWidth

  return <div className="boq-sheet-grid-viewport" ref={viewportRef} aria-label={`Read-only preview of ${worksheet.name}`}>
    <table className="boq-sheet-grid" style={{ width: totalGridWidth, fontSize: `${zoom}rem` }}>
      <thead><tr>
        <th className="boq-sheet-corner" aria-label="Excel row and column headers" style={{ width: gutterWidth, flex: `0 0 ${gutterWidth}px` }}>↘</th>
        {columnWindow.leftWidth > 0 && <th aria-hidden="true" style={{ width: columnWindow.leftWidth, flex: `0 0 ${columnWindow.leftWidth}px`, padding: 0, border: 0 }} />}
        {columns.map((column, index) => {
          const letter = previewColumnLetter(column)
          const linkedField = Object.entries(mapping).find(([, mappedColumn]) => mappedColumn === letter)?.[0] ?? ''
          const visiblePosition = visibleColumnPositions[index]
          const width = widthIndex[visiblePosition + 1] - widthIndex[visiblePosition]
          return <th key={letter} className={`boq-sheet-column-heading${linkedField ? ' is-linked' : ''}${mappingMode ? ' is-mapping' : ' is-view-only'}`} style={{ width, flex: `0 0 ${width}px`, height: scalePreviewGeometry(mappingMode ? 62 : onOpenColumnFilter ? 42 : 34, zoom) }}>
            <span>{letter}</span>
            {mappingMode && <select aria-label={`Link Excel column ${letter} to a BOQ field`} title={`Column ${letter}: ${linkedField ? BOQ_COLUMN_FIELDS.find((field) => field.key === linkedField)?.label : 'Unmapped'}`} disabled={disabled} value={linkedField} onChange={(event) => onMappingChange?.(letter, event.target.value || null)}>
              <option value="">Unmapped</option>
              {BOQ_COLUMN_FIELDS.map((field) => <option key={field.key} value={field.key}>{field.label}{field.required ? ' *' : ''}</option>)}
            </select>}
            {!mappingMode && onColumnWidthChange && <ColumnResizeHandle column={column} width={columnWidths[column] ?? normalizePreviewColumnWidth(worksheet.columns[column] ?? worksheet.defaultColumnWidth ?? PREVIEW_GEOMETRY.defaultColumnWidth)} zoom={zoom} onResize={(nextWidth) => onColumnWidthChange(column, nextWidth)} onReset={() => onColumnWidthChange(column, null)} />}
          </th>
        })}
        {columnWindow.rightWidth > 0 && <th aria-hidden="true" style={{ width: columnWindow.rightWidth, flex: `0 0 ${columnWindow.rightWidth}px`, padding: 0, border: 0 }} />}
      </tr>{!mappingMode && headerRow && <tr className="boq-view-filter-header"><th className="boq-sheet-row-heading" scope="row" style={{ width: gutterWidth, flex: `0 0 ${gutterWidth}px` }}><span>{headerRow}</span></th>{columnWindow.leftWidth > 0 && <th aria-hidden="true" style={{ width: columnWindow.leftWidth, flex: `0 0 ${columnWindow.leftWidth}px`, padding: 0, border: 0 }} />}{columns.map((column, index) => {
        const sourceCell = worksheet.rows.get(headerRow)?.cells.get(column)
        const sourceText = liveCells?.get(`${headerRow}:${column}`)?.value ?? previewCellText(sourceCell)
        const key = `${headerRow}:${column}`
        const appliedFilter = columnFilters[column]
        const active = Boolean(appliedFilter && (Array.isArray(appliedFilter.selected) || appliedFilter.condition || appliedFilter.search))
        const headerMatchIndex = matchesByAddress.get(key)
        const trigger = filterMenu?.column === column ? filterMenu.trigger : null
        const width = widthIndex[visibleColumnPositions[index] + 1] - widthIndex[visibleColumnPositions[index]]
        return <th key={column} className={`boq-view-filter-cell${headerMatchIndex !== undefined ? headerMatchIndex === activeMatchIndex ? ' is-search-active' : ' is-search-match' : ''}`} style={{ width, flex: `0 0 ${width}px` }}><span className="boq-view-header-text" title={String(sourceText)} style={{ whiteSpace: smartWrap ? 'pre-wrap' : 'nowrap', overflowWrap: smartWrap ? 'anywhere' : undefined }}>{String(sourceText || '(Blank)')}</span><button type="button" className={`column-filter-trigger${active ? ' is-filtered' : ''}`} aria-label={`Filter ${previewColumnLetter(column)} ${sourceText || 'blank header'}`} aria-expanded={filterMenu?.column === column} onClick={(event) => {
          filterTriggerRef.current = event.currentTarget
          onOpenColumnFilter?.(column)
          setFilterMenu({ column, trigger: event.currentTarget })
        }}><Filter aria-hidden="true" /></button>{filterMenu?.column === column && trigger && <ColumnValueFilter label={`${previewColumnLetter(column)} · ${sourceText || '(Blank)'}`} values={columnFilterValues[column] ?? []} current={columnFilters[column]} triggerElement={trigger} onClose={closeFilterMenu} onApply={(next) => { onColumnFilterChange?.(column, next); closeFilterMenu() }} onClear={() => { onColumnFilterChange?.(column, null); closeFilterMenu() }} />}</th>
      })}{columnWindow.rightWidth > 0 && <th aria-hidden="true" style={{ width: columnWindow.rightWidth, flex: `0 0 ${columnWindow.rightWidth}px`, padding: 0, border: 0 }} />}</tr>}</thead>
      <tbody style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const visibleRowPosition = virtualRow.index
          const rowNumber = viewRows?.at(visibleRowPosition) ?? visibleRowPosition + 1
          const row = worksheet.rows.get(rowNumber)
          const rowHeight = virtualRow.size
          return <tr key={rowNumber} data-index={virtualRow.index} ref={virtualizer.measureElement} className={headerRow === rowNumber ? 'is-selected-header' : ''} style={{ position: 'absolute', transform: `translateY(${virtualRow.start}px)`, height: rowHeight, width: 'max-content' }}>
            <th className="boq-sheet-row-heading" scope="row" style={{ width: gutterWidth, flex: `0 0 ${gutterWidth}px`, height: rowHeight }}>{mappingMode
              ? <button type="button" disabled={disabled} aria-pressed={headerRow === rowNumber} aria-label={`Select Excel row ${rowNumber} as the header row`} onClick={() => onHeaderRowChange?.(rowNumber)}>{rowNumber}</button>
              : onHeaderRowChange ? <button type="button" aria-label={`Use Excel row ${rowNumber} as the filter header`} aria-pressed={headerRow === rowNumber} onClick={() => onHeaderRowChange(rowNumber)}>{rowNumber}</button> : <span aria-label={`Excel row ${rowNumber}`}>{rowNumber}</span>}
            </th>
            {columnWindow.leftWidth > 0 && <td aria-hidden="true" style={{ width: columnWindow.leftWidth, flex: `0 0 ${columnWindow.leftWidth}px`, padding: 0, border: 0 }} />}
            {columns.map((column, visibleColumnOffset) => {
              const visibleColumnPosition = visibleColumnPositions[visibleColumnOffset]
              const merge = merges.get(viewRows || viewColumns ? `${visibleRows.indexOf(rowNumber)}:${visibleColumnOffset}` : `${rowNumber}:${column}`)
              if (merge === null) return null
              const cell = merge ? worksheet.rows.get(merge.sourceRow)?.cells.get(merge.sourceColumn) : row?.cells.get(column)
              const overlay = liveCells?.get(`${merge?.sourceRow ?? rowNumber}:${merge?.sourceColumn ?? column}`)
              const width = sumColumnWidths(widthIndex, visibleColumnPosition + 1, visibleColumnPosition + (merge?.columnSpan ?? 1))
              const rowPosition = visibleRows.indexOf(rowNumber)
              const mergedHeight = merge
                ? virtualRows.slice(rowPosition, rowPosition + merge.rowSpan).reduce((height, item) => height + item.size, 0)
                : rowHeight
              const codeColumn = mappingMode && mapping.boqCode && previewColumnLetter(column) === mapping.boqCode
              const text = overlay ? String(overlay.value ?? '') : mappedPreviewText(cell, codeColumn)
              const matchIndex = matchesByAddress.get(`${merge?.sourceRow ?? rowNumber}:${merge?.sourceColumn ?? column}`)
              const match = matchIndex !== undefined
              const style = cellStyle(cell?.style, zoom)
              if (!mappingMode && smartWrap) { style.whiteSpace = 'pre-wrap'; style.overflowWrap = 'anywhere' }
              return <td key={column} className={`${overlay ? `boq-live-cell is-${overlay.kind}` : ''}${match ? matchIndex === activeMatchIndex ? ' is-search-active' : ' is-search-match' : ''}`} style={{ ...style, position: merge?.rowSpan > 1 ? 'relative' : undefined, zIndex: merge?.rowSpan > 1 ? 2 : undefined, width, flex: `0 0 ${width}px`, height: smartWrap && !merge ? Math.max(mergedHeight, rowHeight) : mergedHeight }} title={overlay ? `${overlay.label}: ${text || '(empty)'}` : text}>{text}</td>
            })}
            {columnWindow.rightWidth > 0 && <td aria-hidden="true" style={{ width: columnWindow.rightWidth, flex: `0 0 ${columnWindow.rightWidth}px`, padding: 0, border: 0 }} />}
          </tr>
        })}
      </tbody>
    </table>
  </div>
}

function ColumnResizeHandle({ column, width, zoom, onResize, onReset }) {
  const drag = useRef(null)
  return <button type="button" className="boq-column-resize-handle" aria-label={`Resize column ${previewColumnLetter(column)}, current width ${Math.round(width)} pixels`} title="Drag to resize; use arrow keys or double-click to reset" onDoubleClick={(event) => { event.preventDefault(); onReset() }} onPointerDown={(event) => {
    if (event.button !== 0) return
    drag.current = { x: event.clientX, width }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }} onPointerMove={(event) => {
    if (!drag.current) return
    onResize(Math.max(48, Math.min(800, drag.current.width + (event.clientX - drag.current.x) / zoom)))
  }} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} onKeyDown={(event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const step = event.shiftKey ? 20 : 5
    onResize(Math.max(48, Math.min(800, width + (event.key === 'ArrowRight' ? step : -step))))
  }} />
}
