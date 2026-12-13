import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '../../components/Modal.jsx'
import { ROW_LIMIT } from '../../domain/constants.js'
import { BOQ_ENTRY_COLUMNS, createBoqEntryRow, editBoqEntryCell, indexProjectBoqCodes, isBlankBoqEntryRow, pasteBoqEntryMatrix, planBoqEntryAppend, validateBoqEntryDraft, withTrailingBoqEntryRow } from '../../domain/boqEntryDraft.js'
import { createReportMutationBase } from '../../domain/reportMutationBase.js'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { notify } from '../../stores/uiStore.js'
import { BoqEntryGrid } from './BoqEntryGrid.jsx'

export function AddBoqItemsDialog({ projectId, onClose }) {
  const project = useWorkspaceStore((state) => state.project)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const [rows, setRows] = useState(() => [createBoqEntryRow()])
  const [step, setStep] = useState('entry')
  const [confirmation, setConfirmation] = useState(null)
  const [destinationSheetId, setDestinationSheetId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reopenRequired, setReopenRequired] = useState(false)
  const inFlightRef = useRef(false)
  const guardRef = useRef(false)
  const gridRef = useRef(null)
  const stepHeadingRef = useRef(null)
  const occupiedCodes = useMemo(() => indexProjectBoqCodes(sheets, project?.unassignedItems), [sheets, project?.unassignedItems])
  const validation = useMemo(() => validateBoqEntryDraft(rows, occupiedCodes), [rows, occupiedCodes])
  const dirty = rows.some((row) => !isBlankBoqEntryRow(row))
  const destination = sheets.find((sheet) => sheet.id === destinationSheetId)
  const selectedSheetId = destination?.id ?? ''
  const overCapacity = destination && destination.data.rows.length + validation.items.length > ROW_LIMIT
  const projectUnavailable = project?.id !== projectId || project?.costRevisionState === 'released'
  const canContinue = validation.items.length > 0 && !validation.issues.length && !projectUnavailable && !reopenRequired

  useEffect(() => {
    guardRef.current = dirty || busy
  }, [dirty, busy])
  useEffect(() => useWorkspaceStore.getState().registerNavigationGuard(() => {
    if (!guardRef.current && !inFlightRef.current) return true
    notify('Finish adding BOQ items or cancel the BOQ entry window before leaving.', 'warning')
    return false
  }), [])
  useEffect(() => {
    if (!dirty) return undefined
    const beforeUnload = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty])
  useEffect(() => {
    if (step !== 'entry' || confirmation) stepHeadingRef.current?.focus()
  }, [step, confirmation])

  const requestClose = () => {
    if (inFlightRef.current) return
    if (dirty) setConfirmation('discard')
    else onClose()
  }
  const editCell = (rowId, field, value) => {
    setRows((current) => editBoqEntryCell(current, rowId, field, value))
    setError('')
  }
  const pasteMatrix = (matrix, rowIndex, columnIndex) => {
    // Compute before setState so a rejected paste is caught by the grid and stays atomic.
    const next = pasteBoqEntryMatrix(rows, matrix, rowIndex, columnIndex)
    setRows(next)
    setError('')
  }
  const submit = async () => {
    if (inFlightRef.current || !canContinue || !destination || overCapacity) return
    inFlightRef.current = true
    setBusy(true)
    setError('')
    try {
      const latest = useWorkspaceStore.getState()
      if (latest.project?.id !== projectId) throw new Error('The active project changed. Reopen BOQ entry in the correct project.')
      const expectedBase = createReportMutationBase(latest.project, latest.sheets)
      const plan = planBoqEntryAppend({ project: latest.project, sheets: latest.sheets, rows, destinationSheetId: selectedSheetId })
      await latest.applyReportTableChanges({ project: latest.project, sheets: [plan.sheet], expectedBase })
      guardRef.current = false
      onClose()
      notify(`Added ${plan.count} BOQ item${plan.count === 1 ? '' : 's'} to "${plan.sheet.name}". Current report filters may hide them.`)
    } catch (failure) {
      setError(failure.message)
      if (failure.code === 'REPORT_BASE_CHANGED' || failure.code === 'REPORT_SAVED_REOPEN') setReopenRequired(true)
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  return <Modal title="Add BOQ Items" className="boq-entry-dialog" onClose={requestClose}>
    <div className="modal-body boq-entry-body" aria-busy={busy}>
      {confirmation ? <section>
        <h3 ref={stepHeadingRef} tabIndex={-1}>{confirmation === 'clear' ? 'Clear all draft rows?' : 'Discard unsaved BOQ items?'}</h3>
        <p>No BOQ items have been saved. {confirmation === 'clear' ? 'This clears the entry table.' : 'Your pasted content will be lost.'}</p>
      </section> : <>
        <h3 ref={stepHeadingRef} tabIndex={-1}>{step === 'entry' ? '1. Enter BOQ Items' : '2. Select Cost Load Sheet'}</h3>
        {step === 'entry' ? <>
          <p>Copy the four content columns from Excel in this order. Do not include headers. Paste into any cell; rows grow automatically.</p>
          <div className="boq-entry-tools">
            <button type="button" className="secondary-button" disabled={busy || rows.length >= ROW_LIMIT} onClick={() => {
              const index = rows.length
              setRows((current) => [...current, createBoqEntryRow()])
              setError('')
              // The grid focuses the new row after its controlled rows have updated.
              window.requestAnimationFrame(() => gridRef.current?.focusCell(index))
            }}>Add Row</button>
            <button type="button" className="secondary-button" disabled={busy || !dirty} onClick={() => setConfirmation('clear')}>Clear All</button>
            <span>{validation.items.length.toLocaleString()} item{validation.items.length === 1 ? '' : 's'} · {validation.issues.length.toLocaleString()} issue{validation.issues.length === 1 ? '' : 's'}</span>
          </div>
          <BoqEntryGrid ref={gridRef} rows={rows} issues={validation.issues} disabled={busy}
            onEdit={editCell} onPasteMatrix={pasteMatrix} onError={setError}
              onDelete={(rowId) => { setRows((current) => withTrailingBoqEntryRow(current.filter((row) => row.id !== rowId))); setError('') }} />
          <p className="boq-entry-help">Tab moves between cells. Enter moves down. Shift+Enter adds a line in Description. Alt+Delete removes a row. Duplicate codes must be corrected.</p>
        </> : <div className="boq-entry-destination">
          <p>Append {validation.items.length.toLocaleString()} items to one existing Cost Load sheet. Existing items will not be replaced.</p>
          <label>Cost Load sheet
            <select value={selectedSheetId} disabled={busy} onChange={(event) => { setDestinationSheetId(event.target.value); setError('') }}>
              <option value="">Select a Cost Load sheet</option>
              {[...sheets].sort((a, b) => a.position - b.position).map((sheet) => <option key={sheet.id} value={sheet.id}>{sheet.name}</option>)}
            </select>
          </label>
          {destination && <p>{destination.data.rows.length.toLocaleString()} existing rows + {validation.items.length.toLocaleString()} new rows / {ROW_LIMIT.toLocaleString()} maximum.</p>}
          {overCapacity && <p className="boq-entry-error" role="alert">This sheet does not have room for the entire batch. Select another sheet or reduce the draft.</p>}
          <p>New items are ordinary BOQ items. If this sheet has an uploaded original BOQ, these items are not linked to that Excel file and are not added to its priced-original export.</p>
        </div>}
        {validation.issues.length > 0 && <button type="button" className="boq-entry-error-summary" onClick={() => {
          setStep('entry')
          const first = validation.issues[0]
          window.requestAnimationFrame(() => gridRef.current?.focusCell(rows.findIndex((row) => row.id === first.rowId), BOQ_ENTRY_COLUMNS.findIndex((column) => column.key === first.field)))
        }}>Correct {validation.issues.length} issue{validation.issues.length === 1 ? '' : 's'} before adding items. Go to first issue.</button>}
        {projectUnavailable && <p className="boq-entry-error" role="alert">The project changed or is read-only. Close this window and reopen the correct draft project.</p>}
        {error && <p className="boq-entry-error" role="alert">{error}</p>}
      </>}
    </div>
    <footer className="modal-actions">
      {confirmation ? <>
        <button type="button" className="secondary-button" onClick={() => setConfirmation(null)}>Keep Editing</button>
        <button type="button" className="danger-button" onClick={() => {
          if (confirmation === 'discard') { guardRef.current = false; onClose() }
          else { setRows([createBoqEntryRow()]); setError(''); setConfirmation(null) }
        }}>{confirmation === 'clear' ? 'Clear All' : 'Discard Items'}</button>
      </> : <>
        {step === 'sheet' && <button type="button" className="secondary-button" disabled={busy} onClick={() => setStep('entry')}>Back</button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={requestClose}>Cancel</button>
        {step === 'entry'
          ? <button type="button" className="primary-button" disabled={busy || !canContinue} onClick={() => { setError(''); setStep('sheet') }}>Next: Select Sheet</button>
          : <button type="button" className="primary-button" disabled={busy || !canContinue || !destination || overCapacity} onClick={() => void submit()}>{busy ? 'Adding…' : `Add ${validation.items.length} Items`}</button>}
      </>}
    </footer>
  </Modal>
}
