import { useEffect, useState } from 'react'
import { RfiCell } from './RfiCell.jsx'
import { adjustRfiColumnBoundary, RFI_COLUMN_WIDTH_LIMITS, RFI_DEFAULT_COLUMN_WIDTHS } from '../../domain/rfiDocument.js'

export function RfiTable({ projectId, document, activeCell, setActiveCell, onCellChange, onFlush, onPendingOperation, onColumnWidthsChange, onHeadersChange, onAdd, onDuplicate, onMove, onDelete, onSerialChange, onSerialReset, disabled = false, editingDisabled = false }) {
  const [resize, setResize] = useState(null)
  const [editingHeader, setEditingHeader] = useState(null)
  const [headerDraft, setHeaderDraft] = useState('')
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches)
  const savedWidths = document.columnWidths ?? RFI_DEFAULT_COLUMN_WIDTHS
  const widths = resize?.widths ?? savedWidths
  const headers = document.headers ?? { inquiry: 'Technical Discrepancy / Inquiry', response: 'Client Response' }
  const columns = [{ key: 'serial', label: 'Serial' }, { key: 'inquiry', label: headers.inquiry }, { key: 'response', label: headers.response }]
  const startHeaderEdit = (key) => { setEditingHeader(key); setHeaderDraft(headers[key]) }
  const finishHeaderEdit = () => {
    if (!editingHeader) return
    const key = editingHeader
    setEditingHeader(null)
    const value = headerDraft.trim()
    if (value && value !== headers[key]) onHeadersChange({ ...headers, [key]: value })
  }

  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)')
    const updateLayout = () => setIsMobile(media.matches)
    updateLayout()
    if (media.addEventListener) media.addEventListener('change', updateLayout)
    else media.addListener?.(updateLayout)
    return () => {
      if (media.removeEventListener) media.removeEventListener('change', updateLayout)
      else media.removeListener?.(updateLayout)
    }
  }, [])

  useEffect(() => {
    if (!resize) return undefined
    const updateBoundary = (event) => {
      if (event.pointerId !== resize.pointerId) return
      const delta = (event.clientX - resize.startX) / resize.containerWidth * 100
      setResize((current) => current ? { ...current, widths: adjustRfiColumnBoundary(current.startWidths, current.boundary, delta) } : null)
    }
    const finishResize = (event) => {
      if (event.pointerId !== resize.pointerId) return
      onColumnWidthsChange(resize.widths)
      setResize(null)
    }
    window.addEventListener('pointermove', updateBoundary)
    window.addEventListener('pointerup', finishResize)
    window.addEventListener('pointercancel', finishResize)
    return () => {
      window.removeEventListener('pointermove', updateBoundary)
      window.removeEventListener('pointerup', finishResize)
      window.removeEventListener('pointercancel', finishResize)
    }
  }, [resize, onColumnWidthsChange])

  const beginResize = (event, boundary) => {
    event.preventDefault(); event.stopPropagation()
    const tableWidth = event.currentTarget.closest('.rfi-table')?.clientWidth ?? 1
    setResize({ boundary, pointerId: event.pointerId, startX: event.clientX, containerWidth: Math.max(tableWidth, 1), startWidths: [...savedWidths], widths: [...savedWidths] })
  }
  const resizeByKeyboard = (event, boundary) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation()
    onColumnWidthsChange(adjustRfiColumnBoundary(savedWidths, boundary, event.key === 'ArrowRight' ? 2 : -2))
  }
  const resetWidths = () => onColumnWidthsChange([...RFI_DEFAULT_COLUMN_WIDTHS])

  const renderHeader = (key) => editingHeader === key
    ? <input className="rfi-header-editor" aria-label={`Edit ${headers[key]} column name`} autoFocus maxLength={100} value={headerDraft} onChange={(event) => setHeaderDraft(event.target.value)} onBlur={finishHeaderEdit} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); finishHeaderEdit() } if (event.key === 'Escape') { setEditingHeader(null); setHeaderDraft(headers[key]) } }} />
    : <button type="button" className="rfi-header-button" aria-label={`Edit column name: ${headers[key]}`} disabled={disabled} onClick={() => startHeaderEdit(key)}><span>{headers[key]}</span><span className="rfi-header-edit-hint" aria-hidden="true">Edit</span></button>

  const sharedRowProps = { projectId, headers, activeCell, setActiveCell, onCellChange, onFlush, onPendingOperation, onAdd, onDuplicate, onMove, onDelete, onSerialChange, onSerialReset, disabled, editingDisabled, rowCount: document.rows.length }
  return <div className={`rfi-table-scroll${isMobile ? ' is-mobile' : ''}`} role="region" aria-label="RFI inquiry register">
    {isMobile ? <>
      <div className="rfi-mobile-headings">
        <span className="rfi-mobile-headings-title">Inquiry fields</span>
        <div className="rfi-mobile-heading-actions">{renderHeader('inquiry')}{renderHeader('response')}</div>
      </div>
      <div className="rfi-card-list" role="list" aria-label="Inquiries">
        {document.rows.map((row, index) => <RfiTableRow key={row.id} {...sharedRowProps} row={row} index={index} mobile />)}
      </div>
    </> : <table className="rfi-table">
      <colgroup>{widths.map((width, index) => <col key={columns[index].key} style={{ width: `${width}%` }} />)}</colgroup>
      <thead><tr>{columns.map((column, index) => <th scope="col" key={column.key} className={index === 0 ? 'rfi-ref-heading' : index === 2 ? 'rfi-response-heading' : undefined}>
        {column.key === 'serial' ? <span>{column.label}</span> : renderHeader(column.key)}
        {index < columns.length - 1 && <span className="rfi-column-resize" role="separator" aria-label={`Resize boundary between ${column.label} and ${columns[index + 1].label}`} aria-orientation="vertical" aria-valuemin={Math.max(RFI_COLUMN_WIDTH_LIMITS[index].min, widths[index] + widths[index + 1] - RFI_COLUMN_WIDTH_LIMITS[index + 1].max)} aria-valuemax={Math.min(RFI_COLUMN_WIDTH_LIMITS[index].max, widths[index] + widths[index + 1] - RFI_COLUMN_WIDTH_LIMITS[index + 1].min)} aria-valuenow={widths[index]} aria-valuetext={`${widths[index]} percent`} tabIndex={0} onPointerDown={(event) => beginResize(event, index)} onKeyDown={(event) => resizeByKeyboard(event, index)} onDoubleClick={resetWidths} />}
      </th>)}</tr></thead>
      <tbody>{document.rows.map((row, index) => <RfiTableRow key={row.id} {...sharedRowProps} row={row} index={index} />)}</tbody>
    </table>}
  </div>
}

