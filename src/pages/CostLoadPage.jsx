import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Boxes, CircleHelp, Eye, EyeOff, ImagePlus, ListPlus, Plus, Redo2, Search, Undo2 } from 'lucide-react'
import { Modal } from '../components/Modal.jsx'
import { CostGrid } from '../features/cost-grid/CostGrid.jsx'
import { ExcelExchangeControls } from '../features/import-export/ExcelExchangeControls.jsx'
import { SheetTabs } from '../features/workbook/SheetTabs.jsx'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { formatNumber, getRowDerivedValues } from '../domain/calculations.js'
import { ROW_LIMIT } from '../domain/constants.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { countAssignedBoqItems } from '../domain/boqItemIdentity.js'
import { projectVisibleRowIds } from '../domain/projection.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { AssemblyDialog } from '../features/assemblies/AssemblyDialog.jsx'
import { RemarkEditor } from '../features/report-remarks/RemarkEditor.jsx'
import { getReportRemark, resolveReportRemarkTarget, writeReportRemark } from '../domain/reportRemarks.js'
import { extractRemarkPhrases } from '../domain/remarkSuggestions.js'
import { saveReportsRemarkWithLearning } from '../features/report-remarks/saveReportsRemark.js'
import { BoqPricedExportDialog } from '../features/upload-boq/BoqPricedExportDialog.jsx'
import { isProjectPristineForBoqImport, loadBoqWorkbookMetadata, savePricingFactor } from '../database/boqRepository.js'
import { effectivePricingFactor } from '../features/upload-boq/boqPricing.js'
import { projectRoutePath } from '../domain/projectRoutes.js'

