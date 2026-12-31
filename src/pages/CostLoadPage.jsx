import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { countMissingProjectInputs } from '../domain/projectSummary.js'
import { Boxes, Image, MessageSquareText, ListPlus, Plus, FileUp, FileSearch, FileDown, Columns3, TableProperties, ListFilter, Tags, Trash2, RefreshCw, Rows3,
  Group, ListCollapse, ListTree, ScanLine, ChevronsDownUp, ChevronsUpDown, ListTodo, Clipboard, X } from 'lucide-react'
import { ExpandingToolButton } from '../components/ExpandingToolButton.jsx'
import { ConfirmDialog } from '../components/Modal.jsx'
import { CostGrid } from '../features/cost-grid/CostGrid.jsx'
import { ExcelExchangeControls } from '../features/import-export/ExcelExchangeControls.jsx'
import { exportHorizontalCost } from '../features/import-export/horizontalCostExport.js'
import { CompactEstimateDialog, prepareCompactPreview } from '../features/import-export/CompactEstimateDialog.jsx'
import { SheetTabs } from '../features/workbook/SheetTabs.jsx'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { formatNumber, getRowDerivedValues } from '../domain/calculations.js'
import { DEFAULT_FILTER, ROW_LIMIT } from '../domain/constants.js'
import { COLUMN_DEFINITIONS, RETIRED_COLUMN_KEYS } from '../domain/columns.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { countAssignedBoqItems } from '../domain/boqItemIdentity.js'
import { projectVisibleRowIds } from '../domain/projection.js'
import { hasActiveFilters, reconcileNewVisibleIds } from '../features/filtering/visibleRowSnapshot.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { AssemblyDialog } from '../features/assemblies/AssemblyDialog.jsx'
import { RemarkEditor } from '../features/report-remarks/RemarkEditor.jsx'
import { appendBulkRemark } from '../domain/bulkBoq.js'
import { recordSavedReportsRemarkLearning } from '../database/repositories.js'
import { getReportRemark, resolveReportRemarkTarget, writeReportRemark } from '../domain/reportRemarks.js'
import { extractRemarkPhrases } from '../domain/remarkSuggestions.js'
import { saveReportsRemarkWithLearning } from '../features/report-remarks/saveReportsRemark.js'
import { BoqPricedExportDialog } from '../features/upload-boq/BoqPricedExportDialog.jsx'
import { isSheetPristineForBoqImport, loadBoqWorkbookMetadata, removeOriginalBoq, sheetHasImageAttachments } from '../database/boqRepository.js'
import { projectRoutePath } from '../domain/projectRoutes.js'
import { itemKey } from '../domain/boqItemIdentity.js'
import { BoqCategoryPicker } from '../features/boq-categories/BoqCategoryPicker.jsx'
import { AnchoredPanel } from '../features/boq-categories/AnchoredPanel.jsx'

const EMPTY_ROWS = []

const groupCommands = [
  ['all', 'Expand All', ChevronsUpDown], ['none', 'Collapse All', ChevronsDownUp],
  ['expand', 'Expand Selected', ListTree], ['collapse', 'Collapse Selected', ListCollapse],
  ['focus', 'Focus Selected BOQ', ScanLine], ['incomplete', 'Expand Incomplete', ListTodo],
]

