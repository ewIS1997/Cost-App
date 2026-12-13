import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, BadgeCheck, Columns3, Eye, EyeOff, FileSpreadsheet, Filter, MessageSquareText, RotateCcw, Search, Tag, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { useUiStore } from '../stores/uiStore.js'
import { formatNumber } from '../domain/calculations.js'
import { loadBoqWorkbookBlob, loadBoqWorkbookMetadata } from '../database/boqRepository.js'
import { projectRoutePath } from '../domain/projectRoutes.js'
import { displayPricingFactor, effectivePricingFactor, planBoqPricing } from '../features/upload-boq/boqPricing.js'
import { buildBoqLivePreview } from '../features/upload-boq/boqLivePreview.js'
import { BOQ_ROW_FILTERS, deriveFilteredRows, deriveVisibleColumns, deriveVisibleRowModel, deriveWorksheetMatches, getColumnFilterValues, getColumnLabel, parseExcelColumn, parseExcelRowRange } from '../features/upload-boq/boqWorksheetView.js'
import { parseBoqWorkbookForPreview } from '../features/upload-boq/boqWorkbookParse.js'
import { BoqWorksheetGrid } from '../features/upload-boq/BoqWorksheetGrid.jsx'
import { estimateSmartColumnWidths } from '../features/upload-boq/boqPreviewLayout.js'
import { clearOriginalBoqView, normalizeOriginalBoqView, originalBoqViewStorageKey, readOriginalBoqView, writeOriginalBoqView } from '../features/upload-boq/originalBoqViewStorage.js'
import { createOriginalBoqDefaultView, mergeOriginalBoqView, sameOriginalBoqPosition } from '../features/upload-boq/originalBoqViewState.js'

function initialWorksheetIndex(metadata, worksheets) {
  const savedIndex = Number(metadata?.selectedSheetIndex)
  return Number.isInteger(savedIndex) && savedIndex >= 0 && savedIndex < worksheets.length ? savedIndex : 0
}

const EMPTY_WORKSHEET_VIEW = Object.freeze({ filter: 'all', search: '', hiddenRanges: [], manualRange: null, hiddenColumns: [], headerRow: null, columnFilters: {}, columnWidths: {}, smartColumnWidths: {}, smartWidth: false, smartWrap: true, zoom: 1, smartSearch: '', position: { row: 1, column: 1, rowOffset: 0, columnOffset: 0 } })

