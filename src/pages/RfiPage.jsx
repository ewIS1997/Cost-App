import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Download, FileText, Keyboard, Plus, Printer, RefreshCw } from 'lucide-react'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { notify } from '../stores/uiStore.js'
import { createRfiRow, deleteRfiRow, insertRfiRow, moveRfiRow, setRfiRowSerial, clearRfiRowSerial, normalizeRfiColumnWidths, normalizeRfiHeaders, getRfiSheet, updateRfiSheet, createRfiSheet, renameRfiSheet, moveRfiSheet, deleteRfiSheet } from '../domain/rfiDocument.js'
import { RfiTable } from '../features/rfi/RfiTable.jsx'
import { useRfiDocument } from '../features/rfi/useRfiDocument.js'
import { SmartWritingProvider } from '../features/smart-writing/SmartWritingProvider.jsx'
import { RfiPrintView } from '../features/rfi/RfiPrintView.jsx'
import { rfiPrintLayoutKey, sameRfiSnapshot } from '../features/rfi/rfiPrintProjection.js'
import { exportRfiDocumentToExcel } from '../features/rfi/rfiExcelExport.js'
import { findShortcutRfiRow, getRfiRowShortcutAction } from '../features/rfi/rfiShortcuts.js'
import { RfiSheetTabs } from '../features/rfi/RfiSheetTabs.jsx'

export function RfiPage() { return <SmartWritingProvider><RfiPageContent /></SmartWritingProvider> }