function RfiTableRow({ projectId, row, index, headers, activeCell, setActiveCell, onCellChange, onFlush, onPendingOperation, onAdd, onDuplicate, onMove, onDelete, onSerialChange, onSerialReset, disabled, editingDisabled, rowCount, mobile = false }) {
  const [serialDraft, setSerialDraft] = useState(row.serialOverride ?? String(index + 1))
  const [serialEditing, setSerialEditing] = useState(false)
  const serial = row.serialOverride ?? String(index + 1)
  const serialContent = <div className="rfi-serial-content">
      {serialEditing ? <div className="rfi-serial-edit"><input aria-label={`Serial for entry ${index + 1}`} value={serialDraft} maxLength={40} autoFocus onChange={(event) => setSerialDraft(event.target.value)} onBlur={() => { setSerialEditing(false); if (serialDraft.trim() && serialDraft !== serial) onSerialChange(row.id, serialDraft) }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setSerialDraft(serial); setSerialEditing(false) } }} />{row.serialOverride !== null && <button type="button" disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => { onSerialReset(row.id); setSerialEditing(false) }}>Auto</button>}</div>
        : <button type="button" className="rfi-ref-button" disabled={disabled} aria-label={`Edit serial ${serial}`} onClick={() => { setSerialDraft(serial); setSerialEditing(true) }}>{serial}</button>}
      <details className="rfi-row-actions"><summary aria-label={`Actions for serial ${serial}`} title={`Actions for serial ${serial}`}>•••</summary><div className="rfi-row-menu">
        <button type="button" disabled={disabled} onClick={() => onAdd(index)}>Add inquiry below</button>
        <button type="button" disabled={disabled || rowCount >= 500} onClick={() => onDuplicate(row.id)}>Duplicate inquiry</button>
        <button type="button" disabled={disabled || index === 0} onClick={() => onMove(row.id, index - 1)}>Move up</button>
        <button type="button" disabled={disabled || index === rowCount - 1} onClick={() => onMove(row.id, index + 1)}>Move down</button>
        <button type="button" disabled={disabled} onClick={() => onDelete(row)}>Delete inquiry</button>
      </div></details>
    </div>
  const inquiryCell = <RfiCell projectId={projectId} row={{ ...row, ref: serial }} cellKey="inquiry" title={headers.inquiry} cell={row.cells.inquiry} active={activeCell === `${row.id}:inquiry`} disabled={editingDisabled} onActivate={setActiveCell} onFlush={onFlush} onPendingOperation={onPendingOperation} onChange={(blocks, resources) => onCellChange(row.id, 'inquiry', blocks, resources)} as={mobile ? 'div' : 'td'} mobile={mobile} />
  const responseCell = <RfiCell projectId={projectId} row={{ ...row, ref: serial }} cellKey="response" title={headers.response} cell={row.cells.response} active={activeCell === `${row.id}:response`} disabled={editingDisabled} onActivate={setActiveCell} onFlush={onFlush} onPendingOperation={onPendingOperation} onChange={(blocks, resources) => onCellChange(row.id, 'response', blocks, resources)} as={mobile ? 'div' : 'td'} mobile={mobile} />
  if (mobile) return <article className="rfi-mobile-card" data-rfi-row={row.id} role="listitem">
    <header className="rfi-card-header"><span className="rfi-card-overline">Inquiry</span><div className="rfi-card-serial">{serialContent}</div></header>
    <div className="rfi-card-fields">{inquiryCell}{responseCell}</div>
  </article>
  return <tr data-rfi-row={row.id}>
    <th scope="row" className="rfi-ref-cell">{serialContent}</th>
    {inquiryCell}{responseCell}
  </tr>
}
