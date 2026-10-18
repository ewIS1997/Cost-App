import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownAZ, ArrowUpAZ, Columns3, Download, Eye, Filter, Pencil, ClipboardPaste, Undo2, Redo2 } from 'lucide-react'
import { ConfirmDialog, Modal } from '../components/Modal.jsx'
import { formatNumber, getRowDerivedValues } from '../domain/calculations.js'
import { COLUMN_DEFINITIONS } from '../domain/columns.js'
import { COLUMN_WIDTH_MAX, DEFAULT_FILTER, DESCRIPTION_LIMIT, FILL_CELL_LIMIT, REMARK_LIMIT } from '../domain/constants.js'
import { createProjectSummaryRows } from '../domain/reportRows.js'
import { projectVisibleRowIds } from '../domain/projection.js'
import { summarizeProject } from '../domain/projectSummary.js'
import { normalizeReportRemark } from '../domain/reportRemarks.js'
import { normalizeReportDescription, writeReportDescription } from '../domain/reportDescriptions.js'
import { FilterMenu } from '../features/filtering/FilterMenu.jsx'
import { classifyClipboardPaste, parseClipboardText, serializeClipboardMatrix } from '../features/cost-grid/clipboard.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { writeReportRemark } from '../domain/reportRemarks.js'
import { saveReportsRemarkWithLearning } from '../features/report-remarks/saveReportsRemark.js'
import { listSheetAttachments, addImageAttachment, deleteImageAttachment } from '../database/repositories.js'
import { prepareImageAttachment, normalizeAttachmentCode, isImageTargetCurrent } from '../domain/imageAttachments.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { BoqImageGallery } from '../features/cost-grid/BoqImageGallery.jsx'
import { BoqImagePreview } from '../features/cost-grid/BoqImagePreview.jsx'
import { parseReportItemPaste } from '../domain/reportItemPaste.js'
import { planReportTablePaste, REPORT_EDITABLE_KEYS } from '../domain/reportTableEdit.js'
import { reportClipboardMatrix, reportSelectionBounds } from '../domain/reportGrid.js'
import { exportReportToExcel } from '../features/import-export/reportExcelExport.js'

const reportUiKey = (projectId) => `project-reports-ui-v1:${projectId}`
const defaultSummaryWidths = [120, 150, 280, 120, 110, 145, 150, 145, 300]
const defaultDetailWidths = [120, 140, 240, 90, 90, 90, 110, 110, 110, 120, 110, 130, 280]
const summaryMinWidths = [90, 120, 160, 90, 72, 100, 100, 100, 160]
const detailMinWidths = [90, 120, 160, 72, 72, 72, 72, 72, 72, 80, 80, 90, 160]
const detailLabels = ['Sheet', 'BOQ Code', 'Resource', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'Override', 'Used Cost', 'BOQ Qty', 'Total Cost', 'Remark']
const detailColumnKeys = ['sheet', 'boqCode', 'resource', 'cqbi', 'unit', 'cr', 'rate', 'cost', 'override', 'usedCost', 'boqQty', 'totalCost', 'remark']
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
]

function readReportUi(projectId) {
  const defaults = { report: 'summary', sheetId: 'all', filters: {}, hiddenSummaryColumns: [], hiddenDetailColumns: [], showImages: true, sort: { key: summaryColumns[0].key, direction: 'asc' }, summaryWidths: defaultSummaryWidths, detailWidths: defaultDetailWidths }
  if (!projectId) return defaults
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(reportUiKey(projectId)) || 'null')
    if (!saved || typeof saved !== 'object') return defaults
    const widths = (value, fallback, minimums) => Array.isArray(value) && value.length === fallback.length
      ? value.map((width, index) => Math.max(minimums[index], Math.min(COLUMN_WIDTH_MAX, Number(width) || fallback[index])))
      : fallback
    const savedSummaryWidths = Array.isArray(saved.summaryWidths) && saved.summaryWidths.length === defaultSummaryWidths.length - 2
      ? [...saved.summaryWidths.slice(0, 2), defaultSummaryWidths[2], ...saved.summaryWidths.slice(2, 4), defaultSummaryWidths[4], ...saved.summaryWidths.slice(4)]
      : Array.isArray(saved.summaryWidths) && saved.summaryWidths.length === defaultSummaryWidths.length - 1
        ? [...saved.summaryWidths.slice(0, 4), defaultSummaryWidths[4], ...saved.summaryWidths.slice(4)]
        : saved.summaryWidths
    const filters = {}
    if (saved.filters && typeof saved.filters === 'object') for (const column of summaryColumns) {
      const filter = saved.filters[column.key]
      if (filter && typeof filter === 'object' && typeof filter.search === 'string' && typeof filter.condition === 'string'
        && typeof filter.conditionValue === 'string' && typeof filter.conditionValue2 === 'string'
        && (filter.selected === null || (Array.isArray(filter.selected) && filter.selected.every((item) => typeof item === 'string')))) filters[column.key] = filter
    }
    const sortKey = saved.sort?.key ?? (Number.isInteger(saved.sort?.col) ? summaryColumns.find((column) => column.index === saved.sort.col)?.key : null)
    const validSort = saved.sort === null ? null : summaryColumns.some((column) => column.key === sortKey)
      && ['asc', 'desc'].includes(saved.sort.direction) ? { key: sortKey, direction: saved.sort.direction } : defaults.sort
    return {
      report: saved.report === 'detail' ? 'detail' : 'summary',
      showImages: saved.showImages !== false,
      sheetId: typeof saved.sheetId === 'string' ? saved.sheetId : 'all',
      filters,
      sort: validSort,
      summaryWidths: widths(savedSummaryWidths, defaultSummaryWidths, summaryMinWidths),
      detailWidths: widths(saved.detailWidths, defaultDetailWidths, detailMinWidths),
      hiddenSummaryColumns: Array.isArray(saved.hiddenSummaryColumns) ? [...new Set(saved.hiddenSummaryColumns.filter((key) => summaryColumns.some((column) => column.key === key)))].slice(0, summaryColumns.length - 1) : [],
      hiddenDetailColumns: Array.isArray(saved.hiddenDetailColumns) ? [...new Set(saved.hiddenDetailColumns.filter((key) => detailColumnKeys.includes(key)))].slice(0, detailColumnKeys.length - 1) : [],
    }
  } catch { return defaults }
}