export function OriginalBoqPage() {
  const { projectRoute } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const project = useWorkspaceStore((state) => state.project)
  const currentActiveSheetId = useWorkspaceStore((state) => state.activeSheetId)
  const activeSheetId = location.state?.boqSheetId ?? currentActiveSheetId
  const sheets = useWorkspaceStore((state) => state.sheets)
  const saveStatus = useWorkspaceStore((state) => state.saveStatus)
  const [metadata, setMetadata] = useState(null)
  const [parsed, setParsed] = useState(null)
  const [worksheetIndex, setWorksheetIndex] = useState('')
  const [worksheet, setWorksheet] = useState(null)
  const [loadedWorksheetIndex, setLoadedWorksheetIndex] = useState('')
  const [loadingWorkbook, setLoadingWorkbook] = useState(true)
  const [loadingWorksheet, setLoadingWorksheet] = useState(false)
  const [error, setError] = useState('')
  const [worksheetError, setWorksheetError] = useState('')
  const [viewsByWorksheet, setViewsByWorksheet] = useState({})
  const [filteredWorksheetRows, setFilteredWorksheetRows] = useState(null)
  const [viewRevision, setViewRevision] = useState(0)
  const [openPanel, setOpenPanel] = useState('')
  const [rowRangeDraft, setRowRangeDraft] = useState('')
  const [hideRangeDraft, setHideRangeDraft] = useState('')
  const [columnSearch, setColumnSearch] = useState('')
  const [jumpColumnDraft, setJumpColumnDraft] = useState('')
  const [jumpColumn, setJumpColumn] = useState(null)
  const jumpRequestId = useRef(0)
  const [viewError, setViewError] = useState('')
  const [searchByWorksheet, setSearchByWorksheet] = useState({})
  const [settledSearch, setSettledSearch] = useState('')
  const [settledSearchSheet, setSettledSearchSheet] = useState('')
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [headerRowDraft, setHeaderRowDraft] = useState({ worksheet: '', value: '' })
  const [headerError, setHeaderError] = useState('')
  const [filterColumn, setFilterColumn] = useState(null)
  const clearFilterColumn = useCallback(() => setFilterColumn(null), [])
  const rowsButtonRef = useRef(null)
  const columnsButtonRef = useRef(null)

  const livePreview = useMemo(() => {
    if (!project || !metadata || worksheetIndex === '') return { cells: new Map(), summary: { priced: 0, unpriced: 0, conflict: 0, missing: 0 }, issues: [] }
    try {
      const pricing = planBoqPricing({ project, sheets, metadata })
      return { ...buildBoqLivePreview({ project, sheets, metadata, worksheetIndex: Number(worksheetIndex), pricingItems: pricing.items }), pricingItems: pricing.items }
    } catch (cause) {
      return { cells: new Map(), summary: { priced: 0, unpriced: 0, conflict: 0, missing: 0 }, issues: [], pricingError: cause.message }
    }
  }, [project, sheets, metadata, worksheetIndex])
  const currencyLabel = useUiStore((state) => state.preferences?.currencyLabel ?? '')
  const displayLiveCells = useMemo(() => new Map([...livePreview.cells].map(([address, cell]) => [
    address,
    cell.kind === 'rate'
      ? { ...cell, value: `${formatNumber(cell.value, { decimals: 2 })}${currencyLabel ? ` ${currencyLabel}` : ''}` }
      : cell,
  ])), [livePreview.cells, currencyLabel])
  const storageKey = worksheetIndex === '' ? null : originalBoqViewStorageKey(project?.id, worksheetIndex, metadata?.workbookId)
  const defaultView = useMemo(() => createOriginalBoqDefaultView({ metadata, worksheetIndex, emptyView: EMPTY_WORKSHEET_VIEW }), [metadata, worksheetIndex])
  const storedView = useMemo(() => {
    return storageKey ? readOriginalBoqView(storageKey, defaultView) : null
  }, [storageKey, defaultView])
  const currentView = viewsByWorksheet[worksheetIndex] ?? storedView ?? defaultView
  const smartSearch = searchByWorksheet[String(worksheetIndex)] ?? currentView.smartSearch ?? ''
  const zoom = currentView.zoom ?? 1
  const { filter: rowStatusFilter, search: rowItemSearch, hiddenRanges: hiddenRowRanges, manualRange: rowRange, headerRow: filterHeaderRow, columnFilters } = currentView
  const isImportedWorksheet = Boolean(metadata && worksheetIndex !== '' && Number(worksheetIndex) === metadata.selectedSheetIndex)
  const calculatedFilteredRows = useMemo(() => deriveFilteredRows({ worksheet, liveCells: displayLiveCells, rowCount: worksheet?.rowCount ?? 0, headerRow: filterHeaderRow, filters: columnFilters }), [worksheet, displayLiveCells, filterHeaderRow, columnFilters])
  const filteredViewActive = Object.values(columnFilters ?? {}).some((filter) => filter && (Array.isArray(filter.selected) || filter.condition || filter.search))
  const statusViewActive = rowStatusFilter !== 'all' || Boolean(rowItemSearch.trim())
  const viewScopeKey = `${project?.id ?? ''}:${metadata?.workbookId ?? ''}:${worksheetIndex}:${filterHeaderRow ?? ''}`
  const stableFilteredRows = filteredWorksheetRows?.scopeKey === viewScopeKey
    ? filteredWorksheetRows.rows
    : filteredViewActive || statusViewActive
      ? deriveVisibleRowModel({
        rowCount: worksheet?.rowCount ?? 0,
        worksheetIndex: Number(worksheetIndex), metadata,
        filter: rowStatusFilter, search: rowItemSearch,
        pricingItems: livePreview.pricingItems ?? [], headerRow: filterHeaderRow,
        filteredRows: calculatedFilteredRows,
      }).sourceRows
      : null
  const visibleRows = useMemo(() => deriveVisibleRowModel({
    rowCount: worksheet?.rowCount ?? 0,
    worksheetIndex: Number(worksheetIndex), metadata,
    filter: stableFilteredRows === null ? rowStatusFilter : 'all', search: stableFilteredRows === null ? rowItemSearch : '',
    hiddenRanges: hiddenRowRanges, manualRange: rowRange,
    pricingItems: livePreview.pricingItems ?? [],
    headerRow: filterHeaderRow,
    filteredRows: stableFilteredRows,
  }), [worksheet, worksheetIndex, metadata, rowStatusFilter, rowItemSearch, hiddenRowRanges, rowRange, filterHeaderRow, stableFilteredRows, livePreview.pricingItems])
  const unfilteredRows = useMemo(() => deriveVisibleRowModel({
    rowCount: worksheet?.rowCount ?? 0,
    worksheetIndex: Number(worksheetIndex), metadata,
    filter: rowStatusFilter, search: rowItemSearch,
    hiddenRanges: hiddenRowRanges, manualRange: rowRange,
    pricingItems: livePreview.pricingItems ?? [], headerRow: filterHeaderRow,
  }), [worksheet?.rowCount, worksheetIndex, metadata, rowStatusFilter, rowItemSearch, hiddenRowRanges, rowRange, filterHeaderRow, livePreview.pricingItems])
  const visibleColumns = useMemo(() => deriveVisibleColumns(worksheet?.columnCount ?? 0, currentView.hiddenColumns), [worksheet?.columnCount, currentView.hiddenColumns])
  const restrictedRows = visibleRows.count !== (worksheet?.rowCount ?? 0)
  const restrictedColumns = visibleColumns.length !== (worksheet?.columnCount ?? 0)
  const hasRestrictedRowView = restrictedRows || currentView.filter !== 'all' || Boolean(currentView.search) || Boolean(currentView.manualRange) || currentView.hiddenRanges.length > 0
  const filteredColumns = useMemo(() => {
    const query = columnSearch.trim().toLocaleLowerCase()
    return Array.from({ length: worksheet?.columnCount ?? 0 }, (_, index) => index + 1)
      .map((column) => ({ column, label: getColumnLabel(column, isImportedWorksheet ? metadata?.columns : {}), hidden: currentView.hiddenColumns.includes(column) }))
      .filter(({ label }) => !query || label.toLocaleLowerCase().includes(query))
      .slice(0, 80)
  }, [worksheet?.columnCount, currentView.hiddenColumns, columnSearch, isImportedWorksheet, metadata?.columns])
  const searchIsCurrent = settledSearchSheet === String(worksheetIndex) && settledSearch === smartSearch
  const matches = useMemo(() => deriveWorksheetMatches({ worksheet, liveCells: displayLiveCells, query: searchIsCurrent ? settledSearch : '', visibleRows, visibleColumns, headerRow: filterHeaderRow }), [worksheet, displayLiveCells, settledSearch, searchIsCurrent, visibleRows, visibleColumns, filterHeaderRow])
  const effectiveMatchIndex = Math.min(activeMatchIndex, Math.max(0, matches.length - 1))
  const activeMatch = matches.length ? matches[effectiveMatchIndex] : null
  const activeFilterValues = useMemo(() => filterColumn === null ? [] : getColumnFilterValues({ worksheet, liveCells: displayLiveCells, column: filterColumn, headerRow: filterHeaderRow, rows: unfilteredRows, filters: columnFilters }), [filterColumn, worksheet, displayLiveCells, filterHeaderRow, columnFilters, unfilteredRows])

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setSettledSearch(smartSearch)
      setSettledSearchSheet(String(worksheetIndex))
    }, 180)
    return () => window.clearTimeout(timeout)
  }, [smartSearch, worksheetIndex])

  useEffect(() => {
    if (!storageKey || worksheetIndex === '' || worksheet?.name !== parsed?.worksheets?.[Number(worksheetIndex)]?.name) return undefined
    const timeout = window.setTimeout(() => {
      const view = normalizeOriginalBoqView({ ...currentView, zoom, smartSearch }, EMPTY_WORKSHEET_VIEW, worksheet)
      writeOriginalBoqView(storageKey, view, EMPTY_WORKSHEET_VIEW)
    }, 220)
    return () => window.clearTimeout(timeout)
  }, [storageKey, worksheetIndex, currentView, zoom, smartSearch, worksheet, parsed])

  function updateCurrentView(update) {
    setViewsByWorksheet((current) => {
      const key = String(worksheetIndex)
      return { ...current, [key]: mergeOriginalBoqView(current[key] ?? currentView, update) }
    })
    setViewError('')
  }

  function captureFilteredWorksheetRows({ statusFilter = rowStatusFilter, itemSearch = rowItemSearch, filters = columnFilters, headerRow = filterHeaderRow } = {}) {
    if (!worksheet || loadedWorksheetIndex !== String(worksheetIndex)) return null
    const hasColumnFilter = Object.values(filters ?? {}).some((filter) => filter && (Array.isArray(filter.selected) || filter.condition || filter.search))
    if (!hasColumnFilter && statusFilter === 'all' && !itemSearch.trim()) return null
    const columnRows = deriveFilteredRows({ worksheet, liveCells: displayLiveCells, rowCount: worksheet.rowCount, headerRow, filters })
    const model = deriveVisibleRowModel({
      rowCount: worksheet.rowCount,
      worksheetIndex: Number(worksheetIndex), metadata,
      filter: statusFilter, search: itemSearch,
      pricingItems: livePreview.pricingItems ?? [],
      headerRow,
      filteredRows: columnRows,
    })
    return { scopeKey: `${project?.id ?? ''}:${metadata?.workbookId ?? ''}:${worksheetIndex}:${headerRow ?? ''}`, rows: model.sourceRows ?? Array.from({ length: model.count }, (_, index) => model.at(index)) }
  }

  function setSmartSearch(value) {
    setSearchByWorksheet((current) => ({ ...current, [String(worksheetIndex)]: value }))
    setActiveMatchIndex(0)
  }

  function selectHeaderRow(value) {
    const row = value === '' ? null : Number(value)
    if (row !== null && (!Number.isSafeInteger(row) || row < 1 || row > (worksheet?.rowCount ?? 0))) {
      setHeaderError(`Enter an Excel row between 1 and ${(worksheet?.rowCount ?? 0).toLocaleString()}.`)
      return
    }
    updateCurrentView({ headerRow: row, columnFilters: {} })
    setFilteredWorksheetRows(captureFilteredWorksheetRows({ statusFilter: rowStatusFilter, itemSearch: rowItemSearch, filters: {}, headerRow: row }))
    setHeaderRowDraft({ worksheet: String(worksheetIndex), value: row ? String(row) : '' })
    setHeaderError('')
    setFilterColumn(null)
  }

  function resizeColumn(column, width) {
    const columnWidths = { ...currentView.columnWidths }
    if (width === null) delete columnWidths[column]
    else columnWidths[column] = width
    updateCurrentView({ columnWidths })
  }

  function toggleSmartWidth() {
    if (currentView.smartWidth) {
      updateCurrentView({ smartWidth: false })
      return
    }
    const smartColumnWidths = estimateSmartColumnWidths({ worksheet, columns: visibleColumns, liveCells: displayLiveCells, headerRow: filterHeaderRow })
    updateCurrentView({ smartWidth: true, smartColumnWidths })
  }

  const updateGridPosition = useCallback((position) => {
    if (sameOriginalBoqPosition(currentView.position, position)) return
    const nextView = { ...currentView, zoom, smartSearch, position }
    setViewsByWorksheet((current) => {
      const key = String(worksheetIndex)
      return { ...current, [key]: mergeOriginalBoqView(current[key] ?? currentView, { position }) }
    })
    if (storageKey) writeOriginalBoqView(storageKey, nextView, EMPTY_WORKSHEET_VIEW, undefined)
  }, [worksheetIndex, currentView, zoom, smartSearch, storageKey])

  function resetCurrentView() {
    if (storageKey) clearOriginalBoqView(storageKey)
    updateCurrentView({ ...defaultView })
    setFilteredWorksheetRows(null)
    setViewRevision((revision) => revision + 1)
    setFilterColumn(null)
    setViewError('')
    setRowRangeDraft('')
    setHideRangeDraft('')
    setHeaderError('')
    setHeaderRowDraft({ worksheet: String(worksheetIndex), value: defaultView.headerRow ? String(defaultView.headerRow) : '' })
    setSmartSearch('')
    setSettledSearch('')
    setSettledSearchSheet(String(worksheetIndex))
    setActiveMatchIndex(0)
  }

  function changeColumnFilter(column, filter) {
    const columnFilters = { ...currentView.columnFilters }
    if (filter) columnFilters[column] = filter
    else delete columnFilters[column]
    updateCurrentView({ columnFilters })
    setFilteredWorksheetRows(captureFilteredWorksheetRows({ filters: columnFilters }))
  }

  function closeViewPanel() {
    const previousPanel = openPanel
    setOpenPanel('')
    if (previousPanel === 'rows') rowsButtonRef.current?.focus()
    if (previousPanel === 'columns') columnsButtonRef.current?.focus()
  }

  function addHiddenRange(event) {
    event.preventDefault()
    try {
      const range = parseExcelRowRange(hideRangeDraft, worksheet?.rowCount ?? 0)
      updateCurrentView({ hiddenRanges: [...currentView.hiddenRanges, range] })
      setHideRangeDraft('')
    } catch (cause) { setViewError(cause.message) }
  }

  function applyManualRange(event) {
    event.preventDefault()
    try {
      updateCurrentView({ manualRange: rowRangeDraft ? parseExcelRowRange(rowRangeDraft, worksheet?.rowCount ?? 0) : null })
      setRowRangeDraft('')
    } catch (cause) { setViewError(cause.message) }
  }

  function jumpToColumn(event) {
    event.preventDefault()
    try {
      const column = parseExcelColumn(jumpColumnDraft, worksheet?.columnCount ?? 0)
      updateCurrentView({ hiddenColumns: currentView.hiddenColumns.filter((hidden) => hidden !== column) })
      setJumpColumn({ column, requestId: ++jumpRequestId.current })
      setJumpColumnDraft('')
      setOpenPanel('')
    } catch (cause) { setViewError(cause.message) }
  }
  useEffect(() => {
    let alive = true
    async function loadOriginal() {
      setLoadingWorkbook(true)
      setError('')
      setParsed(null)
      setWorksheet(null)
      setLoadedWorksheetIndex('')
      setMetadata(null)
      setWorksheetIndex('')
      try {
        const savedMetadata = await loadBoqWorkbookMetadata(project.id, activeSheetId)
        if (!savedMetadata) throw new Error('No original BOQ is saved for this worksheet. Upload an original BOQ from Cost Load first.')
        if (alive) setMetadata(savedMetadata)
        const blob = await loadBoqWorkbookBlob(project.id, activeSheetId)
        if (!blob) throw new Error('The saved original workbook is unavailable. Return to Cost Load and check the BOQ backup.')
        const fileName = savedMetadata.fileName || 'Original BOQ.xlsx'
        const file = new File([blob], fileName, { type: blob.type || savedMetadata.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
        const result = await parseBoqWorkbookForPreview(file)
        if (!alive) return
        setParsed(result)
        setWorksheetIndex(String(initialWorksheetIndex(savedMetadata, result.worksheets)))
      } catch (cause) {
        if (alive) setError(`The saved original BOQ could not be previewed safely. ${cause.message}`)
      } finally {
        if (alive) setLoadingWorkbook(false)
      }
    }
    if (project?.id) void loadOriginal()
    return () => { alive = false }
  }, [project?.id, activeSheetId])

  useEffect(() => {
    let alive = true
    async function loadWorksheet() {
      setWorksheet(null)
      setLoadedWorksheetIndex('')
      setWorksheetError('')
      if (!parsed || worksheetIndex === '') return
      setLoadingWorksheet(true)
      try {
        const next = await parsed.loadOriginalWorksheet(Number(worksheetIndex))
        if (alive) {
          setWorksheet(next)
          setLoadedWorksheetIndex(String(worksheetIndex))
        }
      } catch (cause) {
        if (alive) setWorksheetError(`This worksheet could not be displayed. ${cause.message}`)
      } finally {
        if (alive) setLoadingWorksheet(false)
      }
    }
    void loadWorksheet()
    return () => { alive = false }
  }, [parsed, worksheetIndex])

  async function goBack() {
    try {
      await useWorkspaceStore.getState().guardNavigation()
      navigate(projectRoutePath(project, 'cost-load'))
    } catch (cause) {
      setError(cause.message)
    }
  }

  if (!project || !projectRoute) return <div className="placeholder-panel" role="status">Opening project…</div>

  return <div className="original-boq-page">
    <header className="original-boq-page-header">
      <div className="original-boq-page-heading">
        <button type="button" className="secondary-button" onClick={() => void goBack()}><ArrowLeft aria-hidden="true" /> Back to Cost Load</button>
        <div className="original-boq-heading-copy"><p className="eyebrow">SAVED ORIGINAL · LIVE APP VALUES</p><h1>Original BOQ</h1><span className="original-boq-project-name">{project.name}</span></div>
      </div>
      <div className="original-boq-file-summary">
        <FileSpreadsheet aria-hidden="true" />
        <span title={metadata?.fileName ?? ''}>{metadata?.fileName ?? (loadingWorkbook ? 'Loading original workbook…' : 'Original workbook unavailable')}</span>
        {parsed && !error && !worksheetError && <span className="original-boq-readonly-badge"><BadgeCheck aria-hidden="true" /> Saved original</span>}
      </div>
    </header>

    <div className="original-boq-toolbar">
      <label className="original-boq-worksheet-field"><span>Worksheet</span><select name="originalWorksheet" aria-label="Choose original BOQ worksheet" value={worksheetIndex} disabled={!parsed || loadingWorkbook || loadingWorksheet} onChange={(event) => { setWorksheet(null); setLoadedWorksheetIndex(''); setFilteredWorksheetRows(null); setWorksheetIndex(event.target.value); setFilterColumn(null); setActiveMatchIndex(0) }}>
        {(parsed?.worksheets ?? []).map((item) => <option value={item.index} key={`${item.index}:${item.name}`}>{item.name}</option>)}
      </select></label>
      <div className="original-boq-zoom" role="group" aria-label="Preview zoom">
        <button type="button" className="secondary-button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 0.7} onClick={() => updateCurrentView({ zoom: Math.max(0.7, Math.round((zoom - 0.1) * 10) / 10) })}><ZoomOut aria-hidden="true" /></button>
        <output aria-live="polite">{Math.round(zoom * 100)}%</output>
        <button type="button" className="secondary-button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 1.5} onClick={() => updateCurrentView({ zoom: Math.min(1.5, Math.round((zoom + 0.1) * 10) / 10) })}><ZoomIn aria-hidden="true" /></button>
      </div>
      <div className="original-boq-legend" aria-label="Live cell legend"><span><Tag aria-hidden="true" /> Live rate</span><span><MessageSquareText aria-hidden="true" /> Reports remark</span></div>
      <div className="original-boq-view-actions">
        <label className="original-boq-smart-search"><Search aria-hidden="true" /><input type="search" value={smartSearch} placeholder="Search worksheet cells…" aria-label="Search all visible worksheet cells" onChange={(event) => setSmartSearch(event.target.value)} />{smartSearch && <button type="button" aria-label="Clear worksheet search" onClick={() => { setSmartSearch(''); setSettledSearch(''); setActiveMatchIndex(0) }}><X aria-hidden="true" /></button>}</label>
        {smartSearch.trim() && <div className="original-boq-search-nav"><span aria-live="polite">{!searchIsCurrent ? 'Searching…' : matches.length ? `${effectiveMatchIndex + 1} of ${matches.length} matches` : 'No matches'}</span><button type="button" aria-label="Previous search match" disabled={!searchIsCurrent || !matches.length} onClick={() => setActiveMatchIndex((index) => (index - 1 + matches.length) % matches.length)}>‹</button><button type="button" aria-label="Next search match" disabled={!searchIsCurrent || !matches.length} onClick={() => setActiveMatchIndex((index) => (index + 1) % matches.length)}>›</button></div>}
        <div className="original-boq-header-row" role="group" aria-label="Header row and wrapping controls"><span>Filter header row</span><input type="number" min="1" max={worksheet?.rowCount ?? 1} inputMode="numeric" value={headerRowDraft.worksheet === String(worksheetIndex) ? headerRowDraft.value : currentView.headerRow ? String(currentView.headerRow) : ''} placeholder="None" aria-label="Excel row to use as filter header" onChange={(event) => setHeaderRowDraft({ worksheet: String(worksheetIndex), value: event.target.value })} onBlur={() => { if ((headerRowDraft.worksheet === String(worksheetIndex) ? headerRowDraft.value : '') === '') selectHeaderRow('') }} onKeyDown={(event) => { if (event.key === 'Enter') selectHeaderRow(headerRowDraft.worksheet === String(worksheetIndex) ? headerRowDraft.value : '') }} /><button type="button" className="secondary-button" onClick={() => selectHeaderRow(headerRowDraft.worksheet === String(worksheetIndex) ? headerRowDraft.value : '')}>Set</button><button type="button" className="secondary-button" aria-label="Toggle smart text wrapping" aria-pressed={currentView.smartWrap} onClick={() => updateCurrentView({ smartWrap: !currentView.smartWrap })}>Wrap {currentView.smartWrap ? 'On' : 'Off'}</button>{headerError && <small role="alert">{headerError}</small>}</div>
        <button type="button" className={`secondary-button original-boq-smart-width${currentView.smartWidth ? ' is-active' : ''}`} aria-pressed={currentView.smartWidth} disabled={!worksheet || !visibleColumns.length} onClick={toggleSmartWidth} title={currentView.smartWidth ? 'Turn Smart Width off and restore manual widths' : 'Turn Smart Width on for visible columns'}>Smart width {currentView.smartWidth ? 'On' : 'Off'}</button>
        <button ref={rowsButtonRef} type="button" className={`secondary-button original-boq-view-trigger${openPanel === 'rows' ? ' is-open' : ''}`} aria-expanded={openPanel === 'rows'} aria-controls="original-boq-rows-panel" onClick={() => { setOpenPanel((current) => current === 'rows' ? '' : 'rows'); setViewError('') }}><Filter aria-hidden="true" /> Rows{currentView.filter !== 'all' || currentView.search || currentView.manualRange || currentView.hiddenRanges.length ? <i aria-hidden="true" /> : null}</button>
        <button ref={columnsButtonRef} type="button" className={`secondary-button original-boq-view-trigger${openPanel === 'columns' ? ' is-open' : ''}`} aria-expanded={openPanel === 'columns'} aria-controls="original-boq-columns-panel" onClick={() => { setOpenPanel((current) => current === 'columns' ? '' : 'columns'); setViewError('') }}><Columns3 aria-hidden="true" /> Columns{currentView.hiddenColumns.length > 0 && <i aria-hidden="true" />}</button>
        {(hasRestrictedRowView || restrictedColumns) && <span className="original-boq-view-count">{visibleRows.count.toLocaleString()} of {(worksheet?.rowCount ?? 0).toLocaleString()} rows · {visibleColumns.length} of {(worksheet?.columnCount ?? 0)} columns</span>}
        <button type="button" className="secondary-button original-boq-reset-view" onClick={resetCurrentView}><RotateCcw aria-hidden="true" /> Reset view</button>
      </div>
      {openPanel === 'rows' && <div id="original-boq-rows-panel" className="original-boq-view-panel original-boq-rows-panel" role="region" aria-label="Row view controls" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); closeViewPanel() } }}>
        <div className="original-boq-panel-heading"><div><strong>Rows</strong><span>View only—not saved to the workbook</span></div><button type="button" className="icon-button" aria-label="Close row controls" onClick={closeViewPanel}><X aria-hidden="true" /></button></div>
        <label className="original-boq-control-field"><span>Show</span><select autoFocus value={isImportedWorksheet ? currentView.filter : 'all'} disabled={!isImportedWorksheet} onChange={(event) => { const filter = event.target.value; setFilteredWorksheetRows(captureFilteredWorksheetRows({ statusFilter: filter })); updateCurrentView({ filter }) }}>{BOQ_ROW_FILTERS.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}</select></label>
        {!isImportedWorksheet && <p className="original-boq-control-hint">BOQ status filters are available on the imported source worksheet. Use a row range to focus this sheet.</p>}
        {isImportedWorksheet && <label className="original-boq-control-field"><span>Find BOQ item</span><span className="original-boq-search-input"><Search aria-hidden="true" /><input type="search" value={currentView.search} placeholder="Code or item number" onChange={(event) => { const search = event.target.value; setFilteredWorksheetRows(captureFilteredWorksheetRows({ itemSearch: search })); updateCurrentView({ search }) }} /></span></label>}
        <form className="original-boq-range-form" onSubmit={applyManualRange}><label className="original-boq-control-field"><span>Limit to Excel rows</span><input value={rowRangeDraft} placeholder={`1:${worksheet?.rowCount ?? 0}`} inputMode="numeric" aria-describedby="original-boq-range-help" onChange={(event) => setRowRangeDraft(event.target.value)} /></label><button type="submit" className="secondary-button">Apply range</button><small id="original-boq-range-help">Enter an inclusive range, or leave blank and apply to clear the row limit.</small></form>
        <form className="original-boq-range-form" onSubmit={addHiddenRange}><label className="original-boq-control-field"><span>Hide Excel row or range</span><input value={hideRangeDraft} placeholder="e.g. 12 or 12:20" inputMode="numeric" onChange={(event) => setHideRangeDraft(event.target.value)} /></label><button type="submit" className="secondary-button"><EyeOff aria-hidden="true" /> Hide</button></form>
        {(currentView.manualRange || currentView.hiddenRanges.length > 0 || currentView.search || currentView.filter !== 'all') && <div className="original-boq-active-filters" aria-label="Active row view filters">
           {currentView.filter !== 'all' && <button type="button" className="original-boq-filter-chip" onClick={() => { setFilteredWorksheetRows(captureFilteredWorksheetRows({ statusFilter: 'all' })); updateCurrentView({ filter: 'all' }) }}>{BOQ_ROW_FILTERS.find((item) => item.value === currentView.filter)?.label}<X aria-hidden="true" /></button>}
           {currentView.search && <button type="button" className="original-boq-filter-chip" onClick={() => { setFilteredWorksheetRows(captureFilteredWorksheetRows({ itemSearch: '' })); updateCurrentView({ search: '' }) }}>Search: {currentView.search}<X aria-hidden="true" /></button>}
          {currentView.manualRange && <button type="button" className="original-boq-filter-chip" onClick={() => updateCurrentView({ manualRange: null })}>Rows {currentView.manualRange.label}<X aria-hidden="true" /></button>}
          {currentView.hiddenRanges.map((range, index) => <button type="button" className="original-boq-filter-chip" key={`${range.label}:${index}`} onClick={() => updateCurrentView({ hiddenRanges: currentView.hiddenRanges.filter((_, rangeIndex) => rangeIndex !== index) })}>Hidden {range.label}<Eye aria-hidden="true" /><X aria-hidden="true" /></button>)}
        </div>}
        {viewError && <p className="original-boq-view-error" role="alert">{viewError}</p>}
      </div>}
      {openPanel === 'columns' && <div id="original-boq-columns-panel" className="original-boq-view-panel original-boq-columns-panel" role="region" aria-label="Column visibility controls" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); closeViewPanel() } }}>
        <div className="original-boq-panel-heading"><div><strong>Columns</strong><span>Hidden columns remain in the workbook</span></div><button type="button" className="icon-button" aria-label="Close column controls" onClick={closeViewPanel}><X aria-hidden="true" /></button></div>
        <label className="original-boq-control-field"><span>Find a column</span><span className="original-boq-search-input"><Search aria-hidden="true" /><input autoFocus type="search" value={columnSearch} placeholder="Column letter or field" onChange={(event) => setColumnSearch(event.target.value)} /></span></label>
        <form className="original-boq-range-form original-boq-jump-form" onSubmit={jumpToColumn}><label className="original-boq-control-field"><span>Jump to Excel column</span><input value={jumpColumnDraft} placeholder="e.g. AA" onChange={(event) => setJumpColumnDraft(event.target.value)} /></label><button type="submit" className="secondary-button">Go</button></form>
        <button type="button" className="original-boq-show-all" disabled={!currentView.hiddenColumns.length} onClick={() => updateCurrentView({ hiddenColumns: [] })}><Eye aria-hidden="true" /> Show all columns</button>
        <div className="original-boq-column-list" aria-label="Worksheet columns">{filteredColumns.map(({ column, label, hidden }) => <label key={column} className="original-boq-column-option"><input type="checkbox" checked={!hidden} onChange={() => updateCurrentView({ hiddenColumns: hidden ? currentView.hiddenColumns.filter((item) => item !== column) : [...currentView.hiddenColumns, column] })} /><span>{label}</span><small>{hidden ? 'Hidden' : 'Visible'}</small></label>)}{filteredColumns.length === 80 && <p className="original-boq-control-hint">Showing the first 80 matching columns. Search by letter to find others.</p>}{!filteredColumns.length && <p className="original-boq-control-hint">No columns match that search.</p>}</div>
        {viewError && <p className="original-boq-view-error" role="alert">{viewError}</p>}
      </div>}
    </div>

    <section className="original-boq-live-status" aria-label="Live BOQ pricing status">
       <div className="original-boq-live-status-copy"><strong>Live from Cost Load &amp; Reports</strong><span>Rate = unit cost ÷ pricing factor ({displayPricingFactor(effectivePricingFactor(project))}). The saved workbook is not changed.</span></div>
      {worksheetIndex !== '' && Number(worksheetIndex) === metadata?.selectedSheetIndex && <div className="original-boq-live-counts" aria-live="polite"><span><strong>{livePreview.summary.priced}</strong> priced</span><span><strong>{livePreview.summary.unpriced}</strong> unpriced</span><span><strong>{livePreview.summary.conflict}</strong> conflicts</span><span><strong>{livePreview.summary.missing}</strong> missing</span></div>}
      <span className={`original-boq-save-state${saveStatus === 'Save failed' ? ' is-error' : saveStatus !== 'Saved' ? ' is-pending' : ''}`} role="status"><i aria-hidden="true" />{saveStatus === 'Saved' ? 'Saved' : saveStatus === 'Save failed' ? 'Save failed' : saveStatus === 'Saving...' ? 'Saving…' : 'Unsaved changes'}</span>
    </section>
    <div className="original-boq-live-messages" aria-live="polite">
      {livePreview.pricingError && <p className="original-boq-live-message">Live prices are temporarily unavailable: {livePreview.pricingError}</p>}
      {livePreview.mappingError && <p className="original-boq-live-message">{livePreview.mappingError}</p>}
      {livePreview.issues?.length > 0 && <p className="original-boq-live-message">Some BOQ items have no live rate: {livePreview.issues.join(' ')}</p>}
      {metadata && worksheetIndex !== '' && Number(worksheetIndex) === metadata.selectedSheetIndex && (metadata.columns?.rate || metadata.columns?.remark) && (!metadata.columns?.rate || !metadata.columns?.remark) && <p className="original-boq-live-message">Only mapped columns are overlaid: {!metadata.columns.rate ? 'Rate is not mapped. ' : ''}{!metadata.columns.remark ? 'Remark is not mapped.' : ''}</p>}
      {metadata && worksheetIndex !== '' && Number(worksheetIndex) === metadata.selectedSheetIndex && !metadata.columns?.rate && !metadata.columns?.remark && <p className="original-boq-live-message">No Rate or Remark columns were mapped during import, so there are no live cells to overlay.</p>}
      {metadata && worksheetIndex !== '' && Number(worksheetIndex) !== metadata.selectedSheetIndex && <p className="original-boq-live-message">Live values are linked to “{metadata.selectedSheetName}”. This worksheet is shown as saved.</p>}
    </div>

    <section className="original-boq-sheet-panel" aria-label="Saved original BOQ worksheet preview">
      {loadingWorkbook && <p className="original-boq-state" role="status">Loading saved workbook safely…</p>}
      {!loadingWorkbook && loadingWorksheet && <p className="original-boq-state" role="status">Loading worksheet…</p>}
      {error && <div className="original-boq-state original-boq-state-error" role="alert"><h2>Preview unavailable</h2><p>{error}</p></div>}
      {worksheetError && <div className="original-boq-state original-boq-state-error" role="alert"><h2>Worksheet unavailable</h2><p>{worksheetError}</p><p>Choose another worksheet or return to Cost Load.</p></div>}
      {!loadingWorkbook && !loadingWorksheet && !error && !worksheetError && parsed && !worksheet && <div className="original-boq-state"><FileSpreadsheet aria-hidden="true" /><h2>No worksheet to display</h2><p>This workbook does not contain a previewable worksheet.</p></div>}
      {worksheet && loadedWorksheetIndex === String(worksheetIndex) && (visibleRows.count > 0 || currentView.headerRow) && visibleColumns.length > 0 && <BoqWorksheetGrid key={`${project.id}:${worksheetIndex}`} worksheet={worksheet} zoom={zoom} mode="view" liveCells={displayLiveCells} viewRows={visibleRows} viewColumns={visibleColumns} jumpToColumn={jumpColumn} jumpToMatch={activeMatch} viewRevision={viewRevision} columnWidths={currentView.smartWidth ? { ...currentView.smartColumnWidths, ...currentView.columnWidths } : currentView.columnWidths} onColumnWidthChange={resizeColumn} smartWrap={currentView.smartWrap} matches={matches} activeMatchIndex={effectiveMatchIndex} columnFilters={currentView.columnFilters} onOpenColumnFilter={setFilterColumn} onCloseColumnFilter={clearFilterColumn} onColumnFilterChange={changeColumnFilter} columnFilterValues={filterColumn === null ? {} : { [filterColumn]: activeFilterValues }} headerRow={currentView.headerRow} onHeaderRowChange={(row) => { selectHeaderRow(row); setHeaderRowDraft({ worksheet: String(worksheetIndex), value: String(row) }) }} savedPosition={currentView.position} onPositionChange={updateGridPosition} positionKey={storageKey} />}
      {worksheet && loadedWorksheetIndex === String(worksheetIndex) && (visibleRows.count === 0 && !currentView.headerRow || visibleColumns.length === 0) && <div className="original-boq-state"><EyeOff aria-hidden="true" /><h2>{visibleColumns.length === 0 ? 'All columns are hidden' : 'No rows match this view'}</h2><p>Your workbook is unchanged. Reset this worksheet’s view to see its full contents again.</p><button type="button" className="primary-button" onClick={resetCurrentView}>Reset view</button></div>}
    </section>

    <p className="original-boq-page-note">Highlighted cells show current app values; other cells show the saved workbook. Live values do not guarantee a cell is eligible for priced export. Formulas are not recalculated; images, charts, and some advanced formatting may differ.</p>
  </div>
}
