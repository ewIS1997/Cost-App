import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownAZ, ArrowUpAZ, Columns3, Download, Eye, Filter, Undo2, Redo2 } from 'lucide-react'
import { ConfirmDialog, Modal } from '../components/Modal.jsx'
import { SellingBreakdown } from '../features/pricing/Pricing.jsx'
import { usePricing, moneyText } from '../features/pricing/pricingContext.js'
import { calculateProjectPricing } from '../domain/resourcePricing.js'
import { formatNumber } from '../domain/calculations.js'
import { COLUMN_DEFINITIONS } from '../domain/columns.js'
import { COLUMN_WIDTH_MAX, DEFAULT_FILTER, FILL_CELL_LIMIT } from '../domain/constants.js'
import { createProjectSummaryRows } from '../domain/reportRows.js'
import { createVisibleReportSummaryRows, reportVisibleRowIds } from '../domain/reportOrdering.js'
import { hasActiveFilters, reconcileNewVisibleIds, resolveVisibleRows } from '../features/filtering/visibleRowSnapshot.js'
import { createReportDetailRows } from '../domain/reportDetailRows.js'
import { summarizeReportProject } from '../domain/reportSummary.js'
import { writeReportDescription } from '../domain/reportDescriptions.js'
import { FilterMenu } from '../features/filtering/FilterMenu.jsx'
import { classifyClipboardPaste, parseClipboardText, serializeClipboardMatrix } from '../features/cost-grid/clipboard.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { writeReportRemark } from '../domain/reportRemarks.js'
import { SmartTextarea } from '../features/smart-writing/SmartTextarea.jsx'
import { SmartWritingProvider } from '../features/smart-writing/SmartWritingProvider.jsx'
import { saveReportsRemarkWithLearning } from '../features/report-remarks/saveReportsRemark.js'
import { listSheetAttachments, addImageAttachment, deleteImageAttachment } from '../database/repositories.js'
import { prepareImageAttachment, normalizeAttachmentCode, isImageTargetCurrent } from '../domain/imageAttachments.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { isReportRemarkTargetCurrent } from '../domain/reportRemarkTarget.js'
import { BoqImageGallery } from '../features/cost-grid/BoqImageGallery.jsx'
import { BoqImagePreview } from '../features/cost-grid/BoqImagePreview.jsx'
import { planReportTablePaste, REPORT_EDITABLE_KEYS } from '../domain/reportTableEdit.js'
import { planUnassignedReportAssignment } from '../domain/reportAssignment.js'
import { reportClipboardMatrix, reportJumpCell, reportSelectAll, reportSelectionBounds, resolveReportCell } from '../domain/reportGrid.js'
import { readReportPosition, writeReportPosition } from '../domain/reportViewPosition.js'
import { exportReportToExcel } from '../features/import-export/reportExcelExport.js'
import { boqCategoryLabel, boqSummaryItemKey } from '../domain/boqCategories.js'
import { BoqCategoryPicker } from '../features/boq-categories/BoqCategoryPicker.jsx'
import { AddBoqItemsDialog } from '../features/reports/AddBoqItemsDialog.jsx'
import { reportCategoryKeys } from '../domain/boqCategorySelection.js'

const reportUiKey = (projectId) => `project-reports-ui-v1:${projectId}`
const defaultSummaryWidths = [120, 150, 280, 120, 110, 145, 150, 145, 300, 160, 165, 170]
const defaultDetailWidths = [120, 140, 240, 90, 90, 90, 110, 110, 110, 130, 280]
const summaryMinWidths = [90, 120, 160, 90, 72, 100, 100, 100, 160, 100, 110, 110]
const detailMinWidths = [90, 120, 160, 72, 72, 72, 72, 72, 80, 90, 160]
const detailLabels = ['Sheet', 'BOQ Code', 'Resource', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'BOQ Qty', 'Total Cost', 'Remark']
const detailColumnKeys = ['sheet', 'boqCode', 'resource', 'cqbi', 'unit', 'cr', 'rate', 'cost', 'boqQty', 'totalCost', 'remark']
const EMPTY_UNASSIGNED_ITEMS = []

const summaryColumns = [
  { key: 'resource', label: 'Sheet Number', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'resource') },
  { key: 'boqCode', label: 'BOQ Code', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'boqCode') },
  { key: 'description', label: 'Description' },
  { key: 'boqQty', label: 'BOQ Qty', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'boqQty') },
  { key: 'unit', label: 'Unit' },
  { key: 'rate', label: 'Unit Cost', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'rate') },
  { key: 'override', label: 'Total Cost', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'override') },
  { key: 'cr', label: '% of Project', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'cr') },
  { key: 'remark', label: 'Remark', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'remark') },
  { key: 'category', label: 'Category' },
  { key: 'sellingRate', label: 'Unit Selling Price' },
  { key: 'sellingTotal', label: 'Total Selling Price' },
]

function withSellingPrices(rows, pricing) {
  return rows.map(row => {
    const item = pricing.items.get(row.id)
    return { ...row, sellingRate: item?.rate ?? null, sellingTotal: item?.total ?? null }
  })
}

function readReportUi(projectId) {
  const defaults = { report: 'summary', sheetId: 'all', filters: {}, hiddenSummaryColumns: [], hiddenDetailColumns: [], showImages: true, sort: null, summaryWidths: defaultSummaryWidths, detailWidths: defaultDetailWidths }
  if (!projectId) return defaults
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(reportUiKey(projectId)) || 'null')
    if (!saved || typeof saved !== 'object') return defaults
    const widths = (value, fallback, minimums) => Array.isArray(value) && value.length === fallback.length
      ? value.map((width, index) => Math.max(minimums[index], Math.min(COLUMN_WIDTH_MAX, Number(width) || fallback[index])))
      : fallback
    const savedSummaryWidths = Array.isArray(saved.summaryWidths) && saved.summaryWidths.length === 9
      ? [...saved.summaryWidths, defaultSummaryWidths[9]]
      : Array.isArray(saved.summaryWidths) && saved.summaryWidths.length === 7
        ? [...saved.summaryWidths.slice(0, 2), defaultSummaryWidths[2], ...saved.summaryWidths.slice(2, 4), defaultSummaryWidths[4], ...saved.summaryWidths.slice(4), defaultSummaryWidths[9]]
        : Array.isArray(saved.summaryWidths) && saved.summaryWidths.length === 8
          ? [...saved.summaryWidths.slice(0, 4), defaultSummaryWidths[4], ...saved.summaryWidths.slice(4), defaultSummaryWidths[9]]
          : saved.summaryWidths
    const filters = {}
    if (saved.filters && typeof saved.filters === 'object') for (const column of summaryColumns) {
      const filter = saved.filters[column.key]
      if (filter && typeof filter === 'object' && typeof filter.search === 'string' && typeof filter.condition === 'string'
        && typeof filter.conditionValue === 'string' && typeof filter.conditionValue2 === 'string'
        && (filter.selected === null || (Array.isArray(filter.selected) && filter.selected.every((item) => typeof item === 'string')))) filters[column.key] = filter
    }
    const sortKey = saved.sort?.key ?? (Number.isInteger(saved.sort?.col) ? summaryColumns.find((column) => column.index === saved.sort.col)?.key : null)
    const isLegacyDefaultSort = sortKey === summaryColumns[0].key && saved.sort?.direction === 'asc'
    const validSort = saved.sort === null || isLegacyDefaultSort ? null : summaryColumns.some((column) => column.key === sortKey)
      && ['asc', 'desc'].includes(saved.sort.direction) ? { key: sortKey, direction: saved.sort.direction } : defaults.sort
    return {
      report: saved.report === 'detail' ? 'detail' : 'summary',
      showImages: saved.showImages !== false,
      sheetId: typeof saved.sheetId === 'string' ? saved.sheetId : 'all',
      filters,
      sort: validSort,
      summaryWidths: widths(savedSummaryWidths?.length === 10 ? [...savedSummaryWidths, ...defaultSummaryWidths.slice(10)] : savedSummaryWidths, defaultSummaryWidths, summaryMinWidths),
      detailWidths: widths(saved.detailWidths, defaultDetailWidths, detailMinWidths),
      hiddenSummaryColumns: Array.isArray(saved.hiddenSummaryColumns) ? [...new Set(saved.hiddenSummaryColumns.filter((key) => summaryColumns.some((column) => column.key === key)))].slice(0, summaryColumns.length - 1) : [],
      hiddenDetailColumns: Array.isArray(saved.hiddenDetailColumns) ? [...new Set(saved.hiddenDetailColumns.filter((key) => detailColumnKeys.includes(key)))].slice(0, detailColumnKeys.length - 1) : [],
    }
  } catch { return defaults }
}