export function CostLoadPage() {
  const gridActions = useRef(null)
  const groupsButton = useRef(null)
  const firstGroupAction = useRef(null)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const excelActions = useRef(null)
  const boqMenuRef = useRef(null)
  const categoryViewButtonRef = useRef(null)
  const [excelStatus, setExcelStatus] = useState({ linked: false, importing: false })
  const [exportingHorizontal, setExportingHorizontal] = useState(false)
  const [compactPreview, setCompactPreview] = useState(null)
  const [selectionSummary, setSelectionSummary] = useState(null)
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const [categoryViewOpen, setCategoryViewOpen] = useState(false)
  const [assembliesOpen, setAssembliesOpen] = useState(false)
  const [assemblySource, setAssemblySource] = useState(null)
  const [reportRemarkTarget, setReportRemarkTarget] = useState(null)
  const [pricedExportOpen, setPricedExportOpen] = useState(false)
  const [boqMetadataState, setBoqMetadata] = useState(null)
  const [boqAvailabilityError, setBoqAvailabilityError] = useState('')
  const [boqMenuOpen, setBoqMenuOpen] = useState(false)
  const [removalConfirmation, setRemovalConfirmation] = useState(null)
  const [removalRecovery, setRemovalRecovery] = useState(null)
  const [boqBusy, setBoqBusy] = useState(false)
  const navigate = useNavigate()
  const [showImages, setShowImages] = useState(() => { try { return localStorage.getItem('boq-cost-load-show-images') !== 'false' } catch { return true } })
  const [showBoqHeaders, setShowBoqHeaders] = useState(() => { try { return localStorage.getItem('boq-cost-load-show-boq-headers') === 'true' } catch { return false } })
  const preferences=useUiStore((state)=>state.preferences)
  const { project, sheets, assemblies, activeSheetId, mutateSheet, costViews, changeCostView, captureCostProjection, updateSheetView, resourceClipboard, setResourceClipboard } = useWorkspaceStore()
  const clipboardLabel = resourceClipboard && resourceClipboard.projectId === project?.id
    ? `${sheets.find(item => item.id === resourceClipboard.sheetId)?.name ?? resourceClipboard.sheetName} · ${resourceClipboard.sourceCode} · ${resourceClipboard.rows.length} resource${resourceClipboard.rows.length === 1 ? '' : 's'}` : ''
  const costReadOnly = project?.costRevisionState === 'released'
  const seedPhrases = useMemo(() => sheets.flatMap((item) => [...Object.values(item.data.reportRemarks ?? {}), ...Object.values(item.data.reportItemText ?? {}).map((text) => text.remark)].flatMap(extractRemarkPhrases)), [sheets])
  const sheet = sheets.find((item) => item.id === activeSheetId)
  async function downloadHorizontalCost(compact) {
    setExportingHorizontal(true)
    try {
      if (compact) setCompactPreview(await prepareCompactPreview(project, sheets))
      else await exportHorizontalCost(project, sheets)
    }
    catch (error) { notify(error.message, 'error') }
    finally { setExportingHorizontal(false) }
  }
  useEffect(() => {
    if (!sheet || costReadOnly) return
    const retiredFilterActive = RETIRED_COLUMN_KEYS.some((key) => { const f = sheet.data.filters?.[key]; return f && (f.search || f.condition || f.selected !== null) })
    const retiredSort = sheet.data.sort && RETIRED_COLUMN_KEYS.includes(COLUMN_DEFINITIONS[sheet.data.sort.col]?.key)
    if (!retiredFilterActive && !retiredSort) return
    updateSheetView(sheet.id, (draft) => {
      for (const key of RETIRED_COLUMN_KEYS) draft.filters[key] = { ...DEFAULT_FILTER }
      if (retiredSort) draft.sort = null
    })
  }, [sheet?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = sheet?.data.rows ?? EMPTY_ROWS
  const filtersActive = hasActiveFilters(sheet?.data.filters)
  const filterProjection = costViews[activeSheetId]
  const { missingCostCount, missingQuantityCount } = useMemo(
    () => countMissingProjectInputs(sheets, project?.unassignedItems ?? []), [sheets, project?.unassignedItems],
  )
  const inputWarnings = [
    missingCostCount && `${missingCostCount.toLocaleString()} missing cost`,
    missingQuantityCount && `${missingQuantityCount.toLocaleString()} missing BOQ quantity`,
  ].filter(Boolean).join(' · ')
  const reconciledProjection = useMemo(() => filtersActive && filterProjection?.ids
    ? reconcileNewVisibleIds({
      rows,
      knownIds: filterProjection.knownIds,
      visibleIds: filterProjection.ids,
      filters: sheet.data.filters,
      sort: sheet.data.sort,
    })
    : null, [filtersActive, rows, filterProjection, sheet])
  const visibleIds = useMemo(() => reconciledProjection?.visibleIds ?? projectVisibleRowIds(rows, sheet?.data.filters, sheet?.data.sort), [reconciledProjection, rows, sheet])
  useEffect(() => {
    if (!sheet || !filtersActive) return
    const known = filterProjection?.knownIds
    if (!known || known.length !== rows.length || rows.some((row, index) => known[index] !== row.id)) {
      captureCostProjection(sheet.id, visibleIds, rows)
    }
  }, [sheet, filtersActive, rows, filterProjection, visibleIds, captureCostProjection])
  const captureFilterProjection = (ids, nextFilters = sheet.data.filters, nextRows = rows) => {
    if (hasActiveFilters(nextFilters)) captureCostProjection(sheet.id, typeof ids === 'function' ? ids(visibleIds) : ids, nextRows)
  }
  const rowsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows])
  const categoryView = {
    categoryId: filterProjection?.categoryId === 'none' || project?.boqCategoryDefinitions?.some(definition => definition.id === filterProjection?.categoryId) ? filterProjection.categoryId : 'all',
    sort: filterProjection?.categorySort ?? null,
  }
  const displayedIds = useMemo(() => {
    const matching = visibleIds.filter((id) => {
      if (categoryView.categoryId === 'all') return true
      const row = rowsById.get(id)
      if (!row) return false
      const assignment = project?.boqCategoryAssignments?.[itemKey(row, sheet.id)] ?? null
      return assignment === (categoryView.categoryId === 'none' ? null : categoryView.categoryId)
    })
    if (!categoryView.sort) return matching
    return matching.map((id, index) => ({ id, index, name: (() => {
      const row = rowsById.get(id)
      return project?.boqCategoryDefinitions?.find((definition) => definition.id === project?.boqCategoryAssignments?.[itemKey(row, sheet.id)])?.name ?? 'Uncategorized'
    })() })).sort((a, b) => (a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * (categoryView.sort === 'desc' ? -1 : 1)) || a.index - b.index).map(({ id }) => id)
  }, [visibleIds, rowsById, categoryView.categoryId, categoryView.sort, project, sheet])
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
   const visibleRows = displayedIds.map((id) => rowsById.get(id)).filter(Boolean)
  const total = visibleRows.reduce((sum, row) => sum + (getRowDerivedValues(row).totalCost ?? 0), 0)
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
  const toggleBoqHeaders = () => setShowBoqHeaders((current) => {
    const next = !current
    try { localStorage.setItem('boq-cost-load-show-boq-headers', String(next)) } catch { /* Keep the in-memory preference. */ }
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
  return <div className="cost-workspace sheet-style">
    <h1 className="visually-hidden">Cost Load</h1>
    <header className="cost-toolbar" role="group" aria-label="Worksheet tools" onFocusCapture={(event) => {
      // Portaled dialogs also bubble React focus events; only reveal ribbon controls.
      if (event.target instanceof HTMLElement && event.currentTarget.contains(event.target)) {
        event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }}>
      <div className="cost-toolbar-group" role="group" aria-label="Rows">
        <div className="cost-toolbar-group-actions">
          <ExpandingToolButton label="Add Row" className="primary-tool-button" disabled={costReadOnly || rows.length >= ROW_LIMIT} onClick={addFirstRow} title={costReadOnly ? 'Start a new revision before editing costs.' : 'Append a blank row'}><Plus aria-hidden="true" /></ExpandingToolButton>
          <ExpandingToolButton label="Insert Below" className="insert-row-button" disabled={costReadOnly || rows.length >= ROW_LIMIT} onClick={() => gridActions.current?.insertBelow()} title={costReadOnly ? 'Start a new revision before editing costs.' : 'Insert a blank row below the active row'}><ListPlus aria-hidden="true" /></ExpandingToolButton>
        </div>
      </div>
      <div className="cost-toolbar-group" role="group" aria-label="Excel">
        <ExcelExchangeControls iconOnly actionsRef={excelActions} importStatusId="cost-load-excel-status" onStatusChange={setExcelStatus} projectName={project.name} sheet={sheet} readOnly={costReadOnly} />
        <ExpandingToolButton label="Export Horizontal Estimate" title="Export all BOQ items with editable consumption, resource rates and pricing factors" disabled={exportingHorizontal || excelStatus.importing} onClick={() => downloadHorizontalCost(false)}><Columns3 aria-hidden="true" /></ExpandingToolButton>
        <ExpandingToolButton label="Export Compact Horizontal Estimate" title="Review categories and export unit costs and selling prices" disabled={exportingHorizontal || excelStatus.importing} onClick={() => downloadHorizontalCost(true)}><TableProperties aria-hidden="true" /></ExpandingToolButton>
        {excelStatus.linked && <small id="cost-load-excel-status" className="cost-toolbar-status" title="Excel import unavailable for workbook-backed BOQs." role="status" aria-live="polite">Excel import unavailable for workbook-backed BOQs.</small>}
      </div>
      <div className="cost-toolbar-group cost-toolbar-boq-group" role="group" aria-label="Original BOQ">
        <div className="cost-toolbar-group-actions">
          <div className="boq-upload-dropdown" ref={boqMenuRef}>
            <ExpandingToolButton label={boqMetadata ? 'BOQ Options' : 'Upload BOQ'} disabled={costReadOnly} aria-haspopup="menu" aria-controls="cost-load-boq-menu" aria-expanded={boqMenuOpen} onClick={() => setBoqMenuOpen((open) => !open)} title={costReadOnly ? 'Start a new revision before changing the original BOQ.' : 'Manage the original BOQ for this worksheet'}><FileUp aria-hidden="true" /></ExpandingToolButton>
              {boqMenuOpen && <AnchoredPanel anchor={boqMenuRef.current} onClose={() => setBoqMenuOpen(false)} label="Original BOQ actions"><div id="cost-load-boq-menu" className="boq-upload-menu" role="menu" aria-label="Original BOQ actions" style={{ position: 'static', boxShadow: 'none', border: 0 }}>
              {!boqMetadata && <button type="button" role="menuitem" disabled={boqUploadDisabled} onClick={() => void startBoqUpload('upload')}><Plus aria-hidden="true" />Upload BOQ</button>}
               {boqMetadata && <><button type="button" role="menuitem" disabled={boqBusy} onClick={() => void startBoqUpload('replace')}><RefreshCw aria-hidden="true" />Replace BOQ</button><button type="button" role="menuitem" className="danger-menu-item" disabled={boqBusy} onClick={() => void openRemoveBoqConfirmation()}><Trash2 aria-hidden="true" />Remove BOQ</button></>}
            </div></AnchoredPanel>}
          </div>
          <ExpandingToolButton label="Preview Original BOQ" disabled={!boqMetadata} aria-describedby={!boqMetadata ? 'cost-load-boq-status' : undefined} onClick={() => void openOriginalBoq('original-boq')} title="View the saved original workbook read-only"><FileSearch aria-hidden="true" /></ExpandingToolButton>
          <ExpandingToolButton label="Download Priced BOQ" disabled={!boqMetadata} aria-describedby={!boqMetadata ? 'cost-load-boq-status' : undefined} title={boqMetadata ? 'Preview validated selling prices and workbook changes.' : 'Upload an original BOQ first.'} onClick={() => setPricedExportOpen(true)}><FileDown aria-hidden="true" /></ExpandingToolButton>
        </div>
        <small id="cost-load-boq-status" className="cost-toolbar-status" title={boqToolbarMessage} role="status" aria-live="polite">{boqToolbarMessage}</small>
      </div>
       <div className="cost-toolbar-group" role="group" aria-label="View">
         <div className="cost-toolbar-group-actions">
            <ExpandingToolButton label="Categories: Filter / Sort" aria-expanded={categoryViewOpen} aria-pressed={categoryView.categoryId !== 'all' || Boolean(categoryView.sort)} onClick={() => setCategoryViewOpen((open) => !open)} ref={categoryViewButtonRef}><ListFilter aria-hidden="true" /></ExpandingToolButton>
            <ExpandingToolButton label="Manage BOQ Categories" disabled={costReadOnly} onClick={() => setCategoriesOpen(true)}><Tags aria-hidden="true" /></ExpandingToolButton>
           <ExpandingToolButton label={remarkVisible ? 'Hide Remark' : 'Show Remark'} aria-pressed={remarkVisible} onClick={toggleRemark}><MessageSquareText aria-hidden="true" /></ExpandingToolButton>
           <ExpandingToolButton label={showImages ? 'Hide Images' : 'Show Images'} aria-pressed={showImages} onClick={toggleImages}><Image aria-hidden="true" /></ExpandingToolButton>
            <ExpandingToolButton label={showBoqHeaders ? 'Hide BOQ Headers' : 'Show BOQ Headers'} aria-pressed={showBoqHeaders} onClick={toggleBoqHeaders} title="Show a header with BOQ code, description and quantity above each BOQ item"><Rows3 aria-hidden="true" /></ExpandingToolButton>
            <ExpandingToolButton label="BOQ Groups" ref={groupsButton} aria-expanded={groupsOpen} aria-haspopup="dialog" disabled={!showBoqHeaders || !rows.length} title={showBoqHeaders ? 'Expand, collapse or focus BOQ groups' : 'Show BOQ Headers to use grouping'} onClick={() => setGroupsOpen(open => !open)}><Group aria-hidden="true" /></ExpandingToolButton>
        </div>
      </div>
      <div className="cost-toolbar-group cost-toolbar-assemblies" role="group" aria-label="Assemblies">
        <ExpandingToolButton label="Assemblies" onClick={() => setAssembliesOpen(true)} title="Save and apply project resource assemblies"><Boxes aria-hidden="true" /></ExpandingToolButton>
      </div>
      {clipboardLabel && <div className="cost-resource-clipboard">
        <Clipboard size={14} aria-hidden="true" />
        <span role="status" title={clipboardLabel}>{clipboardLabel}</span>
        <button type="button" aria-label="Clear resource clipboard" title="Clear resource clipboard" onClick={() => setResourceClipboard(null)}><X size={14} aria-hidden="true" /></button>
      </div>}
      {inputWarnings && <small className="cost-input-warnings" role="status" title="All worksheets and unassigned items, including filtered rows">
        Project: {inputWarnings}
      </small>}
    </header>

      <div className="workbook-panel">
          <CostGrid key={`${project.id}:${sheet.id}`} sheet={sheet} visibleIds={displayedIds} onFilterProjection={captureFilterProjection} showHistoryControls={false} actionsRef={gridActions} onAddFirstRow={addFirstRow} onImportExcel={() => excelActions.current?.openImport()} importExcelDisabled={excelStatus.linked || excelStatus.importing} importExcelDisabledReason={excelStatus.linked ? 'Import is unavailable for workbook-backed BOQs.' : 'An import is already in progress.'} onUploadBoq={() => void startBoqUpload(boqMetadata ? 'replace' : 'upload')} uploadBoqDisabled={boqMetadata ? false : boqUploadDisabled} uploadBoqDisabledReason={boqUploadReason} onSelectionSummary={setSelectionSummary} onRequestSaveAssembly={setAssemblySource} onRequestReportRemark={(target) => {
         const state = useWorkspaceStore.getState()
         if (target.keys) { setReportRemarkTarget(target); return }
         const resolved = resolveReportRemarkTarget(state.sheets, target)
         if (resolved) setReportRemarkTarget({ ...resolved, initialValue: getReportRemark(state.sheets, resolved) })
         }} showImages={showImages} showBoqHeaders={showBoqHeaders} categoryFilter={categoryView.categoryId} />
        <div className="workbook-tab-strip">
          <SheetTabs />
        </div>
      <footer className="workbook-status" aria-label="Worksheet status and totals">
        <span className="workbook-status-metric"><small>{visibleRows.length === rows.length ? 'Rows' : 'Rows shown'}</small><strong>{visibleRows.length === rows.length ? visibleRows.length.toLocaleString() : `${visibleRows.length.toLocaleString()} / ${rows.length.toLocaleString()}`}</strong></span>
        <span className="workbook-status-metric"><small>BOQ items</small><strong>{boqItemCount.toLocaleString()}</strong></span>
        {selectionSummary?.kind === 'headers' && <span className="workbook-selection-summary" aria-live="polite"><strong>{selectionSummary.count} BOQ {selectionSummary.count === 1 ? 'item' : 'items'} selected</strong></span>}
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
      {compactPreview?.project.id === project.id && <CompactEstimateDialog preview={compactPreview} onClose={() => setCompactPreview(null)} />}
      {pricedExportOpen && <BoqPricedExportDialog projectId={project.id} sheetId={sheet.id} onClose={() => setPricedExportOpen(false)} />}
      {groupsOpen && showBoqHeaders && <AnchoredPanel anchor={groupsButton.current} initialFocusRef={firstGroupAction} onClose={() => setGroupsOpen(false)} label="BOQ Groups" className="boq-category-view-menu boq-groups-menu">
        {groupCommands.map(([command, label, Icon], i) => <button key={command} type="button" ref={i === 0 ? firstGroupAction : undefined} onClick={() => {
          gridActions.current?.applyGroupCommand(command)
          setGroupsOpen(false)
        }}><Icon size={16} aria-hidden="true" />{label}</button>)}
        <small>Ctrl+click headers to select items, or Shift+click for a range.</small>
      </AnchoredPanel>}
      {categoryViewOpen && <AnchoredPanel anchor={categoryViewButtonRef.current} onClose={() => setCategoryViewOpen(false)} label="Filter or sort categories" className="boq-category-view-menu">
        <label>Show categories<select value={categoryView.categoryId} onChange={(event) => changeCostView(sheet.id, { categoryId: event.target.value })}><option value="all">All categories</option><option value="none">Uncategorized</option>{(project?.boqCategoryDefinitions ?? []).map((definition) => <option value={definition.id} key={definition.id}>{definition.name}</option>)}</select></label>
        <label>Sort by category<select value={categoryView.sort ?? ''} onChange={(event) => changeCostView(sheet.id, { categorySort: event.target.value || null })}><option value="">Worksheet order</option><option value="asc">A to Z</option><option value="desc">Z to A</option></select></label>
        <button type="button" onClick={() => setCategoryViewOpen(false)}>Done</button>
      </AnchoredPanel>}
      {categoriesOpen && <BoqCategoryPicker projectId={project.id} startInManageMode onClose={() => setCategoriesOpen(false)} />}
    {removalConfirmation && <ConfirmDialog title="Remove original BOQ?" confirmLabel={boqBusy ? 'Removing…' : 'Remove BOQ'} danger onClose={() => !boqBusy && setRemovalConfirmation(null)} onConfirm={() => void confirmRemoveBoq()}>
      <p>Remove <strong>{removalConfirmation.fileName}</strong> from <strong>{removalConfirmation.sheetName}</strong>?</p><p>This permanently deletes the original workbook, imported items, costing, quantities, sheet remarks, and images, and resets this sheet to a blank worksheet. This cannot be undone. Other sheets are unchanged.</p>
    </ConfirmDialog>}
    {reportRemarkTarget && (() => {
      const currentTarget = reportRemarkTarget
      if (currentTarget.keys) return <RemarkEditor dialog title="Add Bulk Remark"
        label={`Append to Reports Remarks for ${currentTarget.keys.length} BOQ items`} seedPhrases={seedPhrases}
        onSave={(value) => {
          if (sheet.id !== currentTarget.sheetId) throw new Error('Return to the selected worksheet first.')
          mutateSheet(sheet.id, draft => appendBulkRemark(draft, sheet.id, currentTarget.keys, value))
          // A bulk append is a single writing event even when it changes many items.
          void useWorkspaceStore.getState().flushProject(project.id).then(() => recordSavedReportsRemarkLearning(value))
            .then(learned => { if (learned) window.dispatchEvent(new Event('smart-writing-history-updated')) })
            .catch(reason => notify(`Could not finish saving the bulk remark or its history: ${reason.message}`, 'warning'))
        }} onCancel={() => setReportRemarkTarget(null)} />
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
