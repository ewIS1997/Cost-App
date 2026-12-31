import { useEffect, useMemo, useRef, useState } from 'react'
import { PricingFactors } from '../features/pricing/Pricing.jsx'
import { ArrowDownAZ, ArrowLeft, ArrowRight, ArrowUpAZ, Check, Copy, Filter, Plus, Trash2, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { formatNumber } from '../domain/calculations.js'
import { COLUMN_DEFINITIONS } from '../domain/columns.js'
import { COLUMN_WIDTH_MAX, COLUMN_WIDTH_MIN, DEFAULT_FILTER } from '../domain/constants.js'
import { parseNumericEdit } from '../domain/numericExpressions.js'
import { summarizeProjectResources } from '../domain/projectResources.js'
import { buildScenarioDecisionRecord, buildScenarioPlanningTotals, buildResourceScenarioPreview, RESOURCE_SCENARIO_LIMIT, snapshotScenarioConfirmation, validateScenarioName, validateScenarioQuote } from '../domain/resourceScenarios.js'
import { enqueueResourceScenarioDocument, establishResourceScenarioBaseline, flushResourceScenarioDocument, loadResourceScenarioDocument, readResourceScenarioRevision } from '../database/resourceScenarioRepository.js'
import { createId } from '../domain/normalization.js'
import { Modal } from '../components/Modal.jsx'
import { ScenarioComparison } from '../features/resource-scenarios/ScenarioComparison.jsx'
import { ScenarioDecisionHistory } from '../features/resource-scenarios/ScenarioDecisionHistory.jsx'
import { getProjectionValue, projectVisibleRowIds } from '../domain/projection.js'
import { FilterMenu } from '../features/filtering/FilterMenu.jsx'
import { resolveVisibleRows, sortVisibleRowIds } from '../features/filtering/visibleRowSnapshot.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { projectRoutePath } from '../domain/projectRoutes.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { createScenarioSaveGeneration, isScenarioDocumentUnchanged } from '../domain/resourceScenarioEditor.js'
import { resourceRateStatusLabel } from '../features/filtering/resourceStatus.js'
import { detectResourceCategory, listResourceCategories, parseResourceCategoryPaste, resourceCategoryLabel, validateResourceCategoryName } from '../domain/resourceCategories.js'
import { moveResourceCell, RESOURCE_CELL_COLUMNS } from '../domain/resourceCellNavigation.js'
import { buildResourceTableClipboardText, resourceCellIsSelected, resourceSelectionBounds, summarizeResourceSelection } from '../domain/resourceCellSelection.js'
import { buildResourceCostReport } from '../domain/resourceCostReport.js'
import { buildResourceRateFill } from '../domain/resourceRateFill.js'
import { previewResourceRename, validateResourceRenameName } from '../domain/resourceRename.js'
import { ResourceCostReport } from '../features/resource-report/ResourceCostReport.jsx'

const EMPTY_UNASSIGNED_ITEMS = []
const EMPTY_CATEGORY_DEFINITIONS = []

const resourceColumns = [
  { key: 'resource', label: 'Resource', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'resource') },
  { key: 'category', label: 'Category', index: COLUMN_DEFINITIONS.length + 2 },
  { key: 'unit', label: 'Unit', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'unit') },
  { key: 'boqQty', label: 'Total Quantity', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'boqQty') },
  { key: 'rate', label: 'Rate', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'rate') },
  { key: 'resourceTotalCost', label: 'Total Cost', index: COLUMN_DEFINITIONS.length },
  { key: 'costPercentage', label: 'Cost %', index: COLUMN_DEFINITIONS.length + 1 },
  { key: 'remark', label: 'Status', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'remark') },
]
const defaultResourceWidths = [320, 155, 75, 145, 115, 145, 95, 130]
const resourceColumnPercentages = (widths) => {
  const total = widths.reduce((sum, width) => sum + width, 0)
  return widths.map((width) => `${width / total * 100}%`)
}
const resourceWidthStorageKey = (projectId) => `project-resources-columns-v1:${projectId}`
const scenarioDocumentPayload = ({ projectId, scenarios, decisions }) => ({ projectId, scenarios, decisions })
const renameQuoteSummary = (quote) => quote
  ? Object.entries({ Supplier: quote.supplier, Reference: quote.quoteReference, 'Quote date': quote.quoteDate, 'Valid until': quote.validUntil, Currency: quote.currency, Note: quote.note })
    .filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join('; ') || 'no quote details'
  : 'no quote'