export function ReportsPage() {
  const project = useWorkspaceStore((state) => state.project)
  const pricing = usePricing()
  const [priceMenu, setPriceMenu] = useState(null)
  const [breakdown, setBreakdown] = useState(null)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const reportUndoCount = useWorkspaceStore((state) => state.reportUndoCount)
  const reportRedoCount = useWorkspaceStore((state) => state.reportRedoCount)
  const preferences = useUiStore((state) => state.preferences)
  const [savedReportUi, setSavedReportUi] = useState(null)
  const reportUi = useMemo(() => savedReportUi && savedReportUi.projectId === project?.id
    ? savedReportUi
    : { ...readReportUi(project?.id), projectId: project?.id }, [savedReportUi, project?.id])
  const { report, summaryWidths, detailWidths, filters: summaryFilters, sort: summarySort, hiddenSummaryColumns, hiddenDetailColumns, showImages } = reportUi
  const sheetId = reportUi.sheetId === 'all' || reportUi.sheetId === 'unassigned' || !sheets.length || sheets.some((sheet) => sheet.id === reportUi.sheetId)
    ? reportUi.sheetId
    : 'all'
  const updateReportUi = useCallback((key, value) => setSavedReportUi((current) => {
    const base = current?.projectId === project?.id ? current : { ...readReportUi(project?.id), projectId: project?.id }
    return { ...base, [key]: typeof value === 'function' ? value(base[key]) : value }
  }), [project?.id])
  const setReport = useCallback((value) => updateReportUi('report', value), [updateReportUi])
  const setSheetId = useCallback((value) => updateReportUi('sheetId', value), [updateReportUi])
  const setSummaryFilters = useCallback((value) => updateReportUi('filters', value), [updateReportUi])
  const setSummarySort = useCallback((value) => updateReportUi('sort', value), [updateReportUi])
  const setSummaryWidths = useCallback((value) => updateReportUi('summaryWidths', value), [updateReportUi])
  const setDetailWidths = useCallback((value) => updateReportUi('detailWidths', value), [updateReportUi])
  const setHiddenSummaryColumns = useCallback((value) => updateReportUi('hiddenSummaryColumns', value), [updateReportUi])
  const setHiddenDetailColumns = useCallback((value) => updateReportUi('hiddenDetailColumns', value), [updateReportUi])
  const setShowImages = useCallback((value) => updateReportUi('showImages', value), [updateReportUi])
  const [openFilter, setOpenFilter] = useState(null)
  const [filterTrigger, setFilterTrigger] = useState(null)
  const [copying, setCopying] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportIncludesImages, setExportIncludesImages] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [reportCellEdit, setReportCellEdit] = useState(null)
  const [activeReportCell, setActiveReportCell] = useState(null)
  const [reportRange, setReportRange] = useState(null)
  const [detailActiveCell, setDetailActiveCell] = useState(null)
  const [detailRange, setDetailRange] = useState(null)
  const [reportCellError, setReportCellError] = useState('')
  const [assignmentUi, setAssignmentUi] = useState({ projectId: project?.id, selectedIds: [], destinationSheetId: '' })
  const [categoryTargets, setCategoryTargets] = useState(null)
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const [boqEntryProjectId, setBoqEntryProjectId] = useState(null)
  const selectedUnassignedIds = assignmentUi.projectId === project?.id ? assignmentUi.selectedIds : []
  const assignmentSheetId = assignmentUi.projectId === project?.id ? assignmentUi.destinationSheetId : ''
  const [assigningUnassigned, setAssigningUnassigned] = useState(false)
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false)
  const [attachments, setAttachments] = useState([])
  const [imageLoadErrors, setImageLoadErrors] = useState([])
  const [imagePreview, setImagePreview] = useState(null)
  const [imageDeleteTarget, setImageDeleteTarget] = useState(null)
  const reportScrollRef = useRef(null)
  const restoredPositionScopeRef = useRef(null)
  const columnsMenuRef = useRef(null)
  const [floatingHeader, setFloatingHeader] = useState(null)
  const pendingImageTarget = useRef(null)
  const imageInputRef = useRef(null)
  const reportCellRefs = useRef(new Map())
  const reportCellEditorRef = useRef(null)
  const reportRestoreFocusRef = useRef(false)
  const resizeRef = useRef(null)
  const widthSettersRef = useRef(null)
  const saveDraftRef = useRef(() => true)
  const saveDraftPromiseRef = useRef(null)
  const reportCellCommitRef = useRef(null)
  const reportCommitInFlightRef = useRef(false)
  const reportSelectingRef = useRef(false)
  const reportPointerDraggedRef = useRef(false)
  useLayoutEffect(() => {
    const editor = reportCellEditorRef.current
    if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
      editor.focus()
      editor.setSelectionRange(editor.value.length, editor.value.length)
      return
    }
    if (!reportRestoreFocusRef.current) return
    reportRestoreFocusRef.current = false
    if (activeReportCell) reportCellRefs.current.get(`${activeReportCell.rowId}:${activeReportCell.columnKey}`)?.focus()
  }, [reportCellEdit?.rowId, reportCellEdit?.columnIndex, activeReportCell])
  const performRemarkSave = useCallback(({ sheetId, boqCode, sourceItemId, previousText, nextText, validateTarget }) => saveReportsRemarkWithLearning({
    projectId: useWorkspaceStore.getState().project?.id,
    sheetId,
    boqCode,
    sourceItemId,
    previousText,
    nextText,
    validateTarget,
    mutateSheet: () => useWorkspaceStore.getState().mutateSheet(sheetId, (draft) => writeReportRemark(draft, boqCode, nextText, sourceItemId)),
    flushProject: (projectId) => useWorkspaceStore.getState().flushProject(projectId),
  }), [])
  function validateReportRemarkTarget(targetSheetId, targetCode, sourceItemId, expectedText) {
    const latest = useWorkspaceStore.getState().sheets.find((item) => item.id === targetSheetId)
    return isReportRemarkTargetCurrent(latest, { boqCode: targetCode, sourceItemId, expectedText })
  }

  useEffect(() => {
    if (!project?.id || reportUi.projectId !== project.id) return
    try {
      window.sessionStorage.setItem(reportUiKey(project.id), JSON.stringify({ report, sheetId, filters: summaryFilters, sort: summarySort, summaryWidths, detailWidths, hiddenSummaryColumns, hiddenDetailColumns, showImages }))
    } catch { /* Session storage is optional; state remains available while this page is mounted. */ }
  }, [project?.id, reportUi.projectId, report, sheetId, summaryFilters, summarySort, summaryWidths, detailWidths, hiddenSummaryColumns, hiddenDetailColumns, showImages])

  useEffect(() => {
    if (!columnsMenuOpen) return undefined
    const onPointerDown = (event) => { if (!columnsMenuRef.current?.contains(event.target)) setColumnsMenuOpen(false) }
    const onKeyDown = (event) => { if (event.key === 'Escape') setColumnsMenuOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown) }
  }, [columnsMenuOpen])

  useEffect(() => {
    let live = true
    const refresh = () => Promise.all(sheets.map(async (sheet) => ({ sheetId: sheet.id, items: await listSheetAttachments(sheet.id) })))
      .then((groups) => { if (live) setAttachments(groups.flatMap(({ items }) => items)) })
      .catch((error) => { if (live) notify(`Could not load item images: ${error.message}`, 'error') })
    void refresh()
    const onUpdated = (event) => { if (!event.detail?.sheetId || sheets.some((sheet) => sheet.id === event.detail.sheetId)) void refresh() }
    window.addEventListener('boq-attachments-updated', onUpdated)
    return () => { live = false; window.removeEventListener('boq-attachments-updated', onUpdated) }
  }, [project?.id, sheets])

  useEffect(() => {
    const onMove = (event) => {
      const resize = resizeRef.current
      if (!resize || resize.pointerId !== event.pointerId) return
      const setter = widthSettersRef.current?.[resize.table]
      if (!setter) return
      const minimum = (resize.table === 'summary' ? summaryMinWidths : detailMinWidths)[resize.index]
      setter((current) => current.map((width, index) => index === resize.index
        ? Math.max(minimum, Math.min(COLUMN_WIDTH_MAX, Math.round(resize.startWidth + event.clientX - resize.startX)))
        : width))
    }
    const onUp = (event) => { if (resizeRef.current?.pointerId === event.pointerId) resizeRef.current = null }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp) }
  }, [])

  useLayoutEffect(() => {
    widthSettersRef.current = { summary: setSummaryWidths, detail: setDetailWidths }
  }, [setDetailWidths, setSummaryWidths])

  useLayoutEffect(() => {
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const viewport = reportScrollRef.current
        const table = viewport?.querySelector('table')
        const head = table?.tHead
        if (!viewport || !table || !head || !head.rows.length) { setFloatingHeader(null); return }
        const rect = viewport.getBoundingClientRect()
        const headRect = head.getBoundingClientRect()
        const tableRect = table.getBoundingClientRect()
    const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-topbar-height')) || (window.innerWidth <= 760 ? 46 : 50)
        const visible = headRect.bottom <= top && tableRect.bottom > top + headRect.height
        setFloatingHeader(visible ? { left: rect.left, width: rect.width, tableWidth: table.offsetWidth, height: headRect.height, scrollLeft: viewport.scrollLeft, top } : null)
      })
    }
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    if (reportScrollRef.current) {
      observer?.observe(reportScrollRef.current)
      const table = reportScrollRef.current.querySelector('table')
      if (table) observer?.observe(table)
    }
    update()
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); observer?.disconnect() }
  }, [report, sheetId, summaryWidths, detailWidths, hiddenSummaryColumns, hiddenDetailColumns])

  useLayoutEffect(() => {
    saveDraftRef.current = () => reportCellEdit
      ? reportCellCommitRef.current?.(false) ?? true
      : saveDraftPromiseRef.current ?? true
  }, [reportCellEdit])

  useEffect(() => {
    const unregister = useWorkspaceStore.getState().registerNavigationGuard(() => saveDraftRef.current())
    return unregister
  }, [])
  const unassignedItems = project?.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
  const projectSummary = useMemo(() => summarizeReportProject(sheets, unassignedItems), [sheets, unassignedItems])
  const summaryRows = useMemo(() => withSellingPrices(createProjectSummaryRows(sheets, unassignedItems), pricing).map((row) => ({ ...row, category: boqCategoryLabel(project, boqSummaryItemKey(row)) })), [sheets, unassignedItems, project, pricing])
  const scopedSummaryRows = useMemo(() => sheetId === 'all' ? summaryRows : summaryRows.filter((row) => row.sheetId === sheetId), [summaryRows, sheetId])
  const vocabulary = useMemo(() => [...new Set(summaryRows.map(row => row[reportCellEdit?.key]).filter(Boolean))], [summaryRows, reportCellEdit?.key])
  // Transient report rows reuse worksheet column keys solely for filtering/sorting.
  const reportFilterRows = useMemo(() => scopedSummaryRows.map((row) => ({
    ...row,
    id: row.id,
    resource: row.sheet,
    boqQty: row.boqQty,
    rate: row.unitCost,
    override: row.totalCost,
    cr: row.percentage,
    remark: row.remark,
  })), [scopedSummaryRows])
  const reportSnapshotScope = `${project?.id ?? ''}:${sheetId}`
  const [reportSnapshot, setReportSnapshot] = useState(() => ({
    scope: reportSnapshotScope,
    knownIds: reportFilterRows.map((row) => row.id),
    ids: hasActiveFilters(summaryFilters)
      ? reportVisibleRowIds(reportFilterRows, summaryFilters, summarySort)
      : null,
  }))
  if (reportSnapshot.scope !== reportSnapshotScope) {
    setReportSnapshot({
      scope: reportSnapshotScope,
      knownIds: reportFilterRows.map((row) => row.id),
      ids: hasActiveFilters(summaryFilters)
        ? reportVisibleRowIds(reportFilterRows, summaryFilters, summarySort)
        : null,
    })
  }
  const currentSummaryIds = reportFilterRows.map((row) => row.id)
  const currentSummaryIdSet = new Set(currentSummaryIds)
  const filteredSummaryIds = reportSnapshot.scope === reportSnapshotScope ? reportSnapshot.ids : null
  if (filteredSummaryIds !== null && reportSnapshot.scope === reportSnapshotScope
    && (currentSummaryIds.length !== reportSnapshot.knownIds.length || reportSnapshot.knownIds.some((id) => !currentSummaryIdSet.has(id)))) {
    const reconciled = reconcileNewVisibleIds({
      rows: reportFilterRows,
      knownIds: reportSnapshot.knownIds,
      visibleIds: filteredSummaryIds,
      filters: summaryFilters,
      sort: summarySort,
    })
    setReportSnapshot({ scope: reportSnapshotScope, ...reconciled })
  }
  const setFilteredSummaryIds = (ids) => setReportSnapshot((current) => ({
    scope: reportSnapshotScope,
    knownIds: currentSummaryIds,
    ids: typeof ids === 'function' ? ids(current.scope === reportSnapshotScope ? current.ids : null) : ids,
  }))
  const visibleSummaryRows = useMemo(() => filteredSummaryIds === null
    ? createVisibleReportSummaryRows(reportFilterRows, summaryFilters, summarySort)
    : resolveVisibleRows(reportFilterRows, filteredSummaryIds), [reportFilterRows, summaryFilters, summarySort, filteredSummaryIds])
  const detailRows = useMemo(() => createReportDetailRows(sheets, unassignedItems, sheetId), [sheets, unassignedItems, sheetId])
  const visibleSummaryRowsRef = useRef(visibleSummaryRows)
  useLayoutEffect(() => { visibleSummaryRowsRef.current = visibleSummaryRows }, [visibleSummaryRows])
  const attachmentsByItem = useMemo(() => {
    const grouped = new Map()
    for (const item of attachments) {
      const key = `${item.sheetId}\u0000${normalizeBoqCode(item.boqCode)}`
      const group = grouped.get(key) ?? []
      group.push(item)
      grouped.set(key, group)
    }
    return grouped
  }, [attachments])
  const itemAttachments = (row) => attachmentsByItem.get(`${row.attachmentSheetId ?? row.sheetId}\u0000${normalizeBoqCode(row.attachmentCode ?? row.boqCode)}`) ?? []
  const markImageUnavailable = useCallback((id) => setImageLoadErrors((current) => current.includes(id) ? current : [...current, id]), [])

  const visibleSummaryColumnIndexes = useMemo(() => summaryColumns.map((column, index) => hiddenSummaryColumns.includes(column.key) ? -1 : index).filter((index) => index >= 0), [hiddenSummaryColumns])
  const visibleIndexByPhysical = useMemo(() => new Map(visibleSummaryColumnIndexes.map((physical, visible) => [physical, visible])), [visibleSummaryColumnIndexes])
  const reportPlannerColumns = useMemo(() => visibleSummaryColumnIndexes.map((index) => ({ ...summaryColumns[index], key: summaryColumns[index].key === 'resource' ? 'sheetNumber' : summaryColumns[index].key })), [visibleSummaryColumnIndexes])
  const visibleDetailColumns = useMemo(() => detailColumnKeys.map((key, index) => hiddenDetailColumns.includes(key) ? null : ({ key, label: detailLabels[index] })).filter(Boolean), [hiddenDetailColumns])
  const positionScope = `${report}:${sheetId}`
  const rememberCell = (cell) => {
    if (!cell || !project?.id) return
    const viewport = reportScrollRef.current
    writeReportPosition(window.sessionStorage, project.id, positionScope, cell, { scrollTop: viewport?.scrollTop ?? 0, scrollLeft: viewport?.scrollLeft ?? 0, pageScrollY: window.scrollY })
  }
  const rememberScroll = (viewport) => {
    if (!project?.id) return
    const rows = report === 'summary' ? visibleSummaryRows : detailRows
    const columns = report === 'summary' ? reportPlannerColumns : visibleDetailColumns
    const savedCell = readReportPosition(window.sessionStorage, project.id, positionScope)?.cell
    const cell = resolveReportCell(savedCell ?? (report === 'summary' ? activeReportCell : detailActiveCell), rows, columns)
    if (cell) writeReportPosition(window.sessionStorage, project.id, positionScope, cell, { scrollTop: viewport.scrollTop, scrollLeft: viewport.scrollLeft, pageScrollY: window.scrollY })
  }
  useLayoutEffect(() => {
    if (!project?.id) return
    const scope = `${project.id}:${positionScope}`
    const rows = report === 'summary' ? visibleSummaryRows : detailRows
    const columns = report === 'summary' ? reportPlannerColumns : visibleDetailColumns
    if (restoredPositionScopeRef.current === scope || !rows.length || !columns.length || !reportScrollRef.current) return
    const saved = readReportPosition(window.sessionStorage, project.id, positionScope)
    if (!saved) { restoredPositionScopeRef.current = scope; return }
    const frame = requestAnimationFrame(() => {
      restoredPositionScopeRef.current = scope
      const cell = resolveReportCell(saved.cell, rows, columns)
      const stillVisible = cell.rowId === saved.cell.rowId && cell.columnKey === saved.cell.columnKey
      if (report === 'summary') { setActiveReportCell(cell); setReportRange({ anchor: cell, extent: cell }) }
      else { setDetailActiveCell(cell); setDetailRange({ anchor: cell, extent: cell }) }
      if (reportScrollRef.current) {
        reportScrollRef.current.scrollTop = stillVisible ? saved.scrollTop : 0
        reportScrollRef.current.scrollLeft = stillVisible ? saved.scrollLeft : 0
      }
      window.scrollTo({ top: stillVisible ? saved.pageScrollY : 0, behavior: 'instant' })
    })
    return () => cancelAnimationFrame(frame)
  }, [project?.id, positionScope, report, visibleSummaryRows, reportPlannerColumns, detailRows, visibleDetailColumns])
  useEffect(() => {
    if (!project?.id) return undefined
    const onPageScroll = (event) => {
      if (event.target !== document || restoredPositionScopeRef.current !== `${project.id}:${positionScope}`) return
      const saved = readReportPosition(window.sessionStorage, project.id, positionScope)
      if (saved) writeReportPosition(window.sessionStorage, project.id, positionScope, saved.cell, { ...saved, pageScrollY: window.scrollY })
    }
    window.addEventListener('scroll', onPageScroll, true)
    return () => window.removeEventListener('scroll', onPageScroll, true)
  }, [project?.id, positionScope])
  const summaryRowIndexById = useMemo(() => new Map(visibleSummaryRows.map((row, index) => [row.id, index])), [visibleSummaryRows])
  const summaryColumnIndexByKey = useMemo(() => new Map(reportPlannerColumns.map((column, index) => [column.key, index])), [reportPlannerColumns])
  const detailRowIndexById = useMemo(() => new Map(detailRows.map((row, index) => [row.id, index])), [detailRows])
  const detailColumnIndexByKey = useMemo(() => new Map(visibleDetailColumns.map((column, index) => [column.key, index])), [visibleDetailColumns])
  const reportRangeBounds = useMemo(() => reportSelectionBounds(reportRange, visibleSummaryRows, reportPlannerColumns), [reportRange, visibleSummaryRows, reportPlannerColumns])
  const selectedCategoryKeys = reportCategoryKeys(visibleSummaryRows, reportRangeBounds)
  const openCategoryForReportRow = async (row, anchor) => {
    const keys = reportCategoryKeys(visibleSummaryRows, reportRangeBounds, row?.id ?? null)
    if (!await saveDraftRef.current()) return
    if (keys.length) setCategoryTargets({ keys, anchor })
  }
  const detailRangeBounds = useMemo(() => reportSelectionBounds(detailRange, detailRows, visibleDetailColumns), [detailRange, detailRows, visibleDetailColumns])
  const activeSummaryCellVisible = Boolean(activeReportCell && summaryRowIndexById.has(activeReportCell.rowId) && summaryColumnIndexByKey.has(activeReportCell.columnKey))
  const activeDetailCellVisible = Boolean(detailActiveCell && detailRowIndexById.has(detailActiveCell.rowId) && detailColumnIndexByKey.has(detailActiveCell.columnKey))
  const reportCellSelected = (rowId, columnIndex) => {
    const rowIndex = summaryRowIndexById.get(rowId)
    return Boolean(reportRangeBounds && rowIndex !== undefined && rowIndex >= reportRangeBounds.top && rowIndex <= reportRangeBounds.bottom && columnIndex >= reportRangeBounds.left && columnIndex <= reportRangeBounds.right)
  }
  const detailCellSelected = (rowId, columnIndex) => {
    const rowIndex = detailRowIndexById.get(rowId)
    return Boolean(detailRangeBounds && rowIndex !== undefined && rowIndex >= detailRangeBounds.top && rowIndex <= detailRangeBounds.bottom && columnIndex >= detailRangeBounds.left && columnIndex <= detailRangeBounds.right)
  }
  const selectReportCell = (rowId, columnIndex, event) => {
    const columnKey = reportPlannerColumns[columnIndex]?.key
    if (!columnKey) return
    const cell = { rowId, columnKey }
    const anchorStillVisible = reportRange && summaryRowIndexById.has(reportRange.anchor.rowId) && summaryColumnIndexByKey.has(reportRange.anchor.columnKey)
    const anchor = event?.shiftKey && anchorStillVisible ? reportRange.anchor : cell
    setActiveReportCell(cell)
    setReportRange({ anchor, extent: cell })
    rememberCell(cell)
  }
  useEffect(() => {
    const onPointerUp = () => { reportSelectingRef.current = false }
    const onPointerCancel = () => { reportSelectingRef.current = false; reportPointerDraggedRef.current = false }
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    return () => {
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
    }
  }, [])
  const reportCellInteractionProps = (row, rowIndex, columnIndex, physicalColumn) => ({
    ref: (node) => {
      const key = `${row.id}:${reportPlannerColumns[columnIndex]?.key}`
      if (node) reportCellRefs.current.set(key, node)
      else reportCellRefs.current.delete(key)
    },
    tabIndex: activeSummaryCellVisible
      ? activeReportCell.rowId === row.id && activeReportCell.columnKey === reportPlannerColumns[columnIndex]?.key ? 0 : -1
      : rowIndex === 0 && columnIndex === 0 ? 0 : -1,
    'aria-selected': reportCellSelected(row.id, columnIndex),
    'data-report-column-key': reportPlannerColumns[columnIndex]?.key,
    onPointerDown: (event) => {
      if (event.button !== 0 || (event.target instanceof HTMLElement && event.target.closest('button,input,textarea,select,[contenteditable="true"],.report-assignment-drag-point'))) return
      window.getSelection()?.removeAllRanges()
      reportSelectingRef.current = true
      reportPointerDraggedRef.current = false
      event.currentTarget.focus()
      selectReportCell(row.id, columnIndex, event)
    },
    onPointerEnter: (event) => {
      if (reportSelectingRef.current && event.buttons === 1) {
        reportPointerDraggedRef.current = true
        selectReportCell(row.id, columnIndex, { shiftKey: true })
      }
    },
    onClick: (event) => {
      if (event.target instanceof HTMLElement && event.target.closest('button,input,textarea,select,[contenteditable="true"]')) return
      if (reportPointerDraggedRef.current) { reportPointerDraggedRef.current = false; return }
      if (!reportSelectingRef.current) {
        event.currentTarget.focus()
        selectReportCell(row.id, columnIndex, event)
      }
    },
    onDoubleClick: () => startReportCellEdit(row, rowIndex, physicalColumn),
    onPaste: (event) => void handleReportPaste(event, rowIndex, columnIndex, row.id),
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget) return
      const modifier = (event.ctrlKey || event.metaKey) && !event.altKey
      if (modifier && !event.shiftKey && event.key.toLowerCase() === 'a') {
        const result = reportSelectAll(visibleSummaryRows, reportPlannerColumns, { rowId: row.id, columnKey: reportPlannerColumns[columnIndex]?.key })
        if (!result) return
        event.preventDefault()
        setReportRange(result.selection)
        setActiveReportCell(result.activeCell)
        rememberCell(result.activeCell)
        return
      }
      if (modifier && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault()
        const target = reportJumpCell(visibleSummaryRows, reportPlannerColumns, rowIndex, columnIndex, event.key, reportClipboardValue)
        const nextRow = visibleSummaryRows[target.rowIndex]
        const nextColumn = reportPlannerColumns[target.columnIndex]
        if (!nextRow || !nextColumn) return
        selectReportCell(nextRow.id, target.columnIndex, event.shiftKey ? { shiftKey: true } : undefined)
        reportCellRefs.current.get(`${nextRow.id}:${nextColumn.key}`)?.focus()
        return
      }
      if (event.key === 'Enter' || event.key === 'F2') {
        const key = summaryColumns[physicalColumn]?.key
        if (REPORT_EDITABLE_KEYS.has(key)) {
          event.preventDefault()
          void startReportCellEdit(row, rowIndex, physicalColumn)
        }
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      const deltaRow = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      const deltaColumn = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      const activeIndex = activeReportCell
        ? reportPlannerColumns.findIndex((column) => column.key === activeReportCell.columnKey)
        : columnIndex
      const next = visibleSummaryRows[rowIndex + deltaRow], nextColumn = activeIndex + deltaColumn
      if (!next || nextColumn < 0 || nextColumn >= reportPlannerColumns.length) return
      selectReportCell(next.id, nextColumn, event.shiftKey ? { shiftKey: true } : undefined)
      reportCellRefs.current.get(`${next.id}:${reportPlannerColumns[nextColumn]?.key}`)?.focus()
    },
  })
  const selectDetailCell = (rowId, columnIndex, event) => {
    const column = visibleDetailColumns[columnIndex]
    if (!column) return
    const cell = { rowId, columnKey: column.key }
    setDetailActiveCell(cell)
    const anchorStillVisible = detailRange && detailRowIndexById.has(detailRange.anchor.rowId) && detailColumnIndexByKey.has(detailRange.anchor.columnKey)
    setDetailRange({ anchor: event?.shiftKey && anchorStillVisible ? detailRange.anchor : cell, extent: cell })
    rememberCell(cell)
  }
  const detailCellInteractionProps = (record, rowIndex, columnIndex) => ({
    tabIndex: detailActiveCell?.rowId === record.id && detailActiveCell.columnKey === visibleDetailColumns[columnIndex]?.key ? 0 : !activeDetailCellVisible && rowIndex === 0 && columnIndex === 0 ? 0 : -1,
    'aria-selected': detailCellSelected(record.id, columnIndex),
    onPointerDown: (event) => {
      if (event.button !== 0 || event.target instanceof HTMLElement && event.target.closest('button,input,textarea,select,[contenteditable="true"],.report-column-resize')) return
      window.getSelection()?.removeAllRanges()
      reportSelectingRef.current = true
      reportPointerDraggedRef.current = false
      event.currentTarget.focus()
      selectDetailCell(record.id, columnIndex, event)
    },
    onPointerEnter: (event) => {
      if (reportSelectingRef.current && event.buttons === 1) { reportPointerDraggedRef.current = true; selectDetailCell(record.id, columnIndex, { shiftKey: true }) }
    },
    onClick: (event) => {
      if (reportPointerDraggedRef.current) { reportPointerDraggedRef.current = false; return }
      if (!reportSelectingRef.current) { event.currentTarget.focus(); selectDetailCell(record.id, columnIndex, event) }
    },
    onKeyDown: (event) => {
      if (event.target !== event.currentTarget) return
      const modifier = (event.ctrlKey || event.metaKey) && !event.altKey
      if (modifier && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault()
        const target = reportJumpCell(detailRows, visibleDetailColumns, rowIndex, columnIndex, event.key, detailCellValue)
        const nextRow = detailRows[target.rowIndex]
        const nextColumn = visibleDetailColumns[target.columnIndex]
        if (!nextRow || !nextColumn) return
        selectDetailCell(nextRow.id, target.columnIndex, event.shiftKey ? { shiftKey: true } : undefined)
        document.querySelector(`[data-detail-row-id="${CSS.escape(nextRow.id)}"] [data-detail-column="${CSS.escape(nextColumn.key)}"]`)?.focus()
        return
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      const nextRow = rowIndex + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0)
      const nextColumn = columnIndex + (event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0)
      const target = detailRows[nextRow]
      if (!target || nextColumn < 0 || nextColumn >= visibleDetailColumns.length) return
      selectDetailCell(target.id, nextColumn, event.shiftKey ? { shiftKey: true } : undefined)
      document.querySelector(`[data-detail-row-id="${CSS.escape(target.id)}"] [data-detail-column="${CSS.escape(visibleDetailColumns[nextColumn].key)}"]`)?.focus()
    },
  })
  const reportClipboardValue = (row, column) => {
    const key = column.key
    if (key === 'sheetNumber') return row.unassignedId ? '' : row.sheet
    if (key === 'boqCode') return row.boqCode
    if (key === 'description') return row.description
    if (key === 'boqQty') return row.boqQty ?? ''
    if (key === 'unit') return row.unit
    if (key === 'rate') return row.unitCost ?? ''
    if (key === 'override') return row.totalCost ?? ''
    if (key === 'cr') return row.percentage === null ? '' : `${row.percentage}%`
    if (key === 'category') return row.category
    if (key === 'sellingRate' || key === 'sellingTotal') return row[key] ?? ''
    return row.remark
  }
  const copyReportRange = (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
    const bounds = reportRangeBounds
    if (!bounds) return
    const cellCount = (bounds.bottom - bounds.top + 1) * (bounds.right - bounds.left + 1)
    if (cellCount > FILL_CELL_LIMIT) { event.preventDefault(); notify(`A copy operation cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`, 'warning'); return }
    const matrix = reportClipboardMatrix(visibleSummaryRows, reportPlannerColumns, bounds, reportClipboardValue)
    event.preventDefault()
    event.clipboardData.setData('text/plain', serializeClipboardMatrix(matrix))
  }
  const copyDetailRange = (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
    if (!detailRangeBounds) return
    const cellCount = (detailRangeBounds.bottom - detailRangeBounds.top + 1) * (detailRangeBounds.right - detailRangeBounds.left + 1)
    if (cellCount > FILL_CELL_LIMIT) { event.preventDefault(); notify(`A copy operation cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`, 'warning'); return }
    const valueForColumn = (record, column) => {
      const { row, sheet, boqCode, derived } = record
      return ({ sheet, boqCode, resource: row.resource, cqbi: row.cqbi ?? '', unit: row.unit, cr: row.cr ?? '', rate: row.rate ?? '', cost: derived.cost ?? '', boqQty: row.boqQty ?? '', totalCost: derived.totalCost ?? '', remark: row.remark ?? '' })[column.key]
    }
    event.preventDefault()
    event.clipboardData.setData('text/plain', serializeClipboardMatrix(reportClipboardMatrix(detailRows, visibleDetailColumns, detailRangeBounds, valueForColumn)))
  }
  const commitReportMatrix = async (matrix, startRow, startColumn, notifySuccess = true, anchorRowId = null, columns = reportPlannerColumns) => {
    const latest = useWorkspaceStore.getState()
    if (!latest.project || latest.project.id !== project?.id) throw new Error('The active project changed. Reopen the Report and try again.')
    const expectedBase = {
      projectId: latest.project.id,
      unassignedItems: structuredClone(latest.project.unassignedItems ?? []),
      sheets: latest.sheets.map(({ id, data }) => ({ id, data: structuredClone(data) })),
    }
    const currentRows = createProjectSummaryRows(latest.sheets, latest.project.unassignedItems ?? [])
    const filterRows = currentRows.map((row) => ({ ...row, resource: row.sheet, rate: row.unitCost, override: row.totalCost, cr: row.percentage }))
    const ids = filteredSummaryIds ?? reportVisibleRowIds(filterRows, summaryFilters, summarySort)
    const visible = ids.map((id) => filterRows.find((row) => row.id === id)).filter(Boolean).filter((row) => sheetId === 'all' || row.sheetId === sheetId)
    if (anchorRowId) {
      startRow = visible.findIndex((row) => row.id === anchorRowId)
      if (startRow < 0) throw new Error('The selected Report item is no longer visible. Select a cell and paste again.')
    }
    const edits = planReportTablePaste({ matrix, rows: visible, columns, startRow, startColumn })
    const rowsById = new Map(visible.map((row) => [row.id, row]))
    const nextSheets = latest.sheets.map((sheet) => structuredClone(sheet))
    const nextUnassigned = structuredClone(latest.project.unassignedItems ?? [])
    const remarkLearning = []
    for (const edit of edits) {
      const row = rowsById.get(edit.rowId)
      if (!row) throw new Error('A target Report row changed before the paste could be applied.')
      if (row.unassignedId) {
        const item = nextUnassigned.find((candidate) => candidate.id === row.unassignedId)
        if (!item) throw new Error('An unassigned item changed before the paste could be applied.')
        item[edit.columnKey] = edit.value
        continue
      }
      const sheet = nextSheets.find((candidate) => candidate.id === row.sheetId)
      if (!sheet || !sheet.data.rows.some((source) => row.sourceItemId
        ? source.sourceItemId === row.sourceItemId
        : !source.sourceItemId && normalizeBoqCode(source.boqCode) === normalizeBoqCode(row.boqCode))) throw new Error('A target worksheet item changed before the paste could be applied.')
      if (edit.columnKey === 'description') writeReportDescription(sheet.data, row.boqCode, edit.value, row.sourceItemId)
      else {
        const previousText = row.remark ?? ''
        writeReportRemark(sheet.data, row.boqCode, edit.value, row.sourceItemId)
        if (previousText !== edit.value && row.boqCode) remarkLearning.push({ row, previousText, nextText: edit.value })
      }
    }
    const nextProject = { ...latest.project, unassignedItems: nextUnassigned }
    await latest.applyReportTableChanges({ project: nextProject, sheets: nextSheets, expectedBase })
    for (const edit of remarkLearning) {
      try {
        const result = await performRemarkSave({
          sheetId: edit.row.sheetId,
          boqCode: edit.row.boqCode,
          sourceItemId: edit.row.sourceItemId,
          previousText: edit.previousText,
          nextText: edit.nextText,
          validateTarget: () => validateReportRemarkTarget(edit.row.sheetId, edit.row.boqCode, edit.row.sourceItemId, edit.nextText),
        })
        if (result?.learningError) notify('Remark saved; word history will retry.', 'warning')
      } catch (error) { notify(`Report updated, but Remark word history could not finish: ${error.message}`, 'warning') }
    }
    if (notifySuccess) notify(`Updated ${edits.length} Report cell${edits.length === 1 ? '' : 's'}.`)
    return { editedItemCount: edits.length }
  }
  const startReportCellEdit = async (row, _rowIndex, physicalColumnIndex) => {
    const key = summaryColumns[physicalColumnIndex]?.key
    if (!REPORT_EDITABLE_KEYS.has(key) || !await saveDraftRef.current()) return
    const latestRow = visibleSummaryRowsRef.current.find((item) => item.id === row.id)
    const visibleColumnIndex = reportPlannerColumns.findIndex((column) => column.key === key)
    if (!latestRow || visibleColumnIndex < 0) return
    const rowIndex = visibleSummaryRowsRef.current.findIndex((item) => item.id === latestRow.id)
    const values = { description: latestRow.description ?? '', remark: latestRow.remark ?? '' }
    setReportCellError('')
    const rowHeight = reportScrollRef.current?.querySelector(`[data-report-row-id="${CSS.escape(latestRow.id)}"]`)?.getBoundingClientRect().height
    setReportCellEdit({ rowId: latestRow.id, rowIndex, columnIndex: visibleColumnIndex, key, value: String(values[key] ?? ''), rowHeight })
  }
  const cancelReportCellEdit = () => {
    reportRestoreFocusRef.current = true
    setReportCellEdit(null)
    setReportCellError('')
  }
  const commitReportCellEdit = (advance = false) => {
    if (reportCommitInFlightRef.current) return saveDraftPromiseRef.current ?? false
    const edit = reportCellEdit
    if (!edit) return saveDraftPromiseRef.current ?? true
    reportCommitInFlightRef.current = true
    const savePromise = (async () => {
      try {
        await commitReportMatrix([[edit.value]], edit.rowIndex, edit.columnIndex, false, edit.rowId)
        setReportCellEdit((current) => current?.rowId === edit.rowId && current.key === edit.key ? null : current)
        setReportCellError('')
        if (advance) {
          const latest = useWorkspaceStore.getState(), latestRows = createProjectSummaryRows(latest.sheets, latest.project?.unassignedItems ?? [])
          const latestFilterRows = latestRows.map((row) => ({ ...row, resource: row.sheet, rate: row.unitCost, override: row.totalCost, cr: row.percentage }))
           const latestIds = filteredSummaryIds ?? reportVisibleRowIds(latestFilterRows, summaryFilters, summarySort)
          const latestVisible = latestIds.map((id) => latestFilterRows.find((row) => row.id === id)).filter(Boolean).filter((row) => sheetId === 'all' || row.sheetId === sheetId)
          const currentIndex = latestVisible.findIndex((row) => row.id === edit.rowId)
          const nextColumn = reportPlannerColumns.findIndex((column, index) => index > edit.columnIndex && REPORT_EDITABLE_KEYS.has(column.key))
          const columnIndex = nextColumn < 0 ? reportPlannerColumns.findIndex((column) => REPORT_EDITABLE_KEYS.has(column.key)) : nextColumn
          const nextRow = nextColumn < 0 ? currentIndex + 1 : currentIndex
          const target = latestVisible[nextRow]
          if (target) {
            selectReportCell(target.id, columnIndex)
            reportCellRefs.current.get(`${target.id}:${reportPlannerColumns[columnIndex]?.key}`)?.focus()
          } else {
            const remainsVisible = latestVisible.find((row) => row.id === edit.rowId)
            if (remainsVisible) {
              const editableIndex = reportPlannerColumns.findIndex((column) => REPORT_EDITABLE_KEYS.has(column.key))
              selectReportCell(remainsVisible.id, editableIndex)
            } else {
              const fallback = latestVisible[0]
              if (fallback) selectReportCell(fallback.id, 0)
              reportRestoreFocusRef.current = true
            }
          }
        } else if (visibleSummaryRows.some((row) => row.id === edit.rowId)) {
          reportRestoreFocusRef.current = true
        }
        return true
      } catch (error) {
        setReportCellError(error.message); notify(error.message, 'error'); return false
      }
    })()
    saveDraftPromiseRef.current = savePromise
    savePromise.finally(() => {
      if (saveDraftPromiseRef.current === savePromise) saveDraftPromiseRef.current = null
      reportCommitInFlightRef.current = false
    })
    return savePromise
  }
  useLayoutEffect(() => { reportCellCommitRef.current = commitReportCellEdit })
  const handleReportPaste = async (event, rowIndex, columnIndex, anchorRowId = null) => {
    if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
    const clipboard = classifyClipboardPaste(event.clipboardData)
    if (clipboard.type === 'image') return
    event.preventDefault()
    if (!await saveDraftRef.current()) return
    try {
      let matrix = parseClipboardText(clipboard.text)
      let startRow = rowIndex, startColumn = columnIndex
      let startRowId = anchorRowId ?? event.currentTarget.closest('tr')?.dataset.reportRowId ?? visibleSummaryRows[rowIndex]?.id
      const bounds = reportRangeBounds
      if (bounds && (bounds.top !== bounds.bottom || bounds.left !== bounds.right)) {
        startRow = bounds.top
        startColumn = bounds.left
        startRowId = visibleSummaryRows[bounds.top]?.id
      }
      if (matrix.length === 1 && matrix[0].length === 1 && bounds && (bounds.top !== bounds.bottom || bounds.left !== bounds.right)) {
        const height = bounds.bottom - bounds.top + 1, width = bounds.right - bounds.left + 1
        if (height * width > FILL_CELL_LIMIT) throw new Error(`A paste cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`)
        if (reportPlannerColumns.slice(bounds.left, bounds.right + 1).some((column) => !REPORT_EDITABLE_KEYS.has(column.key))) throw new Error('A value cannot fill a selection that includes calculated or read-only cells.')
        matrix = Array.from({ length: height }, () => Array(width).fill(matrix[0][0]))
      }
      await commitReportMatrix(matrix, startRow, startColumn, true, startRowId)
    }
    catch (error) { notify(error.message, 'error') }
  }
  const printReport = async () => {
    if (!await saveDraftRef.current()) return
    // Let the saved Description/Remark replace its inline editor before printing.
    await new Promise((resolve) => window.requestAnimationFrame(resolve))
    setOpenFilter(null)
    const shouldPrintImages = report === 'summary' && showImages
    const expectedImages = shouldPrintImages ? visibleSummaryRows.reduce((count, row) => count + itemAttachments(row).length, 0) : 0
    let imageWaitAttempts = 0
    while (shouldPrintImages && imageWaitAttempts < 80) {
      const images = [...document.querySelectorAll('.report-image-gallery img')]
      const unavailable = imageLoadErrors.some((id) => visibleSummaryRows.some((row) => itemAttachments(row).some((item) => item.id === id)))
        || [...document.querySelectorAll('.report-image-gallery .boq-image-load-error')].some((element) => element.textContent === 'Image unavailable')
        || images.some((image) => image.complete && image.naturalWidth === 0)
      if (unavailable) { notify('Some BOQ images could not be loaded. Fix or remove them before printing.', 'error'); return }
      if (images.length === expectedImages && images.every((image) => image.complete && image.naturalWidth > 0)) break
      imageWaitAttempts++
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (shouldPrintImages && imageWaitAttempts >= 80) { notify('BOQ images are still loading. Wait and try printing again.', 'error'); return }
    try { await Promise.all([...document.querySelectorAll('.report-image-gallery img')].map((image) => image.decode?.().catch(() => {}))) }
    catch { /* Print available images even if an individual decoder rejects. */ }
    window.print()
  }
  const addReportImage = async (file, target) => {
    try {
      const code = normalizeAttachmentCode(target.boqCode)
      const validateTarget = () => {
        const latest = useWorkspaceStore.getState().sheets.find((item) => item.id === target.sheetId)
        return Boolean(latest && isImageTargetCurrent(latest.data.rows, target.rowId, code))
      }
      const prepared = await prepareImageAttachment(file)
      if (!validateTarget()) throw new Error('The selected BOQ item changed while preparing the image.')
      const state = useWorkspaceStore.getState()
      await state.flushProject(state.project.id)
      if (!validateTarget()) throw new Error('The selected BOQ item changed before the image could be saved.')
      await addImageAttachment({ projectId: state.project.id, sheetId: target.sheetId, rowId: target.rowId, boqCode: code, validateTarget, ...prepared })
      notify(`Image attached to BOQ item ${code}.`)
    } catch (error) { notify(error.message, 'error') }
  }
  const openImagePicker = (row) => {
    if (!row?.boqCode) { notify('Images can only be attached to a coded BOQ item.', 'warning'); return }
    const sheet = sheets.find((item) => item.id === row.sheetId)
    const targetRow = sheet?.data.rows.find((item) => normalizeBoqCode(item.boqCode) === normalizeBoqCode(row.boqCode))
    if (!targetRow) { notify('The BOQ item is no longer available.', 'error'); return }
    pendingImageTarget.current = { sheetId: row.sheetId, boqCode: row.boqCode, rowId: targetRow.id }
    if (imageInputRef.current) { imageInputRef.current.value = ''; imageInputRef.current.click() }
  }
  const beginResize = (event, table, index, widths) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    resizeRef.current = { pointerId: event.pointerId, table, index, startX: event.clientX, startWidth: widths[index] }
  }
  const resizeWithKeyboard = (event, table, index, widths, setter, minimum) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const width = Math.max(minimum, Math.min(COLUMN_WIDTH_MAX, widths[index] + (event.key === 'ArrowRight' ? 10 : -10)))
    setter((current) => current.map((value, item) => item === index ? width : value))
  }

  const activeColumnKeys = report === 'summary' ? summaryColumns.map((column) => column.key) : detailColumnKeys
  const activeColumnLabels = report === 'summary' ? summaryColumns.map((column) => column.label) : detailLabels
  const hiddenColumnKeys = report === 'summary' ? hiddenSummaryColumns : hiddenDetailColumns
  const setHiddenColumns = report === 'summary' ? setHiddenSummaryColumns : setHiddenDetailColumns
  const activeWidths = report === 'summary' ? summaryWidths : detailWidths
  const visibleColumnWidth = activeWidths.reduce((sum, width, index) => sum + (hiddenColumnKeys.includes(activeColumnKeys[index]) ? 0 : width), 0)
  const reportCellStyle = (key, hidden) => hidden.includes(key) ? { display: 'none' } : undefined
  const toggleColumn = (key) => setHiddenColumns((current) => {
    if (current.includes(key)) return current.filter((item) => item !== key)
    if (activeColumnKeys.length - current.length <= 1) return current
    return [...current, key]
  })
  const showAllColumns = () => setHiddenColumns([])
  const renderSummaryHeader = (column, index) => {
    const filter = summaryFilters[column.key] ?? { ...DEFAULT_FILTER }
    const isFiltered = Boolean(filter.search || filter.condition || filter.selected !== null)
    const sortDirection = summarySort?.key === column.key ? summarySort.direction : null
    const icon = sortDirection === 'asc' ? <ArrowUpAZ aria-hidden="true" /> : sortDirection === 'desc' ? <ArrowDownAZ aria-hidden="true" /> : <Filter aria-hidden="true" />
    return <th key={column.key} className={isFiltered ? 'has-filter' : ''} style={{ width: summaryWidths[index], minWidth: summaryWidths[index], display: hiddenSummaryColumns.includes(column.key) ? 'none' : undefined }}>
      <div className="report-header-content"><span>{column.label}</span><button type="button" className="report-filter-trigger" aria-label={`Filter ${column.label}${isFiltered ? ', filter active' : ''}`} aria-expanded={openFilter === column.key} title={`Filter ${column.label}`} onClick={(event) => { setFilterTrigger(event.currentTarget); setOpenFilter((current) => current === column.key ? null : column.key) }}>{icon}{isFiltered && <i />}</button></div>
      <span className="report-column-resize" role="separator" tabIndex="0" aria-orientation="vertical" aria-valuemin={summaryMinWidths[index]} aria-valuemax={COLUMN_WIDTH_MAX} aria-valuenow={summaryWidths[index]} aria-label={`Resize ${column.label} column`} onPointerDown={(event) => beginResize(event, 'summary', index, summaryWidths)} onKeyDown={(event) => resizeWithKeyboard(event, 'summary', index, summaryWidths, setSummaryWidths, summaryMinWidths[index])} />
    </th>
  }
  const renderFloatingHeader = () => {
    if (!floatingHeader) return null
    const columns = activeWidths
    return <div className="report-floating-header" style={{ left: floatingHeader.left, top: floatingHeader.top, width: floatingHeader.width, height: floatingHeader.height }}>
      <table className={`report-excel-table ${report === 'summary' ? 'report-summary-table' : 'report-detail-table'}`} style={{ width: visibleColumnWidth, minWidth: report === 'summary' ? Math.min(760, visibleColumnWidth) : undefined, transform: `translateX(-${floatingHeader.scrollLeft}px)` }}>
        <colgroup>{columns.map((width, index) => <col key={index} style={{ width, display: hiddenColumnKeys.includes(activeColumnKeys[index]) ? 'none' : undefined }} />)}</colgroup>
        <thead><tr>{report === 'summary'
          ? summaryColumns.map(renderSummaryHeader)
          : detailLabels.map((label, index) => <th key={label} style={{ width: detailWidths[index], minWidth: detailWidths[index], display: hiddenDetailColumns.includes(detailColumnKeys[index]) ? 'none' : undefined }}>
            <div className="report-header-content"><span>{label}</span></div>
            <span className="report-column-resize" role="separator" tabIndex="0" aria-orientation="vertical" aria-valuemin={detailMinWidths[index]} aria-valuemax={COLUMN_WIDTH_MAX} aria-valuenow={detailWidths[index]} aria-label={`Resize ${label} column`} onPointerDown={(event) => beginResize(event, 'detail', index, detailWidths)} onKeyDown={(event) => resizeWithKeyboard(event, 'detail', index, detailWidths, setDetailWidths, detailMinWidths[index])} />
          </th>)}</tr></thead>
      </table>
    </div>
  }

  if (!project) return <div className="placeholder-panel">Loading workspace...</div>
  const number = (value, decimals = preferences?.costDecimals) => formatNumber(value, { decimals, useGrouping: preferences?.useGrouping }) || '—'
  const money = (value) => value === null || value === undefined ? '—' : `${number(value)}${preferences?.currencyLabel ? ` ${preferences.currencyLabel}` : ''}`
  const activeFilterCount = Object.values(summaryFilters).filter((filter) => filter && (filter.search || filter.condition || filter.selected !== null)).length
  const clearAllFilters = () => { setSummaryFilters({}); setFilteredSummaryIds(null) }
  const renderReportInputCell = (row, rowIndex, columnIndex, display, className, style) => {
    const visibleColumnIndex = visibleIndexByPhysical.get(columnIndex)
    if (visibleColumnIndex === undefined) return <td style={style}>{display}</td>
    const key = reportPlannerColumns[visibleColumnIndex].key
    const selected = reportCellSelected(row.id, visibleColumnIndex)
    return <td {...reportCellInteractionProps(row, rowIndex, visibleColumnIndex, columnIndex)} className={`${className ?? ''}${activeReportCell?.rowId === row.id && activeReportCell.columnKey === key ? ' is-active-report-cell' : ''}${selected ? ' is-range-selected' : ''}`} style={style} aria-selected={selected}>{display || (key === 'boqCode' ? '?' : '')}</td>
  }
  const changeReportScope = async (nextSheetId) => {
    try {
      if (!await saveDraftRef.current()) return
      if (useWorkspaceStore.getState().project?.id !== project?.id) throw new Error('The active project changed. Reopen the Report and try again.')
      setSheetId(nextSheetId)
      setSummaryFilters({})
      setFilteredSummaryIds(null)
      setOpenFilter(null)
      setAssignmentUi({ projectId: project?.id, selectedIds: [], destinationSheetId: '' })
    } catch (error) { notify(error.message, 'error') }
  }
  const updateAssignmentUi = (update) => setAssignmentUi((current) => {
    const base = current.projectId === project?.id ? current : { projectId: project?.id, selectedIds: [], destinationSheetId: '' }
    return { ...base, ...update(base) }
  })
  const detailCellValue = (record, column) => {
    if (column.key === 'sheet') return record.sheet
    if (column.key === 'boqCode') return record.boqCode
    if (['cost', 'totalCost'].includes(column.key)) return record.derived[column.key]
    return record.row[column.key]
  }
  const assignSelectedUnassignedItems = async () => {
    if (assigningUnassigned) return
    setAssigningUnassigned(true)
    try {
      if (!await saveDraftRef.current()) return
      const latest = useWorkspaceStore.getState()
      if (!latest.project || latest.project.id !== project?.id) throw new Error('The active project changed. Refresh the Report and try again.')
      const latestSheets = latest.sheets ?? []
      const latestUnassignedItems = latest.project.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
      const plan = planUnassignedReportAssignment({
        project: latest.project,
        sheets: latestSheets,
        unassignedItems: latestUnassignedItems,
        selectedItemIds: selectedUnassignedIds,
        destinationSheetId: assignmentSheetId,
      })
      const expectedBase = {
        projectId: latest.project.id,
        unassignedItems: structuredClone(latestUnassignedItems),
        sheets: latestSheets.map(({ id, data }) => ({ id, data: structuredClone(data) })),
      }
      await latest.applyReportTableChanges({
         project: { ...latest.project, unassignedItems: plan.unassignedItems, boqCategoryAssignments: plan.boqCategoryAssignments },
        sheets: plan.sheets.filter((sheet) => {
          const current = latestSheets.find((item) => item.id === sheet.id)
          return current && current.id === assignmentSheetId
        }),
        expectedBase,
        attachmentMoves: plan.attachmentMoves,
      })
      updateAssignmentUi(() => ({ selectedIds: [], destinationSheetId: '' }))
      const destination = latestSheets.find((sheet) => sheet.id === assignmentSheetId)
      notify(`Assigned ${plan.assignedCount} BOQ item${plan.assignedCount === 1 ? '' : 's'} to ${destination?.name ?? 'the selected worksheet'}.`)
    } catch (error) {
      notify(`Could not assign BOQ items: ${error.message}`, 'error')
    } finally { setAssigningUnassigned(false) }
  }
  const copyTable = async () => {
    if (!await saveDraftRef.current()) return
    const latest = useWorkspaceStore.getState()
    if (!latest.project || latest.project.id !== project?.id) {
      notify('The active project changed. Reopen the Report and try again.', 'error')
      return
    }
    const copiedReport = report
    const latestSheets = latest.sheets ?? []
    const latestUnassignedItems = latest.project.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
    const copiedSheet = sheetId === 'all' ? 'All sheets' : sheetId === 'unassigned' ? 'Unassigned' : latestSheets.find((sheet) => sheet.id === sheetId)?.name ?? 'Selected sheet'
    const headers = copiedReport === 'summary'
      ? summaryColumns.map(column => column.label)
      : ['Sheet', 'BOQ Code', 'Resource', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'BOQ Qty', 'Total Cost', 'Remark']
    const latestSummaryRows = withSellingPrices(createProjectSummaryRows(latestSheets, latestUnassignedItems), calculateProjectPricing(latest.project, latestSheets))
    const latestScopedSummaryRows = sheetId === 'all' ? latestSummaryRows : latestSummaryRows.filter((row) => row.sheetId === sheetId)
    const latestFilterRows = latestScopedSummaryRows.map((row) => ({ ...row, resource: row.sheet, rate: row.unitCost, override: row.totalCost, cr: row.percentage }))
    const values = copiedReport === 'summary'
      ? resolveVisibleRows(latestFilterRows, filteredSummaryIds ?? reportVisibleRowIds(latestFilterRows, summaryFilters, summarySort)).map((row) => [row.unassignedId ? '' : row.sheet, row.boqCode || 'Unassigned', row.description, row.boqQty ?? '', row.unit ?? '', row.unitCost ?? '', row.totalCost, row.percentage === null ? '' : `${row.percentage}%`, row.remark, boqCategoryLabel(latest.project, boqSummaryItemKey(row)), row.sellingRate ?? '', row.sellingTotal ?? ''])
      : createReportDetailRows(latestSheets, latestUnassignedItems, sheetId).map(({ sheet, boqCode, row, derived }) => [sheet, boqCode, row.resource, row.cqbi ?? '', row.unit, row.cr ?? '', row.rate ?? '', derived.cost ?? '', row.boqQty ?? '', derived.totalCost ?? '', row.remark])
    const text = serializeClipboardMatrix([headers, ...values])
    setCopying(true)
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      else {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.append(textarea)
        textarea.select()
        const copied = document.execCommand('copy')
        textarea.remove()
        if (!copied) throw new Error('Clipboard access is unavailable in this browser.')
      }
      notify(`Copied ${values.length} ${copiedReport === 'summary' ? 'Project Summary' : 'Resource Detail'} row${values.length === 1 ? '' : 's'} (${copiedSheet}).`)
    } catch (error) {
      notify(`Could not copy report table: ${error.message}`, 'error')
    } finally { setCopying(false) }
  }
  const exportProjectReports = async () => {
    if (exporting || !await saveDraftRef.current()) return
    setExporting(true)
    try {
      const latest = useWorkspaceStore.getState()
      const currentProject = latest.project
      const currentSheets = latest.sheets ?? []
      if (!currentProject) throw new Error('The project is not available for export.')
      const currentUnassignedItems = currentProject.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
      const exportAttachments = exportIncludesImages
        ? (await Promise.all(currentSheets.map((sheet) => listSheetAttachments(sheet.id, { includeBlob: true })))).flat()
        : []
      const result = await exportReportToExcel({
        projectName: currentProject.name,
        project: currentProject,
        sheets: currentSheets,
        unassignedItems: currentUnassignedItems,
        attachments: exportAttachments,
        includeImages: exportIncludesImages,
      })
      setExportDialogOpen(false)
      notify(`Exported ${result.summaryCount} Project Summary items and ${result.detailCount} Resource Detail rows to Excel.`)
    } catch (error) {
      notify(`Could not export project reports: ${error.message}`, 'error')
    } finally {
      setExporting(false)
    }
  }

  return <SmartWritingProvider project={vocabulary}><div className="page-wrap report-page">
    <div className="report-controls">
      <div className="report-heading">
        <p className="eyebrow">PROJECT OUTPUT</p>
        <h1>Reports</h1>
        <p className="subtitle">{project.name} · Project estimate report</p>
      </div>
      <div className="report-toolbar">
        <div className="report-toolbar-row report-toolbar-view" role="group" aria-label="Report and view options">
          <button type="button" className="secondary-button" disabled={project.costRevisionState === 'released'} onClick={() => setCategoriesOpen(true)}>Manage BOQ Categories</button>
          <label>Report
            <select value={report} onChange={async (event) => {
              const nextReport = event.target.value
              if (!await saveDraftRef.current()) return
              setReport(nextReport)
              setColumnsMenuOpen(false)
              setOpenFilter(null)
            }}>
              <option value="summary">Project Summary</option>
              <option value="detail">Resource Detail</option>
            </select>
          </label>
          <div className="report-scope-picker">
            <label>Sheet scope
              <select value={sheetId} onChange={(event) => void changeReportScope(event.target.value)}>
                <option value="all">All sheets</option>
                <option value="unassigned">Items needing a sheet</option>
                {sheets.map((sheet) => <option key={sheet.id} value={sheet.id}>{sheet.name.toLocaleLowerCase() === 'unassigned' ? 'Worksheet: Unassigned' : sheet.name}</option>)}
              </select>
            </label>
          </div>
          <div className="report-columns-control" ref={columnsMenuRef}>
            <button className="secondary-button" type="button" aria-haspopup="true" aria-expanded={columnsMenuOpen} onClick={() => {
              setOpenFilter(null)
              setColumnsMenuOpen((open) => !open)
            }}>
              <Columns3 aria-hidden="true" /> Columns
            </button>
            {columnsMenuOpen && <div className="report-columns-menu" role="group" aria-label={`${report === 'summary' ? 'Project Summary' : 'Resource Detail'} columns`}>
              <div className="report-columns-menu-heading">
                <strong>Visible columns</strong>
                <button type="button" onClick={showAllColumns} disabled={!hiddenColumnKeys.length}>Show all</button>
              </div>
              {activeColumnKeys.map((key, index) => <label key={key}>
                <input type="checkbox" checked={!hiddenColumnKeys.includes(key)} disabled={!hiddenColumnKeys.includes(key) && activeColumnKeys.length - hiddenColumnKeys.length <= 1} onChange={() => toggleColumn(key)} />
                <span>{activeColumnLabels[index]}</span>
              </label>)}
            </div>}
          </div>
          {report === 'summary' && <button type="button" className="tool-button" aria-pressed={showImages} onClick={() => setShowImages((current) => !current)}>
            <Eye aria-hidden="true" />
            <span>{showImages ? 'Hide Images' : 'Show Images'}</span>
          </button>}
        </div>
        <div className="report-toolbar-row report-toolbar-output" role="group" aria-label="Report output and history">
          <div className="report-toolbar-output-actions">
            <button className="secondary-button" type="button" disabled={project.costRevisionState === 'released'} title={project.costRevisionState === 'released' ? 'Start a new revision before adding BOQ items.' : 'Paste BOQ items from Excel and append to a Cost Load sheet.'} onClick={async () => {
              try {
                if (!await saveDraftRef.current()) return
                if (useWorkspaceStore.getState().project?.id === project.id) setBoqEntryProjectId(project.id)
              } catch (error) { notify(`Could not open BOQ entry: ${error.message}`, 'error') }
            }}>Add BOQ Items</button>
            <button className="secondary-button" type="button" onClick={copyTable} disabled={copying}>{copying ? 'Copying…' : 'Copy table'}</button>
          <button type="button" className="secondary-button" onClick={() => { setExportIncludesImages(false); setExportDialogOpen(true) }} disabled={exporting}><Download aria-hidden="true" /> Export to Excel</button>
          <button className="primary-button" type="button" onClick={printReport}>Print</button>
          </div>
          {report === 'summary' && <div className="report-undo-controls">
            <button type="button" className="secondary-button" disabled={!reportUndoCount} onClick={async () => {
              if (!await saveDraftRef.current()) return
              try {
                if (!await useWorkspaceStore.getState().undoReportTableChange()) notify('This Report edit can no longer be undone because the affected rows have since changed.', 'warning')
              } catch (error) { notify(error.message, 'error') }
            }}><Undo2 aria-hidden="true" /> Undo</button>
            <button type="button" className="secondary-button" disabled={!reportRedoCount} onClick={async () => {
              if (!await saveDraftRef.current()) return
              try {
                if (!await useWorkspaceStore.getState().redoReportTableChange()) notify('This Report edit can no longer be redone because the affected rows have since changed.', 'warning')
              } catch (error) { notify(error.message, 'error') }
            }}><Redo2 aria-hidden="true" /> Redo</button>
          </div>}
        </div>
      </div>
    </div>
    <article className="report-paper"><header><p>BOQ COST LOAD · {report === 'summary' ? 'PROJECT SUMMARY' : 'RESOURCE DETAIL'}</p><h2>{project.name}</h2><p>Generated {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}</p></header>
      {report === 'summary' ? <>
        <div className="report-total"><span>Full project total <small>· percentages use all project sheets · costs from rows with blank resource names are excluded</small></span><strong>{money(projectSummary.total)}</strong></div>
        {unassignedItems.length > 0 && <div className="report-unassigned-warning" role="status"><strong>{unassignedItems.length} item{unassignedItems.length === 1 ? '' : 's'} need a Sheet Number.</strong><span>These items remain included in the project total.</span><button type="button" onClick={() => void changeReportScope('unassigned')}>Review unassigned</button></div>}
        {sheetId === 'unassigned' && unassignedItems.length > 0 && <section className="report-assignment-toolbar" aria-label="Assign unassigned BOQ items">
          <div className="report-assignment-selection">
            <strong>{selectedUnassignedIds.length} selected</strong>
            <button type="button" className="secondary-button" onClick={() => updateAssignmentUi(() => ({ selectedIds: unassignedItems.map((item) => item.id) }))}>Select all</button>
            <button type="button" className="secondary-button" disabled={!selectedUnassignedIds.length} onClick={() => updateAssignmentUi(() => ({ selectedIds: [] }))}>Clear selection</button>
          </div>
          <div className="report-assignment-items" role="group" aria-label="Unassigned BOQ items">
            {unassignedItems.map((item) => <label className="report-assignment-item" key={item.id}>
              <input type="checkbox" checked={selectedUnassignedIds.includes(item.id)} aria-label={`Select BOQ item ${item.boqCode || '(no code)'}`} disabled={assigningUnassigned} onChange={(event) => updateAssignmentUi((current) => ({ selectedIds: event.target.checked ? [...new Set([...current.selectedIds, item.id])] : current.selectedIds.filter((id) => id !== item.id) }))} />
              <span><strong>{item.boqCode || '(no code)'}</strong>{item.description ? ` · ${item.description}` : ''}</span>
            </label>)}
          </div>
          <label>Destination worksheet
            <select value={assignmentSheetId} onChange={(event) => updateAssignmentUi(() => ({ destinationSheetId: event.target.value }))} disabled={assigningUnassigned}>
              <option value="">Choose a sheet…</option>
              {sheets.map((sheet) => <option key={sheet.id} value={sheet.id}>{sheet.name}</option>)}
            </select>
          </label>
          <button type="button" className="primary-button" disabled={!selectedUnassignedIds.length || !assignmentSheetId || assigningUnassigned} onClick={() => void assignSelectedUnassignedItems()}>
            {assigningUnassigned ? 'Assigning…' : `Assign ${selectedUnassignedIds.length || ''} item${selectedUnassignedIds.length === 1 ? '' : 's'}`}
          </button>
          <small>Select BOQ items, choose a worksheet, then assign.</small>
        </section>}
        <div className="report-table-meta"><span>{visibleSummaryRows.length.toLocaleString()} of {scopedSummaryRows.length.toLocaleString()} BOQ items shown{sheetId !== 'all' ? ' · percentages remain based on the full project' : ''}</span><span>{project.costRevisionState !== 'released' && selectedCategoryKeys.length >= 2 && <button type="button" className="boq-category-bulk-action" onClick={(event) => void openCategoryForReportRow(null, event.currentTarget)}>{selectedCategoryKeys.length} BOQ items selected · Assign / Change Category</button>}{activeFilterCount > 0 && <button type="button" onClick={clearAllFilters}>Clear all filters</button>}</span></div>
           {visibleSummaryRows.length ? <div className="report-table-scroll" ref={reportScrollRef} onScroll={(event) => rememberScroll(event.currentTarget)}><table className="report-excel-table report-summary-table" tabIndex={-1} onCopy={copyReportRange} style={{ width: visibleColumnWidth, minWidth: Math.min(760, visibleColumnWidth) }}>
          <colgroup>{summaryWidths.map((width, index) => <col key={index} style={{ width, display: hiddenSummaryColumns.includes(summaryColumns[index].key) ? 'none' : undefined }} />)}</colgroup>
          <thead><tr>{summaryColumns.map(renderSummaryHeader)}</tr></thead>
            <tbody>{visibleSummaryRows.map((row, rowIndex) => <Fragment key={row.id}><tr data-report-row-id={row.id} data-unassigned-id={row.unassignedId ?? ''} onContextMenu={(event) => {
              if (event.target.closest('input,textarea,select')) return
              event.preventDefault()
              setPriceMenu({ row, anchor: event.target.closest('td') ?? event.currentTarget, x: event.clientX, y: event.clientY })
            }} style={reportCellEdit?.rowId === row.id && reportCellEdit.rowHeight ? { height: `${reportCellEdit.rowHeight}px` } : undefined}>
              {renderReportInputCell(row,rowIndex,0,row.sheet,'',reportCellStyle('resource',hiddenSummaryColumns))}{renderReportInputCell(row,rowIndex,1,row.boqCode,'',reportCellStyle('boqCode',hiddenSummaryColumns))}<td {...(visibleIndexByPhysical.has(2) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(2),2) : {})} className={`report-description-cell${row.unassignedId ? ' report-unassigned-cell' : ''}${activeReportCell?.rowId === row.id && activeReportCell.columnKey === 'description' ? ' is-active-report-cell' : ''}${visibleIndexByPhysical.has(2) && reportCellSelected(row.id,visibleIndexByPhysical.get(2)) ? ' is-range-selected' : ''}`} style={reportCellStyle('description', hiddenSummaryColumns)}>
              {reportCellEdit?.rowId === row.id && reportCellEdit.columnIndex === visibleIndexByPhysical.get(2)
                   ? <SmartTextarea ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Description for ${row.boqCode || 'unassigned item'} on ${row.sheet}`} aria-invalid={Boolean(reportCellError)} value={reportCellEdit.value} onChange={(event) => { setReportCellEdit((current) => ({...current,value:event.target.value})); setReportCellError('') }} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => { if(event.key==='Escape'){event.preventDefault();cancelReportCellEdit()} else if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void commitReportCellEdit(false)} else if(event.key==='Tab'){event.preventDefault();void commitReportCellEdit(true)} }} />
                    : <span className={`report-remark-display${row.description ? '' : ' is-empty'}`}><span>{row.description || 'Add a description…'}</span></span>}{reportCellEdit?.rowId === row.id && reportCellEdit.key === 'description' && reportCellError && <small className="report-cell-error" role="alert">{reportCellError}</small>}
              </td>{renderReportInputCell(row,rowIndex,3,row.boqQty === null ? '' : number(row.boqQty, preferences?.quantityDecimals),'report-number-cell',reportCellStyle('boqQty',hiddenSummaryColumns))}{renderReportInputCell(row,rowIndex,4,row.unit,'',reportCellStyle('unit',hiddenSummaryColumns))}<td {...(visibleIndexByPhysical.has(5) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(5),5) : {})} className={`report-number-cell${activeReportCell?.rowId === row.id && activeReportCell.columnKey === 'rate' ? ' is-active-report-cell' : ''}${visibleIndexByPhysical.has(5) && reportCellSelected(row.id,visibleIndexByPhysical.get(5)) ? ' is-range-selected' : ''}`} style={reportCellStyle('rate', hiddenSummaryColumns)}>{money(row.unitCost)}</td><td {...(visibleIndexByPhysical.has(6) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(6),6) : {})} className={`report-number-cell${activeReportCell?.rowId === row.id && activeReportCell.columnKey === 'override' ? ' is-active-report-cell' : ''}${visibleIndexByPhysical.has(6) && reportCellSelected(row.id,visibleIndexByPhysical.get(6)) ? ' is-range-selected' : ''}`} style={reportCellStyle('override', hiddenSummaryColumns)}>{money(row.totalCost)}</td><td {...(visibleIndexByPhysical.has(7) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(7),7) : {})} className={`report-number-cell${activeReportCell?.rowId === row.id && activeReportCell.columnKey === 'cr' ? ' is-active-report-cell' : ''}${visibleIndexByPhysical.has(7) && reportCellSelected(row.id,visibleIndexByPhysical.get(7)) ? ' is-range-selected' : ''}`} style={reportCellStyle('cr', hiddenSummaryColumns)}>{row.percentage === null ? '—' : `${number(row.percentage, 2)}%`}</td><td {...(visibleIndexByPhysical.has(8) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(8),8) : {})} className={`report-remark-cell${row.unassignedId ? ' report-unassigned-cell' : ''}${activeReportCell?.rowId === row.id && activeReportCell.columnKey === 'remark' ? ' is-active-report-cell' : ''}${visibleIndexByPhysical.has(8) && reportCellSelected(row.id,visibleIndexByPhysical.get(8)) ? ' is-range-selected' : ''}`} style={reportCellStyle('remark', hiddenSummaryColumns)}>
               {reportCellEdit?.rowId === row.id && reportCellEdit.columnIndex === visibleIndexByPhysical.get(8)
                     ? <SmartTextarea ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Reports Remark for ${row.boqCode || 'unassigned item'} on ${row.sheet}`} aria-invalid={Boolean(reportCellError)} value={reportCellEdit.value} onChange={(event) => { setReportCellEdit((current) => ({...current,value:event.target.value})); setReportCellError('') }} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => {if(event.key==='Escape'){event.preventDefault();cancelReportCellEdit()}else if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void commitReportCellEdit(false)}else if(event.key==='Tab'){event.preventDefault();void commitReportCellEdit(true)}}} />
                   : <span className={`report-remark-display${row.remark ? '' : ' is-empty'}`}>
                    <span>{row.remark || (row.boqCode ? 'Add a BQ item remark…' : 'Add an unassigned item remark…')}</span>
                  </span>}{reportCellEdit?.rowId === row.id && reportCellEdit.key === 'remark' && reportCellError && <small className="report-cell-error" role="alert">{reportCellError}</small>}
            </td><td {...(visibleIndexByPhysical.has(9) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(9),9) : {})} className={`${activeReportCell?.rowId === row.id && activeReportCell.columnKey === 'category' ? 'is-active-report-cell ' : ''}${visibleIndexByPhysical.has(9) && reportCellSelected(row.id,visibleIndexByPhysical.get(9)) ? 'is-range-selected' : ''}`} style={reportCellStyle('category', hiddenSummaryColumns)}><button type="button" className="boq-report-category-button" disabled={project.costRevisionState === 'released'} onClick={(event) => void openCategoryForReportRow(row, event.currentTarget)} aria-label={`Category for ${row.boqCode || 'unassigned item'}: ${row.category}`}>{row.category}</button></td>
            {[10, 11].map(index => {
              const key = summaryColumns[index].key, visible = visibleIndexByPhysical.get(index)
              return <td key={key} {...(visible !== undefined ? reportCellInteractionProps(row, rowIndex, visible, index) : {})}
                className={`report-number-cell${activeReportCell?.rowId === row.id && activeReportCell.columnKey === key ? ' is-active-report-cell' : ''}${visible !== undefined && reportCellSelected(row.id, visible) ? ' is-range-selected' : ''}`}
                style={reportCellStyle(key, hiddenSummaryColumns)}>{moneyText(row[key])}</td>
            })}
          </tr>{showImages && itemAttachments(row).length > 0 && <tr className="report-image-row" key={`${row.id}:images`}><td colSpan={summaryColumns.length}><div className="report-image-gallery"><BoqImageGallery attachments={itemAttachments(row)} showImages eager allowAddImage={!row.unassignedId} onPreview={(attachment) => setImagePreview({ ...attachment, itemKey: row.id })} onDeleteRequest={setImageDeleteTarget} onAddImage={() => openImagePicker(row)} onImageError={markImageUnavailable} onImageLoad={() => {}} /></div></td></tr>}</Fragment>)}</tbody>
        </table></div> : <div className="report-no-results">No matching BQ items. <button type="button" onClick={clearAllFilters}>Clear filters</button></div>}
        {categoryTargets?.keys.length > 0 && <BoqCategoryPicker projectId={project.id} itemKeys={categoryTargets.keys} anchor={categoryTargets.anchor} onClose={() => setCategoryTargets(null)} />}
        {openFilter && <FilterMenu
          key={openFilter}
          column={summaryColumns.find((column) => column.key === openFilter)}
          rows={reportFilterRows}
          filters={summaryFilters}
          currentFilter={summaryFilters[openFilter] ?? { ...DEFAULT_FILTER }}
           sortDirection={summarySort?.key === openFilter ? summarySort.direction : null}
          hasSort={Boolean(summarySort)}
           onApply={async (next) => { if (!await saveDraftRef.current()) return; const nextFilters = { ...summaryFilters, [openFilter]: next }; setSummaryFilters(nextFilters); setFilteredSummaryIds(Object.values(nextFilters).some((filter) => filter && (filter.search || filter.condition || filter.selected !== null)) ? reportVisibleRowIds(reportFilterRows, nextFilters, summarySort) : null); setOpenFilter(null) }}
           onClear={async () => { if (!await saveDraftRef.current()) return; const nextFilters = { ...summaryFilters, [openFilter]: { ...DEFAULT_FILTER } }; setSummaryFilters(nextFilters); setFilteredSummaryIds(Object.values(nextFilters).some((filter) => filter && (filter.search || filter.condition || filter.selected !== null)) ? reportVisibleRowIds(reportFilterRows, nextFilters, summarySort) : null); setOpenFilter(null) }}
            onSort={async (direction) => { if (!await saveDraftRef.current()) return; const nextSort = direction ? { key: openFilter, direction } : null; setSummarySort(nextSort); if (filteredSummaryIds !== null) { const rowsById = new Map(reportFilterRows.map((row) => [row.id, row])); const candidate = reportVisibleRowIds(reportFilterRows, {}, nextSort); const order = new Map(candidate.map((id, index) => [id, index])); setFilteredSummaryIds((ids) => ids.filter((id) => rowsById.has(id)).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))) } setOpenFilter(null) }}
          onClose={() => setOpenFilter(null)}
          triggerElement={filterTrigger}
        />}
         </> : detailRows.length ? <div className="report-table-scroll" ref={reportScrollRef} onScroll={(event) => rememberScroll(event.currentTarget)}>
          <table className="report-excel-table report-detail-table" onCopy={copyDetailRange} style={{ width: visibleColumnWidth }}>
            <colgroup>{detailWidths.map((width, index) => <col key={index} style={{ width, display: hiddenDetailColumns.includes(detailColumnKeys[index]) ? 'none' : undefined }} />)}</colgroup>
            <thead><tr>{detailLabels.map((label, index) => <th key={label} style={{ width: detailWidths[index], minWidth: detailWidths[index], display: hiddenDetailColumns.includes(detailColumnKeys[index]) ? 'none' : undefined }}><div className="report-header-content"><span>{label}</span></div><span className="report-column-resize" role="separator" tabIndex="0" aria-orientation="vertical" aria-valuemin={detailMinWidths[index]} aria-valuemax={COLUMN_WIDTH_MAX} aria-valuenow={detailWidths[index]} aria-label={`Resize ${label} column`} onPointerDown={(event) => beginResize(event, 'detail', index, detailWidths)} onKeyDown={(event) => resizeWithKeyboard(event, 'detail', index, detailWidths, setDetailWidths, detailMinWidths[index])} /></th>)}</tr></thead>
            <tbody>{detailRows.map((record, rowIndex) => {
     const { row, sheet, boqCode, derived } = record
               const values = { sheet, boqCode, resource: row.resource, cqbi: row.cqbi ?? '', unit: row.unit, cr: row.cr ?? '', rate: row.rate ?? '', cost: derived.cost ?? '', boqQty: row.boqQty ?? '', totalCost: derived.totalCost ?? '', remark: row.remark ?? '' }
              return <tr key={record.id} data-detail-row-id={record.id}>{detailColumnKeys.map((key) => {
                const columnIndex = detailColumnIndexByKey.get(key)
                const column = { key }
                const selected = columnIndex !== undefined && detailCellSelected(record.id, columnIndex)
                return <td key={key} data-detail-column={key} {...(columnIndex === undefined ? {} : detailCellInteractionProps(record, rowIndex, columnIndex))} className={`${detailActiveCell?.rowId === record.id && detailActiveCell.columnKey === key ? 'is-active-report-cell ' : ''}${selected ? 'is-range-selected' : ''}${['rate', 'cost', 'boqQty', 'totalCost', 'cqbi', 'cr'].includes(key) ? ' report-number-cell' : ''}`} style={{ ...reportCellStyle(key, hiddenDetailColumns), ...(key === 'remark' ? { minWidth: detailWidths[10] } : {}) }}>{values[column.key]}</td>
              })}</tr>
            })}</tbody>
          </table>
        </div> : <div className="report-no-results">No resource detail rows are available in this sheet scope.</div>}
        {renderFloatingHeader()}
        {priceMenu && <div role="menu" className="assembly-context-menu" style={{ left: Math.max(8, Math.min(priceMenu.x, window.innerWidth - 270)), top: Math.max(8, Math.min(priceMenu.y, window.innerHeight - 110)) }}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPriceMenu(null) }} onKeyDown={event => { if (event.key === 'Escape') setPriceMenu(null) }}>
          <button autoFocus type="button" role="menuitem" onClick={() => { setBreakdown(priceMenu.row); setPriceMenu(null) }}>View Selling Price Breakdown</button>
          <button type="button" role="menuitem" disabled={project.costRevisionState === 'released'} onClick={() => { void openCategoryForReportRow(priceMenu.row, priceMenu.anchor); setPriceMenu(null) }}>Assign / Change Category</button>
        </div>}
        {breakdown && <SellingBreakdown row={breakdown} onClose={() => setBreakdown(null)} />}
        {categoriesOpen && <BoqCategoryPicker projectId={project.id} startInManageMode onClose={() => setCategoriesOpen(false)} />}
        {boqEntryProjectId === project.id && <AddBoqItemsDialog key={project.id} projectId={project.id} onClose={() => setBoqEntryProjectId(null)} />}
       <input ref={imageInputRef} className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Choose image to attach to BOQ item" onChange={(event) => { const file = event.target.files?.[0]; const target = pendingImageTarget.current; pendingImageTarget.current = null; if (file && target) void addReportImage(file, target) }} />
       {imagePreview && <BoqImagePreview attachment={imagePreview} attachments={itemAttachments(visibleSummaryRows.find((row) => row.id === imagePreview.itemKey) ?? { sheetId: imagePreview.sheetId, boqCode: imagePreview.boqCode })} onClose={() => setImagePreview(null)} onDeleteRequest={(attachment) => { setImageDeleteTarget(attachment); setImagePreview(null) }} />}
        {imageDeleteTarget && <ConfirmDialog title="Delete attached image?" danger confirmLabel="Delete image" onClose={() => setImageDeleteTarget(null)} onConfirm={async () => { try { await deleteImageAttachment(imageDeleteTarget.id); notify('Image deleted.'); setImageDeleteTarget(null) } catch (error) { notify(`Could not delete image: ${error.message}`, 'error') } }}>This removes the image from BOQ item <strong>{imageDeleteTarget.boqCode}</strong>.</ConfirmDialog>}
        {exportDialogOpen && <Modal title="Export project reports to Excel" onClose={() => { if (!exporting) setExportDialogOpen(false) }}>
          <div className="modal-body report-export-body">
            <p>Export both Project Summary and Resource Detail with all project sheets. Current report scope, filters, sorting, and hidden columns do not affect the export.</p>
            <label className="report-export-image-option">
              <input type="checkbox" checked={exportIncludesImages} disabled={exporting} onChange={(event) => setExportIncludesImages(event.target.checked)} />
              <span>Include images (adds a separate Report Images worksheet)</span>
            </label>
          </div>
          <footer className="modal-actions">
            <button type="button" className="secondary-button" disabled={exporting} onClick={() => setExportDialogOpen(false)}>Cancel</button>
            <button type="button" className="primary-button" disabled={exporting} onClick={() => void exportProjectReports()}>{exporting ? 'Exporting…' : 'Export to Excel'}</button>
          </footer>
        </Modal>}
      </article>
  </div></SmartWritingProvider>
}
