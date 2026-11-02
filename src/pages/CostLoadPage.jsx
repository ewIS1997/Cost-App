import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Boxes, Eye, EyeOff, ListPlus, Plus, ChevronDown, Trash2, RefreshCw } from 'lucide-react'
import { ConfirmDialog } from '../components/Modal.jsx'
import { CostGrid } from '../features/cost-grid/CostGrid.jsx'
import { ExcelExchangeControls } from '../features/import-export/ExcelExchangeControls.jsx'
import { SheetTabs } from '../features/workbook/SheetTabs.jsx'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { formatNumber, getRowDerivedValues } from '../domain/calculations.js'
import { ROW_LIMIT } from '../domain/constants.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { countAssignedBoqItems } from '../domain/boqItemIdentity.js'
import { projectVisibleRowIds } from '../domain/projection.js'
import { hasActiveFilters, reconcileNewVisibleIds } from '../features/filtering/visibleRowSnapshot.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { AssemblyDialog } from '../features/assemblies/AssemblyDialog.jsx'
import { RemarkEditor } from '../features/report-remarks/RemarkEditor.jsx'
import { getReportRemark, resolveReportRemarkTarget, writeReportRemark } from '../domain/reportRemarks.js'
import { extractRemarkPhrases } from '../domain/remarkSuggestions.js'
import { saveReportsRemarkWithLearning } from '../features/report-remarks/saveReportsRemark.js'
import { BoqPricedExportDialog } from '../features/upload-boq/BoqPricedExportDialog.jsx'
import { isSheetPristineForBoqImport, loadBoqWorkbookMetadata, removeOriginalBoq, savePricingFactor, sheetHasImageAttachments } from '../database/boqRepository.js'
import { effectivePricingFactor } from '../features/upload-boq/boqPricing.js'
import { projectRoutePath } from '../domain/projectRoutes.js'

const EMPTY_ROWS = []