export function ResourcesPage() {
  const project = useWorkspaceStore((state) => state.project)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const setResourceRate = useWorkspaceStore((state) => state.setResourceRate)
  const renameResource = useWorkspaceStore((state) => state.renameResource)
  const applyResourceRates = useWorkspaceStore((state) => state.applyResourceScenario)
  const setResourceCategories = useWorkspaceStore((state) => state.setResourceCategories)
  const createResourceCategory = useWorkspaceStore((state) => state.createResourceCategory)
  const applyResourceScenario = useWorkspaceStore((state) => state.applyResourceScenario)
  const preferences = useUiStore((state) => state.preferences)
  const [drafts, setDrafts] = useState({})
  const [errors, setErrors] = useState({})
  const [filters, setFilters] = useState({})
  const [sort, setSort] = useState({ col: resourceColumns[0].index, direction: 'asc' })
  const [resourceSnapshot, setResourceSnapshot] = useState(null)
  const [openFilter, setOpenFilter] = useState(null)
  const [editingKey, setEditingKey] = useState(null)
  const [selectedResourceKeys, setSelectedResourceKeys] = useState([])
  const [bulkCategory, setBulkCategory] = useState('')
  const [categoryError, setCategoryError] = useState('')
  const [cellSelection, setCellSelection] = useState(null)
  const selectingPointerRef = useRef(null)
  const fillPointerRef = useRef(null)
  const fillActionsRef = useRef(null)
  const rateSaveRef = useRef(false)
  const [fillPreview, setFillPreview] = useState(null)
  const [savingRates, setSavingRates] = useState(false)
  const previousVisibleKeysRef = useRef(null)
  const [editingCategoryKey, setEditingCategoryKey] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameError, setRenameError] = useState('')
  const [renamePreview, setRenamePreview] = useState(null)
  const [renameCategoryChoice, setRenameCategoryChoice] = useState('')
  const [renameScenarioChoices, setRenameScenarioChoices] = useState({})
  const [savingRename, setSavingRename] = useState(false)
  const savingRenameRef = useRef(false)
  const cancelRenameBlurRef = useRef(false)
  const renameMergePendingRef = useRef(false)
  const [savingCategory, setSavingCategory] = useState(false)
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [newCategoryError, setNewCategoryError] = useState('')
  const [scenarioDialogOpen, setScenarioDialogOpen] = useState(false)
  const savingCategoryRef = useRef(false)
  const newCategoryInputRef = useRef(null)
  const scenarioSelectRef = useRef(null)
  const [columnWidths, setColumnWidths] = useState(defaultResourceWidths)
  const [tableHelpOpen, setTableHelpOpen] = useState(false)
  const [copyingResources, setCopyingResources] = useState(false)
  const [tableScroll, setTableScroll] = useState({ overflow: false, atStart: true, atEnd: true })
  const tableScrollRef = useRef(null)
  const [reportSnapshot, setReportSnapshot] = useState(null)
  const [scenarios, setScenarios] = useState([])
  const [selectedScenarioId, setSelectedScenarioId] = useState(null)
  const [scenariosProjectId, setScenariosProjectId] = useState(null)
  const [scenarioStorageSaved, setScenarioStorageSaved] = useState(true)
  const [scenarioNotice, setScenarioNotice] = useState('')
  const [newOverrideKey, setNewOverrideKey] = useState('')
  const [scenarioStorageCanSave, setScenarioStorageCanSave] = useState(true)
  const [scenarioStorageUnavailable, setScenarioStorageUnavailable] = useState(false)
  const [scenarioDecisionRecords, setScenarioDecisionRecords] = useState([])
  const [decisionStorageSaved, setDecisionStorageSaved] = useState(true)
  const [decisionStorageCanSave, setDecisionStorageCanSave] = useState(true)
  const [decisionStorageUnavailable, setDecisionStorageUnavailable] = useState(false)
  const [compareScenarioIds, setCompareScenarioIds] = useState([])
  const [scenarioDecisionReason, setScenarioDecisionReason] = useState('')
  const [expiredQuoteAcknowledged, setExpiredQuoteAcknowledged] = useState(false)
  const [applyDialogOpen, setApplyDialogOpen] = useState(false)
  const [applyConfirmation, setApplyConfirmation] = useState(null)
  const [applyError, setApplyError] = useState('')
  const resizeRef = useRef(null)
  const filterButtonRefs = useRef({})
  const scenarioRevisionRef = useRef(null)
  const scheduledScenarioDocumentRef = useRef(null)
  const scenarioSaveGenerationRef = useRef(null)
  if (!scenarioSaveGenerationRef.current) scenarioSaveGenerationRef.current = createScenarioSaveGeneration()
  const [scenarioLoadError, setScenarioLoadError] = useState('')
  const scenarioEditingReady = Boolean(project?.id && scenariosProjectId === project.id && scenarioStorageCanSave && decisionStorageCanSave && !scenarioLoadError)
  const unassignedItems = project?.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
  const resources = useMemo(() => summarizeProjectResources(sheets, unassignedItems), [sheets, unassignedItems])
  const categoryDefinitions = project?.resourceCategoryDefinitions ?? EMPTY_CATEGORY_DEFINITIONS
  const availableCategories = useMemo(() => listResourceCategories(categoryDefinitions).map(category =>
    category.value === 'uncategorized' ? { ...category, label: 'Automatic (by name)' } : category), [categoryDefinitions])
  const { effectiveCategories, ambiguous } = useMemo(() => {
    const effectiveCategories = { ...project?.resourceCategories }
    const ambiguous = new Set()
    for (const resource of resources) {
      if (effectiveCategories[resource.key]) continue
      const match = detectResourceCategory(resource.name, project?.resourcePricing?.keywords)
      if (match === 'ambiguous') ambiguous.add(resource.key)
      effectiveCategories[resource.key] = match === 'ambiguous' ? 'uncategorized' : match
    }
    return { effectiveCategories, ambiguous }
  }, [resources, project?.resourceCategories, project?.resourcePricing?.keywords])
  const livePreview = useMemo(() => buildResourceScenarioPreview(sheets, {}, unassignedItems), [sheets, unassignedItems])
  // Adapter rows are ephemeral: they map resource aggregates to worksheet filter keys.
  const resourceFilterRows = useMemo(() => resources.map((resource) => ({
    ...resource,
    id: resource.key,
    resource: resource.name,
    category: resourceCategoryLabel(effectiveCategories[resource.key], categoryDefinitions),
    boqQty: resource.quantity,
    rate: resource.rateStatus === 'consistent' ? resource.rate : null,
    resourceTotalCost: resource.totalCost,
    costPercentage: resource.costPercentage,
    remark: resourceRateStatusLabel(resource.rateStatus),
  })), [resources, effectiveCategories, categoryDefinitions])
  const filteredResourceIds = resourceSnapshot && project && resourceSnapshot.projectId === project.id ? resourceSnapshot.ids : null
  const visibleResourceIds = useMemo(() => filteredResourceIds === null
    ? projectVisibleRowIds(resourceFilterRows, filters, sort)
    : filteredResourceIds.filter((id) => resourceFilterRows.some((row) => row.id === id)), [resourceFilterRows, filters, sort, filteredResourceIds])
  const resourceByKey = useMemo(() => new Map(resources.map((resource) => [resource.key, resource])), [resources])
  const filteredResources = resolveVisibleRows(resources.map((resource) => ({ ...resource, id: resource.key })), visibleResourceIds)
  const selectionBounds = resourceSelectionBounds(cellSelection, visibleResourceIds)
  const selectionSummary = summarizeResourceSelection(selectionBounds, filteredResources, effectiveCategories, categoryDefinitions)
  const rateColumnIndex = RESOURCE_CELL_COLUMNS.indexOf('rate')
  const rateSelection = selectionBounds?.left === rateColumnIndex && selectionBounds?.right === rateColumnIndex
  const rateFillCorner = rateSelection ? visibleResourceIds[selectionBounds.bottom] : null
  const columnPercentages = useMemo(() => resourceColumnPercentages(columnWidths), [columnWidths])
  const focusResourceCell = (cell) => {
    tableScrollRef.current?.querySelector(`[data-resource-key="${CSS.escape(cell.key)}"][data-resource-column="${cell.column}"]`)?.focus({ preventScroll: true })
  }
  useEffect(() => {
    const previous = previousVisibleKeysRef.current
    if (previous && (previous.length !== visibleResourceIds.length || previous.some((key, index) => key !== visibleResourceIds[index]))) {
      setCellSelection(null)
      selectingPointerRef.current = null
      fillPointerRef.current = null
      setFillPreview(null)
    }
    previousVisibleKeysRef.current = visibleResourceIds
  }, [visibleResourceIds])
  useEffect(() => {
    const onPointerMove = (event) => {
      const drag = selectingPointerRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      if (!(event.buttons & 1)) { selectingPointerRef.current = null; return }
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-resource-body-cell="true"]')
      if (!target || !tableScrollRef.current?.contains(target)) return
      const extent = { key: target.dataset.resourceKey, column: target.dataset.resourceColumn }
      if (drag.extent.key === extent.key && drag.extent.column === extent.column) return
      drag.extent = extent
      setCellSelection((current) => current ? { anchor: current.anchor, extent } : current)
    }
    const endDrag = (event) => {
      const drag = selectingPointerRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      selectingPointerRef.current = null
      tableScrollRef.current?.querySelector(`[data-resource-body-cell="true"][data-resource-key="${CSS.escape(drag.extent.key)}"][data-resource-column="${drag.extent.column}"]`)?.focus({ preventScroll: true })
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', endDrag)
      window.removeEventListener('pointercancel', endDrag)
    }
  }, [])
  useEffect(() => {
    let frame = null
    const targetAt = (x, y) => document.elementFromPoint(x, y)?.closest('[data-resource-body-cell="true"][data-resource-column="rate"]')
    const updateTarget = (x, y) => {
      const drag = fillPointerRef.current
      if (!drag) return
      drag.x = x; drag.y = y
      const target = targetAt(x, y)
      if (!target || !tableScrollRef.current?.contains(target)) return
      const index = drag.keys.indexOf(target.dataset.resourceKey)
      if (index < 0) return
      drag.target = index
      setFillPreview({ top: Math.min(drag.bounds.top, index), bottom: Math.max(drag.bounds.bottom, index) })
    }
    const autoScroll = () => {
      frame = null
      const drag = fillPointerRef.current
      const scroller = tableScrollRef.current
      if (!drag || !scroller) return
      const rect = scroller.getBoundingClientRect()
      const margin = 30
      const delta = drag.y < rect.top + margin ? -Math.max(4, Math.round((rect.top + margin - drag.y) / 3))
        : drag.y > rect.bottom - margin ? Math.max(4, Math.round((drag.y - rect.bottom + margin) / 3)) : 0
      if (!delta) return
      const before = scroller.scrollTop
      scroller.scrollBy(0, delta)
      if (before === scroller.scrollTop) return
      updateTarget(drag.x, drag.y)
      frame = window.requestAnimationFrame(autoScroll)
    }
    const move = (event) => {
      if (fillPointerRef.current?.pointerId !== event.pointerId) return
      event.preventDefault()
      updateTarget(event.clientX, event.clientY)
      if (frame === null) frame = window.requestAnimationFrame(autoScroll)
    }
    const stop = (event) => {
      const drag = fillPointerRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      if (event.type === 'pointerup') {
        const target = targetAt(event.clientX, event.clientY)
        if (target && tableScrollRef.current?.contains(target)) updateTarget(event.clientX, event.clientY)
        else drag.target = null
      }
      fillPointerRef.current = null
      setFillPreview(null)
      if (frame !== null) window.cancelAnimationFrame(frame)
      frame = null
      if (event.type === 'pointerup' && drag.target !== null) void fillActionsRef.current?.commit(drag, drag.target)
    }
    const cancelByKey = (event) => {
      if (event.key !== 'Escape' || !fillPointerRef.current) return
      event.preventDefault()
      fillPointerRef.current = null
      setFillPreview(null)
      if (frame !== null) window.cancelAnimationFrame(frame)
      frame = null
    }
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', cancelByKey)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', cancelByKey)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [])
  useEffect(() => {
    const container = tableScrollRef.current
    if (!container) return
    const updateScroll = () => {
      const maximum = Math.max(0, container.scrollWidth - container.clientWidth)
      // Resize handles can extend a few pixels beyond a perfectly fitted table.
      const next = { overflow: maximum > 4, atStart: container.scrollLeft <= 4, atEnd: container.scrollLeft >= maximum - 4 }
      setTableScroll((current) => Object.keys(next).every((key) => current[key] === next[key]) ? current : next)
    }
    const observer = new ResizeObserver(updateScroll)
    observer.observe(container)
    if (container.firstElementChild) observer.observe(container.firstElementChild)
    container.addEventListener('scroll', updateScroll)
    window.addEventListener('resize', updateScroll)
    updateScroll()
    return () => { observer.disconnect(); container.removeEventListener('scroll', updateScroll); window.removeEventListener('resize', updateScroll) }
  }, [resources.length, filteredResources.length, columnWidths, reportSnapshot?.projectId])
  const scrollTable = (direction) => {
    const container = tableScrollRef.current
    if (container) container.scrollBy({ left: direction * container.clientWidth * 0.8, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  useEffect(() => { setSelectedResourceKeys((current) => current.filter((key) => resources.some((resource) => resource.key === key) && visibleResourceIds.includes(key))) }, [project?.id, resources, visibleResourceIds])
  const previousProjectId = useRef(project?.id)
  useEffect(() => {
    if (previousProjectId.current === project?.id) return
    previousProjectId.current = project?.id
    setSelectedResourceKeys([])
    setBulkCategory('')
    setCellSelection(null)
    selectingPointerRef.current = null
    fillPointerRef.current = null
    setFillPreview(null)
    previousVisibleKeysRef.current = null
    setEditingCategoryKey(null)
    setRenaming(null)
    setRenamePreview(null)
    setCategoryError('')
    setReportSnapshot(null)
    setCategoryDialogOpen(false)
    setScenarioDialogOpen(false)
    setTableHelpOpen(false)
  }, [project?.id])
  const selectedScenario = scenarios.find((scenario) => scenario.id === selectedScenarioId) ?? null
  const canRename = project?.costRevisionState !== 'released' && scenarioEditingReady && scenarioStorageSaved && decisionStorageSaved && !savingRename
  const closeRename = () => { renameMergePendingRef.current = false; setRenaming(null); setRenamePreview(null); setRenameError('') }
  const beginRename = (resource) => {
    if (!canRename || savingRenameRef.current || renameMergePendingRef.current) return
    cancelRenameBlurRef.current = false
    setRenaming({ projectId: project.id, key: resource.key })
    setRenameDraft(resource.name)
    setRenameError('')
  }
  const commitRename = async (preview, resolutions = {}) => {
    if (savingRenameRef.current) return
    savingRenameRef.current = true
    setSavingRename(true)
    setRenameError('')
    try {
      const saved = await renameResource(project.id, preview, resolutions, scenarioRevisionRef.current)
      // The page's autosave must not replay the old resource keys after the atomic write.
      scenarioRevisionRef.current = saved.document.revision ?? 0
      establishResourceScenarioBaseline(project.id, scenarioRevisionRef.current)
      scheduledScenarioDocumentRef.current = scenarioDocumentPayload(saved.document)
      setScenarios(saved.document.scenarios)
      setScenarioDecisionRecords(saved.document.decisions)
      setScenarioStorageSaved(true)
      setDecisionStorageSaved(true)
      setSelectedResourceKeys([])
      setCellSelection(null)
      setResourceSnapshot(null)
      setFilters({})
      setNewOverrideKey('')
      closeRename()
      requestAnimationFrame(() => focusResourceCell({ key: preview.targetKey, column: 'resource' }))
      notify(`${preview.merge ? 'Merged' : 'Renamed'} ${preview.rowCount} resource row${preview.rowCount === 1 ? '' : 's'} across ${preview.sheetCount} worksheet${preview.sheetCount === 1 ? '' : 's'}${preview.unassignedCount ? ` and ${preview.unassignedCount} Unassigned row${preview.unassignedCount === 1 ? '' : 's'}` : ''}.`)
    } catch (error) { renameMergePendingRef.current = false; setRenameError(error.message); setRenamePreview(null) }
    finally { savingRenameRef.current = false; setSavingRename(false) }
  }
  const requestRename = () => {
    if (!renaming || !canRename || renamePreview || savingRenameRef.current) return
    const error = validateResourceRenameName(renameDraft)
    if (error) { setRenameError(error); return }
    try {
      const preview = previewResourceRename(project, sheets, { scenarios }, renaming.key, renameDraft)
      if (preview.unchanged) { closeRename(); return }
      if (preview.merge) {
        renameMergePendingRef.current = true
        setRenamePreview(preview)
        setRenameCategoryChoice('')
        setRenameScenarioChoices({})
      } else void commitRename(preview)
    } catch (reason) { setRenameError(reason.message) }
  }
  const mergeChoicesComplete = !renamePreview?.categoryConflict || Boolean(renameCategoryChoice)
  const scenarioChoicesComplete = renamePreview?.scenarios.every((scenario) => !scenario.conflict || Boolean(renameScenarioChoices[scenario.id])) ?? false
  const scenarioPreview = useMemo(() => buildResourceScenarioPreview(sheets, selectedScenario?.rates ?? {}, unassignedItems), [sheets, selectedScenario, unassignedItems])
  const scenarioPlanning = useMemo(() => selectedScenario ? buildScenarioPlanningTotals(scenarioPreview, selectedScenario.escalationPercent ?? 0, selectedScenario.contingencyPercent ?? 0) : null, [scenarioPreview, selectedScenario])
  const comparisonPreviews = useMemo(() => {
    const includedIds = new Set([...compareScenarioIds, selectedScenarioId].filter(Boolean))
    return [
      { live: livePreview },
      ...scenarios.filter((scenario) => includedIds.has(scenario.id)).map((scenario) => {
        const preview = buildResourceScenarioPreview(sheets, scenario.rates, unassignedItems)
        return { scenario, preview, planning: buildScenarioPlanningTotals(preview, scenario.escalationPercent ?? 0, scenario.contingencyPercent ?? 0) }
      }),
    ]
  }, [compareScenarioIds, livePreview, scenarios, selectedScenarioId, sheets, unassignedItems])

  useEffect(() => {
    if (!project?.id) return
    let active = true
    setScenariosProjectId(null)
    setScenarioLoadError('')
    void loadResourceScenarioDocument(project.id).then((document) => {
      if (!active) return
      scenarioRevisionRef.current = document.revision ?? 0
      establishResourceScenarioBaseline(project.id, scenarioRevisionRef.current)
      scheduledScenarioDocumentRef.current = scenarioDocumentPayload(document)
      setScenarios(document.scenarios)
      setScenarioDecisionRecords(document.decisions)
      setSelectedScenarioId(document.scenarios[0]?.id ?? null)
      setCompareScenarioIds(document.scenarios.slice(0, 3).map((scenario) => scenario.id))
      setScenarioStorageSaved(true); setDecisionStorageSaved(true)
      setScenarioStorageCanSave(true); setDecisionStorageCanSave(true)
      setScenarioStorageUnavailable(false); setDecisionStorageUnavailable(false)
      setScenariosProjectId(project.id)
    }).catch((error) => {
      if (!active) return
      setScenarioLoadError(error.message)
      setScenarioStorageSaved(false); setDecisionStorageSaved(false)
      setScenarioStorageCanSave(false); setDecisionStorageCanSave(false)
      setScenarioStorageUnavailable(false); setDecisionStorageUnavailable(false)
    })
    return () => { active = false }
  }, [project?.id])

  useEffect(() => {
    if (!project?.id || scenariosProjectId !== project.id || !scenarioStorageCanSave || !decisionStorageCanSave) return
    const projectId = project.id
    const document = { projectId, scenarios, decisions: scenarioDecisionRecords }
    if (isScenarioDocumentUnchanged(document, scheduledScenarioDocumentRef.current)) return
    scheduledScenarioDocumentRef.current = scenarioDocumentPayload(document)
    const generation = scenarioSaveGenerationRef.current.begin()
    setScenarioStorageSaved(false); setDecisionStorageSaved(false)
    const pending = enqueueResourceScenarioDocument(document, scenarioRevisionRef.current).then(async (saved) => {
      scenarioRevisionRef.current = saved.revision
      if (scenarioSaveGenerationRef.current.isLatest(generation) && useWorkspaceStore.getState().project?.id === projectId) {
        setScenarioStorageSaved(true); setDecisionStorageSaved(true)
      }
      return saved
    }).catch((error) => {
      if (useWorkspaceStore.getState().project?.id === projectId) {
        setScenarioStorageSaved(false); setDecisionStorageSaved(false); setScenarioNotice(error.message)
      }
      throw error
    })
    pending.catch(() => {})
  }, [project?.id, scenarioStorageCanSave, decisionStorageCanSave, scenariosProjectId, scenarios, scenarioDecisionRecords])

  useEffect(() => useWorkspaceStore.getState().registerNavigationGuard(async () => {
    if (!project?.id) return true
    try { await flushResourceScenarioDocument(project.id); return true } catch { return false }
  }), [project?.id])

  useEffect(() => {
    if (!project?.id) return
    try {
      const saved = JSON.parse(window.localStorage.getItem(resourceWidthStorageKey(project.id)) || 'null')
      const migrated = Array.isArray(saved) && saved.length === 6
        ? [saved[0], defaultResourceWidths[1], saved[1], saved[2], saved[3], defaultResourceWidths[5], defaultResourceWidths[6], saved[4]]
        : Array.isArray(saved) && saved.length === 7
          ? [saved[0], defaultResourceWidths[1], ...saved.slice(1)]
        : saved
      setColumnWidths(Array.isArray(migrated) && migrated.length === defaultResourceWidths.length
        ? migrated.map((width, index) => Math.max(COLUMN_WIDTH_MIN, Math.min(COLUMN_WIDTH_MAX, Number(width) || defaultResourceWidths[index])))
        : defaultResourceWidths)
    } catch { setColumnWidths(defaultResourceWidths) }
  }, [project?.id])

  useEffect(() => {
    const onMove = (event) => {
      const resize = resizeRef.current
      if (!resize || resize.pointerId !== event.pointerId) return
      const width = Math.round(Math.max(COLUMN_WIDTH_MIN, Math.min(COLUMN_WIDTH_MAX, resize.startWidth + event.clientX - resize.startX)))
      setColumnWidths((current) => current[resize.index] === width ? current : current.map((value, index) => index === resize.index ? width : value))
    }
    const onUp = (event) => {
      if (!resizeRef.current || resizeRef.current.pointerId !== event.pointerId) return
      resizeRef.current = null
      setColumnWidths((current) => {
        try { if (project?.id) window.localStorage.setItem(resourceWidthStorageKey(project.id), JSON.stringify(current)) } catch { /* Storage may be unavailable; resizing still works for this visit. */ }
        return current
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [project?.id])

  const beginResize = (event, index) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    resizeRef.current = { pointerId: event.pointerId, index, startX: event.clientX, startWidth: columnWidths[index] }
  }
  const resizeByKeyboard = (event, index) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const width = Math.max(COLUMN_WIDTH_MIN, Math.min(COLUMN_WIDTH_MAX, columnWidths[index] + (event.key === 'ArrowRight' ? 10 : -10)))
    setColumnWidths((current) => current.map((value, item) => item === index ? width : value))
    try { if (project?.id) window.localStorage.setItem(resourceWidthStorageKey(project.id), JSON.stringify(columnWidths.map((value, item) => item === index ? width : value))) } catch { /* Storage may be unavailable; resizing still works for this visit. */ }
  }
  const resetColumnWidth = (index) => {
    const next = columnWidths.map((value, item) => item === index ? defaultResourceWidths[index] : value)
    setColumnWidths(next)
    try { if (project?.id) window.localStorage.setItem(resourceWidthStorageKey(project.id), JSON.stringify(next)) } catch { /* Storage may be unavailable; resizing still works for this visit. */ }
  }

  const shownNumber = (value, decimals = preferences?.quantityDecimals) => formatNumber(value, { decimals, useGrouping: preferences?.useGrouping }) || '—'
  const shownCost = (value) => {
    const formatted = shownNumber(value, preferences?.costDecimals)
    return formatted === '—' || !preferences?.currencyLabel ? formatted : `${formatted} ${preferences.currencyLabel}`
  }
  const rateText = (resource) => drafts[resource.key] ?? (resource.rateStatus === 'consistent' ? String(resource.rate) : '')
  const beginRateEdit = (resource, replacement = null) => {
    if (rateSaveRef.current) return
    setEditingKey(resource.key)
    setDrafts((current) => ({ ...current, [resource.key]: replacement ?? (resource.rateExpression ?? (resource.rates.length === 1 ? String(resource.rates[0]) : '')) }))
    setErrors((current) => ({ ...current, [resource.key]: '' }))
  }
  const cancelRateEdit = (resource) => {
    if (rateSaveRef.current) return
    setEditingKey(null)
    setDrafts((current) => { const next = { ...current }; delete next[resource.key]; return next })
    setErrors((current) => ({ ...current, [resource.key]: '' }))
    requestAnimationFrame(() => focusResourceCell({ key: resource.key, column: 'rate' }))
  }
  const rateStatusText = (resource) => resource.rateStatus === 'multiple'
    ? `Multiple rates across ${resource.lineCount} matching rows: ${resource.rates.map(String).join(', ')}${resource.blankRateLines ? `; ${resource.blankRateLines} row${resource.blankRateLines === 1 ? '' : 's'} missing a rate` : ''}`
    : resource.rateStatus === 'missing' ? 'No rate entered'
      : resource.rateStatus === 'incomplete' ? `${resource.blankRateLines} line${resource.blankRateLines === 1 ? '' : 's'} missing a rate`
        : 'Shared rate'

  const updateRate = async (resource) => {
    if (rateSaveRef.current || editingKey !== resource.key) return
    const text = rateText(resource)
    if (!String(text).trim()) {
      setErrors((current) => ({ ...current, [resource.key]: 'Enter a rate, or clear rates explicitly.' }))
      return
    }
    const parsed = parseNumericEdit(text, 'rate')
    if (parsed.error) {
      setErrors((current) => ({ ...current, [resource.key]: parsed.error }))
      return
    }
    try {
      rateSaveRef.current = true
      setSavingRates(true)
      const currentState = useWorkspaceStore.getState()
      const currentResource = summarizeProjectResources(currentState.sheets, currentState.project?.unassignedItems ?? []).find((item) => item.key === resource.key)
      const rowCount = currentResource?.lineCount ?? 0
      const sheetCount = new Set((currentResource?.references ?? []).map((reference) => reference.sheetId)).size
      await setResourceRate(resource.key, parsed.value, parsed.expression)
      setDrafts((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setErrors((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setEditingKey(null)
      requestAnimationFrame(() => focusResourceCell({ key: resource.key, column: 'rate' }))
      notify(`Applied ${resource.name} rate to ${rowCount} matching row${rowCount === 1 ? '' : 's'} across ${sheetCount} worksheet${sheetCount === 1 ? '' : 's'}.`)
    } catch (error) { setErrors((current) => ({ ...current, [resource.key]: error.message })) }
    finally { rateSaveRef.current = false; setSavingRates(false) }
  }

  const clearRate = async (resource) => {
    if (rateSaveRef.current) return
    try {
      rateSaveRef.current = true
      setSavingRates(true)
      const currentState = useWorkspaceStore.getState()
      const currentResource = summarizeProjectResources(currentState.sheets, currentState.project?.unassignedItems ?? []).find((item) => item.key === resource.key)
      const rowCount = currentResource?.lineCount ?? 0
      const sheetCount = new Set((currentResource?.references ?? []).map((reference) => reference.sheetId)).size
      await setResourceRate(resource.key, null)
      setDrafts((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setErrors((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setEditingKey(null)
      requestAnimationFrame(() => focusResourceCell({ key: resource.key, column: 'rate' }))
      notify(`Cleared the rate for ${rowCount} matching row${rowCount === 1 ? '' : 's'} across ${sheetCount} worksheet${sheetCount === 1 ? '' : 's'}.`)
    } catch (error) { setErrors((current) => ({ ...current, [resource.key]: error.message })) }
    finally { rateSaveRef.current = false; setSavingRates(false) }
  }

  const commitRateFill = async (drag, target) => {
    if (rateSaveRef.current) return
    try {
      const current = useWorkspaceStore.getState()
      if (current.project?.id !== drag.projectId || visibleResourceIds.length !== drag.keys.length
        || visibleResourceIds.some((key, index) => key !== drag.keys[index])) throw new Error('The visible resources changed. Select the rates and try filling again.')
      const latest = new Map(summarizeProjectResources(current.sheets, current.project.unassignedItems ?? []).map((resource) => [resource.key, resource]))
      if (drag.sourceKeys.some((key) => {
        const before = drag.sources.get(key), now = latest.get(key)
        return !now || now.rateStatus !== before.rateStatus || now.rate !== before.rate || now.rateExpression !== before.rateExpression
      })) throw new Error('The source rates changed. Select the rates and try filling again.')
      const fill = buildResourceRateFill(drag.keys, drag.sources, drag.bounds, target)
      if (!fill) return
      if (fill.changes.some(({ key }) => !latest.has(key))) throw new Error('A destination resource is no longer available.')
      rateSaveRef.current = true
      setSavingRates(true)
      const expectedRows = buildResourceScenarioPreview(current.sheets, {}, current.project.unassignedItems ?? []).expectedRows
      await applyResourceRates(drag.projectId, fill.changes, expectedRows)
      const anchor = { key: drag.keys[Math.min(drag.bounds.top, fill.first)], column: 'rate' }
      const extent = { key: drag.keys[Math.max(drag.bounds.bottom, fill.last)], column: 'rate' }
      setCellSelection({ anchor, extent })
      requestAnimationFrame(() => focusResourceCell({ key: drag.keys[target], column: 'rate' }))
      notify(`Filled ${fill.changes.length} resource rate cell${fill.changes.length === 1 ? '' : 's'}.`)
    } catch (error) { notify(error.message, 'error') }
    finally { rateSaveRef.current = false; setSavingRates(false) }
  }
  fillActionsRef.current = { commit: commitRateFill }

  const beginRateFill = (event) => {
    if (event.button !== 0 || !rateSelection || rateSaveRef.current || editingKey) return
    event.preventDefault()
    event.stopPropagation()
    const sources = new Map(filteredResources.map((resource) => [resource.key, { ...resource }]))
    try { buildResourceRateFill(visibleResourceIds, sources, selectionBounds, selectionBounds.bottom < visibleResourceIds.length - 1 ? selectionBounds.bottom + 1 : selectionBounds.top - 1) }
    catch (error) { notify(error.message, 'warning'); return }
    fillPointerRef.current = { pointerId: event.pointerId, projectId: project.id, keys: [...visibleResourceIds], bounds: { ...selectionBounds }, sources, sourceKeys: visibleResourceIds.slice(selectionBounds.top, selectionBounds.bottom + 1), target: null, x: event.clientX, y: event.clientY }
    try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* Window listeners handle browsers without pointer capture. */ }
  }
  const fillSelectedRatesDown = () => {
    if (!rateSelection || selectionBounds.bottom <= selectionBounds.top) return
    const sourceBounds = { ...selectionBounds, bottom: selectionBounds.top }
    const sources = new Map(filteredResources.map((resource) => [resource.key, { ...resource }]))
    void commitRateFill({ projectId: project.id, keys: [...visibleResourceIds], bounds: sourceBounds, sources, sourceKeys: [visibleResourceIds[sourceBounds.top]] }, selectionBounds.bottom)
  }

  const resetInvalidScenarioStorage = () => {
    if (!window.confirm('Discard the unreadable local scenario draft and start with an empty scenario list?')) return
    void readResourceScenarioRevision(project.id).then((revision) => {
      scenarioRevisionRef.current = revision
      establishResourceScenarioBaseline(project.id, revision)
      return enqueueResourceScenarioDocument({ projectId: project.id, scenarios: [], decisions: [] }, revision)
    }).then((saved) => {
      scenarioRevisionRef.current = saved.revision
      scheduledScenarioDocumentRef.current = scenarioDocumentPayload(saved)
      setScenarios([]); setScenarioDecisionRecords([])
      setScenarioStorageCanSave(true); setDecisionStorageCanSave(true)
      setScenarioStorageSaved(true); setDecisionStorageSaved(true)
      setScenarioLoadError(''); setScenariosProjectId(project.id); setScenarioNotice('Started a fresh project scenario list.')
    }).catch((error) => setScenarioNotice(error.message))
  }
  const resetInvalidDecisionHistory = () => {
    if (!window.confirm('Discard the unreadable local decision history and start a new history?')) return
    const document = { projectId: project.id, scenarios, decisions: [] }
    scheduledScenarioDocumentRef.current = scenarioDocumentPayload(document)
    const generation = scenarioSaveGenerationRef.current.begin()
    setScenarioStorageSaved(false); setDecisionStorageSaved(false)
    setScenarioDecisionRecords([])
    void enqueueResourceScenarioDocument(document, scenarioRevisionRef.current).then((saved) => {
      scenarioRevisionRef.current = saved.revision
      if (scenarioSaveGenerationRef.current.isLatest(generation)) {
        setScenarioStorageSaved(true); setDecisionStorageSaved(true); setDecisionStorageCanSave(true); setDecisionStorageUnavailable(false)
      }
    }).catch((error) => { setScenarioStorageSaved(false); setDecisionStorageSaved(false); setScenarioNotice(error.message) })
  }
  const reloadScenarioDocument = async () => {
    if (!project?.id || !window.confirm('Discard unsaved scenario edits and reload the latest saved scenarios and decisions?')) return
    try {
      await flushResourceScenarioDocument(project.id).catch(() => {})
      const document = await loadResourceScenarioDocument(project.id)
      scenarioRevisionRef.current = document.revision ?? 0
      establishResourceScenarioBaseline(project.id, scenarioRevisionRef.current)
      scheduledScenarioDocumentRef.current = scenarioDocumentPayload(document)
      setScenarios(document.scenarios); setScenarioDecisionRecords(document.decisions)
      setSelectedScenarioId(document.scenarios[0]?.id ?? null)
      setCompareScenarioIds(document.scenarios.slice(0, 3).map((scenario) => scenario.id))
      setScenarioStorageSaved(true); setDecisionStorageSaved(true)
      setScenarioStorageCanSave(true); setDecisionStorageCanSave(true)
      setScenarioLoadError(''); setScenarioNotice('Reloaded the latest saved scenario document.')
    } catch (error) { setScenarioNotice(error.message) }
  }

  const updateScenario = (updater) => {
    if (!scenarioEditingReady) return
    setScenarios((current) => current.map((scenario) => scenario.id === selectedScenarioId ? updater(scenario) : scenario))
  }
  const createScenario = () => {
    if (!scenarioEditingReady) return
    if (scenarios.length >= RESOURCE_SCENARIO_LIMIT) { setScenarioNotice(`A project can have up to ${RESOURCE_SCENARIO_LIMIT} scenarios.`); return }
    const name = window.prompt('Scenario name')
    if (name === null) return
    const error = validateScenarioName(name, scenarios)
    if (error) { setScenarioNotice(error); return }
    const scenario = { id: createId(), name: name.trim(), rates: {}, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }
    setScenarios((current) => [...current, scenario])
    setSelectedScenarioId(scenario.id)
    setCompareScenarioIds((current) => [...current.filter((id) => id !== scenario.id), scenario.id].slice(-3))
    setScenarioNotice('')
  }
  const renameScenario = () => {
    if (!scenarioEditingReady || !selectedScenario) return
    const name = window.prompt('Rename scenario', selectedScenario.name)
    if (name === null) return
    const error = validateScenarioName(name, scenarios, selectedScenario.id)
    if (error) { setScenarioNotice(error); return }
    updateScenario((scenario) => ({ ...scenario, name: name.trim() }))
    setScenarioNotice('')
  }
  const duplicateScenario = () => {
    if (!scenarioEditingReady || !selectedScenario) return
    if (scenarios.length >= RESOURCE_SCENARIO_LIMIT) { setScenarioNotice(`A project can have up to ${RESOURCE_SCENARIO_LIMIT} scenarios.`); return }
    const name = window.prompt('Name for the copied scenario', `${selectedScenario.name} copy`)
    if (name === null) return
    const error = validateScenarioName(name, scenarios)
    if (error) { setScenarioNotice(error); return }
    const duplicate = { ...selectedScenario, id: createId(), name: name.trim(), rates: { ...selectedScenario.rates }, quotes: { ...(selectedScenario.quotes ?? {}) } }
    setScenarios((current) => [...current, duplicate])
    setSelectedScenarioId(duplicate.id)
    setScenarioNotice('')
  }
  const deleteScenario = () => {
    if (!scenarioEditingReady || !selectedScenario || !window.confirm(`Delete scenario “${selectedScenario.name}”? This does not change Cost Load rates.`)) return
    const remaining = scenarios.filter((scenario) => scenario.id !== selectedScenario.id)
    setScenarios(remaining)
    setSelectedScenarioId(remaining[0]?.id ?? null)
    setCompareScenarioIds((current) => current.filter((id) => id !== selectedScenario.id))
  }
  const addScenarioOverride = () => {
    if (!scenarioEditingReady || !selectedScenario || !newOverrideKey) return
    if (Object.keys(selectedScenario.rates).length >= 100) { setScenarioNotice('A scenario can contain up to 100 resource overrides.'); return }
    const resource = resourceByKey.get(newOverrideKey)
    if (!resource) return
    updateScenario((scenario) => ({ ...scenario, rates: { ...scenario.rates, [newOverrideKey]: resource.rateExpression ?? (resource.rates.length === 1 ? String(resource.rates[0]) : '') }, quotes: { ...(scenario.quotes ?? {}), [newOverrideKey]: { supplier: '', quoteReference: '', quoteDate: '', validUntil: '', currency: '', note: '' } } }))
    setNewOverrideKey('')
  }
  const beginApplyScenario = () => {
    if (!scenarioEditingReady || !selectedScenario || Object.keys(scenarioPreview.errors).length || !scenarioPreview.items.length) return
    const changedItems = scenarioPreview.items.filter((item) => item.rowCount > 0 && item.snapshots.some((snapshot) => snapshot.rate !== item.rate || (snapshot.rateExpression ?? null) !== item.expression))
    if (!changedItems.length) { setScenarioNotice('All scenario rates already match the live rates and equations.'); return }
    const today = new Date().toISOString().slice(0, 10)
    const quoteChecks = changedItems.map((item) => ({ item, ...validateScenarioQuote(selectedScenario.quotes?.[item.key], { projectCurrency: preferences?.currencyLabel ?? '', today }) }))
    const quoteErrors = quoteChecks.flatMap(({ item, errors }) => Object.entries(errors).map(([field, error]) => `${item.name} ${field}: ${error}`))
    if (quoteErrors.length) { setScenarioNotice(quoteErrors.join(' ')); return }
    if (quoteChecks.some(({ currencyMismatch }) => currencyMismatch)) { setScenarioNotice('Quote currency differs from the project currency. Enter a rate in the project currency before applying.'); return }
      const affectedRows = changedItems.reduce((sum, item) => sum + item.rowCount, 0)
    const worksheets = new Set(changedItems.flatMap((item) => item.sheetIds))
    const confirmation = snapshotScenarioConfirmation({
      projectId: project.id,
      scenario: selectedScenario,
      changedItems,
      preview: scenarioPreview,
      planning: scenarioPlanning,
      quoteChecks,
      affectedRows,
      worksheetCount: worksheets.size,
      projectCurrency: preferences?.currencyLabel ?? '',
    })
    setApplyConfirmation(confirmation)
    setScenarioDecisionReason('')
    setExpiredQuoteAcknowledged(false)
    setApplyError('')
    setApplyDialogOpen(true)
  }
  const applyScenario = async () => {
    if (!scenarioEditingReady || !applyConfirmation) return
    if (!scenarioDecisionReason.trim() || scenarioDecisionReason.trim().length > 500) return
    const currentQuotes = applyConfirmation.changedItems.map((item) => validateScenarioQuote(item.quote, { projectCurrency: preferences?.currencyLabel ?? '' }))
    if (currentQuotes.some(({ currencyMismatch, errors }) => currencyMismatch || Object.keys(errors).length)) {
      setApplyError('Supplier quote details are invalid or use a different currency. Close this dialog, correct the scenario, then reopen Apply.')
      return
    }
    const expiredNow = currentQuotes.some(({ expired }) => expired)
    if ((expiredNow || applyConfirmation.quoteChecks.some(({ expired }) => expired)) && !expiredQuoteAcknowledged) {
      setApplyError('A supplier quote has expired. Acknowledge the expired quote before applying this scenario.')
      return
    }
    try {
      if (useWorkspaceStore.getState().project?.id !== applyConfirmation.projectId) throw new Error('The active project changed. Close this dialog and reopen Apply for the current project.')
      const result = await applyResourceScenario(applyConfirmation.projectId, applyConfirmation.changedItems.map(({ key, rate, expression }) => ({ key, rate, expression })), applyConfirmation.expectedRows)
      const record = buildScenarioDecisionRecord(applyConfirmation, scenarioDecisionReason, expiredQuoteAcknowledged, result, new Date().toISOString(), createId())
      const nextRecords = [record, ...scenarioDecisionRecords].slice(0, 50)
      setScenarioDecisionRecords(nextRecords)
      setScenarioDecisionRecords(nextRecords)
      setDecisionStorageUnavailable(false)
      notify(`Scenario applied locally. Decision note is being saved (${result.resourceCount} resources, ${result.rowCount} rows).`)
      setScenarioNotice('Scenario applied locally. It remains available; save status reflects worksheet persistence.')
      setApplyDialogOpen(false)
      setScenarioDialogOpen(true)
      setApplyConfirmation(null)
      setApplyError('')
    } catch (error) { setApplyError(error.message) }
  }
  const toggleScenarioComparison = (id) => setCompareScenarioIds((current) => current.includes(id) ? current.filter((item) => item !== id) : current.length < 3 ? [...current, id] : current)

  if (!project) return <div className="placeholder-panel">Loading workspace...</div>
  const activeFilterCount = Object.values(filters).filter((filter) => filter && (filter.search || filter.condition || filter.selected !== null)).length
  const confirmationHasExpiredQuote = Boolean(applyConfirmation?.quoteChecks.some(({ expired }) => expired)
    || applyConfirmation?.changedItems.some((item) => validateScenarioQuote(item.quote, { projectCurrency: preferences?.currencyLabel ?? '' }).expired))
  const clearAllFilters = () => { setFilters({}); setResourceSnapshot(null) }
  const saveNewCategory = async (event) => {
    event.preventDefault()
    if (savingCategoryRef.current) return
    const error = validateResourceCategoryName(newCategoryName, categoryDefinitions)
    if (error) { setNewCategoryError(error); return }
    savingCategoryRef.current = true
    setSavingCategory(true)
    setNewCategoryError('')
    try {
      await createResourceCategory(project.id, newCategoryName)
      setCategoryDialogOpen(false)
      setNewCategoryName('')
      notify(`Created category “${newCategoryName.trim()}”.`)
    } catch (reason) { setNewCategoryError(reason.message) }
    finally { savingCategoryRef.current = false; setSavingCategory(false) }
  }
  const assignCategories = async (assignments) => {
    if (savingCategoryRef.current) return false
    savingCategoryRef.current = true
    setCategoryError('')
    setSavingCategory(true)
    try {
      await setResourceCategories(project.id, assignments)
      setSelectedResourceKeys((current) => current.filter((key) => !assignments.some((assignment) => assignment.key === key)))
      setResourceSnapshot(null)
      notify(`Updated category for ${assignments.length} resource${assignments.length === 1 ? '' : 's'}.`)
      return true
    } catch (error) { setCategoryError(error.message); return false }
    finally { savingCategoryRef.current = false; setSavingCategory(false) }
  }
  const pasteCategories = (event, resourceKey) => {
    const text = event.clipboardData?.getData('text/plain')
    if (!text) return
    event.preventDefault()
    const start = visibleResourceIds.indexOf(resourceKey)
    if (start < 0) return
    const parsed = parseResourceCategoryPaste(text, visibleResourceIds.length - start, categoryDefinitions)
    if (parsed.error) { setCategoryError(parsed.error); return }
    void assignCategories(parsed.values.map((category, index) => ({ key: visibleResourceIds[start + index], category })))
  }
  const onResourceTableKeyDown = (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('button,input,select,textarea,[contenteditable="true"]')) return
    const cellTarget = event.target instanceof HTMLElement ? event.target.closest('[data-resource-body-cell="true"]') : null
    if (!cellTarget) {
      if (event.target === tableScrollRef.current && ['ArrowDown', 'Enter'].includes(event.key) && visibleResourceIds.length) {
        event.preventDefault()
        const cell = { key: visibleResourceIds[0], column: RESOURCE_CELL_COLUMNS[0] }
        setCellSelection({ anchor: cell, extent: cell })
        focusResourceCell(cell)
      }
      return
    }
    const cell = { key: cellTarget.dataset.resourceKey, column: cellTarget.dataset.resourceColumn }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' && rateSelection && selectionBounds.bottom > selectionBounds.top) {
      event.preventDefault()
      fillSelectedRatesDown()
      return
    }
    if (event.key === 'Escape') { event.preventDefault(); setCellSelection(null); return }
    if (event.key === 'Enter' || event.key === 'F2') {
      if (cell.column === 'resource') { event.preventDefault(); const resource = resourceByKey.get(cell.key); if (resource) beginRename(resource) }
      if (cell.column === 'category') { event.preventDefault(); setEditingCategoryKey(cell.key) }
      if (cell.column === 'rate') { event.preventDefault(); const resource = resourceByKey.get(cell.key); if (resource) beginRateEdit(resource) }
      return
    }
    if (cell.column === 'rate' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.nativeEvent.isComposing && event.key.length === 1 && !rateSaveRef.current) {
      event.preventDefault()
      const resource = resourceByKey.get(cell.key)
      if (resource) beginRateEdit(resource, event.key)
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const nextCell = moveResourceCell(visibleResourceIds, cellSelection?.extent ?? cell, event.key, event.shiftKey)
    if (!nextCell) return
    event.preventDefault()
    setCellSelection({ anchor: event.shiftKey && event.key !== 'Tab' && selectionBounds ? cellSelection.anchor : nextCell, extent: nextCell })
    focusResourceCell(nextCell)
    tableScrollRef.current?.querySelector(`[data-resource-body-cell="true"][data-resource-key="${CSS.escape(nextCell.key)}"][data-resource-column="${nextCell.column}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const startCellSelection = (event) => {
    if (event.button !== 0 || !(event.target instanceof HTMLElement) || event.target.closest('button,input,select,textarea,[contenteditable="true"],.resource-rate-editor,.resource-fill-handle')) return
    const cellTarget = event.target.closest('[data-resource-body-cell="true"]')
    if (!cellTarget) return
    event.preventDefault()
    window.getSelection()?.removeAllRanges()
    const cell = { key: cellTarget.dataset.resourceKey, column: cellTarget.dataset.resourceColumn }
    setCellSelection({ anchor: event.shiftKey && selectionBounds ? cellSelection.anchor : cell, extent: cell })
    cellTarget.focus({ preventScroll: true })
    selectingPointerRef.current = { pointerId: event.pointerId, extent: cell }
  }
  const copySelectedCells = (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,[contenteditable="true"]')) return
    if (!selectionBounds || !selectionSummary.count) return
    if (!(event.target instanceof HTMLElement) || !event.target.closest('[data-resource-body-cell="true"]')) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', selectionSummary.text)
  }
  const copyVisibleResources = async () => {
    if (!filteredResources.length || copyingResources) return
    const text = buildResourceTableClipboardText(filteredResources, resourceColumns, effectiveCategories, categoryDefinitions)
    setCopyingResources(true)
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      else {
        const textarea = document.createElement('textarea')
        const previousFocus = document.activeElement
        textarea.value = text
        textarea.readOnly = true
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.append(textarea)
        try {
          textarea.select()
          if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable in this browser.')
        } finally {
          textarea.remove()
          if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true })
        }
      }
      notify(`Copied ${filteredResources.length} resource row${filteredResources.length === 1 ? '' : 's'} for Excel.`)
    } catch (error) {
      notify(`Could not copy resources: ${error instanceof Error ? error.message : 'Clipboard access is unavailable.'}`, 'error')
    } finally { setCopyingResources(false) }
  }
  const cellProps = (resource, rowIndex, column, baseClass = '') => {
    const selected = resourceCellIsSelected(selectionBounds, rowIndex, RESOURCE_CELL_COLUMNS.indexOf(column))
    const active = cellSelection?.extent.key === resource.key && cellSelection.extent.column === column
    return {
      role: 'gridcell', tabIndex: active || !selectionBounds && rowIndex === 0 && column === 'resource' ? 0 : -1,
      'aria-selected': selected, 'data-resource-body-cell': 'true',
      'data-resource-key': resource.key, 'data-resource-column': column,
      className: `${baseClass}${selected ? ' is-resource-selected' : ''}${active ? ' is-resource-active' : ''}`.trim(),
      onFocus: (event) => {
        if (event.target !== event.currentTarget) return
        setCellSelection((current) => current ?? { anchor: { key: resource.key, column }, extent: { key: resource.key, column } })
      },
      onDoubleClick: (event) => {
        if (event.target instanceof HTMLElement && event.target.closest('button,input,select,textarea,.resource-rate-editor')) return
        if (column === 'resource') beginRename(resource)
        if (column === 'category') setEditingCategoryKey(resource.key)
        if (column === 'rate') beginRateEdit(resource)
      },
      onPaste: column === 'category' ? (event) => {
        if (event.target instanceof HTMLElement && event.target.closest('input,select,textarea')) return
        pasteCategories(event, resource.key)
      } : undefined,
    }
  }

  if (reportSnapshot?.projectId === project.id) return <ResourceCostReport
    report={reportSnapshot.report}
    projectName={reportSnapshot.projectName}
    reportDate={reportSnapshot.date}
    preferences={reportSnapshot.preferences}
    onClose={() => setReportSnapshot(null)}
  />

  return <div className="page-wrap resources-page">
    <header className="page-heading resources-heading">
      <div><p className="eyebrow">PROJECT WORKSPACE</p><h1>Resources</h1><p className="subtitle">{project.name} · Aggregated from all Cost Load sheets.</p></div>
      <div className="resources-heading-actions"><button type="button" className="secondary-button" onClick={() => setReportSnapshot({ projectId: project.id, projectName: project.name, date: new Date().toISOString(), preferences: { ...preferences }, report: buildResourceCostReport(resources, effectiveCategories, categoryDefinitions) })}>Create PDF report</button><button type="button" className="secondary-button" onClick={() => setScenarioDialogOpen(true)}>What-if scenarios</button><Link className="secondary-button" to={projectRoutePath(project)}>Open Cost Load</Link></div>
    </header>
    <PricingFactors key={project.id} project={project} />
    {(!scenarioStorageSaved || scenarioLoadError || !scenarioStorageCanSave || !decisionStorageSaved || !decisionStorageCanSave) && !scenarioDialogOpen && <p className="resource-scenario-alert" role="alert">Scenario or decision storage needs attention. Open What-if scenarios to review the error or recover your saved data.</p>}
    {renamePreview && <Modal title="Merge resources" onClose={() => { if (!savingRename) closeRename() }}>
      <form onSubmit={(event) => { event.preventDefault(); if (mergeChoicesComplete && scenarioChoicesComplete) void commitRename(renamePreview, { category: renameCategoryChoice, scenarios: renameScenarioChoices }) }}>
        <div className="modal-body resource-merge-dialog">
          <p>Merge <strong>{renamePreview.sourceName}</strong> into <strong>{renamePreview.targetName}</strong> ({renamePreview.unit || 'no unit'})? This renames {renamePreview.rowCount} rows across {renamePreview.sheetCount} worksheets and {renamePreview.unassignedCount} Unassigned rows. Existing rates on each row will stay unchanged; the result may show multiple rates.</p>
          {renamePreview.categoryConflict && <fieldset><legend>Category</legend><label><input type="radio" name="merge-category" value="target" checked={renameCategoryChoice === 'target'} onChange={() => setRenameCategoryChoice('target')} /> Keep existing: {resourceCategoryLabel(renamePreview.targetCategory, categoryDefinitions)}</label><label><input type="radio" name="merge-category" value="source" checked={renameCategoryChoice === 'source'} onChange={() => setRenameCategoryChoice('source')} /> Use renamed: {resourceCategoryLabel(renamePreview.sourceCategory, categoryDefinitions)}</label></fieldset>}
          {renamePreview.scenarios.filter((scenario) => scenario.conflict).map((scenario) => <fieldset key={scenario.id}><legend>Scenario: {scenario.name}</legend><label><input type="radio" name={`merge-scenario-${scenario.id}`} value="target" checked={renameScenarioChoices[scenario.id] === 'target'} onChange={() => setRenameScenarioChoices((current) => ({ ...current, [scenario.id]: 'target' }))} /> Keep existing: rate {scenario.targetOverride.rate}; {renameQuoteSummary(scenario.targetOverride.quote)}</label><label><input type="radio" name={`merge-scenario-${scenario.id}`} value="source" checked={renameScenarioChoices[scenario.id] === 'source'} onChange={() => setRenameScenarioChoices((current) => ({ ...current, [scenario.id]: 'source' }))} /> Use renamed: rate {scenario.sourceOverride.rate}; {renameQuoteSummary(scenario.sourceOverride.quote)}</label></fieldset>)}
          {renameError && <p role="alert" className="resource-error">{renameError}</p>}
        </div>
        <footer className="modal-actions"><button type="button" className="secondary-button" disabled={savingRename} onClick={closeRename}>Cancel</button><button type="submit" className="primary-button" disabled={savingRename || !mergeChoicesComplete || !scenarioChoicesComplete}>{savingRename ? 'Saving…' : 'Merge resources'}</button></footer>
      </form>
    </Modal>}
    {scenarioDialogOpen && !applyDialogOpen && <Modal title="What-if scenarios" size="wide" initialFocusRef={scenarioSelectRef} onClose={() => setScenarioDialogOpen(false)}>
    <div className="resource-scenario-dialog-body"><section className="resource-scenario-panel" aria-label="What-if scenarios">
      <div className="resource-scenario-heading"><p>Test alternative rates without changing the live estimate. Scenarios are saved with this project and included in backups.</p>
        <div className="resource-scenario-controls"><label htmlFor="resource-scenario-select">Scenario</label><select ref={scenarioSelectRef} id="resource-scenario-select" value={selectedScenarioId ?? ''} disabled={!scenarioEditingReady} onChange={(event) => setSelectedScenarioId(event.target.value || null)}><option value="">Select a scenario</option>{scenarios.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenario.name}</option>)}</select>
        <button type="button" disabled={!scenarioEditingReady} onClick={createScenario}><Plus aria-hidden="true" /> New scenario</button>
        {selectedScenario && <><button type="button" aria-label="Rename scenario" title="Rename" onClick={renameScenario}>Rename</button><button type="button" aria-label="Duplicate scenario" title="Duplicate" onClick={duplicateScenario}><Copy aria-hidden="true" /></button><button type="button" aria-label="Delete scenario" title="Delete" onClick={deleteScenario}><Trash2 aria-hidden="true" /></button></>}</div>
      </div>
      {!scenarioStorageSaved && !scenarioLoadError && scenariosProjectId && <p className="resource-error" role="status">Not saved in this browser. The scenario remains available for this visit.</p>}
      {scenarioStorageUnavailable && <p className="resource-warning" role="status">Browser storage is unavailable. Scenarios remain available for this visit but cannot be saved.</p>}
      {scenarioLoadError && <div className="resource-storage-recovery" role="alert"><span>{scenarioLoadError}</span><button type="button" onClick={resetInvalidScenarioStorage}>Discard unreadable data and start fresh</button></div>}
      {!scenarioStorageSaved && !scenarioLoadError && <div className="resource-storage-recovery" role="alert"><span>Scenario changes could not be saved. Navigation and backup are blocked until you reload or resolve this conflict.</span><button type="button" onClick={reloadScenarioDocument}>Discard edits and reload saved data</button></div>}
      {!scenarioStorageCanSave && !scenarioStorageUnavailable && !scenarioLoadError && <div className="resource-storage-recovery" role="alert"><span>Saved scenario data could not be read and will not be overwritten automatically.</span><button type="button" onClick={resetInvalidScenarioStorage}>Discard unreadable data and start fresh</button></div>}
      {!scenariosProjectId && !scenarioLoadError && <p role="status">Loading saved scenarios before editing is available…</p>}
      {!decisionStorageSaved && <p className="resource-warning" role="status">Decision history is not saved in this browser.</p>}
      {decisionStorageUnavailable && <p className="resource-warning" role="status">Browser storage is unavailable. Decision notes remain available for this visit but cannot be saved.</p>}
      {!decisionStorageCanSave && !decisionStorageUnavailable && !scenarioLoadError && <div className="resource-storage-recovery" role="alert"><span>Saved decision history could not be read and is preserved until you choose an action.</span><button type="button" onClick={resetInvalidDecisionHistory}>Discard unreadable history</button></div>}
      {scenarioNotice && <p className="resource-scenario-notice" role="status">{scenarioNotice}</p>}
      {!preferences?.currencyLabel && Object.values(selectedScenario?.quotes ?? {}).some((quote) => quote.currency?.trim()) && <p className="resource-warning">Project currency not specified; no currency conversion is performed.</p>}
      {selectedScenario ? <>
        <div className="resource-scenario-subhead"><h3>{selectedScenario.name}</h3><span>Draft · live rates are unchanged until applied</span></div>
        <div className="resource-scenario-add"><label htmlFor="scenario-resource-select">Add resource override</label><select id="scenario-resource-select" value={newOverrideKey} onChange={(event) => setNewOverrideKey(event.target.value)}><option value="">Choose a resource</option>{resources.filter((resource) => !Object.hasOwn(selectedScenario.rates, resource.key)).map((resource) => <option key={resource.key} value={resource.key}>{resource.name}{resource.unit ? ` · ${resource.unit}` : ''}</option>)}</select><button type="button" onClick={addScenarioOverride} disabled={!newOverrideKey}><Plus aria-hidden="true" /> Add</button></div>
        {Object.keys(selectedScenario.rates).length > 0 ? <div className="resource-scenario-table-wrap"><table className="resource-scenario-table"><thead><tr><th>Resource</th><th>Current rate</th><th>Scenario rate</th><th>Comparable impact</th><th><span className="sr-only">Remove override</span></th></tr></thead><tbody>{Object.entries(selectedScenario.rates).map(([key, text]) => {
          const resource = resourceByKey.get(key)
          const item = scenarioPreview.items.find((entry) => entry.key === key)
          const error = scenarioPreview.errors[key]
          const quote = selectedScenario.quotes?.[key] ?? { supplier: '', quoteReference: '', quoteDate: '', validUntil: '', currency: '', note: '' }
          const quoteStatus = validateScenarioQuote(quote, { projectCurrency: preferences?.currencyLabel ?? '' })
          const updateQuote = (field, value) => updateScenario((scenario) => ({ ...scenario, quotes: { ...(scenario.quotes ?? {}), [key]: { ...(scenario.quotes?.[key] ?? quote), [field]: value } } }))
          return <tr key={key}><th scope="row">{resource ? `${resource.name}${resource.unit ? ` · ${resource.unit}` : ''}` : 'Resource no longer exists'}</th><td>{item?.currentRates.length === 1 ? shownNumber(item.currentRates[0], preferences?.costDecimals) : item?.currentRates.length ? 'Multiple rates' : '—'}</td><td><input aria-label={`Scenario rate for ${resource?.name ?? 'removed resource'}`} inputMode="text" value={text} aria-invalid={Boolean(error)} onChange={(event) => updateScenario((scenario) => ({ ...scenario, rates: { ...scenario.rates, [key]: event.target.value } }))} />{error && <small className="resource-error" role="alert">{error}</small>}<details className="scenario-quote-details"><summary>Supplier quote details{quoteStatus.expired ? <strong className="scenario-expired-label">Expired</strong> : null}{quoteStatus.currencyMismatch ? <strong className="scenario-expired-label">Currency mismatch</strong> : null}</summary><div className="scenario-quote-grid"><label>Supplier<input maxLength={100} value={quote.supplier} onChange={(event) => updateQuote('supplier', event.target.value)} /></label><label>Quote reference<input maxLength={100} value={quote.quoteReference} onChange={(event) => updateQuote('quoteReference', event.target.value)} /></label><label>Quote date<input type="date" value={quote.quoteDate} onChange={(event) => updateQuote('quoteDate', event.target.value)} /></label><label>Valid until<input type="date" value={quote.validUntil} aria-invalid={Boolean(quoteStatus.errors.validUntil)} onChange={(event) => updateQuote('validUntil', event.target.value)} /></label><label>Quote currency<input maxLength={12} value={quote.currency} onChange={(event) => updateQuote('currency', event.target.value)} /></label><label>Note<input maxLength={500} value={quote.note} onChange={(event) => updateQuote('note', event.target.value)} /></label></div>{quoteStatus.expired && <small className="resource-warning">This quote is expired; explicit acknowledgement is required to apply.</small>}{quoteStatus.currencyMismatch && <small className="resource-error" role="alert">Enter a rate in the project currency ({preferences?.currencyLabel}); FX conversion is not performed.</small>}{Object.entries(quoteStatus.errors).map(([field, message]) => <small key={field} className="resource-error" role="alert">{field}: {message}</small>)}</details></td><td>{item ? shownCost(item.impact) : '—'}{item?.newlyPricedRows > 0 && <small>{item.newlyPricedRows} newly priced row(s): {shownCost(item.newlyPricedCost)}</small>}{item?.incompleteRows > 0 && <small>{item.incompleteRows} incomplete row(s) excluded</small>}</td><td><button type="button" aria-label={`Remove ${resource?.name ?? 'resource'} override`} onClick={() => updateScenario((scenario) => { const nextRates = { ...scenario.rates }; const nextQuotes = { ...(scenario.quotes ?? {}) }; delete nextRates[key]; delete nextQuotes[key]; return { ...scenario, rates: nextRates, quotes: nextQuotes } })}><X aria-hidden="true" /></button></td></tr>
        })}</tbody></table></div> : <p className="resource-scenario-empty">Add resource overrides to preview the cost impact.</p>}
        <div className="scenario-planning-adjustments"><h4>Planning-only adjustments</h4><p>These amounts are not applied to Cost Load rates.</p><label>Escalation %<input type="number" min="0" max="100" step="0.01" value={selectedScenario.escalationPercent ?? 0} aria-invalid={Boolean(scenarioPlanning?.error)} onChange={(event) => updateScenario((scenario) => ({ ...scenario, escalationPercent: event.target.value === '' ? 0 : Number(event.target.value) }))} /></label><label>Contingency %<input type="number" min="0" max="100" step="0.01" value={selectedScenario.contingencyPercent ?? 0} aria-invalid={Boolean(scenarioPlanning?.error)} onChange={(event) => updateScenario((scenario) => ({ ...scenario, contingencyPercent: event.target.value === '' ? 0 : Number(event.target.value) }))} /></label>
          {scenarioPlanning?.error ? <small className="resource-error" role="alert">{scenarioPlanning.error}</small> : <div className="scenario-planning-values"><span>Escalation <strong>{shownCost(scenarioPlanning.escalationAmount)}</strong></span><span>After escalation <strong>{shownCost(scenarioPlanning.escalatedSubtotal)}</strong></span><span>Contingency <strong>{shownCost(scenarioPlanning.contingencyAmount)}</strong></span><span>{scenarioPreview.incompleteRows ? 'Planning subtotal on known costs' : 'Planning subtotal'} <strong>{shownCost(scenarioPlanning.planningSubtotal)}</strong></span></div>}
        </div>
        <div className="resource-scenario-totals"><span>Current known cost <strong>{shownCost(scenarioPreview.currentKnownCost)}</strong></span><span>Projected known cost <strong>{shownCost(scenarioPreview.projectedKnownCost)}</strong></span><span>Comparable change <strong>{shownCost(scenarioPreview.comparableImpact)}</strong></span><span>Newly priced cost <strong>{shownCost(scenarioPreview.newlyPricedCost)}</strong></span><span>Incomplete project rows <strong>{scenarioPreview.incompleteRows} / {scenarioPreview.projectRows}</strong></span></div>
        {scenarioPreview.incompleteRows > 0 && <p className="resource-warning">Known-cost subtotals exclude rows with incomplete costs; they are not full project totals.</p>}
        <button type="button" className="primary-button" onClick={beginApplyScenario} disabled={!scenarioPreview.items.length || Object.keys(scenarioPreview.errors).length > 0 || Boolean(scenarioPlanning?.error)}>Apply scenario</button>
      </> : <p className="resource-scenario-empty">Create or select a scenario to compare alternative resource rates.</p>}
      <ScenarioComparison scenarios={scenarios} selectedIds={compareScenarioIds} previews={comparisonPreviews} activeScenarioId={selectedScenarioId} onToggle={toggleScenarioComparison} shownCost={shownCost} shownRate={(value) => shownNumber(value, preferences?.costDecimals)} />
      <ScenarioDecisionHistory records={scenarioDecisionRecords} shownCost={shownCost} />
      <p className="scenario-local-disclaimer">Scenario drafts and decision notes are saved with this project and included in project backups.</p>
    </section></div></Modal>}
    <div className="resources-table-toolbar">
      <span>{filteredResources.length.toLocaleString()} <span className="resource-count-total">of {resources.length.toLocaleString()} resources</span></span>
      <div className="resource-table-actions">
        {selectedResourceKeys.length > 0 && <div className="resource-bulk-controls"><span>{selectedResourceKeys.length} selected</span><select aria-label="Assign category to selected resources" value={bulkCategory} disabled={savingCategory} onChange={(event) => setBulkCategory(event.target.value)}><option value="">Assign category…</option>{availableCategories.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select><button type="button" disabled={!bulkCategory || savingCategory} onClick={async () => { if (await assignCategories(selectedResourceKeys.map((key) => ({ key, category: bulkCategory })))) setBulkCategory('') }}>Apply</button></div>}
        {activeFilterCount > 0 && <button type="button" onClick={clearAllFilters}>Clear all filters</button>}
        {filteredResources.length > 0 && tableScroll.overflow && <div className="resource-table-scroll-controls" aria-label="Scroll resource table"><button type="button" aria-label="Scroll table left" title="Scroll table left" disabled={tableScroll.atStart} onClick={() => scrollTable(-1)}><ArrowLeft aria-hidden="true" /></button><button type="button" aria-label="Scroll table right" title="Scroll table right" disabled={tableScroll.atEnd} onClick={() => scrollTable(1)}><ArrowRight aria-hidden="true" /></button></div>}
        <button type="button" className="resource-copy-button" disabled={!filteredResources.length || copyingResources} onClick={() => void copyVisibleResources()}><Copy aria-hidden="true" /> {copyingResources ? 'Copying…' : 'Copy to Excel'}</button>
        {resources.length > 0 && <button type="button" aria-expanded={tableHelpOpen} aria-controls="resource-table-instructions" onClick={() => setTableHelpOpen((open) => !open)}>Table help</button>}
        <button type="button" className="resource-new-category" onClick={() => { setNewCategoryName(''); setNewCategoryError(''); setCategoryDialogOpen(true) }}><Plus aria-hidden="true" /> New category</button>
      </div>
    </div>
    {resources.length > 0 && <p id="resource-table-instructions" className="resource-table-instructions" hidden={!tableHelpOpen}>Click or drag to select cells. Shift-click or Shift+arrows extends a selection; arrows and Tab move between cells. Ctrl/Cmd+C copies the selection to Excel. Click a resource name, or press Enter/F2 on its cell, to rename all matching rows; Enter or clicking away saves, Escape cancels, and merging with an existing resource requires confirmation. Type to replace a selected Rate, or double-click/press Enter or F2 to edit it; Enter saves and Escape cancels. Drag the Rate selection’s bottom-right corner up or down to repeat rates into visible rows. Select Rate cells and press Ctrl/Cmd+D to fill downward from the top cell. Each rate changes all matching Cost Load rows. Paste category names into a focused Category cell to fill visible rows.</p>}
    {!resources.length ? <section className="resources-empty"><h2>No resources yet</h2><p>Add named resources in Cost Load and they will appear here automatically.</p><Link className="primary-button" to={projectRoutePath(project)}>Go to Cost Load</Link></section>
      : <>
          {savingCategory && <p className="resource-save-status" role="status">Saving category assignments…</p>}
         {categoryError && <p className="resource-error" role="alert">{categoryError}</p>}
        {filteredResources.length === 0 ? <div className="resources-no-results">No matching resources. <button type="button" onClick={clearAllFilters}>Clear filters</button></div>
           : <><div className="resources-table-scroll" ref={tableScrollRef} tabIndex={0} role="region" aria-label="Resource table, scroll horizontally for more columns" onKeyDown={onResourceTableKeyDown}><table className="resources-table" role="grid" aria-multiselectable="true" onPointerDown={startCellSelection} onCopy={copySelectedCells}>
             <colgroup>{columnPercentages.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
            <thead><tr>{resourceColumns.map((column) => {
              const key = column.key
              const isFiltered = Boolean(filters[key] && (filters[key].search || filters[key].condition || filters[key].selected !== null))
              const sorted = sort?.col === column.index
              const sortIcon = sorted ? sort.direction === 'asc' ? <ArrowUpAZ aria-hidden="true" /> : <ArrowDownAZ aria-hidden="true" /> : <Filter aria-hidden="true" />
              return <th scope="col" key={key} className={isFiltered ? 'has-resource-filter' : ''}>
                 <div className={`resource-header-content${['boqQty', 'rate', 'resourceTotalCost', 'costPercentage'].includes(key) ? ' is-numeric' : ''}`}>
                   {key === 'resource' && <input type="checkbox" aria-label="Select all visible resources" checked={filteredResources.length > 0 && filteredResources.every((resource) => selectedResourceKeys.includes(resource.key))} onChange={(event) => setSelectedResourceKeys((current) => event.target.checked ? [...new Set([...current.filter((item) => visibleResourceIds.includes(item)), ...visibleResourceIds])] : current.filter((item) => !visibleResourceIds.includes(item)))} />}
                  <span>{column.label}</span>
                  <button type="button" className="resource-filter-button column-filter-trigger" ref={(node) => { filterButtonRefs.current[key] = node }} aria-label={`Filter ${column.label}${isFiltered ? ', filter active' : ''}`} aria-expanded={openFilter === key} title={`Filter ${column.label}`} onClick={() => setOpenFilter((current) => current === key ? null : key)}>{sortIcon}{isFiltered && <i />}</button>
                   <span className="resource-column-resize" role="separator" aria-label={`Resize ${column.label} column`} aria-orientation="vertical" aria-valuemin={COLUMN_WIDTH_MIN} aria-valuemax={COLUMN_WIDTH_MAX} aria-valuenow={columnWidths[resourceColumns.indexOf(column)]} tabIndex={0} onPointerDown={(event) => beginResize(event, resourceColumns.indexOf(column))} onKeyDown={(event) => resizeByKeyboard(event, resourceColumns.indexOf(column))} onDoubleClick={() => resetColumnWidth(resourceColumns.indexOf(column))} />
                </div>
              </th>
             })}</tr></thead>
             <tbody>{filteredResources.map((resource, rowIndex) => {
              const isEditing = editingKey === resource.key
              return <tr key={resource.key}>
                  <td {...cellProps(resource, rowIndex, 'resource', 'resource-name-cell')} title={`${resource.lineCount} Cost Load lines`}>
                    <div className="resource-name-content">
                      <input type="checkbox" aria-label={`Select ${resource.name} ${resource.unit}`} checked={selectedResourceKeys.includes(resource.key)} onChange={(event) => setSelectedResourceKeys((current) => event.target.checked ? [...new Set([...current, resource.key])] : current.filter((key) => key !== resource.key))} />
                      {renaming?.projectId === project.id && renaming.key === resource.key ? <span className="resource-name-editor"><input autoFocus aria-label={`New name for ${resource.name}`} maxLength={500} value={renameDraft} aria-invalid={Boolean(renameError)} onChange={(event) => { setRenameDraft(event.target.value); setRenameError('') }} onBlur={() => { if (!cancelRenameBlurRef.current) requestRename() }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } else if (event.key === 'Escape') { event.preventDefault(); cancelRenameBlurRef.current = true; closeRename(); requestAnimationFrame(() => focusResourceCell({ key: resource.key, column: 'resource' })) } }} />{renameError && !renamePreview && <small className="resource-error" role="alert">{renameError}</small>}</span> : <button type="button" tabIndex={-1} className="resource-name-button" disabled={!canRename} title={`${resource.name} — ${project.costRevisionState === 'released' ? 'Start a new revision before renaming resources.' : !scenarioEditingReady ? 'Wait for saved scenarios to load before renaming.' : 'Rename resource'}`} onClick={() => beginRename(resource)}>{resource.name}</button>}
                      <small>{resource.lineCount}</small>
                    </div>
                  </td>
                   <td {...cellProps(resource, rowIndex, 'category')}>{editingCategoryKey === resource.key ? <select autoFocus className="resource-category-cell" aria-label={`Category for ${resource.name} ${resource.unit}`} value={project.resourceCategories?.[resource.key] ?? 'uncategorized'} disabled={savingCategory} onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setEditingCategoryKey(null); requestAnimationFrame(() => focusResourceCell({ key: resource.key, column: 'category' })) } }} onChange={async (event) => { const success = await assignCategories([{ key: resource.key, category: event.target.value }]); if (success) { setEditingCategoryKey(null); requestAnimationFrame(() => focusResourceCell({ key: resource.key, column: 'category' })) } }}>{availableCategories.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select> : <button type="button" tabIndex={-1} className="resource-category-cell" aria-label={`Category for ${resource.name} ${resource.unit}`}>
                      <span className="resource-category-label" title={resourceCategoryLabel(effectiveCategories[resource.key], categoryDefinitions)}>{resourceCategoryLabel(effectiveCategories[resource.key], categoryDefinitions)}</span>
                     {project.resourcePricing?.external?.[resource.key] ? <span className="external-badge" title="External Works pricing takes priority">EXT</span>
                       : ambiguous.has(resource.key) ? <span className="category-indicator review" title="Matches both categories. Standard wastage applies until you assign a category.">Review</span>
                         : !project.resourceCategories?.[resource.key] && effectiveCategories[resource.key] !== 'uncategorized' && <span className="category-indicator" title="Detected from resource name">AUTO</span>}
                   </button>}</td>
                 <td {...cellProps(resource, rowIndex, 'unit')}>{resource.unit || <span className="resource-muted">—</span>}</td>
                 <td {...cellProps(resource, rowIndex, 'boqQty', 'resource-number-cell')} title={resource.incompleteQuantityLines ? `${resource.incompleteQuantityLines} line(s) missing CQBI, CR, or BOQ Quantity` : 'All lines have quantity inputs'}>{shownNumber(resource.quantity)}{resource.incompleteQuantityLines > 0 && <span className="resource-inline-warning" aria-label={`${resource.incompleteQuantityLines} incomplete quantity lines`}>!</span>}</td>
                 <td {...cellProps(resource, rowIndex, 'rate', `resource-number-cell${fillPreview && rowIndex >= fillPreview.top && rowIndex <= fillPreview.bottom ? ' resource-fill-preview' : ''}`)} aria-label={`Rate for ${resource.name} ${resource.unit}`}>
                      {isEditing ? <div className="resource-rate-editor" onPointerDown={(event) => { if (event.target instanceof HTMLElement && event.target.closest('button')) event.preventDefault() }}><input autoFocus data-resource-column="rate" data-resource-key={resource.key} aria-label={`Project-wide unit rate for ${resource.name} ${resource.unit}`} inputMode="text" value={rateText(resource)} aria-invalid={Boolean(errors[resource.key])} onChange={(event) => { setDrafts((current) => ({ ...current, [resource.key]: event.target.value })); setErrors((current) => ({ ...current, [resource.key]: '' })) }} onBlur={() => { if (editingKey === resource.key && !rateSaveRef.current && !errors[resource.key]) void updateRate(resource) }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void updateRate(resource) } if (event.key === 'Escape') { event.preventDefault(); cancelRateEdit(resource) } }} /><button type="button" disabled={savingRates} aria-label={`Apply rate to all ${resource.lineCount} matching rows`} title={`Apply rate to all ${resource.lineCount} matching rows`} onClick={() => void updateRate(resource)}><Check /></button><button type="button" disabled={savingRates} aria-label="Cancel rate edit" title="Cancel" onClick={() => cancelRateEdit(resource)}><X /></button>{resource.rates.length > 0 && <button type="button" disabled={savingRates} className="resource-editor-clear" aria-label={`Clear rate for all ${resource.lineCount} matching rows`} title={`Clear rate for all ${resource.lineCount} matching rows`} onClick={() => void clearRate(resource)}>Clear all</button>}<small className="resource-rate-scope">Applies to all {resource.lineCount} matching rows across {new Set(resource.references.map((reference) => reference.sheetId)).size} worksheets (same resource and unit).</small>{errors[resource.key] && <span className="resource-error" role="alert">{errors[resource.key]}</span>}</div>
                         : <span className={`resource-rate-cell${resource.rateStatus === 'multiple' ? ' is-multiple' : ''}`} title={resource.rateStatus === 'multiple' ? `${rateStatusText(resource)}. Select and type to replace this rate, or double-click to edit it.` : 'Select and type to replace this rate; double-click to edit the existing value.'}>{resource.rateStatus === 'consistent' ? shownNumber(resource.rate, preferences?.costDecimals) : resource.rateStatus === 'multiple' ? <span className="resource-multiple-values">Multiple rates</span> : <span className="resource-muted">—</span>}</span>}
                     {rateFillCorner === resource.key && !isEditing && !savingRates && <button type="button" className="resource-fill-handle" aria-label="Drag to fill selected rates up or down; Ctrl or Command plus D fills a selected range downward" title="Drag to fill rates; select a Rate range and press Ctrl/Cmd+D to fill down" onPointerDown={beginRateFill} onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') { event.preventDefault(); event.stopPropagation(); fillSelectedRatesDown() } }} onClick={(event) => event.stopPropagation()} />}
                  </td>
                 <td {...cellProps(resource, rowIndex, 'resourceTotalCost', 'resource-number-cell resource-cost-cell')} title={resource.incompleteCostLines ? `${resource.incompleteCostLines} line(s) missing a calculable total cost` : 'Total cost across all matching Cost Load lines'}>{shownCost(resource.totalCost)}{resource.incompleteCostLines > 0 && <span className="resource-inline-warning" aria-label={`${resource.incompleteCostLines} incomplete cost lines`}>!</span>}</td>
                 <td {...cellProps(resource, rowIndex, 'costPercentage', 'resource-number-cell')}>{resource.costPercentage === null ? '—' : `${shownNumber(resource.costPercentage, 2)}%`}</td>
                 <td {...cellProps(resource, rowIndex, 'remark', 'resource-status-cell')}><span className={`resource-status resource-status-${resource.rateStatus}`} title={rateStatusText(resource)}>{resourceRateStatusLabel(resource.rateStatus)}</span>{resource.rateStatus === 'multiple' && resource.blankRateLines > 0 && <span className="resource-status resource-status-warning" title={`${resource.blankRateLines} matching row(s) are missing a rate`}>{resource.blankRateLines} missing</span>}{resource.incompleteQuantityLines > 0 && <span className="resource-status resource-status-warning" title={`${resource.incompleteQuantityLines} quantity line(s) incomplete`}>Qty partial</span>}</td>
              </tr>
            })}</tbody>
           </table></div><div className="resource-selection-bar" role="status" title="Sum combines selected quantities, rates, costs, and percentages without converting units."><span>{selectionSummary.count.toLocaleString()} {selectionSummary.count === 1 ? 'cell' : 'cells'} selected</span><span>Sum: <strong>{selectionSummary.numericCount ? shownNumber(selectionSummary.sum, preferences?.costDecimals) : '—'}</strong></span></div></>}
      </>}
    {categoryDialogOpen && <Modal title="New resource category" initialFocusRef={newCategoryInputRef} onClose={() => { if (!savingCategory) setCategoryDialogOpen(false) }}>
      <form onSubmit={(event) => void saveNewCategory(event)}>
        <div className="modal-body resource-category-form"><label htmlFor="new-resource-category">Category name</label><input ref={newCategoryInputRef} id="new-resource-category" maxLength={40} value={newCategoryName} aria-invalid={Boolean(newCategoryError)} aria-describedby={newCategoryError ? 'new-resource-category-error' : undefined} onChange={(event) => { setNewCategoryName(event.target.value); setNewCategoryError('') }} placeholder="e.g. Equipment" />{newCategoryError && <p id="new-resource-category-error" role="alert" className="resource-warning">{newCategoryError}</p>}</div>
        <footer className="modal-actions"><button type="button" className="secondary-button" disabled={savingCategory} onClick={() => setCategoryDialogOpen(false)}>Cancel</button><button type="submit" className="primary-button" disabled={savingCategory}>{savingCategory ? 'Saving…' : 'Create category'}</button></footer>
      </form>
    </Modal>}
    {applyDialogOpen && applyConfirmation && <Modal title="Confirm scenario application" onClose={() => { setApplyDialogOpen(false); setApplyConfirmation(null); setApplyError(''); setScenarioDialogOpen(true) }}>
      <form onSubmit={(event) => { event.preventDefault(); applyScenario() }}>
        <div className="modal-body scenario-apply-body"><p>Apply <strong>{applyConfirmation.changedItems.length}</strong> resource-rate changes across <strong>{applyConfirmation.affectedRows}</strong> matching rows ({applyConfirmation.worksheetCount} worksheets, {applyConfirmation.changedItems.reduce((sum, item) => sum + item.unassignedRowCount, 0)} unassigned rows)?</p>
          <p>Comparable cost change: <strong>{shownCost(applyConfirmation.preview.comparableImpact)}</strong>. Newly priced: {shownCost(applyConfirmation.preview.newlyPricedCost)} across {applyConfirmation.preview.items.reduce((sum, item) => sum + item.newlyPricedRows, 0)} row(s). Incomplete rows: {applyConfirmation.preview.incompleteRows}.</p>
          {applyConfirmation.preview.incompleteRows > 0 && <p className="resource-warning">Known-cost subtotals are not full project totals.</p>}
          {(applyConfirmation.planning?.escalationAmount || applyConfirmation.planning?.contingencyAmount) ? <p>Planning-only adjustments (not applied to Cost Load): escalation {shownCost(applyConfirmation.planning.escalationAmount)}, contingency {shownCost(applyConfirmation.planning.contingencyAmount)}.</p> : null}
          <p>Applying updates rates only. Escalation and contingency remain planning assumptions.</p>
          {confirmationHasExpiredQuote && <label className="scenario-expired-ack"><input type="checkbox" checked={expiredQuoteAcknowledged} onChange={(event) => setExpiredQuoteAcknowledged(event.target.checked)} /> I acknowledge one or more supplier quotes have expired.</label>}
          <label className="scenario-reason-label">Decision reason (required)<textarea autoFocus rows={3} maxLength={500} value={scenarioDecisionReason} aria-invalid={!scenarioDecisionReason.trim()} onChange={(event) => setScenarioDecisionReason(event.target.value)} placeholder="Why is this scenario being selected?" /></label>
          <small>{scenarioDecisionReason.trim().length}/500 characters · local decision note, not a permanent audit trail.</small>
          {applyError && <p className="scenario-apply-error" role="alert">{applyError}</p>}
        </div>
        <footer className="modal-actions"><button className="secondary-button" type="button" onClick={() => { setApplyDialogOpen(false); setApplyConfirmation(null); setApplyError(''); setScenarioDialogOpen(true) }}>Cancel</button><button className="primary-button" type="submit" disabled={!scenarioDecisionReason.trim() || scenarioDecisionReason.trim().length > 500 || (confirmationHasExpiredQuote && !expiredQuoteAcknowledged)}>Apply scenario</button></footer>
      </form>
    </Modal>}
    {openFilter && <FilterMenu
      key={openFilter}
      column={resourceColumns.find((column) => column.key === openFilter)}
      rows={resourceFilterRows}
      filters={filters}
      currentFilter={filters[openFilter] ?? { ...DEFAULT_FILTER }}
       sortDirection={sort?.key === openFilter || (sort?.key === undefined && sort?.col === resourceColumns.find((column) => column.key === openFilter)?.index) ? sort.direction : null}
      hasSort={Boolean(sort)}
        onApply={(next) => { const nextFilters = { ...filters, [openFilter]: next }; setFilters(nextFilters); const active = Object.values(nextFilters).some((filter) => filter && (filter.search || filter.condition || filter.selected !== null)); setResourceSnapshot(active ? { projectId: project.id, ids: projectVisibleRowIds(resourceFilterRows, nextFilters, sort) } : null); setOpenFilter(null) }}
        onClear={() => { const nextFilters = { ...filters, [openFilter]: { ...DEFAULT_FILTER } }; setFilters(nextFilters); const active = Object.values(nextFilters).some((filter) => filter && (filter.search || filter.condition || filter.selected !== null)); setResourceSnapshot(active ? { projectId: project.id, ids: projectVisibleRowIds(resourceFilterRows, nextFilters, sort) } : null); setOpenFilter(null) }}
         onSort={(direction) => { const column = resourceColumns.find((item) => item.key === openFilter); const nextSort = direction ? { col: column.index, ...(column.index >= COLUMN_DEFINITIONS.length ? { key: column.key } : {}), direction } : null; setSort(nextSort); if (filteredResourceIds !== null) setResourceSnapshot({ projectId: project.id, ids: sortVisibleRowIds(resourceFilterRows, filteredResourceIds, nextSort, (row) => getProjectionValue(row, column.key)) }); setOpenFilter(null) }}
      onClose={() => setOpenFilter(null)}
      triggerElement={filterButtonRefs.current[openFilter]}
    />}
  </div>
}