function RfiPageContent() {
  const project = useWorkspaceStore((state) => state.project)
  const { document, status, error, update, flush, retry, reload, duplicateRow, registerPendingOperation, hasPendingOperations, duplicating } = useRfiDocument(project.id)
  const [activeCell, setActiveCell] = useState(null)
  const [activeSheetId, setActiveSheetId] = useState(null)
  const [preview, setPreview] = useState(false)
  const [printState, setPrintState] = useState(null)
  const [replySpace, setReplySpace] = useState('normal')
  const [printOrientation, setPrintOrientation] = useState('landscape')
  const [exporting, setExporting] = useState(false)
  const previewTriggerRef = useRef(null)
  const previewDialogRef = useRef(null)
  useLayoutEffect(() => {
    if (!preview) return undefined
    const dialog = previewDialogRef.current
    const trigger = previewTriggerRef.current
    if (!dialog) return undefined
    const focusable = () => [...dialog.querySelectorAll('button, select, input, [href], [tabindex]:not([tabindex="-1"])')]
      .filter((item) => !item.disabled && item.getClientRects().length > 0 && getComputedStyle(item).visibility !== 'hidden')
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setPreview(false); return }
      if (event.key !== 'Tab') return
      const items = focusable()
      if (!items.length) { event.preventDefault(); return }
      if (event.shiftKey && (globalThis.document.activeElement === items[0] || !dialog.contains(globalThis.document.activeElement))) { event.preventDefault(); items.at(-1).focus() }
      else if (!event.shiftKey && (globalThis.document.activeElement === items.at(-1) || !dialog.contains(globalThis.document.activeElement))) { event.preventDefault(); items[0].focus() }
    }
    dialog.addEventListener('keydown', onKeyDown)
    dialog.querySelector('button')?.focus()
    return () => {
      dialog.removeEventListener('keydown', onKeyDown)
      if (trigger?.isConnected) trigger.focus()
    }
  }, [preview])
  const activeSheet = document?.sheets?.find((sheet) => sheet.id === activeSheetId) ?? document?.sheets?.[0]
  const disabled = status === 'Conflict' || status === 'Save failed' || duplicating || !document
  const activateCell = (nextCell) => {
    if ((hasPendingOperations || duplicating) && nextCell !== activeCell) { notify('Wait for the current RFI operation to finish before switching inquiries.', 'warning'); return }
    setActiveCell(nextCell)
  }

  const addInquiry = useCallback((afterIndex = activeSheet.rows.length - 1) => {
    try {
      const { document: draft, row } = createRfiRow(activeSheet)
      update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => insertRfiRow({ ...draft, rows: sheet.rows }, row, afterIndex + 1)), { immediate: true })
      return row
    } catch (reason) { notify(reason.message, 'error'); return null }
  }, [activeSheet, update])

  const move = (rowId, destination) => {
    try { update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => moveRfiRow(sheet, rowId, destination)), { immediate: true }) }
    catch (reason) { notify(reason.message, 'error') }
  }
  const remove = useCallback((row, confirmDelete = true) => {
    try { deleteRfiRow(activeSheet, row.id) }
    catch (reason) { notify(reason.message, 'error'); return }
    if (confirmDelete && !window.confirm(`Delete serial ${row.serialOverride ?? row.position + 1} and its supporting images?`)) return
    try { update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => deleteRfiRow(sheet, row.id)), { removedImageIds: rowImageIds(row), immediate: true }) }
    catch (reason) { notify(reason.message, 'error'); return }
    if (activeCell?.startsWith(`${row.id}:`)) setActiveCell(null)
  }, [activeCell, activeSheet, update])
  const changeCell = (rowId, cellKey, blocks, resources) => update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => ({ ...sheet, rows: sheet.rows.map((row) => row.id === rowId
    ? { ...row, updatedAt: new Date().toISOString(), cells: { ...row.cells, [cellKey]: { blocks } } } : row) })), resources)
  const changeColumnWidths = (columnWidths) => update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => ({ ...sheet, columnWidths: normalizeRfiColumnWidths(columnWidths) })), { immediate: true })
  const changeHeaders = (headers) => {
    try { update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => ({ ...sheet, headers: normalizeRfiHeaders(headers) })), { immediate: true }) }
    catch (reason) { notify(reason.message, 'error') }
  }
  const changeSerial = (rowId, serial) => {
    try { update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => setRfiRowSerial(sheet, rowId, serial)), { immediate: true }) }
    catch (reason) { notify(reason.message, 'error') }
  }
  const resetSerial = (rowId) => { try { update((current) => updateRfiSheet(current, activeSheet.id, (sheet) => clearRfiRowSerial(sheet, rowId)), { immediate: true }) } catch (reason) { notify(reason.message, 'error') } }
  const selectSheet = async (sheetId) => {
    if (sheetId === activeSheet.id || disabled || hasPendingOperations) return
    try { await flush(); getRfiSheet(document, sheetId); setActiveCell(null); setPreview(false); setPrintState(null); setActiveSheetId(sheetId) }
    catch (reason) { notify(`Could not switch sheets: ${reason.message}`, 'error') }
  }
  const createSheet = async (name) => {
    if (disabled || hasPendingOperations) throw new Error('Wait for the current RFI operation to finish.')
    await flush()
    let created
    update((current) => { const result = createRfiSheet(current, name); created = result.sheet; return result.document }, { immediate: true })
    await flush()
    setActiveCell(null); setActiveSheetId(created.id)
  }
  const renameSheet = async (sheetId, name) => {
    await flush()
    update((current) => renameRfiSheet(current, sheetId, name), { immediate: true })
    await flush()
  }
  const reorderSheet = async (sheetId, destination) => {
    try { await flush(); update((current) => moveRfiSheet(current, sheetId, destination), { immediate: true }) }
    catch (reason) { notify(`Could not reorder sheets: ${reason.message}`, 'error') }
  }
  const removeSheet = async (sheet) => {
    if (!window.confirm(`Delete sheet “${sheet.name}” and its ${sheet.rows.length} ${sheet.rows.length === 1 ? 'inquiry' : 'inquiries'}? This cannot be undone.`)) return
    try {
      await flush()
      const ids = sheet.rows.flatMap(rowImageIds)
      update((current) => deleteRfiSheet(current, sheet.id).document, { removedImageIds: ids, immediate: true })
      await flush()
      if (activeSheet.id === sheet.id) { setActiveSheetId(document.sheets[0].id); setActiveCell(null); setPreview(false); setPrintState(null) }
    } catch (reason) { notify(`Could not delete the sheet: ${reason.message}`, 'error') }
  }
  const duplicate = async (rowId) => {
      try { await duplicateRow(activeSheet.id, rowId); notify('Inquiry duplicated with a new serial.') }
    catch (reason) { notify(reason.message, 'error') }
  }
  const openPreview = async () => {
    try { await flush(); setPrintState(null); setPreview(true) }
    catch (reason) { notify(`Preview is unavailable: ${reason.message}`, 'error') }
  }

  useEffect(() => {
    const handleShortcut = (event) => {
      if (disabled || preview || hasPendingOperations || event.repeat) return
      const action = getRfiRowShortcutAction(event)
      if (!action) return
      const row = findShortcutRfiRow(activeSheet.rows, activeCell, event.target)
      if (!row) return
      event.preventDefault()
      event.stopPropagation()
       const rowIndex = activeSheet.rows.findIndex((item) => item.id === row.id)
      if (action === 'add') {
        const inserted = addInquiry(rowIndex - 1)
        if (inserted) setActiveCell(`${inserted.id}:inquiry`)
      } else {
        remove(row)
      }
    }
    globalThis.document.addEventListener('keydown', handleShortcut)
    return () => globalThis.document.removeEventListener('keydown', handleShortcut)
  }, [activeCell, activeSheet, disabled, preview, hasPendingOperations, document, addInquiry, remove])
  const printDocument = useMemo(() => activeSheet && document ? { ...activeSheet, projectId: document.projectId, schemaVersion: document.schemaVersion, revision: document.revision, updatedAt: document.updatedAt, sheets: [activeSheet] } : null, [activeSheet, document])
  const printLayoutKey = rfiPrintLayoutKey(document, activeSheet?.id, printOrientation, replySpace)
  const onPrintReady = useCallback((ready, readyDocument, error = false, layoutKey = '') => setPrintState((current) => current?.ready === ready && sameRfiSnapshot(current.document, readyDocument) && current.error === error && current.layoutKey === layoutKey ? current : { ready, document: readyDocument, error, layoutKey }), [])
  const printReady = printState?.ready === true && printState.layoutKey === printLayoutKey && sameRfiSnapshot(printState.document, document)
  const print = async () => {
    try {
      const saved = await flush()
      if (!sameRfiSnapshot(saved, document) || !printReady || printState.layoutKey !== printLayoutKey) { setPrintState(null); notify('The RFI or print layout changed. Wait for the preview to refresh before printing.', 'warning'); return }
      window.print()
    } catch (reason) { notify(reason.message, 'error') }
  }
  const exportExcel = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const saved = await flush()
      const result = await exportRfiDocumentToExcel({ projectName: project.name, projectId: project.id, document: saved })
      notify(`Exported ${result.serialCount} RFI ${result.serialCount === 1 ? 'inquiry' : 'inquiries'} across ${result.sheetCount} ${result.sheetCount === 1 ? 'worksheet' : 'worksheets'} to Excel.`)
    } catch (reason) { notify(reason.message, 'error') }
    finally { setExporting(false) }
  }

  if (!document) return <div className="page-wrap rfi-page"><div className="rfi-loading-state"><p className="eyebrow">{project.name}</p><h1>Requests for Information</h1><p role={status === 'Save failed' ? 'alert' : 'status'}>{error || 'Loading RFI document…'}</p>{status === 'Save failed' && <button type="button" className="secondary-button" onClick={() => void reload().catch((reason) => notify(reason.message, 'error'))}>Retry loading</button>}</div></div>
  return <div className="page-wrap rfi-page">
    <header className="page-heading rfi-heading">
      <div className="rfi-heading-copy">
        <div className="rfi-kicker"><span className="eyebrow">{project.name}</span><span className="rfi-kicker-divider" aria-hidden="true" /><span>PROJECT RFI REGISTER</span></div>
        <h1>Requests for Information</h1>
        <p className="subtitle">Keep technical questions, responses, and supporting details together.</p>
      </div>
      <div className="rfi-page-actions">
        <div className="rfi-action-buttons">
          <button type="button" className="primary-button" onClick={() => addInquiry()} disabled={disabled || hasPendingOperations}><Plus size={17} aria-hidden="true" /> Add inquiry</button>
          <button ref={previewTriggerRef} type="button" className="secondary-button" onClick={() => void openPreview()} disabled={status === 'Loading' || status === 'Conflict'}><Printer size={16} aria-hidden="true" /> Preview / Print</button>
          <button type="button" className="secondary-button" onClick={() => void exportExcel()} disabled={status === 'Loading' || status === 'Conflict' || exporting || duplicating || !document}><Download size={16} aria-hidden="true" /> {exporting ? 'Exporting…' : 'Export to Excel'}</button>
        </div>
        <div className="rfi-action-meta">
          <span className={`rfi-save-state is-${status.toLocaleLowerCase().replaceAll(' ', '-')}`} role={status === 'Save failed' || status === 'Conflict' ? 'alert' : 'status'}><span className="rfi-status-dot" aria-hidden="true" />{status}{status === 'Saved' && error ? ' · Learning retry pending' : ''}</span>
          <div className="rfi-shortcut-hint" aria-label="Keyboard shortcuts: Control plus adds an inquiry above the active row; Control minus deletes the active row">
            <Keyboard size={14} aria-hidden="true" /><span><kbd>Ctrl</kbd> <b>+</b> Add above</span><span className="rfi-shortcut-separator" aria-hidden="true" /><span><kbd>Ctrl</kbd> <b>−</b> Delete row</span>
          </div>
        </div>
      </div>
    </header>
    {error && status !== 'Saved' && <div className="rfi-error-banner" role="alert"><AlertTriangle size={17} /><span>{error}</span>{status === 'Save failed' && <button type="button" onClick={() => void retry().catch((reason) => notify(reason.message, 'error'))}><RefreshCw size={14} /> Retry</button>}{status === 'Conflict' && <button type="button" onClick={() => void reload().catch((reason) => notify(reason.message, 'error'))}>Reload latest</button>}</div>}
    <RfiSheetTabs sheets={document.sheets} activeSheetId={activeSheet.id} disabled={disabled || hasPendingOperations} onSelect={(id) => void selectSheet(id)} onCreate={createSheet} onRename={renameSheet} onMove={reorderSheet} onDelete={(sheet) => void removeSheet(sheet)} />
    {!activeSheet.rows.length ? <div className="rfi-empty"><div className="rfi-empty-icon"><FileText size={24} aria-hidden="true" /></div><div className="rfi-empty-copy"><h2>{activeSheet.name} is ready</h2><p>Add the first inquiry to capture a technical question, supporting image, or client response.</p></div><button type="button" className="primary-button" onClick={() => addInquiry()} disabled={disabled || hasPendingOperations}><Plus size={16} aria-hidden="true" /> Add first inquiry</button></div> : <section className="rfi-register-panel" id={`rfi-panel-${activeSheet.id}`} role="tabpanel" aria-labelledby={`rfi-tab-${activeSheet.id}`} aria-label={`${activeSheet.name} inquiry register`}>
      <header className="rfi-register-toolbar"><div><h2>{activeSheet.name}</h2><p>Click a cell to edit. Press Ctrl+C with no text selected to copy the whole cell, or use its copy button. Drag images to reorder them.</p></div><span className="rfi-count-pill"><strong>{activeSheet.rows.length}</strong> {activeSheet.rows.length === 1 ? 'inquiry' : 'inquiries'}</span></header>
      <RfiTable key={activeSheet.id} projectId={project.id} document={activeSheet} activeCell={activeCell} setActiveCell={activateCell} onCellChange={changeCell} onFlush={flush} onPendingOperation={registerPendingOperation} onColumnWidthsChange={changeColumnWidths} onHeadersChange={changeHeaders} onAdd={addInquiry} onDuplicate={duplicate} onMove={move} onDelete={remove} onSerialChange={changeSerial} onSerialReset={resetSerial} disabled={disabled || hasPendingOperations} editingDisabled={duplicating || status === 'Conflict'} />
    </section>}
    {preview && printDocument && <div ref={previewDialogRef} className="rfi-preview-panel" role="dialog" aria-modal="true" aria-labelledby="rfi-preview-title"><header><div><h2 id="rfi-preview-title">Print preview · {activeSheet.name}</h2><span>Technical inquiry and client responses</span></div><button type="button" onClick={() => setPreview(false)}>Close</button></header><div className="rfi-print-settings"><label>Paper orientation<select value={printOrientation} onChange={(event) => { setPrintOrientation(event.target.value); setPrintState(null) }}><option value="landscape">A4 landscape</option><option value="portrait">A4 portrait</option></select></label><label>Response space<select value={replySpace} onChange={(event) => { setReplySpace(event.target.value); setPrintState(null) }}><option value="compact">Compact</option><option value="normal">Normal</option><option value="generous">Generous</option></select></label><button type="button" className="primary-button" disabled={!printReady} onClick={() => void print()}>Print / Save as PDF</button><span role="status">{printReady ? 'Preview ready' : sameRfiSnapshot(printState?.document, document) && printState?.layoutKey === printLayoutKey && printState?.error ? 'Print preview could not be prepared. See the message below.' : 'Loading images and fonts…'}</span></div><RfiPrintView project={project} document={printDocument} sheetId={activeSheet.id} sheetName={activeSheet.name} replySpace={replySpace} orientation={printOrientation} onReady={onPrintReady} /></div>}
  </div>
}

function rowImageIds(row) { return Object.values(row.cells).flatMap((cell) => cell.blocks.filter((block) => block.type === 'image').map((block) => block.imageId)) }