export function CostLoadPage() {
  const gridActions = useRef(null)
  const excelActions = useRef(null)
  const boqMenuRef = useRef(null)
  const [excelStatus, setExcelStatus] = useState({ linked: false, importing: false })
  const [selectionSummary, setSelectionSummary] = useState(null)
  const [assembliesOpen, setAssembliesOpen] = useState(false)
  const [assemblySource, setAssemblySource] = useState(null)
  const [reportRemarkTarget, setReportRemarkTarget] = useState(null)
  const [pricedExportOpen, setPricedExportOpen] = useState(false)
  const [boqMetadataState, setBoqMetadata] = useState(null)
  const [boqAvailabilityError, setBoqAvailabilityError] = useState('')
  const [pricingDraft, setPricingDraft] = useState(null)
  const [pricingError, setPricingError] = useState('')
  const [boqMenuOpen, setBoqMenuOpen] = useState(false)
  const [removalConfirmation, setRemovalConfirmation] = useState(null)
  const [removalRecovery, setRemovalRecovery] = useState(null)
  const [boqBusy, setBoqBusy] = useState(false)
  const navigate = useNavigate()
  const [showImages, setShowImages] = useState(() => { try { return localStorage.getItem('boq-cost-load-show-images') !== 'false' } catch { return true } })
  const preferences=useUiStore((state)=>state.preferences)
  const { project, sheets, assemblies, activeSheetId, mutateSheet } = useWorkspaceStore()
  const costReadOnly = project?.costRevisionState === 'released'
  const seedPhrases = useMemo(() => sheets.flatMap((item) => [...Object.values(item.data.reportRemarks ?? {}), ...Object.values(item.data.reportItemText ?? {}).map((text) => text.remark)].flatMap(extractRemarkPhrases)), [sheets])
  const sheet = sheets.find((item) => item.id === activeSheetId)
  const rows = sheet?.data.rows ?? EMPTY_ROWS
  const scopeKey = `${project?.id ?? ''}:${sheet?.id ?? ''}`
  const filtersActive = hasActiveFilters(sheet?.data.filters)
  const [filterProjection, setFilterProjection] = useState(() => sheet
    ? { scopeKey, knownIds: rows.map((row) => row.id), ids: projectVisibleRowIds(rows, sheet.data.filters, sheet.data.sort) }
    : null)
  const rowIds = useMemo(() => new Set(rows.map((row) => row.id)), [rows])
  const projectionIsCurrent = filterProjection?.scopeKey === scopeKey
  const projectionRowsChanged = projectionIsCurrent && (
    filterProjection.knownIds.length !== rows.length
    || filterProjection.knownIds.some((id) => !rowIds.has(id))
  )
  const reconciledProjection = filtersActive && projectionIsCurrent
    ? reconcileNewVisibleIds({
      rows,
      knownIds: filterProjection.knownIds,
      visibleIds: filterProjection.ids,
      filters: sheet.data.filters,
      sort: sheet.data.sort,
    })
    : null
  const visibleIds = !filtersActive
    ? projectVisibleRowIds(rows, sheet?.data.filters, sheet?.data.sort)
    : projectionIsCurrent
      ? reconciledProjection.visibleIds
      : projectVisibleRowIds(rows, sheet?.data.filters, sheet?.data.sort)
  if (sheet && (!projectionIsCurrent || (filtersActive && projectionRowsChanged))) {
    setFilterProjection({
      scopeKey,
      knownIds: rows.map((row) => row.id),
      ids: filtersActive ? reconciledProjection?.visibleIds ?? visibleIds : visibleIds,
    })
  }
  const captureFilterProjection = (ids, nextFilters = sheet.data.filters) => setFilterProjection({
    scopeKey,
    knownIds: rows.map((row) => row.id),
    ids: hasActiveFilters(nextFilters) ? ids : projectVisibleRowIds(rows, nextFilters, sheet.data.sort),
  })
  const rowsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows])
  useEffect(() => {
    if (!boqMenuOpen) return undefined
    const onPointerDown = (event) => { if (!boqMenuRef.current?.contains(event.target)) setBoqMenuOpen(false) }
    const onKeyDown = (event) => { if (event.key === 'Escape') setBoqMenuOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown) }
  }, [boqMenuOpen])
  useEffect(() => {
    let alive = true
    let request = 0
    const projectId = project?.id, sheetId = activeSheetId
    const refreshAvailability = async () => {
      const currentRequest = ++request
      if (!projectId || !sheetId) return
      setBoqAvailabilityError('')
      setBoqMetadata((current) => current?.projectId === projectId && current?.sheetId === sheetId
        ? { ...current, hasImages: null }
        : { projectId, sheetId, value: null, hasImages: null })
      try {
        const [value, hasImages] = await Promise.all([loadBoqWorkbookMetadata(projectId, sheetId), sheetHasImageAttachments(sheetId)])
        if (alive && currentRequest === request) setBoqMetadata({ projectId, sheetId, value, hasImages })
      } catch (error) {
        if (alive && currentRequest === request) {
          setBoqMetadata({ projectId, sheetId, value: null, hasImages: null })
          setBoqAvailabilityError(error.message)
        }
      }
    }
    void refreshAvailability()
    const onAttachmentsUpdated = (event) => { if (!event.detail?.sheetId || event.detail.sheetId === sheetId) void refreshAvailability() }
    window.addEventListener('boq-attachments-updated', onAttachmentsUpdated)
    return () => { alive = false; request += 1; window.removeEventListener('boq-attachments-updated', onAttachmentsUpdated) }
  }, [project?.id, activeSheetId])
  const boqMetadata = boqMetadataState?.projectId === project?.id && boqMetadataState?.sheetId === activeSheetId ? boqMetadataState.value : null
  const boqPristine = useMemo(() => isSheetPristineForBoqImport(project, sheet), [project, sheet])
  const boqMetadataLoading = boqMetadataState?.projectId !== project?.id || boqMetadataState?.sheetId !== activeSheetId || boqMetadataState?.hasImages === null
  const boqHasImages = boqMetadataState?.projectId === project?.id && boqMetadataState?.sheetId === activeSheetId && boqMetadataState.hasImages === true
  const boqUploadDisabled = Boolean(boqMetadata) || !boqPristine || boqHasImages || boqBusy || boqMetadataLoading || Boolean(boqAvailabilityError)
  const boqUploadReason = boqMetadata ? 'This worksheet already has an original BOQ.' : boqHasImages ? 'Remove existing worksheet images before uploading an original BOQ.' : boqAvailabilityError ? 'Cannot verify worksheet images. Reopen Cost Load and try again.' : !boqPristine ? 'Upload BOQ is available only for an empty worksheet.' : ''
  const boqToolbarMessage = boqMetadata
      ? `Linked workbook: ${boqMetadata.fileName}`
    : boqHasImages
      ? 'Remove existing worksheet images before uploading an original BOQ.'
    : boqAvailabilityError
      ? 'Upload unavailable because worksheet images could not be checked.'
    : boqPristine
      ? 'Upload an original BOQ to enable preview and priced download.'
      : 'Upload requires an empty project; preview and priced download require an original BOQ.'
  if (!project || !sheet) return <div className="placeholder-panel">Loading workspace…</div>
  const remarkVisible = !sheet.data.hiddenColumnKeys.includes('remark')
  const visibleRows = visibleIds.map((id) => rowsById.get(id)).filter(Boolean)
  const total = visibleRows.reduce((sum, row) => sum + (getRowDerivedValues(row).totalCost ?? 0), 0)
  const usedCost = visibleRows.reduce((sum, row) => sum + (getRowDerivedValues(row).usedCost ?? 0), 0)
  const boqItemCount = countAssignedBoqItems(visibleRows, sheet.id)
  const toggleRemark = () => mutateSheet(sheet.id, (draft) => {
    draft.hiddenColumnKeys = remarkVisible
      ? [...draft.hiddenColumnKeys, 'remark']
      : draft.hiddenColumnKeys.filter((key) => key !== 'remark')
  })
  const openOriginalBoq = async (section) => {
    try {
      await useWorkspaceStore.getState().guardNavigation()
      const options = { state: { boqSheetId: sheet.id, boqExpected: { operation: 'upload', projectId: project.id, projectUpdatedAt: project.updatedAt, sheetId: sheet.id, sheetUpdatedAt: sheet.updatedAt } } }
      navigate(projectRoutePath(project, section), options)
    } catch (error) { notify(error.message, 'error') }
  }
  const addFirstRow = () => gridActions.current?.addRow()
  const toggleImages = () => setShowImages((current) => {
    const next = !current
    try { localStorage.setItem('boq-cost-load-show-images', String(next)) } catch { /* Continue with the in-memory display preference. */ }
    return next
  })
  const startBoqUpload = async (operation) => {
    if (boqBusy) return
    setBoqMenuOpen(false)
    setBoqBusy(true)
    try {
      const initial = useWorkspaceStore.getState()
      if (initial.project?.id !== project.id || initial.activeSheetId !== sheet.id) throw new Error('The active project or worksheet changed. Reopen the BOQ action and try again.')
      await initial.guardNavigation()
      await useWorkspaceStore.getState().flushProject(project.id)
      await useWorkspaceStore.getState().load(project.id, true)
      const latest = useWorkspaceStore.getState()
      const latestSheet = latest.sheets.find((item) => item.id === sheet.id)
      if (latest.project?.id !== project.id || latest.activeSheetId !== sheet.id || !latestSheet) throw new Error('The active project or worksheet changed. Reopen the BOQ action and try again.')
      const [latestMetadata, hasImages] = await Promise.all([loadBoqWorkbookMetadata(project.id, latestSheet.id), sheetHasImageAttachments(latestSheet.id)])
      if (operation === 'upload' && latestMetadata) throw new Error('This worksheet already has an original BOQ. Choose Replace BOQ.')
      if (operation === 'upload' && !isSheetPristineForBoqImport(latest.project, latestSheet)) throw new Error('Upload BOQ is available only for an empty worksheet.')
      if (operation === 'upload' && hasImages) throw new Error('Remove existing worksheet images before uploading an original BOQ.')
      if (operation === 'replace' && (!latestMetadata || latestMetadata.workbookId !== boqMetadata?.workbookId)) throw new Error('The linked BOQ changed. Reopen the BOQ action and try again.')
      navigate(projectRoutePath(latest.project, 'upload-boq'), { state: { boqExpected: { operation, projectId: latest.project.id, projectUpdatedAt: latest.project.updatedAt, sheetId: latestSheet.id, sheetUpdatedAt: latestSheet.updatedAt, workbookId: latestMetadata?.workbookId ?? null, fileName: latestMetadata?.fileName ?? '' } } })
    } catch (error) { notify(error.message, 'error') }
    finally { setBoqBusy(false) }
  }
  const openRemoveBoqConfirmation = async () => {
    if (!boqMetadata || boqBusy) return
    setBoqMenuOpen(false)
    setBoqBusy(true)
    try {
      const initial = useWorkspaceStore.getState()
      if (initial.project?.id !== project.id || initial.activeSheetId !== sheet.id) throw new Error('The active project or worksheet changed. Reopen the BOQ action and try again.')
      await initial.guardNavigation()
      await useWorkspaceStore.getState().flushProject(project.id)
      await useWorkspaceStore.getState().load(project.id, true)
      const latest = useWorkspaceStore.getState()
      const latestSheet = latest.sheets.find((item) => item.id === sheet.id)
      if (latest.project?.id !== project.id || latest.activeSheetId !== sheet.id || !latestSheet) throw new Error('The active project or worksheet changed. Reopen the BOQ action and try again.')
      const latestMetadata = await loadBoqWorkbookMetadata(project.id, latestSheet.id)
      if (!latestMetadata || latestMetadata.workbookId !== boqMetadata.workbookId) throw new Error('The linked BOQ changed. Reopen the BOQ action and try again.')
      setRemovalConfirmation({ projectId: project.id, sheetId: latestSheet.id, workbookId: latestMetadata.workbookId, fileName: latestMetadata.fileName, sheetName: latestSheet.name, expectedSheetUpdatedAt: latestSheet.updatedAt })
    } catch (error) { notify(error.message, 'error') }
    finally { setBoqBusy(false) }
  }
  const confirmRemoveBoq = async () => {
    if (!removalConfirmation || boqBusy) return
    setBoqBusy(true)
    try {
      await removeOriginalBoq({ ...removalConfirmation, expectedWorkbookId: removalConfirmation.workbookId })
      setRemovalConfirmation(null)
      setBoqMetadata({ projectId: removalConfirmation.projectId, sheetId: removalConfirmation.sheetId, value: null, hasImages: false })
      try {
        useWorkspaceStore.getState().clearSheetHistory(removalConfirmation.sheetId)
        const loaded = await useWorkspaceStore.getState().load(removalConfirmation.projectId, true)
        const latest = useWorkspaceStore.getState()
        if (!loaded || latest.project?.id !== removalConfirmation.projectId || !latest.sheets.some((item) => item.id === removalConfirmation.sheetId)) throw new Error('The project workspace did not return the removed worksheet.')
        notify('Original BOQ removed and worksheet cleared.', 'success')
      } catch (error) {
        setRemovalRecovery({ projectId: removalConfirmation.projectId, sheetId: removalConfirmation.sheetId, error: error.message })
      }
    } catch (error) {
      setRemovalConfirmation(null)
      notify(error.message, 'error')
    } finally { setBoqBusy(false) }
  }
  const retryRemovalWorkspace = async () => {
    if (!removalRecovery || boqBusy) return
    setBoqBusy(true)
    try {
      const loaded = await useWorkspaceStore.getState().load(removalRecovery.projectId, true)
      const latest = useWorkspaceStore.getState()
      if (!loaded || latest.project?.id !== removalRecovery.projectId || !latest.sheets.some((item) => item.id === removalRecovery.sheetId)) throw new Error('The project workspace did not return the removed worksheet.')
      setRemovalRecovery(null)
      notify('Original BOQ removed and worksheet cleared.', 'success')
    } catch (error) { setRemovalRecovery((current) => current ? { ...current, error: error.message } : current) }
    finally { setBoqBusy(false) }
  }
  const leaveRemovalRecovery = async () => {
    if (boqBusy) return
    try {
      await useWorkspaceStore.getState().clear()
      navigate('/projects', { replace: true })
    } catch (error) { setRemovalRecovery((current) => current ? { ...current, error: error.message } : current) }
  }
  if (removalRecovery) return <section className="upload-boq-page upload-boq-recovery"><h1>BOQ removed; workspace needs refresh</h1><p role="status">The original BOQ and worksheet data were removed, but the updated worksheet could not be loaded.</p>{removalRecovery.error && <p role="alert" className="form-error">{removalRecovery.error}</p>}<div><button className="primary-button" type="button" disabled={boqBusy} onClick={() => void retryRemovalWorkspace()}>{boqBusy ? 'Loading…' : 'Retry loading workspace'}</button><button className="secondary-button" type="button" disabled={boqBusy} onClick={() => void leaveRemovalRecovery()}>Back to Projects</button></div></section>
  return <div className="cost-workspace">
    <header className="cost-page-heading">
      <h1>Cost Load</h1>
      <p><strong>{project.name}</strong><span aria-hidden="true"> · </span>{sheet.name}</p>
    </header>
    <div className="cost-toolbar" role="group" aria-label="Worksheet tools">
      <div className="cost-toolbar-group" role="group" aria-label="Rows">
        <div className="cost-toolbar-group-actions">
          <button type="button" className="tool-button primary-tool-button" disabled={costReadOnly || rows.length >= ROW_LIMIT} onClick={addFirstRow} title={costReadOnly ? 'Start a new revision before editing costs.' : 'Append a blank row'}><Plus aria-hidden="true" /><span>Add Row</span></button>
          <button type="button" className="tool-button insert-row-button" disabled={costReadOnly || rows.length >= ROW_LIMIT} onClick={() => gridActions.current?.insertBelow()} title={costReadOnly ? 'Start a new revision before editing costs.' : 'Insert a blank row below the active row'}><ListPlus aria-hidden="true" /><span>Insert Below</span></button>
        </div>
      </div>
      <div className="cost-toolbar-group" role="group" aria-label="Excel">
        <ExcelExchangeControls actionsRef={excelActions} importStatusId="cost-load-excel-status" onStatusChange={setExcelStatus} projectName={project.name} sheet={sheet} readOnly={costReadOnly} />
        {excelStatus.linked && <small id="cost-load-excel-status" className="cost-toolbar-status" title="Excel import unavailable for workbook-backed BOQs." role="status" aria-live="polite">Excel import unavailable for workbook-backed BOQs.</small>}
      </div>
      <div className="cost-toolbar-group cost-toolbar-boq-group" role="group" aria-label="Original BOQ">
        <div className="cost-toolbar-group-actions">
          <div className="boq-upload-dropdown" ref={boqMenuRef}>
            <button type="button" className="tool-button" disabled={costReadOnly} aria-haspopup="menu" aria-controls="cost-load-boq-menu" aria-expanded={boqMenuOpen} onClick={() => setBoqMenuOpen((open) => !open)} title={costReadOnly ? 'Start a new revision before changing the original BOQ.' : 'Manage the original BOQ for this worksheet'}>{boqMetadata ? 'BOQ options' : 'Upload BOQ'}<ChevronDown aria-hidden="true" /></button>
            {boqMenuOpen && <div id="cost-load-boq-menu" className="boq-upload-menu" role="menu" aria-label="Original BOQ actions">
              {!boqMetadata && <button type="button" role="menuitem" disabled={boqUploadDisabled} onClick={() => void startBoqUpload('upload')}><Plus aria-hidden="true" />Upload BOQ</button>}
               {boqMetadata && <><button type="button" role="menuitem" disabled={boqBusy} onClick={() => void startBoqUpload('replace')}><RefreshCw aria-hidden="true" />Replace BOQ</button><button type="button" role="menuitem" className="danger-menu-item" disabled={boqBusy} onClick={() => void openRemoveBoqConfirmation()}><Trash2 aria-hidden="true" />Remove BOQ</button></>}
            </div>}
          </div>
          <button type="button" className="tool-button" disabled={!boqMetadata} aria-describedby={!boqMetadata ? 'cost-load-boq-status' : undefined} onClick={() => void openOriginalBoq('original-boq')} title="View the saved original workbook read-only">Preview Original BOQ</button>
          <label className="pricing-factor-control">
            <span>Cost Share</span>
            {boqMetadata ? <input name="pricingFactor" readOnly={costReadOnly} aria-label="Cost Share" aria-invalid={Boolean(pricingError)} aria-describedby={pricingError ? 'pricing-factor-error' : undefined} inputMode="decimal" autoComplete="off" value={pricingDraft ?? String(effectivePricingFactor(project))} onFocus={() => { if (!costReadOnly && pricingDraft === null) setPricingDraft(String(effectivePricingFactor(project))) }} onChange={(event) => { setPricingDraft(event.target.value); setPricingError('') }} onBlur={async () => { if (pricingDraft === null || costReadOnly) return; const value = pricingDraft.trim() === '' ? null : Number(pricingDraft); if (value === effectivePricingFactor(project)) { setPricingDraft(null); return } try { const saved = await savePricingFactor(project.id, value); useWorkspaceStore.getState().syncProject(saved); setPricingDraft(null); setPricingError('') } catch (error) { setPricingError(error.message) } }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /> : <strong className="pricing-factor-value">{effectivePricingFactor(project).toFixed(2)}</strong>}
            {pricingError && <small id="pricing-factor-error" role="alert">{pricingError}</small>}
          </label>
          <button type="button" className="tool-button" disabled={!boqMetadata} aria-describedby={!boqMetadata ? 'cost-load-boq-status' : undefined} title={boqMetadata ? 'Preview validated selling prices and workbook changes.' : 'Upload an original BOQ first.'} onClick={() => setPricedExportOpen(true)}>Download Priced BOQ</button>
        </div>
        <small id="cost-load-boq-status" className="cost-toolbar-status" title={boqToolbarMessage} role="status" aria-live="polite">{boqToolbarMessage}</small>
      </div>
      <div className="cost-toolbar-group" role="group" aria-label="View">
        <div className="cost-toolbar-group-actions">
          <button type="button" className="tool-button" aria-pressed={remarkVisible} onClick={toggleRemark}>{remarkVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}{remarkVisible ? 'Hide Remark' : 'Show Remark'}</button>
          <button type="button" className="tool-button" aria-pressed={showImages} onClick={toggleImages}><Eye aria-hidden="true" />{showImages ? 'Hide Images' : 'Show Images'}</button>
        </div>
      </div>
      <div className="cost-toolbar-group cost-toolbar-assemblies" role="group" aria-label="Assemblies">
        <button type="button" className="tool-button" onClick={() => setAssembliesOpen(true)} title="Save and apply project resource assemblies"><Boxes aria-hidden="true" /><span>Assemblies</span></button>
      </div>
    </div>

      <div className="workbook-panel">
        <div className="workbook-tab-strip">
          <SheetTabs />
        </div>
        <CostGrid key={`${project.id}:${sheet.id}`} sheet={sheet} visibleIds={visibleIds} onFilterProjection={captureFilterProjection} showHistoryControls={false} actionsRef={gridActions} onAddFirstRow={addFirstRow} onImportExcel={() => excelActions.current?.openImport()} importExcelDisabled={excelStatus.linked || excelStatus.importing} importExcelDisabledReason={excelStatus.linked ? 'Import is unavailable for workbook-backed BOQs.' : 'An import is already in progress.'} onUploadBoq={() => void startBoqUpload(boqMetadata ? 'replace' : 'upload')} uploadBoqDisabled={boqMetadata ? false : boqUploadDisabled} uploadBoqDisabledReason={boqUploadReason} onSelectionSummary={setSelectionSummary} onRequestSaveAssembly={setAssemblySource} onRequestReportRemark={(target) => {
         const state = useWorkspaceStore.getState()
         const resolved = resolveReportRemarkTarget(state.sheets, target)
         if (resolved) setReportRemarkTarget({ ...resolved, initialValue: getReportRemark(state.sheets, resolved) })
       }} showImages={showImages} />
      <footer className="workbook-status" aria-label="Worksheet status and totals">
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
    {pricedExportOpen && <BoqPricedExportDialog projectId={project.id} sheetId={sheet.id} onClose={() => setPricedExportOpen(false)} />}
    {removalConfirmation && <ConfirmDialog title="Remove original BOQ?" confirmLabel={boqBusy ? 'Removing…' : 'Remove BOQ'} danger onClose={() => !boqBusy && setRemovalConfirmation(null)} onConfirm={() => void confirmRemoveBoq()}>
      <p>Remove <strong>{removalConfirmation.fileName}</strong> from <strong>{removalConfirmation.sheetName}</strong>?</p><p>This permanently deletes the original workbook, imported items, costing, quantities, sheet remarks, and images, and resets this sheet to a blank worksheet. This cannot be undone. Other sheets are unchanged.</p>
    </ConfirmDialog>}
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
