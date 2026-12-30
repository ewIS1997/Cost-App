import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { BOQ_ENTRY_COLUMNS } from '../../domain/boqEntryDraft.js'
import { readBoqEntryClipboard } from './boqEntryClipboard.js'
import { SmartTextarea } from '../smart-writing/SmartTextarea.jsx'

const BoqEntryCell = memo(function BoqEntryCell({ row, rowIndex, column, columnIndex, issues, disabled, onEdit, onPaste, onKeyDown, registerEditor }) {
  const editorRef = useRef(null)
  const resize = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    editor.style.height = '0px'
    editor.style.height = `${Math.max(36, editor.scrollHeight + 2)}px`
  }, [])
  useLayoutEffect(resize, [resize, row[column.key]])
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    let lastWidth = -1
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== lastWidth) { lastWidth = entry.contentRect.width; resize() }
    })
    observer.observe(editorRef.current)
    return () => observer.disconnect()
  }, [resize])
  const errorId = `boq-entry-error-${row.id}-${column.key}`
  const Editor = column.key === 'description' ? SmartTextarea : 'textarea'
  return <div role="cell" className="boq-entry-cell">
    <Editor
      ref={(element) => { editorRef.current = element; registerEditor(row.id, columnIndex, element) }}
      rows={1} value={row[column.key]} disabled={disabled}
      aria-label={`${column.label}, row ${rowIndex + 1}`} aria-invalid={Boolean(issues?.length)}
      aria-describedby={issues?.length ? errorId : undefined}
      onChange={(event) => onEdit(row.id, column.key, event.target.value)}
      onPaste={(event) => onPaste(event, rowIndex, columnIndex)}
      onKeyDown={(event) => onKeyDown(event, rowIndex, columnIndex)}
    />
    {issues?.length > 0 && <small id={errorId} className="boq-entry-cell-error">{issues.map((issue) => issue.message).join(' ')}</small>}
  </div>
})

/** Variable-height draft rows only; no Cost Load business data is mutated here. */
export function BoqEntryGrid({ ref, rows, issues, disabled = false, onEdit, onPasteMatrix, onDelete, onError }) {
  const horizontalViewportRef = useRef(null)
  const viewportRef = useRef(null)
  const editorsRef = useRef(new Map())
  const pendingFocusRef = useRef(null)
  const [focusRequest, setFocusRequest] = useState(0)
  // The grid deliberately uses TanStack's mutable virtualizer directly, not compiler memoization.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewportRef.current,
    getItemKey: (index) => rows[index].id,
    estimateSize: () => 48,
    overscan: 6,
    initialRect: { width: 900, height: 400 },
  })
  const issueIndex = useMemo(() => {
    const index = new Map()
    for (const issue of issues) {
      const key = `${issue.rowId}:${issue.field}`
      if (!index.has(key)) index.set(key, [])
      index.get(key).push(issue)
    }
    return index
  }, [issues])
  const registerEditor = useCallback((rowId, column, element) => {
    const key = `${rowId}:${column}`
    if (element) editorsRef.current.set(key, element)
    else editorsRef.current.delete(key)
  }, [])
  const focusCell = useCallback((rowIndex, columnIndex = 0) => {
    if (!rows[rowIndex]) return
    pendingFocusRef.current = `${rows[rowIndex].id}:${columnIndex}`
    virtualizer.scrollToIndex(rowIndex, { align: 'auto' })
    setFocusRequest((value) => value + 1)
  }, [rows, virtualizer])
  useImperativeHandle(ref, () => ({ focusCell }), [focusCell])
  useLayoutEffect(() => {
    const editor = editorsRef.current.get(pendingFocusRef.current)
    if (!editor) return
    editor.focus({ preventScroll: true })
    const viewport = horizontalViewportRef.current
    if (viewport) {
      const viewportBounds = viewport.getBoundingClientRect()
      const editorBounds = editor.getBoundingClientRect()
      const left = viewportBounds.left + viewport.clientLeft
      const right = left + viewport.clientWidth
      // Reveal only the horizontal grid, leaving vertical positioning to the
      // virtualizer. Oversized editors consistently align to their left edge.
      if (editorBounds.width > viewport.clientWidth || editorBounds.left < left) {
        viewport.scrollLeft += editorBounds.left - left
      } else if (editorBounds.right > right) {
        viewport.scrollLeft += editorBounds.right - right
      }
    }
    pendingFocusRef.current = null
  })
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (!viewportRef.current?.contains(document.activeElement)) focusCell(0)
    })
    return () => window.cancelAnimationFrame(frame)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // focusRequest ensures an already-mounted cell can receive repeated focus requests.
  const handleKeyDown = (event, rowIndex, columnIndex) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.altKey && event.key === 'Delete') {
      event.preventDefault()
      onDelete(rows[rowIndex].id)
      if (rowIndex > 0) focusCell(rowIndex - 1, columnIndex)
      else if (rows.length > 1) focusCell(1, columnIndex)
    } else if (event.key === 'Enter') {
      if (event.shiftKey && columnIndex === 1) return
      event.preventDefault()
      focusCell(Math.min(rows.length - 1, rowIndex + 1), columnIndex)
    } else if (event.key === 'Tab') {
      const next = rowIndex * 4 + columnIndex + (event.shiftKey ? -1 : 1)
      if (next < 0 || next >= rows.length * 4) return
      event.preventDefault()
      focusCell(Math.floor(next / 4), next % 4)
    }
  }
  const handlePaste = (event, rowIndex, columnIndex) => {
    event.preventDefault()
    try { onPasteMatrix(readBoqEntryClipboard(event.clipboardData), rowIndex, columnIndex) }
    catch (error) { onError(error.message) }
  }
  return <div ref={horizontalViewportRef} className="boq-entry-grid" role="table" aria-label="BOQ item draft" aria-rowcount={rows.length + 1} data-focus-request={focusRequest}>
    <div className="boq-entry-grid-header" role="row">
      <span role="columnheader">#</span>
      {BOQ_ENTRY_COLUMNS.map((column) => <span key={column.key} role="columnheader">{column.label}</span>)}
      <span role="columnheader">Delete</span>
    </div>
    <div className="boq-entry-viewport" ref={viewportRef}>
      <div className="boq-entry-spacer" style={{ height: virtualizer.getTotalSize() }} role="rowgroup">
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const row = rows[virtualRow.index]
          return <div className="boq-entry-row" role="row" aria-rowindex={virtualRow.index + 2}
            key={row.id} data-index={virtualRow.index} ref={virtualizer.measureElement}
            style={{ transform: `translateY(${virtualRow.start}px)` }}>
            <span className="boq-entry-row-number" role="cell">{virtualRow.index + 1}</span>
            {BOQ_ENTRY_COLUMNS.map((column, columnIndex) => <BoqEntryCell key={column.key}
              row={row} rowIndex={virtualRow.index} column={column} columnIndex={columnIndex}
              issues={issueIndex.get(`${row.id}:${column.key}`)} disabled={disabled}
              onEdit={onEdit} onPaste={handlePaste} onKeyDown={handleKeyDown} registerEditor={registerEditor} />)}
            <div role="cell" className="boq-entry-delete"><button type="button" disabled={disabled}
              aria-label={`Delete row ${virtualRow.index + 1}`} onClick={() => onDelete(row.id)}>×</button></div>
          </div>
        })}
      </div>
    </div>
  </div>
}