export function CostLoadPage() {
  const gridActions = useRef(null)
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false)
  const [selectionSummary, setSelectionSummary] = useState(null)
  const [assembliesOpen, setAssembliesOpen] = useState(false)
  const [assemblySource, setAssemblySource] = useState(null)
  const [reportRemarkTarget, setReportRemarkTarget] = useState(null)
  const [pricedExportOpen, setPricedExportOpen] = useState(false)
  const [boqMetadataState, setBoqMetadata] = useState(null)
  const [pricingDraft, setPricingDraft] = useState(null)
  const [pricingError, setPricingError] = useState('')
  const navigate = useNavigate()
  const [showImages, setShowImages] = useState(() => { try { return localStorage.getItem('boq-cost-load-show-images') !== 'false' } catch { return true } })
  const preferences=useUiStore((state)=>state.preferences)
  const { project, sheets, assemblies, activeSheetId, saveStatus, undoSheet, redoSheet, mutateSheet } = useWorkspaceStore()
  const seedPhrases = useMemo(() => sheets.flatMap((item) => [...Object.values(item.data.reportRemarks ?? {}), ...Object.values(item.data.reportItemText ?? {}).map((text) => text.remark)].flatMap(extractRemarkPhrases)), [sheets])
  const sheet = sheets.find((item) => item.id === activeSheetId)
  useEffect(() => { let alive = true; if (project?.id) loadBoqWorkbookMetadata(project.id).then((value) => { if (alive) setBoqMetadata({ projectId: project.id, value }) }).catch((error) => { if (alive) notify(error.message, 'error') }); return () => { alive = false } }, [project?.id])
  const boqMetadata = boqMetadataState?.projectId === project?.id ? boqMetadataState.value : null
  const boqPristine = useMemo(() => isProjectPristineForBoqImport(project, sheets), [project, sheets])
  const boqUploadDisabled = Boolean(boqMetadata) || !boqPristine
  const boqUploadReason = boqMetadata ? 'Already uploaded for this project.' : !boqPristine ? 'Upload BOQ is available only for an empty project, and only once.' : ''
  if (!project || !sheet) return <div className="placeholder-panel">Loading workspace…</div>
  const remarkVisible = !sheet.data.hiddenColumnKeys.includes('remark')
  const rows = sheet.data.rows
  const visibleIds = projectVisibleRowIds(rows, sheet.data.filters, sheet.data.sort)
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  const visibleRows = visibleIds.map((id) => rowsById.get(id)).filter(Boolean)
  const total = visibleRows.reduce((sum, row) => sum + (getRowDerivedValues(row).totalCost ?? 0), 0)
  const usedCost = visibleRows.reduce((sum, row) => sum + (getRowDerivedValues(row).usedCost ?? 0), 0)
  const boqItemCount = countAssignedBoqItems(visibleRows, sheet.id)
  const toggleRemark = () => mutateSheet(sheet.id, (draft) => {
    draft.hiddenColumnKeys = remarkVisible
      ? [...draft.hiddenColumnKeys, 'remark']
      : draft.hiddenColumnKeys.filter((key) => key !== 'remark')
  })
  return <div className="cost-workspace">
    <div className="cost-toolbar" role="toolbar" aria-label="Worksheet tools">
      <div className="toolbar-group" aria-label="History">
        <button type="button" className="tool-button" aria-label="Undo" title="Undo (Ctrl+Z)" onClick={() => undoSheet(sheet.id)}><Undo2 /><span>Undo</span></button>
        <button type="button" className="tool-button" aria-label="Redo" title="Redo (Ctrl+Y)" onClick={() => redoSheet(sheet.id)}><Redo2 /><span>Redo</span></button>
      </div>
      <span className="toolbar-divider" />
      <div className="toolbar-group" aria-label="Rows">
        <button type="button" className="tool-button" disabled={rows.length >= ROW_LIMIT} onClick={() => gridActions.current?.addRow()} title="Append a blank row"><Plus /><span>Add row</span></button>
        <button type="button" className="tool-button" disabled={rows.length >= ROW_LIMIT} onClick={() => gridActions.current?.insertBelow()} title="Insert a blank row below the active row"><ListPlus /><span>Insert below</span></button>
      </div>
      <span className="toolbar-divider" />
      <div className="toolbar-group" aria-label="Worksheet display">
        <button type="button" className="tool-button" aria-pressed={remarkVisible} onClick={toggleRemark}>{remarkVisible ? <EyeOff /> : <Eye />}<span>{remarkVisible ? 'Hide Remark' : 'Show Remark'}</span></button>
        <button type="button" className="tool-button" aria-pressed={showImages} onClick={() => setShowImages((current) => { const next=!current; try { localStorage.setItem('boq-cost-load-show-images',String(next)) } catch { /* Continue with the in-memory display preference. */ } return next })}><Eye /><span>{showImages ? 'Hide Images' : 'Show Images'}</span></button>
        <button type="button" className="tool-button" onClick={() => gridActions.current?.addImage()} title="Attach an image to the selected BQ item"><ImagePlus /><span>Add Image</span></button>
      </div>
      <span className="toolbar-divider" />
      <ExcelExchangeControls compact projectName={project.name} sheet={sheet} />
      <span className="toolbar-divider" />
      <div className="toolbar-group" aria-label="Original BOQ">
        <button type="button" className="tool-button" disabled={boqUploadDisabled} title={boqUploadReason || 'Upload an original BOQ into this empty project.'} onClick={async () => { try { await useWorkspaceStore.getState().guardNavigation(); navigate(projectRoutePath(project, 'upload-boq'), { state: { boqExpected: { projectId: project.id, projectUpdatedAt: project.updatedAt, sheetId: sheet.id, sheetUpdatedAt: sheet.updatedAt } } }) } catch (error) { notify(error.message, 'error') } }}><span>Upload BOQ</span></button>
        <button type="button" className="tool-button" disabled={!boqMetadata} onClick={async () => { try { await useWorkspaceStore.getState().guardNavigation(); navigate(projectRoutePath(project, 'original-boq')) } catch (error) { notify(error.message, 'error') } }} title="View the saved original workbook read-only">Preview Original BOQ</button>
        {boqMetadata ? <label className="tool-button" aria-label="Pricing factor">Pricing Factor <input aria-label="Pricing Factor cost share" inputMode="decimal" value={pricingDraft ?? effectivePricingFactor(project).toFixed(2)} onFocus={() => { if (pricingDraft === null) setPricingDraft(effectivePricingFactor(project).toFixed(2)) }} onChange={(event) => { setPricingDraft(event.target.value); setPricingError('') }} onBlur={async () => { if (pricingDraft === null) return; const value = pricingDraft.trim() === '' ? null : Number(pricingDraft); try { const saved = await savePricingFactor(project.id, value); useWorkspaceStore.getState().syncProject(saved); setPricingDraft(null); setPricingError(''); } catch (error) { setPricingError(error.message) } }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /><span title="Cost share: 0.65 means cost is 65% of sale">cost share (0.65 = 65%)</span>{pricingError && <small role="alert">{pricingError}</small>}</label> : <span className="tool-button" aria-label="Pricing factor">Pricing Factor <strong>{effectivePricingFactor(project).toFixed(2)}</strong></span>}
        <button type="button" className="tool-button" disabled={!boqMetadata} title={!boqMetadata ? 'Upload an original BOQ first.' : 'Preview validated selling prices and mapped workbook changes.'} onClick={() => setPricedExportOpen(true)}>Download Priced BOQ</button>
        {boqUploadReason && <small className="upload-boq-disabled-reason" role="note">{boqUploadReason}</small>}
      </div>
      <span className="toolbar-divider" />
        <div className="toolbar-group" aria-label="Worksheet search">
          <button type="button" className="tool-button" onClick={() => gridActions.current?.openFind()} title="Find and replace (Ctrl+F)"><Search /><span>Find</span></button>
        </div>
        <button type="button" className="tool-button" onClick={() => setAssembliesOpen(true)} title="Save and apply project resource assemblies"><Boxes /><span>Assemblies</span></button>
       <button type="button" className="tool-button toolbar-help-button" aria-label="Worksheet keyboard shortcuts" title="Worksheet keyboard shortcuts" onClick={() => setShortcutHelpOpen(true)}><CircleHelp aria-hidden="true" /><span>Shortcuts</span></button>
    </div>

      <div className="workbook-panel">
        <div className="workbook-tab-strip">
          <SheetTabs />
        </div>
       <CostGrid key={sheet.id} sheet={sheet} showHistoryControls={false} actionsRef={gridActions} onSelectionSummary={setSelectionSummary} onRequestSaveAssembly={setAssemblySource} onRequestReportRemark={(target) => {
         const state = useWorkspaceStore.getState()
         const resolved = resolveReportRemarkTarget(state.sheets, target)
         if (resolved) setReportRemarkTarget({ ...resolved, initialValue: getReportRemark(state.sheets, resolved) })
       }} showImages={showImages} />
      <footer className="workbook-status" aria-label="Worksheet status and totals">
        <span className={`status-live${saveStatus === 'Save failed' ? ' is-error' : ''}`} role="status" aria-live="polite"><i /> {saveStatus}</span>
        <span className="workbook-status-metric"><small>{visibleRows.length === rows.length ? 'Rows' : 'Rows shown'}</small><strong>{visibleRows.length === rows.length ? visibleRows.length.toLocaleString() : `${visibleRows.length.toLocaleString()} / ${rows.length.toLocaleString()}`}</strong></span>
        <span className="workbook-status-metric"><small>BOQ items</small><strong>{boqItemCount.toLocaleString()}</strong></span>
        <span className="workbook-status-metric status-used-cost"><small title="Sum of each visible row’s Used Cost, before multiplying by BOQ quantity">Used cost sum</small><strong>{formatNumber(usedCost,{decimals:preferences?.costDecimals,useGrouping:preferences?.useGrouping}) || '—'}{preferences?.currencyLabel?` ${preferences.currencyLabel}`:''}</strong></span>
        {selectionSummary?.kind === 'rows' && <span className="workbook-selection-summary" aria-live="polite"><strong>{selectionSummary.rowCount.toLocaleString()} rows selected</strong></span>}
        {selectionSummary?.kind === 'cells' && <span className="workbook-selection-summary" aria-live="polite">
          <span><small>Count</small><strong>{selectionSummary.count.toLocaleString()}</strong></span>
          {selectionSummary.numericCount > 0 && <>
            <span><small>Sum</small><strong>{formatNumber(selectionSummary.sum,{decimals:preferences?.costDecimals,useGrouping:preferences?.useGrouping})}</strong></span>
            <span><small>Average</small><strong>{formatNumber(selectionSummary.average,{decimals:preferences?.costDecimals,useGrouping:preferences?.useGrouping})}</strong></span>
          </>}
        </span>}
        <span className="workbook-status-metric status-total"><small>Total estimate</small><strong>{formatNumber(total,{decimals:preferences?.costDecimals,useGrouping:preferences?.useGrouping}) || '—'}{preferences?.currencyLabel?` ${preferences.currencyLabel}`:''}</strong></span>
      </footer>
    </div>
    {shortcutHelpOpen && <Modal title="Worksheet shortcuts" onClose={() => setShortcutHelpOpen(false)}>
      <div className="modal-body worksheet-shortcut-help">
        <p>Select worksheet cells, then press <kbd>Ctrl/Cmd</kbd> + <kbd>C</kbd> to copy or <kbd>Ctrl/Cmd</kbd> + <kbd>V</kbd> to paste.</p>
        <p><kbd>Ctrl</kbd> + <kbd>F</kbd> Find · <kbd>Ctrl</kbd> + <kbd>H</kbd> Find &amp; replace</p>
        <p>Hover a coded BOQ row number: press <kbd>CC</kbd> to copy its resources; hover a different BOQ row number and press <kbd>VV</kbd> to replace its resources or <kbd>PP</kbd> to replace them while preserving the destination CQBI. Type each pair within half a second.</p>
        <p>Right-click a coded BOQ row (or press <kbd>Shift + F10</kbd> on its row number) to save its resources as a project assembly. Use <strong>Assemblies</strong> to apply it across sheets.</p>
        <p>In a numeric cell, enter a calculation such as <code>.5*50</code> and press Enter to display <strong>25</strong>. The original expression remains available in the formula bar and when you edit the cell. While editing, an arrow key commits and moves to the adjacent cell; use <kbd>Ctrl/Cmd</kbd> + <kbd>↑</kbd>/<kbd>↓</kbd> to navigate suggestions.</p>
        <p>Select any cell in a coded BQ item and press <kbd>Ctrl/Cmd</kbd> + <kbd>V</kbd> with an image on the clipboard, or choose <strong>Add Image</strong>. Images appear below the item’s last visible resource row; use <strong>Show Images</strong> / <strong>Hide Images</strong> to control the galleries.</p>
      </div>
    </Modal>}
    {pricedExportOpen && <BoqPricedExportDialog projectId={project.id} onClose={() => setPricedExportOpen(false)} />}
    {reportRemarkTarget && (() => {
      const currentTarget = reportRemarkTarget
       const itemRows = sheet.data.rows.filter((row) => currentTarget.sourceItemId ? row.sourceItemId === currentTarget.sourceItemId : !row.sourceItemId && normalizeBoqCode(row.boqCode) === currentTarget.boqCode)
      const title = `Reports Remark · ${currentTarget.boqCode || 'Unassigned BQ item'}`
      const save = (value) => {
        const validateTarget = () => {
          const actual = resolveReportRemarkTarget(useWorkspaceStore.getState().sheets, reportRemarkTarget)
           if (!actual || actual.boqCode !== currentTarget.boqCode || actual.sheetId !== currentTarget.sheetId || actual.sourceItemId !== currentTarget.sourceItemId) throw new Error('The selected BQ item changed while editing. Your draft is still available; close this editor and reopen it for the current item.')
         }
         return saveReportsRemarkWithLearning({
           projectId: useWorkspaceStore.getState().project?.id,
           sheetId: currentTarget.sheetId,
           boqCode: currentTarget.boqCode,
           sourceItemId: currentTarget.sourceItemId,
           previousText: currentTarget.initialValue,
           nextText: value,
           validateTarget,
            mutateSheet: () => { useWorkspaceStore.getState().mutateSheet(currentTarget.sheetId, (draft) => writeReportRemark(draft, currentTarget.boqCode, value, currentTarget.sourceItemId)) },
          flushProject: (projectId) => useWorkspaceStore.getState().flushProject(projectId),
        })
      }
       return <RemarkEditor key={`${currentTarget.sheetId}:${currentTarget.sourceItemId ?? currentTarget.rowId}`} dialog title={title} label={`${sheet.name} · ${currentTarget.boqCode || 'Unassigned'} · ${itemRows.length} row${itemRows.length === 1 ? '' : 's'}`} initialValue={currentTarget.initialValue} seedPhrases={seedPhrases} onSave={save} onCancel={() => setReportRemarkTarget(null)} />
    })()}
    {(assembliesOpen || assemblySource) && <AssemblyDialog
      project={project}
      sheets={sheets}
      assemblies={assemblies ?? []}
      source={assemblySource}
      onSave={(record) => useWorkspaceStore.getState().saveAssembly(record)}
      onRename={(id, name) => useWorkspaceStore.getState().renameAssembly(id, name)}
      onDelete={(id) => useWorkspaceStore.getState().deleteAssembly(id)}
      onApply={(changes) => useWorkspaceStore.getState().applySheetGroup(changes)}
      onClose={() => { setAssembliesOpen(false); setAssemblySource(null) }}
    />}
  </div>
}