export function ReportsPage() {
  const project = useWorkspaceStore((state) => state.project)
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
  const [editingRemark, setEditingRemark] = useState(null)
  const [editingDescription, setEditingDescription] = useState(null)
  const [descriptionDraft, setDescriptionDraft] = useState('')
  const [descriptionError, setDescriptionError] = useState('')
  const [remarkDraft, setRemarkDraft] = useState('')
  const [remarkError, setRemarkError] = useState('')
  const [remarkSaving, setRemarkSaving] = useState(false)
  const [openFilter, setOpenFilter] = useState(null)
  const [filterTrigger, setFilterTrigger] = useState(null)
  const [copying, setCopying] = useState(false)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportIncludesImages, setExportIncludesImages] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [pasteItemsOpen, setPasteItemsOpen] = useState(false)
  const [pasteItemsText, setPasteItemsText] = useState('')
  const [addingItems, setAddingItems] = useState(false)
  const [reportCellEdit, setReportCellEdit] = useState(null)
  const [activeReportCell, setActiveReportCell] = useState(null)
  const [reportRange, setReportRange] = useState(null)
  const [reportCellError, setReportCellError] = useState('')
  const [reportSaving, setReportSaving] = useState(false)
  const [bulkAssignmentIds, setBulkAssignmentIds] = useState([])
  const [bulkAssignmentSheetId, setBulkAssignmentSheetId] = useState('')
  const [bulkAssignmentSaving, setBulkAssignmentSaving] = useState(false)
  const clearBulkAssignment = useCallback(() => {
    setBulkAssignmentIds([])
    setBulkAssignmentSheetId('')
  }, [])
  const bulkSelectionProjectIdRef = useRef(project?.id)
  const [bulkAssignmentDrag, setBulkAssignmentDrag] = useState(null)
  const bulkAssignmentDragging = Boolean(bulkAssignmentDrag)
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false)
  const [attachments, setAttachments] = useState([])
  const [imageLoadErrors, setImageLoadErrors] = useState([])
  const [imagePreview, setImagePreview] = useState(null)
  const [imageDeleteTarget, setImageDeleteTarget] = useState(null)
  const reportScrollRef = useRef(null)
  const columnsMenuRef = useRef(null)
  const [floatingHeader, setFloatingHeader] = useState(null)
  const pendingImageTarget = useRef(null)
  const imageInputRef = useRef(null)
  const remarkRefs = useRef(new Map())
  const reportCellRefs = useRef(new Map())
  const reportCellEditorRef = useRef(null)
  const reportRestoreFocusRef = useRef(false)
  const filterButtonRefs = useRef({})
  const resizeRef = useRef(null)
  const widthSettersRef = useRef(null)
  const originalRemarkRef = useRef('')
  const originalDescriptionRef = useRef('')
  const saveDraftRef = useRef(() => true)
  const saveDraftPromiseRef = useRef(null)
  const reportCellCommitRef = useRef(null)
  const reportCommitInFlightRef = useRef(false)
  const reportSelectingRef = useRef(false)
  const reportPointerDraggedRef = useRef(false)
  const bulkAssignmentDragRef = useRef(null)
  const bulkAssignmentAutoScrollFrameRef = useRef(0)
  const editGenerationRef = useRef(0)
  useLayoutEffect(() => {
    if (bulkSelectionProjectIdRef.current === project?.id) return
    bulkSelectionProjectIdRef.current = project?.id
    clearBulkAssignment()
  }, [clearBulkAssignment, project?.id])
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
  const performRemarkSave = useCallback((sheetId, boqCode, previousText, nextText, validateTarget) => saveReportsRemarkWithLearning({
    projectId: useWorkspaceStore.getState().project?.id,
    sheetId,
    boqCode,
    previousText,
    nextText,
    validateTarget,
    mutateSheet: () => useWorkspaceStore.getState().mutateSheet(sheetId, (draft) => writeReportRemark(draft, boqCode, nextText)),
    flushProject: (projectId) => useWorkspaceStore.getState().flushProject(projectId),
  }), [])
  function validateReportRemarkTarget(targetSheetId, targetCode) {
    const latest = useWorkspaceStore.getState().sheets.find((item) => item.id === targetSheetId)
    return Boolean(latest && latest.data.rows.some((item) => normalizeBoqCode(item.boqCode) === normalizeBoqCode(targetCode)))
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
    saveDraftRef.current = (confirmBeforeSave = true) => {
      if (reportCellEdit) return reportCellCommitRef.current?.(false) ?? true
      if (!editingRemark && !editingDescription) return true
      // Navigation, print, copy and view changes can fire together; they must
      // share one confirmation and one in-flight save.
      if (saveDraftPromiseRef.current) return saveDraftPromiseRef.current
      const isDescription = Boolean(editingDescription)
      const active = editingDescription ?? editingRemark
      const target = { sheetId: active.sheetId, boqCode: active.boqCode }
      const previous = isDescription ? originalDescriptionRef.current : originalRemarkRef.current
      const draft = isDescription ? descriptionDraft : remarkDraft
      const generation = editGenerationRef.current
      const run = (async () => {
        const text = isDescription ? normalizeReportDescription(draft) : normalizeReportRemark(draft)
        const changed = text !== previous
        if (changed && confirmBeforeSave && !window.confirm(`Save your unsaved ${isDescription ? 'Description' : 'Reports Remark'} before continuing?`)) return false
        const clear = () => {
          if (isDescription) { setEditingDescription(null); setDescriptionDraft(''); setDescriptionError('') }
          else { setEditingRemark(null); setRemarkDraft(''); setRemarkError('') }
        }
        if (!changed) { clear(); return true }
        try {
          if (text.length > (isDescription ? DESCRIPTION_LIMIT : REMARK_LIMIT)) throw new Error(`${isDescription ? 'Description' : 'Remark'} must be ${isDescription ? DESCRIPTION_LIMIT : REMARK_LIMIT} characters or fewer.`)
          if (!validateReportRemarkTarget(target.sheetId, target.boqCode)) throw new Error('The selected BOQ item is no longer available.')
          let result
          if (isDescription) {
            useWorkspaceStore.getState().mutateSheet(target.sheetId, (worksheet) => writeReportDescription(worksheet, target.boqCode, text))
            await useWorkspaceStore.getState().flushProject(useWorkspaceStore.getState().project.id)
          } else result = await performRemarkSave(target.sheetId, target.boqCode, previous, text, () => validateReportRemarkTarget(target.sheetId, target.boqCode))
          if (generation === editGenerationRef.current) {
            if (result?.learningError) {
              notify('Remark saved; word history will retry.', 'warning')
              clear()
            }
            else clear()
          }
          return true
        } catch (error) { if (generation === editGenerationRef.current) (isDescription ? setDescriptionError : setRemarkError)(error.message); return false }
      })()
      setRemarkSaving(true)
      const tracked = run.finally(() => { if (saveDraftPromiseRef.current === tracked) { saveDraftPromiseRef.current = null; setRemarkSaving(false) } })
      saveDraftPromiseRef.current = tracked
      return tracked
    }
  }, [editingRemark, editingDescription, remarkDraft, descriptionDraft, performRemarkSave, reportCellEdit])

  useEffect(() => {
    const unregister = useWorkspaceStore.getState().registerNavigationGuard(() => saveDraftRef.current())
    return unregister
  }, [])
  const scopedSheets = useMemo(() => sheetId === 'all' ? sheets : sheets.filter((sheet) => sheet.id === sheetId), [sheets, sheetId])
  const unassignedItems = project?.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
  const projectSummary = useMemo(() => summarizeProject(sheets, unassignedItems), [sheets, unassignedItems])
  const summaryRows = useMemo(() => createProjectSummaryRows(sheets, unassignedItems), [sheets, unassignedItems])
  const scopedSummaryRows = useMemo(() => sheetId === 'all' ? summaryRows : summaryRows.filter((row) => row.sheetId === sheetId), [summaryRows, sheetId])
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
  const visibleSummaryIds = useMemo(() => projectVisibleRowIds(reportFilterRows, summaryFilters, summarySort), [reportFilterRows, summaryFilters, summarySort])
  const filterRowById = useMemo(() => new Map(reportFilterRows.map((row) => [row.id, row])), [reportFilterRows])
  const visibleSummaryRows = visibleSummaryIds.map((id) => filterRowById.get(id)).filter(Boolean)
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

  const visibleSummaryColumnIndexes = summaryColumns.map((column, index) => hiddenSummaryColumns.includes(column.key) ? -1 : index).filter((index) => index >= 0)
  const visibleIndexByPhysical = new Map(visibleSummaryColumnIndexes.map((physical, visible) => [physical, visible]))
  const reportPlannerColumns = visibleSummaryColumnIndexes.map((index) => ({ ...summaryColumns[index], key: summaryColumns[index].key === 'resource' ? 'sheetNumber' : summaryColumns[index].key }))
  const fullReportPlannerColumns = summaryColumns.map((column) => ({ ...column, key: column.key === 'resource' ? 'sheetNumber' : column.key }))
  const reportRangeBounds = () => reportSelectionBounds(reportRange, visibleSummaryRows, reportPlannerColumns)
  const selectReportCell = (rowId, columnIndex, event) => {
    const columnKey = reportPlannerColumns[columnIndex]?.key
    if (!columnKey) return
    const cell = { rowId, columnKey }
    const anchor = event?.shiftKey && reportRange ? reportRange.anchor : cell
    setActiveReportCell(cell)
    setReportRange({ anchor, extent: cell })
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
  const reportCellSelected = (rowId, columnIndex) => {
    const bounds = reportRangeBounds()
    if (!bounds) return false
    const rowIndex = visibleSummaryRows.findIndex((row) => row.id === rowId)
    return rowIndex >= bounds.top && rowIndex <= bounds.bottom && columnIndex >= bounds.left && columnIndex <= bounds.right
  }
  const reportCellInteractionProps = (row, rowIndex, columnIndex, physicalColumn) => ({
    ref: (node) => {
      const key = `${row.id}:${reportPlannerColumns[columnIndex]?.key}`
      if (node) reportCellRefs.current.set(key, node)
      else reportCellRefs.current.delete(key)
    },
    tabIndex: activeReportCell
      ? activeReportCell.rowId === row.id && activeReportCell.columnKey === reportPlannerColumns[columnIndex]?.key ? 0 : -1
      : rowIndex === 0 && columnIndex === 0 ? 0 : -1,
    'aria-selected': reportCellSelected(row.id, columnIndex),
    'data-report-column-key': reportPlannerColumns[columnIndex]?.key,
    onPointerDown: (event) => {
      if (event.button !== 0 || (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable="true"],.report-assignment-drag-point'))) return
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
      if (reportPointerDraggedRef.current) { reportPointerDraggedRef.current = false; return }
      if (!reportSelectingRef.current) {
        event.currentTarget.focus()
        selectReportCell(row.id, columnIndex, event)
      }
    },
    onDoubleClick: () => startReportCellEdit(row, rowIndex, physicalColumn),
    onPaste: (event) => void handleReportPaste(event, rowIndex, columnIndex, row.id),
    onKeyDown: (event) => {
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
      if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); startReportCellEdit(row, rowIndex, physicalColumn); return }
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && REPORT_EDITABLE_KEYS.has(reportPlannerColumns[columnIndex]?.key)) {
        event.preventDefault()
        startReportCellEdit(row, rowIndex, physicalColumn, reportPlannerColumns[columnIndex]?.key === 'sheetNumber' ? undefined : event.key)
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
  const updateBulkAssignmentDrag = useCallback((clientX, clientY) => {
    const drag = bulkAssignmentDragRef.current
    if (!drag) return
    drag.clientX = clientX
    drag.clientY = clientY
    const hoveredRow = document.elementFromPoint(clientX, clientY)?.closest('tr[data-report-row-id]')
    const extentId = hoveredRow?.dataset.unassignedId
    if (!extentId) return
    const rows = visibleSummaryRowsRef.current
    const anchorIndex = rows.findIndex((row) => row.unassignedId === drag.anchorId)
    const extentIndex = rows.findIndex((row) => row.unassignedId === extentId)
    const previewIds = anchorIndex < 0 || extentIndex < 0
      ? [drag.anchorId]
      : rows.slice(Math.min(anchorIndex, extentIndex), Math.max(anchorIndex, extentIndex) + 1).filter((row) => row.unassignedId).map((row) => row.unassignedId)
    drag.extentId = extentId
    drag.previewIds = previewIds
    setBulkAssignmentDrag({ ...drag })
  }, [])
  const beginBulkAssignmentDrag = (event, row) => {
    if (event.button !== 0 || !row.unassignedId) return
    event.preventDefault()
    event.stopPropagation()
    setBulkAssignmentIds([])
    setActiveReportCell({ rowId: row.id, columnKey: reportPlannerColumns[visibleIndexByPhysical.get(0) ?? 0]?.key })
    const drag = { pointerId: event.pointerId, anchorId: row.unassignedId, extentId: row.unassignedId, previewIds: [row.unassignedId], clientX: event.clientX, clientY: event.clientY }
    bulkAssignmentDragRef.current = drag
    setBulkAssignmentDrag(drag)
  }
  useEffect(() => {
    if (!bulkAssignmentDragging) return undefined
    const stopAutoScroll = () => {
      if (bulkAssignmentAutoScrollFrameRef.current) cancelAnimationFrame(bulkAssignmentAutoScrollFrameRef.current)
      bulkAssignmentAutoScrollFrameRef.current = 0
    }
    const onPointerMove = (event) => {
      if (event.pointerId !== bulkAssignmentDragRef.current?.pointerId) return
      event.preventDefault()
      updateBulkAssignmentDrag(event.clientX, event.clientY)
      if (!bulkAssignmentAutoScrollFrameRef.current) {
        const autoScroll = () => {
          const drag = bulkAssignmentDragRef.current
          const viewport = reportScrollRef.current
          if (!drag || !viewport) { stopAutoScroll(); return }
          const rect = viewport.getBoundingClientRect()
          const edge = 42
          const speed = drag.clientY < rect.top + edge ? -Math.ceil((rect.top + edge - drag.clientY) / 4)
            : drag.clientY > rect.bottom - edge ? Math.ceil((drag.clientY - (rect.bottom - edge)) / 4) : 0
          if (!speed) { stopAutoScroll(); return }
          const previousTop = viewport.scrollTop
          viewport.scrollTop += Math.max(-24, Math.min(24, speed))
          updateBulkAssignmentDrag(drag.clientX, drag.clientY)
          if (viewport.scrollTop === previousTop) { stopAutoScroll(); return }
          bulkAssignmentAutoScrollFrameRef.current = requestAnimationFrame(autoScroll)
        }
        bulkAssignmentAutoScrollFrameRef.current = requestAnimationFrame(autoScroll)
      }
    }
    const finish = (event, cancelled) => {
      const drag = bulkAssignmentDragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      if (!cancelled) updateBulkAssignmentDrag(event.clientX, event.clientY)
      const finished = bulkAssignmentDragRef.current
      bulkAssignmentDragRef.current = null
      setBulkAssignmentDrag(null)
      if (cancelled) setBulkAssignmentIds([])
      else setBulkAssignmentIds(finished?.previewIds ?? [])
      stopAutoScroll()
    }
    const onPointerUp = (event) => finish(event, false)
    const onPointerCancel = (event) => finish(event, true)
    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      stopAutoScroll()
    }
  }, [bulkAssignmentDragging, updateBulkAssignmentDrag])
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
    return row.remark
  }
  const copyReportRange = (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
    const bounds = reportRangeBounds()
    if (!bounds) return
    const cellCount = (bounds.bottom - bounds.top + 1) * (bounds.right - bounds.left + 1)
    if (cellCount > FILL_CELL_LIMIT) { event.preventDefault(); notify(`A copy operation cannot exceed ${FILL_CELL_LIMIT.toLocaleString()} cells.`, 'warning'); return }
    const matrix = reportClipboardMatrix(visibleSummaryRows, reportPlannerColumns, bounds, reportClipboardValue)
    event.preventDefault()
    event.clipboardData.setData('text/plain', serializeClipboardMatrix(matrix))
  }
  const commitReportMatrix = async (matrix, startRow, startColumn, notifySuccess = true, anchorRowId = null, columns = reportPlannerColumns) => {
    const latest = useWorkspaceStore.getState()
    if (!latest.project || latest.project.id !== project?.id) throw new Error('The active project changed. Reopen the Report and try again.')
    const currentRows = createProjectSummaryRows(latest.sheets, latest.project.unassignedItems ?? [])
    const filterRows = currentRows.map((row) => ({ ...row, resource: row.sheet, rate: row.unitCost, override: row.totalCost, cr: row.percentage }))
    const ids = projectVisibleRowIds(filterRows, summaryFilters, summarySort)
    const visible = ids.map((id) => filterRows.find((row) => row.id === id)).filter(Boolean).filter((row) => sheetId === 'all' || row.sheetId === sheetId)
    if (anchorRowId) {
      startRow = visible.findIndex((row) => row.id === anchorRowId)
      if (startRow < 0) throw new Error('The selected Report item is no longer visible. Select a cell and paste again.')
    }
    const activeReportFilters = Object.values(summaryFilters).some((filter) => filter && (filter.search || filter.condition || filter.selected !== null))
    const defaultSheetSort = summarySort?.key === 'resource' && summarySort?.direction === 'asc'
    if (startRow + matrix.length > visible.length && (activeReportFilters || (summarySort && !defaultSheetSort))) throw new Error('Clear Report filters and sorting before adding rows below the current table.')
    const remarkLearning = []
    matrix.forEach((line, rowOffset) => line.forEach((value, columnOffset) => {
      const column = columns[startColumn + columnOffset]
      const row = visible[startRow + rowOffset]
       if (column?.key !== 'remark' || !row || row.sourceItemId || row.unassignedId || !row.sheetId || !row.boqCode) return
      const sourceSheet = latest.sheets.find((sheet) => sheet.id === row.sheetId)
      const previousText = sourceSheet?.data.reportRemarks?.[normalizeBoqCode(row.boqCode)] ?? ''
      if (normalizeReportRemark(previousText) !== normalizeReportRemark(value)) remarkLearning.push({ row, previousText, nextText: value })
    }))
    const plan = planReportTablePaste({ matrix, rows: visible, columns, startRow, startColumn, sheets: latest.sheets, unassignedItems: latest.project.unassignedItems ?? [] })
    const nextProject = { ...latest.project, unassignedItems: plan.unassignedItems }
    await latest.applyReportTableChanges({ project: nextProject, sheets: plan.sheets, attachmentMoves: plan.attachmentMoves })
    for (const edit of remarkLearning) {
      try {
        const result = await performRemarkSave(edit.row.sheetId, edit.row.boqCode, edit.previousText, edit.nextText, () => validateReportRemarkTarget(edit.row.sheetId, edit.row.boqCode))
        if (result?.learningError) notify('Remark saved; word history will retry.', 'warning')
      } catch (error) {
        // The atomic Report edit has committed already; keep its success and let
        // the learning event retry independently instead of inviting a duplicate paste.
        notify(`Report updated, but Remark word history could not finish: ${error.message}`, 'warning')
      }
    }
    if (notifySuccess) notify(`Updated ${plan.editedItemCount} Project Summary row${plan.editedItemCount === 1 ? '' : 's'}.`)
    return plan
  }
  const assignSelectedUnassignedItems = async () => {
    if (bulkAssignmentSaving || !bulkAssignmentIds.length || !bulkAssignmentSheetId) return
    if (report !== 'summary' || !['all', 'unassigned'].includes(sheetId)) {
      clearBulkAssignment()
      notify('Bulk assignment is only available in Project Summary with All sheets or Items needing a sheet selected.', 'warning')
      return
    }
    setBulkAssignmentSaving(true)
    try {
      if (!await saveDraftRef.current()) return
      const latest = useWorkspaceStore.getState()
      if (!latest.project || latest.project.id !== project?.id) throw new Error('The active project changed. Select the items again and retry.')
      const destination = latest.sheets.find((sheet) => sheet.id === bulkAssignmentSheetId)
      if (!destination) throw new Error('The destination worksheet no longer exists. Choose a worksheet and try again.')
      const selectedIds = [...new Set(bulkAssignmentIds)]
      const selectedItems = selectedIds.map((id) => latest.project?.unassignedItems?.find((item) => item.id === id))
      if (selectedItems.some((item) => !item)) throw new Error('One or more selected items changed. Refresh the selection and try again.')
      const rowsById = new Map(createProjectSummaryRows(latest.sheets, latest.project.unassignedItems ?? [])
        .filter((row) => row.unassignedId)
        .map((row) => [row.unassignedId, row]))
      const selectedRows = selectedIds.map((id) => rowsById.get(id))
      if (selectedRows.some((row) => !row)) throw new Error('One or more selected items are no longer available in the Report.')
      const plan = planReportTablePaste({
        matrix: selectedItems.map(() => [destination.name]),
        rows: selectedRows,
        columns: [{ key: 'sheetNumber', label: 'Sheet Number' }],
        startRow: 0,
        startColumn: 0,
        sheets: latest.sheets,
        unassignedItems: latest.project.unassignedItems ?? [],
      })
      await latest.applyReportTableChanges({
        project: { ...latest.project, unassignedItems: plan.unassignedItems },
        sheets: plan.sheets,
        attachmentMoves: plan.attachmentMoves,
      })
      clearBulkAssignment()
      notify(`Assigned ${selectedRows.length} BOQ item${selectedRows.length === 1 ? '' : 's'} to ${destination.name}.`)
    } catch (error) {
      notify(`Could not assign selected items: ${error.message}`, 'error')
    } finally {
      setBulkAssignmentSaving(false)
    }
  }
  const startReportCellEdit = (row, rowIndex, columnIndex, initialValue) => {
    const visibleColumnIndex = visibleIndexByPhysical.get(columnIndex)
    const key = reportPlannerColumns[visibleColumnIndex]?.key
    if (!REPORT_EDITABLE_KEYS.has(key)) return
    const values = { sheetNumber: row.unassignedId ? '' : row.sheet, boqCode: row.boqCode, description: row.description ?? '', boqQty: row.boqQty ?? '', unit: row.unit ?? '', remark: row.remark ?? '' }
    setReportCellError('')
    setReportCellEdit({ rowId: row.id, rowIndex, columnIndex: visibleColumnIndex, key, value: initialValue ?? String(values[key] ?? ''), startedByTyping: initialValue !== undefined })
  }
  const cancelReportCellEdit = () => {
    reportRestoreFocusRef.current = true
    setReportCellEdit(null)
    setReportCellError('')
  }
  const commitReportCellEdit = async (advance = false) => {
    if (!reportCellEdit || reportSaving) return true
    if (reportCommitInFlightRef.current) return false
    reportCommitInFlightRef.current = true
    setReportSaving(true)
    try {
      await commitReportMatrix([[reportCellEdit.value]], reportCellEdit.rowIndex, reportCellEdit.columnIndex, false, reportCellEdit.rowId)
      const editedCell = reportCellEdit
      setReportCellEdit(null); setReportCellError('')
      if (advance) {
        const latest = useWorkspaceStore.getState(), latestRows = createProjectSummaryRows(latest.sheets, latest.project?.unassignedItems ?? [])
        const latestFilterRows = latestRows.map((row) => ({ ...row, resource: row.sheet, rate: row.unitCost, override: row.totalCost, cr: row.percentage }))
        const latestIds = projectVisibleRowIds(latestFilterRows, summaryFilters, summarySort)
        const latestVisible = latestIds.map((id) => latestFilterRows.find((row) => row.id === id)).filter(Boolean).filter((row) => sheetId === 'all' || row.sheetId === sheetId)
        const currentIndex = latestVisible.findIndex((row) => row.id === reportCellEdit.rowId)
        const nextColumn = reportPlannerColumns.findIndex((column, index) => index > reportCellEdit.columnIndex && REPORT_EDITABLE_KEYS.has(column.key))
        const columnIndex = nextColumn < 0 ? reportPlannerColumns.findIndex((column) => REPORT_EDITABLE_KEYS.has(column.key)) : nextColumn
        const nextRow = nextColumn < 0 ? currentIndex + 1 : currentIndex
        const target = latestVisible[nextRow]
        if (target) { selectReportCell(target.id, columnIndex); startReportCellEdit(target, nextRow, visibleSummaryColumnIndexes[columnIndex]) }
        else {
          const remainsVisible = latestVisible.find((row) => row.id === editedCell.rowId)
          if (remainsVisible) {
            const editableIndex = reportPlannerColumns.findIndex((column) => REPORT_EDITABLE_KEYS.has(column.key))
            selectReportCell(remainsVisible.id, editableIndex)
          } else {
            const fallback = latestVisible[0]
            if (fallback) selectReportCell(fallback.id, 0)
            reportRestoreFocusRef.current = true
          }
        }
      } else {
        const remainsVisible = visibleSummaryRows.some((row) => row.id === editedCell.rowId)
        if (remainsVisible) reportRestoreFocusRef.current = true
      }
      return true
    } catch (error) { setReportCellError(error.message); notify(error.message, 'error'); return false }
    finally { reportCommitInFlightRef.current = false; setReportSaving(false) }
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
      const bounds = reportRangeBounds()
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
  const addUnassignedReportRow = async () => {
    try {
      const plan = await commitReportMatrix([['']], visibleSummaryRows.length, 0, true, null, fullReportPlannerColumns)
      const state = useWorkspaceStore.getState(), item = plan.unassignedItems.at(-1)
      const nextRows = createProjectSummaryRows(state.sheets, state.project.unassignedItems ?? [])
      const filterRows = nextRows.map((row) => ({ ...row, resource: row.sheet, rate: row.unitCost, override: row.totalCost, cr: row.percentage }))
      const ids = projectVisibleRowIds(filterRows, summaryFilters, summarySort)
      const visible = ids.map((id) => filterRows.find((row) => row.id === id)).filter(Boolean).filter((row) => sheetId === 'all' || row.sheetId === sheetId)
      const index = visible.findIndex((row) => row.unassignedId === item.id)
      const target = visible[index]
      if (target) {
        const physicalCodeColumn = summaryColumns.findIndex((column) => column.key === 'boqCode' && !hiddenSummaryColumns.includes(column.key))
        const physicalColumn = physicalCodeColumn >= 0 ? physicalCodeColumn : visibleSummaryColumnIndexes.find((physical) => REPORT_EDITABLE_KEYS.has(fullReportPlannerColumns[visibleIndexByPhysical.get(physical)]?.key))
        const visibleColumn = visibleIndexByPhysical.get(physicalColumn)
        if (visibleColumn !== undefined) { selectReportCell(target.id, visibleColumn); startReportCellEdit(target, index, physicalColumn) }
      }
    }
    catch (error) { notify(error.message, 'error') }
  }

  const handleDescriptionKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void saveDraftRef.current(false) }
    else if (event.key === 'Escape' && !saveDraftPromiseRef.current) {
      event.preventDefault(); editGenerationRef.current++
      setEditingDescription(null); setDescriptionDraft(''); setDescriptionError('')
    }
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
  const handleRemarkKeyDown = (event, index) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void saveDraftRef.current(false)
    }
    else if (event.key === 'Escape' && !remarkSaving) { event.preventDefault(); editGenerationRef.current++; setEditingRemark(null); setRemarkDraft(''); setRemarkError('') }
    else if (event.key === 'Tab') {
      event.preventDefault()
      void (async () => {
        try {
          if (editingRemark && !await saveDraftRef.current(false)) return
        } catch (error) { setRemarkError(error.message); return }
        const next = visibleSummaryRows[index + (event.shiftKey ? -1 : 1)]
        if (next) remarkRefs.current.get(next.id)?.focus()
      })()
    }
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
      <div className="report-header-content"><span>{column.label}</span><button type="button" className="report-filter-trigger" ref={(node) => { if (node) filterButtonRefs.current[column.key] = node }} aria-label={`Filter ${column.label}${isFiltered ? ', filter active' : ''}`} aria-expanded={openFilter === column.key} title={`Filter ${column.label}`} onClick={() => { setFilterTrigger(filterButtonRefs.current[column.key]); setOpenFilter((current) => current === column.key ? null : column.key) }}>{icon}{isFiltered && <i />}</button></div>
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
  const rows = scopedSheets.flatMap((sheet) => sheet.data.rows.map((row) => ({ sheet: sheet.name, row, derived: getRowDerivedValues(row) })))
  const activeFilterCount = Object.values(summaryFilters).filter((filter) => filter && (filter.search || filter.condition || filter.selected !== null)).length
  const reportItemPastePlan = parseReportItemPaste(pasteItemsText, sheets)
  const clearAllFilters = () => setSummaryFilters({})
  const renderReportInputCell = (row, rowIndex, columnIndex, display, className, style) => {
    const visibleColumnIndex = visibleIndexByPhysical.get(columnIndex)
    if (visibleColumnIndex === undefined) return <td style={style}>{display}</td>
    const key = reportPlannerColumns[visibleColumnIndex].key
    const editing = reportCellEdit?.rowId === row.id && reportCellEdit.columnIndex === visibleColumnIndex
    const bulkSelected = Boolean(row.unassignedId && columnIndex === 0 && (bulkAssignmentIds.includes(row.unassignedId) || bulkAssignmentDrag?.previewIds.includes(row.unassignedId)))
    const canDragAssign = Boolean(row.unassignedId && columnIndex === 0 && !editing && report === 'summary')
    return <td {...reportCellInteractionProps(row, rowIndex, visibleColumnIndex, columnIndex)} className={`${className ?? ''}${row.unassignedId ? ' report-unassigned-cell' : ''}${bulkSelected ? ' is-bulk-assignment-selected' : ''}${canDragAssign ? ' report-bulk-assignment-cell' : ''}${activeReportCell?.rowId === row.id && activeReportCell.columnKey === key ? ' is-active-report-cell' : ''}${reportCellSelected(row.id, visibleColumnIndex) ? ' is-range-selected' : ''}`} style={style} aria-selected={reportCellSelected(row.id, visibleColumnIndex) || bulkSelected}>
      {editing ? key === 'sheetNumber' && !reportCellEdit.startedByTyping
        ? <select ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Sheet Number for ${row.boqCode || 'new item'}`} value={reportCellEdit.value} onChange={(event) => setReportCellEdit((current) => ({ ...current, value: event.target.value }))} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancelReportCellEdit() } else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); void commitReportCellEdit(event.key === 'Tab') } }}><option value="">Items needing a sheet</option>{sheets.map((sheet) => <option key={sheet.id} value={sheet.name}>{sheet.name}</option>)}</select>
        : ['description', 'remark'].includes(key) ? <textarea ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Edit ${summaryColumns[columnIndex].label} for ${row.boqCode || 'unassigned item'}`} aria-invalid={Boolean(reportCellError)} value={reportCellEdit.value} onChange={(event) => { setReportCellEdit((current) => ({ ...current, value: event.target.value })); setReportCellError('') }} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancelReportCellEdit() } else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void commitReportCellEdit(false) } else if (event.key === 'Tab') { event.preventDefault(); void commitReportCellEdit(true) } }} />
          : <input ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Edit ${summaryColumns[columnIndex].label} for ${row.boqCode || 'unassigned item'}`} aria-invalid={Boolean(reportCellError)} value={reportCellEdit.value} onChange={(event) => { setReportCellEdit((current) => ({ ...current, value: event.target.value })); setReportCellError('') }} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancelReportCellEdit() } else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); void commitReportCellEdit(event.key === 'Tab') } }} />
        : <button type="button" tabIndex="-1" className={`report-cell-value${String(display ?? '') ? '' : ' is-empty'}`} onMouseDown={(event) => event.preventDefault()}>{display || (key === 'boqCode' ? 'Add BQ Code…' : '—')}</button>}
      {canDragAssign && <button type="button" className="report-assignment-drag-point" aria-label={`Drag to select ${row.boqCode || 'unassigned'} and neighboring items for bulk assignment`} title="Drag to select items for bulk assignment" onPointerDown={(event) => beginBulkAssignmentDrag(event, row)} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); setBulkAssignmentIds([row.unassignedId]) } }} />}
      {editing && reportCellError && <small className="report-cell-error" role="alert">{reportCellError}</small>}
    </td>
  }
  const copyTable = async () => {
    const pendingRemark = editingRemark ? { ...editingRemark, text: normalizeReportRemark(remarkDraft) } : null
    const pendingDescription = editingDescription ? { ...editingDescription, text: normalizeReportDescription(descriptionDraft) } : null
    if (!await saveDraftRef.current()) return
    const copiedReport = report
    const copiedSheet = sheetId === 'all' ? 'All sheets' : sheetId === 'unassigned' ? 'Unassigned' : sheets.find((sheet) => sheet.id === sheetId)?.name ?? 'Selected sheet'
    const headers = copiedReport === 'summary'
      ? ['Sheet Number', 'BOQ Code', 'Description', 'BOQ Qty', 'Unit', 'Unit Cost', 'Total Cost', '% of Project', 'Remark']
      : ['Sheet', 'BOQ Code', 'Resource', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'Override', 'Used Cost', 'BOQ Qty', 'Total Cost', 'Remark']
    const values = copiedReport === 'summary'
      ? visibleSummaryRows.map((row) => [row.unassignedId ? '' : row.sheet, row.boqCode || 'Unassigned', pendingDescription?.sheetId === row.sheetId && pendingDescription.boqCode === row.boqCode ? pendingDescription.text : row.description, row.boqQty ?? '', row.unit ?? '', row.unitCost ?? '', row.totalCost, row.percentage === null ? '' : `${row.percentage}%`, pendingRemark?.sheetId === row.sheetId && pendingRemark.boqCode === row.boqCode ? pendingRemark.text : row.remark])
      : rows.map(({ sheet, row, derived }) => [sheet, row.boqCode, row.resource, row.cqbi ?? '', row.unit, row.cr ?? '', row.rate ?? '', derived.cost ?? '', row.override ?? '', derived.usedCost ?? '', row.boqQty ?? '', derived.totalCost ?? '', row.remark])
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

  const addPastedItems = async () => {
    if (addingItems) return
    setAddingItems(true)
    let committed = false
    try {
      if (!await saveDraftRef.current()) throw new Error('Finish or correct the active edit before adding items.')
      const plan = parseReportItemPaste(pasteItemsText, useWorkspaceStore.getState().sheets)
      if (plan.errors.length) throw new Error(plan.errors.join('\n'))
      const matrix = plan.items.map((item) => [item.sheetName, item.boqCode, item.description, String(item.boqQty), item.unit])
      await commitReportMatrix(matrix, visibleSummaryRows.length, 0, false, null, fullReportPlannerColumns)
      committed = true
      notify(`Added ${plan.items.length} BQ item${plan.items.length === 1 ? '' : 's'} to the Project Summary.`)
      setPasteItemsOpen(false)
      setPasteItemsText('')
    } catch (error) {
      if (committed) {
        setPasteItemsOpen(false)
        setPasteItemsText('')
        notify(`BQ items were added to the workspace, but the save did not finish: ${error.message}`, 'error')
      } else notify(`Could not add BQ items: ${error.message}`, 'error')
    }
    finally { setAddingItems(false) }
  }

  return <div className={`page-wrap report-page${bulkAssignmentDragging ? ' is-bulk-assignment-dragging' : ''}`}>
    <div className="report-controls">
      <div className="report-heading">
        <p className="eyebrow">PROJECT OUTPUT</p>
        <h1>Reports</h1>
        <p className="subtitle">{project.name} · Project estimate report</p>
      </div>
      <div className="report-toolbar">
        <div className="report-actions">
          <label>Report
            <select value={report} onChange={async (event) => {
              const nextReport = event.target.value
              if (!await saveDraftRef.current()) return
              clearBulkAssignment()
              setReport(nextReport)
              setColumnsMenuOpen(false)
              setOpenFilter(null)
            }}>
              <option value="summary">Project Summary</option>
              <option value="detail">Resource Detail</option>
            </select>
          </label>
          <button className="secondary-button" type="button" onClick={async () => {
            if (!await saveDraftRef.current()) return
            setPasteItemsText('')
            setPasteItemsOpen(true)
          }}>
            <ClipboardPaste aria-hidden="true" /> Paste BQ items
          </button>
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
          <button type="button" className="secondary-button" onClick={() => { setExportIncludesImages(false); setExportDialogOpen(true) }} disabled={exporting}><Download aria-hidden="true" /> Export to Excel</button>
          <button className="secondary-button" type="button" onClick={copyTable} disabled={copying}>{copying ? 'Copying…' : 'Copy table'}</button>
          <button className="primary-button" type="button" onClick={printReport}>Print</button>
        </div>
        <div className="report-toolbar-secondary">
          <div className="report-scope-picker">
            <label>Sheet scope
              <select value={sheetId} onChange={async (event) => {
                const nextSheetId = event.target.value
                if (!await saveDraftRef.current()) return
                clearBulkAssignment()
                setSheetId(nextSheetId)
                setSummaryFilters({})
                setOpenFilter(null)
              }}>
                <option value="all">All sheets</option>
                <option value="unassigned">Items needing a sheet</option>
                {sheets.map((sheet) => <option key={sheet.id} value={sheet.id}>{sheet.name.toLocaleLowerCase() === 'unassigned' ? 'Worksheet: Unassigned' : sheet.name}</option>)}
              </select>
            </label>
          </div>
          {report === 'summary' && <div className="report-undo-controls">
            <button type="button" className="secondary-button" disabled={!reportUndoCount} onClick={async () => {
              if (!await saveDraftRef.current()) return
              try {
                if (!await useWorkspaceStore.getState().undoReportTableChange()) notify('This Report edit can no longer be undone because the affected rows have since changed.', 'warning')
              } catch (error) { notify(error.message, 'error') }
            }}><Undo2 aria-hidden="true" /> Undo Report edit</button>
            <button type="button" className="secondary-button" disabled={!reportRedoCount} onClick={async () => {
              if (!await saveDraftRef.current()) return
              try {
                if (!await useWorkspaceStore.getState().redoReportTableChange()) notify('This Report edit can no longer be redone because the affected rows have since changed.', 'warning')
              } catch (error) { notify(error.message, 'error') }
            }}><Redo2 aria-hidden="true" /> Redo Report edit</button>
          </div>}
        </div>
      </div>
    </div>
    <article className="report-paper"><header><p>BOQ COST LOAD · {report === 'summary' ? 'PROJECT SUMMARY' : 'RESOURCE DETAIL'}</p><h2>{project.name}</h2><p>Generated {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}</p></header>
      {report === 'summary' ? <>
        <div className="report-total"><span>Full project total <small>· percentages use all project sheets</small></span><strong>{money(projectSummary.total)}</strong></div>
        {unassignedItems.length > 0 && <div className="report-unassigned-warning" role="status"><strong>{unassignedItems.length} item{unassignedItems.length === 1 ? '' : 's'} need a Sheet Number.</strong><span>Assign a worksheet in the highlighted Sheet Number cells. Their costs remain in the project total.</span><button type="button" onClick={() => { setSheetId('unassigned'); setSummaryFilters({}); setOpenFilter(null) }}>Review unassigned</button></div>}
        {sheetId === 'unassigned' && unassignedItems.length > 0 && <div className="report-bulk-assignment-toolbar"><span>Select items to assign together.</span><button type="button" className="secondary-button" onClick={() => { setBulkAssignmentIds(unassignedItems.map((item) => item.id)); setBulkAssignmentSheetId('') }}>Select all {unassignedItems.length} items needing a sheet</button></div>}
        {report === 'summary' && ['all', 'unassigned'].includes(sheetId) && bulkAssignmentIds.length > 0 && <div className="report-bulk-assignment-toolbar" role="group" aria-label="Bulk assign selected BOQ items"><strong>{bulkAssignmentIds.length} item{bulkAssignmentIds.length === 1 ? '' : 's'} selected</strong><label>Destination sheet<select value={bulkAssignmentSheetId} onChange={(event) => setBulkAssignmentSheetId(event.target.value)}><option value="">Choose a sheet…</option>{sheets.map((sheet) => <option key={sheet.id} value={sheet.id}>{sheet.name}</option>)}</select></label><button type="button" className="primary-button" disabled={!bulkAssignmentSheetId || bulkAssignmentSaving} onClick={() => void assignSelectedUnassignedItems()}>{bulkAssignmentSaving ? 'Assigning…' : 'Assign selected items'}</button><button type="button" className="secondary-button" disabled={bulkAssignmentSaving} onClick={clearBulkAssignment}>Clear selection</button></div>}
        <div className="report-table-meta"><span>{visibleSummaryRows.length.toLocaleString()} of {scopedSummaryRows.length.toLocaleString()} BOQ items shown{sheetId !== 'all' ? ' · percentages remain based on the full project' : ''}</span><span>{activeFilterCount > 0 && <button type="button" onClick={clearAllFilters}>Clear all filters</button>} <button type="button" disabled={sheetId !== 'all' && sheetId !== 'unassigned'} title={sheetId !== 'all' && sheetId !== 'unassigned' ? 'Choose All sheets or Unassigned to add a row.' : undefined} onClick={() => void addUnassignedReportRow()}>Add row</button></span></div>
          {visibleSummaryRows.length ? <div className="report-table-scroll" ref={reportScrollRef}><table className="report-excel-table report-summary-table" onCopy={copyReportRange} style={{ width: visibleColumnWidth, minWidth: Math.min(760, visibleColumnWidth) }}>
          <colgroup>{summaryWidths.map((width, index) => <col key={index} style={{ width, display: hiddenSummaryColumns.includes(summaryColumns[index].key) ? 'none' : undefined }} />)}</colgroup>
          <thead><tr>{summaryColumns.map(renderSummaryHeader)}</tr></thead>
            <tbody>{visibleSummaryRows.map((row, rowIndex) => <Fragment key={row.id}><tr data-report-row-id={row.id} data-unassigned-id={row.unassignedId ?? ''}>
              {renderReportInputCell(row,rowIndex,0,row.sheet,'',reportCellStyle('resource',hiddenSummaryColumns))}{renderReportInputCell(row,rowIndex,1,row.boqCode,'',reportCellStyle('boqCode',hiddenSummaryColumns))}<td {...(visibleIndexByPhysical.has(2) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(2),2) : {})} className={`report-description-cell${row.unassignedId ? ' report-unassigned-cell' : ''}${visibleIndexByPhysical.has(2) && reportCellSelected(row.id,visibleIndexByPhysical.get(2)) ? ' is-range-selected' : ''}`} style={reportCellStyle('description', hiddenSummaryColumns)}>
              {reportCellEdit?.rowId === row.id && reportCellEdit.columnIndex === visibleIndexByPhysical.get(2)
                  ? <textarea ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Description for ${row.boqCode || 'unassigned item'} on ${row.sheet}`} aria-invalid={Boolean(reportCellError)} value={reportCellEdit.value} onChange={(event) => { setReportCellEdit((current) => ({...current,value:event.target.value})); setReportCellError('') }} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => { if(event.key==='Escape'){event.preventDefault();cancelReportCellEdit()} else if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void commitReportCellEdit(false)} else if(event.key==='Tab'){event.preventDefault();void commitReportCellEdit(true)} }} />
                 : editingDescription?.sheetId === row.sheetId && editingDescription.boqCode === row.boqCode
                ? <><textarea className="report-remark-editor report-remark-inline-editor" autoFocus disabled={remarkSaving} aria-label={`Description for ${row.boqCode || 'unassigned item'} on ${row.sheet}`} aria-invalid={Boolean(descriptionError)} value={descriptionDraft} maxLength={DESCRIPTION_LIMIT + 1} onChange={(event) => { setDescriptionDraft(event.target.value); setDescriptionError('') }} onKeyDown={handleDescriptionKeyDown} /><span className="report-description-print-value">{row.description}</span>{descriptionError && <small className="report-remark-error" role="alert">{descriptionError}</small>}</>
                  : <button type="button" tabIndex="-1" onMouseDown={(event) => event.preventDefault()} onClick={() => startReportCellEdit(row, rowIndex, 2)} className={`report-remark-display${row.description ? '' : ' is-empty'}`} aria-label={`${row.description ? 'Edit' : 'Add'} Description for ${row.boqCode || 'unassigned item'} on ${row.sheet}`}><span>{row.description || 'Add a description…'}</span><Pencil aria-hidden="true" /></button>}{reportCellEdit?.rowId === row.id && reportCellEdit.columnIndex === 2 && reportCellError && <small className="report-cell-error" role="alert">{reportCellError}</small>}
              </td>{renderReportInputCell(row,rowIndex,3,row.boqQty === null ? '' : number(row.boqQty, preferences?.quantityDecimals),'report-number-cell',reportCellStyle('boqQty',hiddenSummaryColumns))}{renderReportInputCell(row,rowIndex,4,row.unit,'',reportCellStyle('unit',hiddenSummaryColumns))}<td {...(visibleIndexByPhysical.has(5) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(5),5) : {})} className="report-number-cell" style={reportCellStyle('rate', hiddenSummaryColumns)}>{money(row.unitCost)}</td><td {...(visibleIndexByPhysical.has(6) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(6),6) : {})} className="report-number-cell" style={reportCellStyle('override', hiddenSummaryColumns)}>{money(row.totalCost)}</td><td {...(visibleIndexByPhysical.has(7) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(7),7) : {})} className="report-number-cell" style={reportCellStyle('cr', hiddenSummaryColumns)}>{row.percentage === null ? '—' : `${number(row.percentage, 2)}%`}</td><td {...(visibleIndexByPhysical.has(8) ? reportCellInteractionProps(row,rowIndex,visibleIndexByPhysical.get(8),8) : {})} className={`report-remark-cell${row.unassignedId ? ' report-unassigned-cell' : ''}${visibleIndexByPhysical.has(8) && reportCellSelected(row.id,visibleIndexByPhysical.get(8)) ? ' is-range-selected' : ''}`} style={reportCellStyle('remark', hiddenSummaryColumns)}>
               {reportCellEdit?.rowId === row.id && reportCellEdit.columnIndex === visibleIndexByPhysical.get(8)
                    ? <textarea ref={reportCellEditorRef} className="report-cell-editor" autoFocus aria-label={`Reports Remark for ${row.boqCode || 'unassigned item'} on ${row.sheet}`} aria-invalid={Boolean(reportCellError)} value={reportCellEdit.value} onChange={(event) => { setReportCellEdit((current) => ({...current,value:event.target.value})); setReportCellError('') }} onBlur={() => void commitReportCellEdit(false)} onKeyDown={(event) => {if(event.key==='Escape'){event.preventDefault();cancelReportCellEdit()}else if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();void commitReportCellEdit(false)}else if(event.key==='Tab'){event.preventDefault();void commitReportCellEdit(true)}}} />
                  : editingRemark?.sheetId === row.sheetId && editingRemark.boqCode === row.boqCode
                 ? <><textarea className="report-remark-editor report-remark-inline-editor" autoFocus disabled={remarkSaving} aria-label={`Reports Remark for ${row.boqCode || 'unassigned item'} on ${row.sheet}`} aria-invalid={Boolean(remarkError)} value={remarkDraft} maxLength={REMARK_LIMIT + 1} onChange={(event) => { setRemarkDraft(event.target.value); setRemarkError('') }} onKeyDown={(event) => handleRemarkKeyDown(event, rowIndex)} /><span className="report-remark-print-value">{row.remark}</span>{remarkError && <small className="report-remark-error" role="alert">{remarkError}</small>}</>
                  : <button type="button" tabIndex="-1" onMouseDown={(event) => event.preventDefault()} onClick={() => startReportCellEdit(row, rowIndex, 8)} className={`report-remark-display${row.remark ? '' : ' is-empty'}`} aria-label={`${row.remark ? 'Edit' : 'Add'} Remark for ${row.boqCode || 'unassigned item'} on ${row.sheet}`}>
                  <span>{row.remark || (row.boqCode ? 'Add a BQ item remark…' : 'Add an unassigned item remark…')}</span><Pencil aria-hidden="true" />
                </button>}
            </td>
          </tr>{showImages && itemAttachments(row).length > 0 && <tr className="report-image-row" key={`${row.id}:images`}><td colSpan={summaryColumns.length}><div className="report-image-gallery"><BoqImageGallery attachments={itemAttachments(row)} showImages eager allowAddImage={!row.unassignedId} onPreview={(attachment) => setImagePreview({ ...attachment, itemKey: row.id })} onDeleteRequest={setImageDeleteTarget} onAddImage={() => openImagePicker(row)} onImageError={markImageUnavailable} onImageLoad={() => {}} /></div></td></tr>}</Fragment>)}</tbody>
        </table></div> : <div className="report-no-results">No matching BQ items. <button type="button" onClick={clearAllFilters}>Clear filters</button></div>}
        {openFilter && <FilterMenu
          key={openFilter}
          column={summaryColumns.find((column) => column.key === openFilter)}
          rows={reportFilterRows}
          filters={summaryFilters}
          currentFilter={summaryFilters[openFilter] ?? { ...DEFAULT_FILTER }}
           sortDirection={summarySort?.key === openFilter ? summarySort.direction : null}
          hasSort={Boolean(summarySort)}
           onApply={async (next) => { if (!await saveDraftRef.current()) return; setSummaryFilters((current) => ({ ...current, [openFilter]: next })); setOpenFilter(null) }}
           onClear={async () => { if (!await saveDraftRef.current()) return; setSummaryFilters((current) => ({ ...current, [openFilter]: { ...DEFAULT_FILTER } })); setOpenFilter(null) }}
            onSort={async (direction) => { if (!await saveDraftRef.current()) return; setSummarySort(direction ? { key: openFilter, direction } : null); setOpenFilter(null) }}
          onClose={() => setOpenFilter(null)}
          triggerElement={filterTrigger}
        />}
        </> : <div className="report-table-scroll" ref={reportScrollRef}><table className="report-excel-table report-detail-table" style={{ width: visibleColumnWidth }}><colgroup>{detailWidths.map((width, index) => <col key={index} style={{ width, display: hiddenDetailColumns.includes(detailColumnKeys[index]) ? 'none' : undefined }} />)}</colgroup><thead><tr>{detailLabels.map((label, index) => <th key={label} style={{ width: detailWidths[index], minWidth: detailWidths[index], display: hiddenDetailColumns.includes(detailColumnKeys[index]) ? 'none' : undefined }}><div className="report-header-content"><span>{label}</span></div><span className="report-column-resize" role="separator" tabIndex="0" aria-orientation="vertical" aria-valuemin={detailMinWidths[index]} aria-valuemax={COLUMN_WIDTH_MAX} aria-valuenow={detailWidths[index]} aria-label={`Resize ${label} column`} onPointerDown={(event) => beginResize(event, 'detail', index, detailWidths)} onKeyDown={(event) => resizeWithKeyboard(event, 'detail', index, detailWidths, setDetailWidths, detailMinWidths[index])} /></th>)}</tr></thead><tbody>{rows.map(({ sheet, row, derived }) => <tr key={`${sheet}:${row.id}`}><td style={reportCellStyle('sheet', hiddenDetailColumns)}>{sheet}</td><td style={reportCellStyle('boqCode', hiddenDetailColumns)}>{row.boqCode}</td><td style={reportCellStyle('resource', hiddenDetailColumns)}>{row.resource}</td><td style={reportCellStyle('cqbi', hiddenDetailColumns)}>{row.cqbi ?? ''}</td><td style={reportCellStyle('unit', hiddenDetailColumns)}>{row.unit}</td><td style={reportCellStyle('cr', hiddenDetailColumns)}>{row.cr ?? ''}</td><td style={reportCellStyle('rate', hiddenDetailColumns)}>{row.rate ?? ''}</td><td style={reportCellStyle('cost', hiddenDetailColumns)}>{derived.cost ?? ''}</td><td style={reportCellStyle('override', hiddenDetailColumns)}>{row.override ?? ''}</td><td style={reportCellStyle('usedCost', hiddenDetailColumns)}>{derived.usedCost ?? ''}</td><td style={reportCellStyle('boqQty', hiddenDetailColumns)}>{row.boqQty ?? ''}</td><td style={reportCellStyle('totalCost', hiddenDetailColumns)}>{derived.totalCost ?? ''}</td><td className="report-resource-remark" style={reportCellStyle('remark', hiddenDetailColumns)}>{row.remark}</td></tr>)}</tbody></table></div>}
       {renderFloatingHeader()}
       <input ref={imageInputRef} className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Choose image to attach to BOQ item" onChange={(event) => { const file = event.target.files?.[0]; const target = pendingImageTarget.current; pendingImageTarget.current = null; if (file && target) void addReportImage(file, target) }} />
       {imagePreview && <BoqImagePreview attachment={imagePreview} attachments={itemAttachments(visibleSummaryRows.find((row) => row.id === imagePreview.itemKey) ?? { sheetId: imagePreview.sheetId, boqCode: imagePreview.boqCode })} onClose={() => setImagePreview(null)} onDeleteRequest={(attachment) => { setImageDeleteTarget(attachment); setImagePreview(null) }} />}
        {imageDeleteTarget && <ConfirmDialog title="Delete attached image?" danger confirmLabel="Delete image" onClose={() => setImageDeleteTarget(null)} onConfirm={async () => { try { await deleteImageAttachment(imageDeleteTarget.id); notify('Image deleted.'); setImageDeleteTarget(null) } catch (error) { notify(`Could not delete image: ${error.message}`, 'error') } }}>This removes the image from BOQ item <strong>{imageDeleteTarget.boqCode}</strong>.</ConfirmDialog>}
        {pasteItemsOpen && <Modal title="Paste BQ items from Excel" size="wide" onClose={() => { if (!addingItems) { setPasteItemsOpen(false); setPasteItemsText('') } }}>
          <div className="modal-body report-item-paste-body">
            <p>Copy a range from Excel and paste it below. Include a header row with <strong>Sheet, BQ Code, Description, BQ Quantity</strong>; <strong>Unit</strong> is optional. Leave Sheet blank to keep an item in Unassigned until you assign it in the table.</p>
            <label htmlFor="report-item-paste">Excel rows</label>
            <textarea id="report-item-paste" className="report-item-paste-input" autoFocus value={pasteItemsText} disabled={addingItems} aria-invalid={reportItemPastePlan.errors.length > 0 && Boolean(pasteItemsText.trim())} onChange={(event) => setPasteItemsText(event.target.value)} placeholder={'Sheet\tBQ Code\tDescription\tBQ Quantity\tUnit\nBuilding Works\tA.01\tConcrete works\t25\tm³'} />
            {reportItemPastePlan.errors.length > 0
              ? <ul className="report-item-paste-errors" role="alert">{reportItemPastePlan.errors.map((error, index) => <li key={`${index}:${error}`}>{error}</li>)}</ul>
              : <><p className="report-item-paste-count">Ready to add {reportItemPastePlan.items.length} BQ item{reportItemPastePlan.items.length === 1 ? '' : 's'}.</p><div className="report-item-paste-preview"><table><thead><tr><th>Sheet</th><th>BQ Code</th><th>Description</th><th>BQ Quantity</th><th>Unit</th></tr></thead><tbody>{reportItemPastePlan.items.slice(0, 30).map((item) => <tr key={`${item.excelRow}:${item.sheetId}:${item.boqCode}`}><td>{item.sheetName || 'Unassigned'}</td><td>{item.boqCode}</td><td>{item.description}</td><td>{number(item.boqQty, preferences?.quantityDecimals)}</td><td>{item.unit || '—'}</td></tr>)}</tbody></table>{reportItemPastePlan.items.length > 30 && <small>Showing the first 30 rows of {reportItemPastePlan.items.length}.</small>}</div></>}
          </div>
          <footer className="modal-actions"><button type="button" className="secondary-button" disabled={addingItems} onClick={() => { setPasteItemsOpen(false); setPasteItemsText('') }}>Cancel</button><button type="button" className="primary-button" disabled={addingItems || reportItemPastePlan.errors.length > 0 || reportItemPastePlan.items.length === 0} onClick={addPastedItems}>{addingItems ? 'Adding…' : 'Add BQ items'}</button></footer>
        </Modal>}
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
  </div>
}
