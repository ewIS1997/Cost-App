import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { closestCenter, DndContext, KeyboardSensor, pointerWithin, PointerSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Filter } from 'lucide-react'
import { DEFAULT_FILTER } from '../domain/constants.js'
import { Modal } from '../components/Modal.jsx'
import { formatNumber } from '../domain/calculations.js'
import { formatCostSheetHalfNumber } from '../domain/costSheetFormatting.js'
import { formatCostSheetAdjustmentValue, validateCostSheetAdjustments } from '../domain/costSheet.js'
import { usePricing } from '../features/pricing/pricingContext.js'
import { costSheetScope, costSheetData, manualProjectBases } from '../domain/costSheetScope.js'
import { CostSheetWorksheetSelector } from '../features/cost-sheet/CostSheetWorksheetSelector.jsx'
import { labourTables } from '../domain/costSheetReportRows.js'
import { createCostSheetSaveQueue } from '../domain/costSheetSaveQueue.js'
import { parseNumeric } from '../domain/normalization.js'
import { projectRoutePath } from '../domain/projectRoutes.js'
import { addCostSheetGroupMember, COST_SHEET_GROUP_NAME_LIMIT, mergeCostSheetFabrications, mergeCostSheetMaterials, normalizeCostSheetPresentation, removeCostSheetGroupMember, reorderCostSheetFabricationRows, reorderCostSheetMaterialRows, reorderVisibleCostSheetRows, renameCostSheetFabricationGroup, renameCostSheetMaterialGroup, unmergeCostSheetFabricationGroup, unmergeCostSheetMaterialGroup } from '../domain/costSheetPresentation.js'
import { buildCostSheetBoqIndex } from '../domain/costSheetBoqIndex.js'
import { getReportingOverride, removeReportingOverride, resetCostSheetReporting } from '../domain/costSheetReportingSettings.js'
import { switchCostSheetMode } from '../domain/costSheetSessionView.js'
import { useCostSheetReporting } from '../features/cost-sheet/useCostSheetReporting.js'
import { CostSheetReportingDialog } from '../features/cost-sheet/CostSheetReportingDialog.jsx'
import { CostSheetViewToggle } from '../features/cost-sheet/CostSheetViewToggle.jsx'
import { COST_SHEET_FILTER_COLUMNS, costSheetAvailableRows, costSheetFilterIsActive, getCostSheetFilterValue, validateCostSheetFilter } from '../domain/costSheetFilters.js'
import { FilterMenu } from '../features/filtering/FilterMenu.jsx'
import { readCostSheetViewPosition, writeCostSheetViewPosition } from '../domain/costSheetViewPosition.js'
import { costSheetDisplayRows, emptyCostSheetSessionView, readCostSheetSessionView, reconcileCostSheetSelection, selectableCostSheetResourceKeys, writeCostSheetSessionView } from '../domain/costSheetSessionView.js'
import { buildCostSheetPdfReport } from '../domain/costSheetPdfReport.js'
import { buildCostSheetClipboardText } from '../domain/costSheetClipboard.js'
import { copyCostSheetText } from '../features/cost-sheet/copyCostSheetText.js'
import { CostSheetGroupMenu } from '../features/cost-sheet/CostSheetGroupMenu.jsx'
import { costSheetGroupDropTarget, costSheetRowAtPoint } from '../features/cost-sheet/costSheetDropTarget.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { useUiStore } from '../stores/uiStore.js'

const FIELDS = [
  { key: 'wastage', label: 'Wastage', formula: 'Eligible materials and other resources × rate' },
  { key: 'transportation', label: 'Transportation', formula: 'Adjusted internal cost × rate' },
  { key: 'overheads', label: 'Head Office / Overhead', formula: 'Adjusted internal cost × rate, excluding transportation' },
  { key: 'profit', label: 'Profit Margin', formula: 'Internal cost before profit ÷ (1 − margin) − internal cost before profit' },
  { key: 'externalProfit', label: 'External Works Profit Margin', formula: 'External cost ÷ (1 − margin) − external cost' },
]

const costSheetCollisionDetection = (args) => {
  const pointer = pointerWithin(args)
  return pointer.length ? pointer : closestCenter(args)
}

export function CostSheetPage() {
  const projectId = useWorkspaceStore((state) => state.project?.id)
  return <CostSheetPageContent key={projectId ?? 'loading'} />
}

function CostSheetPageContent() {
  const pricing = usePricing()
  const project = useWorkspaceStore((state) => state.project)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const preferences = useUiStore((state) => state.preferences)
  const projectId = project?.id
  const [optimistic, setOptimistic] = useState(null)
  const [draftState, setDraftState] = useState({ projectId: null, updatedAt: null, values: {} })
  const [fieldErrors, setFieldErrors] = useState({})
  const [saveStatus, setSaveStatus] = useState({ status: 'saved', error: '' })
  const [presentationSaveStatus, setPresentationSaveStatus] = useState({ status: 'saved', error: '' })
  const [queue] = useState(() => createCostSheetSaveQueue(
    (id, value) => useWorkspaceStore.getState().setCostSheetAdjustments(id, value), setSaveStatus,
  ))
  const [presentationQueue] = useState(() => createCostSheetSaveQueue(
    (id, value) => useWorkspaceStore.getState().setCostSheetPresentation(id, value), (state) => setPresentationSaveStatus(state),
  ))
  const activeDraftRef = useRef(null)
  const draftValuesRef = useRef({})
  const editedDraftKeysRef = useRef(new Set())
  const latestAdjustmentsRef = useRef(null)
  const localDirtyRef = useRef(false)
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false)
  const [presentationState, setPresentationState] = useState({ projectId: null, value: null })
  const [selectedMaterialState, setSelectedMaterialState] = useState({ projectId: null, keys: [] })
  const [selectedFabricationState, setSelectedFabricationState] = useState({ projectId: null, keys: [] })
  const [groupDialog, setGroupDialog] = useState(null)
  const [groupName, setGroupName] = useState('')
  const [presentationError, setPresentationError] = useState('')
  const [sessionView, setSessionView] = useState(() => {
    try { return readCostSheetSessionView(window.sessionStorage, projectId) }
    catch { return emptyCostSheetSessionView() }
  })
  const [openFilter, setOpenFilter] = useState(null)
  const [pdfState, setPdfState] = useState({ creating: false, error: '' })
  const [copyState, setCopyState] = useState({ copying: false, message: '', error: '' })
  const exportLockRef = useRef(false)
  const copyGenerationRef = useRef(0)
  const [pdfPreview, setPdfPreview] = useState(null)
  const pdfPreviewUrlRef = useRef(null)
  const pdfGenerationRef = useRef(0)
  const [groupMenu, setGroupMenu] = useState(null)
  const [groupDragTarget, setGroupDragTarget] = useState(null)
  const [draggedResource, setDraggedResource] = useState(null)
  const [groupArrival, setGroupArrival] = useState(null)
  const [groupAnnouncement, setGroupAnnouncement] = useState('')
  const arrivalTimerRef = useRef(null)
  const pointerDropRef = useRef(null)
  const saveGenerationRef = useRef(0)
  const commitActiveDraftRef = useRef(() => true)
  const departingProjectRef = useRef(null)

  useEffect(() => () => {
    pdfGenerationRef.current += 1
    copyGenerationRef.current += 1
    if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current)
  }, [])

  const sourceAdjustments = pricing.adjustments
  const adjustments = optimistic?.projectId === projectId ? optimistic.value : sourceAdjustments
  const drafts = draftState.projectId === projectId && draftState.updatedAt === project?.updatedAt ? draftState.values : {}
  const presentation = useMemo(() => presentationState.projectId === projectId && presentationState.value
    ? presentationState.value
    : normalizeCostSheetPresentation(project?.costSheetPresentation), [presentationState, projectId, project?.costSheetPresentation])
  const setPresentation = (value) => setPresentationState({ projectId, value })
  const selectedMaterials = selectedMaterialState.projectId === projectId ? selectedMaterialState.keys : []
  const setSelectedMaterials = (update) => setSelectedMaterialState((current) => ({ projectId, keys: typeof update === 'function' ? update(current.projectId === projectId ? current.keys : []) : update }))
  const selectedFabrications = selectedFabricationState.projectId === projectId ? selectedFabricationState.keys : []
  const setSelectedFabrications = (update) => setSelectedFabricationState((current) => ({ projectId, keys: typeof update === 'function' ? update(current.projectId === projectId ? current.keys : []) : update }))
  const { filters, hideZeroCost, mode = 'engineering' } = sessionView

  useEffect(() => {
    try { writeCostSheetSessionView(window.sessionStorage, projectId, sessionView) }
    catch { /* Storage can be blocked by browser policy. */ }
  }, [projectId, sessionView])

  useEffect(() => {
    if (!localDirtyRef.current) latestAdjustmentsRef.current = adjustments
  }, [adjustments, projectId, project?.updatedAt])

  useEffect(() => {
    const unregister = useWorkspaceStore.getState().registerNavigationGuard(async () => {
      departingProjectRef.current = projectId
      try { writeCostSheetViewPosition(window.sessionStorage, projectId, { pageScrollY: window.scrollY }) }
      catch { /* Session storage is optional. */ }
      const committed = await commitActiveDraftRef.current()
      if (!committed) { departingProjectRef.current = null; return false }
      if (localDirtyRef.current && projectId) {
        const generation = ++saveGenerationRef.current
        try {
          if (queue.getState().status === 'saving') await queue.flush()
          else await queue.enqueue(projectId, latestAdjustmentsRef.current)
          if (generation === saveGenerationRef.current) { localDirtyRef.current = false; setHasUnsavedEdits(false); setOptimistic(null) }
        } catch { departingProjectRef.current = null; return false }
      }
      try {
        await queue.flush()
        await presentationQueue.flush()
        if (localDirtyRef.current) departingProjectRef.current = null
        return !localDirtyRef.current
      } catch { departingProjectRef.current = null; return false }
    })
    return unregister
  }, [projectId, queue, presentationQueue])

  useEffect(() => {
    if (!projectId) return undefined
    let frame = null
    let sessionStorage = null
    try { sessionStorage = window.sessionStorage } catch { /* Storage can be blocked by browser policy. */ }
    let printing = false
    let screenPosition = null
    const readPosition = () => ({
      pageScrollY: window.scrollY,
    })
    const persist = () => {
      if (printing || departingProjectRef.current === projectId) return
      writeCostSheetViewPosition(sessionStorage, projectId, readPosition())
    }
    const schedulePersist = () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => { frame = null; persist() })
    }
    const beforePrint = () => { screenPosition = readPosition(); printing = true }
    const afterPrint = () => {
      printing = false
      if (!screenPosition) return
      const clamp = (requested, maximum) => Math.min(requested, Math.max(0, maximum))
      window.scrollTo({ top: clamp(screenPosition.pageScrollY, document.documentElement.scrollHeight - window.innerHeight), behavior: 'instant' })
      screenPosition = null
      persist()
    }
    const saved = readCostSheetViewPosition(sessionStorage, projectId)
    const restoreFrame = window.requestAnimationFrame(() => {
      if (saved) {
        const clamp = (requested, maximum) => Math.min(requested, Math.max(0, maximum))
        window.scrollTo({ top: clamp(saved.pageScrollY, document.documentElement.scrollHeight - window.innerHeight), behavior: 'instant' })
      }
      persist()
    })
    window.addEventListener('scroll', schedulePersist, { passive: true })
    window.addEventListener('pagehide', persist)
    window.addEventListener('beforeprint', beforePrint)
    window.addEventListener('afterprint', afterPrint)
    return () => {
      window.cancelAnimationFrame(restoreFrame)
      if (frame !== null) window.cancelAnimationFrame(frame)
      window.removeEventListener('beforeprint', beforePrint)
      window.removeEventListener('afterprint', afterPrint)
      window.removeEventListener('scroll', schedulePersist)
      window.removeEventListener('pagehide', persist)
    }
  }, [projectId])

  const scopeKey = `cost-sheet-scope:${projectId}`
  const [worksheetIds, setWorksheetIds] = useState(() => {
    try { return JSON.parse(window.sessionStorage.getItem(scopeKey)) } catch { return null }
  })
  const scope = useMemo(() => costSheetScope(project, sheets, worksheetIds), [project, sheets, worksheetIds])
  const preview = Boolean(scope.ids)
  useEffect(() => {
    if (!projectId || !sheets.length) return
    try { window.sessionStorage.setItem(scopeKey, JSON.stringify(scope.ids)) } catch { /* session storage optional */ }
  }, [scopeKey, scope.ids, projectId, sheets.length])
  const manualBases = useMemo(() => preview ? manualProjectBases(project, sheets, presentation) : null, [preview, project, sheets, presentation])
  const { summary, calculated } = useMemo(() => adjustments === pricing.adjustments
    ? costSheetData(project, sheets, scope, pricing, manualBases)
    : costSheetData({ ...project, costSheetAdjustments: adjustments }, sheets, scope, null, manualBases), [pricing, adjustments, project, sheets, scope, manualBases])
  const reporting = useCostSheetReporting({ sheets: scope.sheets, unassignedItems: scope.unassignedItems, summary, presentation, mode })
  const { materialRows, fabricationRows, reportingIssues } = reporting
  const visibleMaterialRows = useMemo(() => costSheetDisplayRows(materialRows, filters.material, hideZeroCost), [materialRows, filters.material, hideZeroCost])
  const printMaterialRows = useMemo(() => costSheetDisplayRows(materialRows, {}, hideZeroCost), [materialRows, hideZeroCost])
  const visibleFabricationRows = useMemo(() => costSheetDisplayRows(fabricationRows, filters.fabrication, hideZeroCost), [fabricationRows, filters.fabrication, hideZeroCost])
  const printFabricationRows = useMemo(() => costSheetDisplayRows(fabricationRows, {}, hideZeroCost), [fabricationRows, hideZeroCost])
  const selectableMaterialKeys = useMemo(() => selectableCostSheetResourceKeys(visibleMaterialRows, presentation.materialGroups), [visibleMaterialRows, presentation.materialGroups])
  const selectableKeySet = useMemo(() => new Set(selectableMaterialKeys), [selectableMaterialKeys])
  const validSelectedMaterials = selectedMaterials.filter((key) => selectableKeySet.has(key))
  const selectableFabricationKeys = useMemo(() => selectableCostSheetResourceKeys(visibleFabricationRows, presentation.fabricationGroups), [visibleFabricationRows, presentation.fabricationGroups])
  const fabricationKeySet = useMemo(() => new Set(selectableFabricationKeys), [selectableFabricationKeys])
  const validSelectedFabrications = selectedFabrications.filter((key) => fabricationKeySet.has(key))
  const updateSessionView = (next) => {
    setGroupMenu(null)
    const eligible = selectableCostSheetResourceKeys(costSheetDisplayRows(materialRows, next.filters.material, next.hideZeroCost), presentation.materialGroups)
    setSelectedMaterials((current) => reconcileCostSheetSelection(current, eligible))
    const fabricationEligible = selectableCostSheetResourceKeys(costSheetDisplayRows(fabricationRows, next.filters.fabrication, next.hideZeroCost), presentation.fabricationGroups)
    setSelectedFabrications((current) => reconcileCostSheetSelection(current, fabricationEligible))
    setSessionView(next)
  }
  const setFilters = (update) => updateSessionView({ ...sessionView, filters: typeof update === 'function' ? update(filters) : update })
  const currency = preferences?.currencyLabel || 'SAR'
  const number = (value, decimals = preferences?.costDecimals) => value === null || value === undefined ? '—' : formatNumber(value, { decimals, useGrouping: preferences?.useGrouping }) || '0'
  const halfNumber = (value, row) => formatCostSheetHalfNumber(value, { useGrouping: preferences?.useGrouping }, row)
  const halfMoney = (value, row) => {
    const formatted = halfNumber(value, row)
    return formatted === '—' ? formatted : `${formatted} ${currency}`
  }
  const money = (value) => `${number(value, 2)} ${currency}`
  const readOnly = preview || project?.costRevisionState === 'released'
  const editingPresentationDisabled = readOnly || presentationSaveStatus.status === 'failed'
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const savePresentation = (next) => {
    if (editingPresentationDisabled) return
    setPresentation(next)
    setPresentationError('')
    void presentationQueue.enqueue(projectId, next).catch((error) => setPresentationError(error.message || 'Unable to save Cost Sheet layout.'))
  }

  const switchMode = (next) => {
    if (next === mode) return
    setOpenFilter(null)
    setGroupMenu(null)
    setSelectedMaterials([])
    setSelectedFabrications([])
    setSessionView((view) => switchCostSheetMode(view, next))
    setPdfState((state) => ({ ...state, error: '' }))
    setCopyState((state) => ({ ...state, error: '', message: '' }))
  }
  const applyReporting = (config) => {
    if (editingPresentationDisabled || !reporting.dialog) return
    savePresentation(reporting.changeSettings(config))
    reporting.setTarget(null)
    if (config) switchMode('management')
  }

  useEffect(() => () => { if (arrivalTimerRef.current) window.clearTimeout(arrivalTimerRef.current) }, [])
  useEffect(() => {
    const trackPointer = (event) => { pointerDropRef.current = { x: event.clientX, y: event.clientY } }
    const trackTouch = (event) => {
      const touch = event.changedTouches?.[0]
      if (touch) pointerDropRef.current = { x: touch.clientX, y: touch.clientY }
    }
    document.addEventListener('pointermove', trackPointer, true)
    document.addEventListener('pointerup', trackPointer, true)
    document.addEventListener('touchmove', trackTouch, true)
    document.addEventListener('touchend', trackTouch, true)
    return () => {
      document.removeEventListener('pointermove', trackPointer, true)
      document.removeEventListener('pointerup', trackPointer, true)
      document.removeEventListener('touchmove', trackTouch, true)
      document.removeEventListener('touchend', trackTouch, true)
    }
  }, [])

  const tableRows = (table) => table === 'material' ? materialRows : fabricationRows
  const tableSources = (table) => table === 'material' ? summary.materials : [...summary.fabrications, ...summary.installations]
  const tableGroups = (table) => table === 'material' ? presentation.materialGroups : presentation.fabricationGroups
  const announceGroup = (message, table, rowId) => {
    setPresentationError('')
    setGroupAnnouncement(message)
    setGroupArrival({ table, rowId })
    if (arrivalTimerRef.current) window.clearTimeout(arrivalTimerRef.current)
    arrivalTimerRef.current = window.setTimeout(() => setGroupArrival(null), 280)
  }
  const addToGroup = (table, resourceKey, groupId) => {
    try {
      const group = tableGroups(table).find((item) => item.id === groupId)
      const resource = tableSources(table).find((item) => item.key === resourceKey)
      const next = addCostSheetGroupMember(presentation, table, groupId, resourceKey, tableSources(table).map((item) => item.key), tableRows(table).map((row) => row.rowId))
      savePresentation(next)
      setSelectedMaterials((current) => current.filter((key) => key !== resourceKey))
      setSelectedFabrications((current) => current.filter((key) => key !== resourceKey))
      announceGroup(`Added ${resource?.name} to ${group.name}.`, table, `group:${groupId}`)
    } catch (error) { setPresentationError(error.message) }
  }
  const removeFromGroup = (table, groupId, resourceKey) => {
    try {
      const group = tableGroups(table).find((item) => item.id === groupId)
      const resource = tableSources(table).find((item) => item.key === resourceKey)
      const next = removeCostSheetGroupMember(presentation, table, groupId, resourceKey, tableRows(table).map((row) => row.rowId))
      savePresentation(next)
      setGroupAnnouncement(group.memberKeys.length === 2 ? `${group.name} dissolved; its resources are separate rows.` : `Removed ${resource?.name ?? 'resource'} from ${group.name}.`)
    } catch (error) { setPresentationError(error.message) }
  }
  const openGroupMenu = (table, row, x, y, trigger) => {
    setGroupMenu({ table, rowId: row.rowId, kind: row.rowId.startsWith('group:') ? 'remove' : 'add', x, y, trigger })
  }
  const closeGroupMenu = (restoreFocus) => {
    if (restoreFocus && groupMenu?.trigger?.isConnected) groupMenu.trigger.focus()
    setGroupMenu(null)
  }
  const menuRows = groupMenu ? (groupMenu.table === 'material' ? visibleMaterialRows : visibleFabricationRows) : []
  const activeMenu = groupMenu && menuRows.some((row) => row.rowId === groupMenu.rowId) ? groupMenu : null
  const menuItems = activeMenu ? activeMenu.kind === 'add'
    ? tableGroups(activeMenu.table).map((group) => ({ key: group.id, label: group.name }))
    : tableGroups(activeMenu.table).find((group) => `group:${group.id}` === activeMenu.rowId)?.memberKeys.map((key) => {
      const resource = tableSources(activeMenu.table).find((item) => item.key === key)
      return { key, label: resource ? `${resource.name}${resource.unit ? ` · ${resource.unit}` : ''}` : `${key} (no longer in project)` }
    }) ?? [] : []
  const handleMenuChoice = (key) => {
    if (!activeMenu) return
    const focusGroupId = activeMenu.kind === 'add' ? key : activeMenu.rowId.slice(6)
    const { table, trigger } = activeMenu
    if (activeMenu.kind === 'add') addToGroup(activeMenu.table, activeMenu.rowId.slice(9), key)
    else removeFromGroup(activeMenu.table, activeMenu.rowId.slice(6), key)
    closeGroupMenu(false)
    window.requestAnimationFrame(() => {
      const groupButton = [...document.querySelectorAll('.cost-sheet-menu-trigger')].find((button) => button.closest('tr')?.dataset.costSheetId === `group:${focusGroupId}`)
      const section = [...document.querySelectorAll('.cost-sheet-section')].find((item) => item.querySelector('h2')?.textContent === (table === 'material' ? 'Material' : 'Fabrication & Installation'))
      const fallback = section?.querySelector('button:not(:disabled)')
      const focusElement = groupButton ?? (trigger?.isConnected ? trigger : fallback)
      focusElement?.focus({ preventScroll: true })
    })
  }

  const dragTableElement = (table) => document.querySelectorAll('.cost-sheet-screen-table')[table === 'material' ? 0 : 1]
  const dropTarget = (table, active, activatorEvent) => {
    if (editingPresentationDisabled || activatorEvent?.type?.startsWith('key')) return null
    const source = tableRows(table).find((row) => row.rowId === active.id)
    if (!source?.rowId.startsWith('resource:')) return null
    const zones = [...(dragTableElement(table)?.querySelectorAll('tr[data-cost-sheet-id^="group:"] .cost-sheet-group-drop-zone') ?? [])]
      .map((zone) => ({ rowId: zone.closest('tr').dataset.costSheetId, rect: zone.getBoundingClientRect() }))
    return costSheetGroupDropTarget(pointerDropRef.current, zones)
  }
  const reorderTarget = (table, active, over, activatorEvent) => {
    if (!activatorEvent?.type?.startsWith('key')) {
      const rows = [...(dragTableElement(table)?.querySelectorAll('tr[data-cost-sheet-row]') ?? [])]
        .map((row) => ({ rowId: row.dataset.costSheetId, rect: row.getBoundingClientRect() }))
      const atPointer = costSheetRowAtPoint(pointerDropRef.current, rows, String(active.id))
      if (atPointer) return atPointer
    }
    return over ? String(over.id) : null
  }
  const startRowDrag = (table, { active }) => {
    pointerDropRef.current = null
    setGroupMenu(null)
    setDraggedResource(String(active.id).startsWith('resource:') ? { table, rowId: String(active.id) } : null)
  }
  const cancelRowDrag = () => { setGroupDragTarget(null); setDraggedResource(null); pointerDropRef.current = null }
  const handleGroupDragOver = (table, { active, activatorEvent }) => {
    const target = dropTarget(table, active, activatorEvent)
    setGroupDragTarget(target ? { table, rowId: target } : null)
  }

  const handleMaterialDragEnd = ({ active, over, activatorEvent }) => {
    setGroupDragTarget(null)
    setDraggedResource(null)
    const groupId = dropTarget('material', active, activatorEvent)
    if (groupId) { addToGroup('material', String(active.id).slice(9), groupId.slice(6)); return }
    const targetId = reorderTarget('material', active, over, activatorEvent)
    if (!targetId || String(active.id) === targetId) return
    const allTokens = materialRows.map((row) => row.rowId)
    const visibleTokens = visibleMaterialRows.map((row) => row.rowId)
    const reordered = reorderVisibleCostSheetRows(allTokens, visibleTokens, String(active.id), targetId)
    if (reordered.some((token, index) => token !== allTokens[index])) savePresentation(reorderCostSheetMaterialRows(presentation, reordered))
  }

  const handleFabricationDragEnd = ({ active, over, activatorEvent }) => {
    setGroupDragTarget(null)
    setDraggedResource(null)
    const groupId = dropTarget('fabrication', active, activatorEvent)
    if (groupId) { addToGroup('fabrication', String(active.id).slice(9), groupId.slice(6)); return }
    const targetId = reorderTarget('fabrication', active, over, activatorEvent)
    if (!targetId || String(active.id) === targetId) return
    const allTokens = fabricationRows.map((row) => row.rowId)
    const visibleTokens = visibleFabricationRows.map((row) => row.rowId)
    const reordered = reorderVisibleCostSheetRows(allTokens, visibleTokens, String(active.id), targetId)
    if (reordered.some((token, index) => token !== allTokens[index])) savePresentation(reorderCostSheetFabricationRows(presentation, reordered))
  }

  const clearTableFilters = (table) => setFilters((current) => ({ ...current, [table]: {} }))
  const showFilter = openFilter?.projectId === projectId
  const updateColumnFilter = (table, key, value) => setFilters((current) => ({ ...current, [table]: { ...current[table], [key]: value } }))
  const clearColumnFilter = (table, key) => setFilters((current) => {
    const nextTable = { ...current[table] }
    delete nextTable[key]
    return { ...current, [table]: nextTable }
  })
  const renderFilterMenu = (table, column, filterId) => {
    if (!showFilter || openFilter?.id !== filterId || !openFilter.triggerElement) return null
    const currentFilter = filters[table][column.key] ?? { ...DEFAULT_FILTER, min: '', max: '' }
    const triggerElement = openFilter.triggerElement
    const rows = table === 'material' ? materialRows : fabricationRows
    return <FilterMenu
      key={`${projectId}:${filterId}`}
      column={column}
      rows={rows}
      filters={filters[table]}
      currentFilter={currentFilter}
      numeric={column.numeric}
      showSort={false}
      rangeBounds={column.numeric}
      getValue={getCostSheetFilterValue}
      getAvailableRows={(allRows, activeFilters, excludedKey) => costSheetAvailableRows(allRows, activeFilters, excludedKey)}
      validateDraft={(draft) => validateCostSheetFilter(draft, column.numeric)}
      onApply={(next) => { updateColumnFilter(table, column.key, next); setOpenFilter(null) }}
      onClear={() => { clearColumnFilter(table, column.key); setOpenFilter(null) }}
      onClose={() => setOpenFilter(null)}
      triggerElement={triggerElement}
    />
  }

  const renderFilterHeaders = (table, section = table) => COST_SHEET_FILTER_COLUMNS[table].map((column) => {
    const id = `${section}:${column.key}`
    const showCurrency = table === 'fabrication' && ['unitCost', 'totalCost'].includes(column.key)
    return <th key={id} scope="col">{column.label}{showCurrency && ` (${currency})`}
      <CostSheetFilterButton active={costSheetFilterIsActive({ [column.key]: filters[table][column.key] })} label={column.label} expanded={showFilter && openFilter.id === id}
        onClick={(event) => {
          const triggerElement = event.currentTarget
          setOpenFilter((current) => current?.id === id ? null : { id, projectId, triggerElement })
        }} />
      {renderFilterMenu(table, column, id)}
    </th>
  })

  const renderResource = (table, resource) => {
    const material = table === 'material'
    const selected = material ? validSelectedMaterials : validSelectedFabrications
    const setSelected = material ? setSelectedMaterials : setSelectedFabrications
    const unmerge = material ? unmergeCostSheetMaterialGroup : unmergeCostSheetFabricationGroup
    const groupId = resource.rowId.slice(6)
    const matches = (target) => target?.table === table && target.rowId === resource.rowId
    return <SortableCostRow key={resource.rowId} table={table} resource={resource} disabled={editingPresentationDisabled} readOnly={readOnly}
      override={reporting.overrides[table].get(resource.rowId)} selected={selected.includes(resource.key)}
      halfNumber={halfNumber} halfMoney={halfMoney} number={number}
      groupTarget={matches(groupDragTarget)} groupArrival={matches(groupArrival)} showGroupDropZone={draggedResource?.table === table}
      onMenu={(event) => {
        event.preventDefault()
        openGroupMenu(table, resource, event.clientX, event.clientY, event.currentTarget.querySelector('.cost-sheet-menu-trigger'))
      }}
      onMenuButton={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        openGroupMenu(table, resource, rect.left, rect.bottom + 4, event.currentTarget)
      }}
      onSelect={(checked) => setSelected((current) => checked ? [...new Set([...current, resource.key])] : current.filter((key) => key !== resource.key))}
      onRename={() => {
        setGroupName(resource.reportingMeta?.original.name ?? resource.name)
        setGroupDialog({ type: 'rename', table, groupId })
      }}
      onUnmerge={() => savePresentation(unmerge(presentation, groupId))} />
  }

  const mergeSelected = () => {
    if (validSelectedMaterials.length < 2) return
    setGroupName('')
    const selected = new Set(validSelectedMaterials)
    setGroupDialog({ type: 'merge', table: 'material', memberKeys: summary.materials.filter((item) => selected.has(item.key)).map((item) => item.key) })
  }

  const mergeSelectedFabrications = () => {
    if (validSelectedFabrications.length < 2) return
    setGroupName('')
    const selected = new Set(validSelectedFabrications)
    setGroupDialog({ type: 'merge', table: 'fabrication', memberKeys: fabricationRows.filter((item) => selected.has(item.key)).map((item) => item.key) })
  }

  const submitGroupDialog = (event) => {
    event.preventDefault()
    try {
      const fabrication = groupDialog.table === 'fabrication'
      const next = groupDialog.type === 'merge'
        ? fabrication ? mergeCostSheetFabrications(presentation, groupDialog.memberKeys, groupName) : mergeCostSheetMaterials(presentation, groupDialog.memberKeys, groupName)
        : fabrication ? renameCostSheetFabricationGroup(presentation, groupDialog.groupId, groupName) : renameCostSheetMaterialGroup(presentation, groupDialog.groupId, groupName)
      savePresentation(next)
      setGroupDialog(null)
      setSelectedMaterials([])
      setSelectedFabrications([])
    } catch (error) { setPresentationError(error.message) }
  }

  const publishOptimistic = (next) => {
    latestAdjustmentsRef.current = next
    setOptimistic({ projectId, value: next })
  }

  const updateDraft = (key, field, text) => {
    const draftKey = `${key}:${field}`
    saveGenerationRef.current += 1
    editedDraftKeysRef.current.add(draftKey)
    const nextDrafts = { ...draftValuesRef.current, [draftKey]: text }
    draftValuesRef.current = nextDrafts
    setDraftState({ projectId, updatedAt: project?.updatedAt, values: nextDrafts })
    const parsed = parseNumeric(text)
    if (parsed.error || (parsed.value ?? 0) < 0) {
      setFieldErrors((current) => ({ ...current, [draftKey]: parsed.error || 'Enter a non-negative number.' }))
      return
    }
    const currentAdjustment = latestAdjustmentsRef.current ?? sourceAdjustments
    const next = { ...currentAdjustment, [key]: { mode: field, value: parsed.value ?? 0 } }
    const [error] = validateCostSheetAdjustments(next)
    if (error) {
      setFieldErrors((current) => ({ ...current, [draftKey]: error }))
      return
    }
    setFieldErrors((current) => { const updated = { ...current }; delete updated[draftKey]; return updated })
    localDirtyRef.current = true
    setHasUnsavedEdits(true)
    publishOptimistic(next)
  }

  const commitDraft = (key, field) => {
    const draftKey = `${key}:${field}`
    const sourceChanged = draftState.projectId !== projectId || draftState.updatedAt !== project?.updatedAt
    if (sourceChanged && !localDirtyRef.current) {
      const refreshedDrafts = { ...draftValuesRef.current }
      delete refreshedDrafts[draftKey]
      draftValuesRef.current = refreshedDrafts
      setDraftState({ projectId, updatedAt: project?.updatedAt, values: refreshedDrafts })
      editedDraftKeysRef.current.delete(draftKey)
      activeDraftRef.current = null
      return true
    }
    const currentText = draftValuesRef.current[draftKey]
    if (currentText === undefined) { activeDraftRef.current = null; return true }
    if (!editedDraftKeysRef.current.has(draftKey)) {
      const untouchedDrafts = { ...draftValuesRef.current }
      delete untouchedDrafts[draftKey]
      draftValuesRef.current = untouchedDrafts
      setDraftState({ projectId, updatedAt: project?.updatedAt, values: untouchedDrafts })
      activeDraftRef.current = null
      return true
    }
    const parsed = parseNumeric(currentText)
    if (parsed.error || (parsed.value ?? 0) < 0) {
      setFieldErrors((current) => ({ ...current, [draftKey]: parsed.error || 'Enter a non-negative number.' }))
      return false
    }
    const value = parsed.value ?? 0
    const currentAdjustment = latestAdjustmentsRef.current ?? sourceAdjustments
    const next = { ...currentAdjustment, [key]: { mode: field, value } }
    if (validateCostSheetAdjustments(next).length) return false
    const isChanged = currentAdjustment[key].mode !== field || currentAdjustment[key].value !== value
    activeDraftRef.current = null
    editedDraftKeysRef.current.delete(draftKey)
    const nextDrafts = { ...draftValuesRef.current }
    delete nextDrafts[draftKey]
    draftValuesRef.current = nextDrafts
    setDraftState({ projectId, updatedAt: project?.updatedAt, values: nextDrafts })
    setFieldErrors((current) => { const updated = { ...current }; delete updated[draftKey]; return updated })
    if (!isChanged && !localDirtyRef.current) return true

    const matchesPersisted = JSON.stringify(next) === JSON.stringify(sourceAdjustments)
    if (matchesPersisted && queue.getState().status === 'saved') {
      localDirtyRef.current = false
      setHasUnsavedEdits(false)
      latestAdjustmentsRef.current = sourceAdjustments
      setOptimistic(null)
      return true
    }

    localDirtyRef.current = true
    setHasUnsavedEdits(true)
    publishOptimistic(next)
    const generation = ++saveGenerationRef.current
    void queue.enqueue(projectId, next).then(() => {
      if (generation !== saveGenerationRef.current) return
      localDirtyRef.current = false
      setHasUnsavedEdits(false)
      setOptimistic(null)
      setSaveStatus({ status: 'saved', error: '' })
    }).catch(() => {
      // The queue retains the latest snapshot and exposes a retry action.
    })
    return true
  }
  useEffect(() => {
    commitActiveDraftRef.current = () => {
      const active = activeDraftRef.current
      return Object.keys(fieldErrors).length === 0 && (!active || commitDraft(active.key, active.field))
    }
  })

  const cancelDraft = (key, field) => {
    const draftKey = `${key}:${field}`
    const nextDrafts = { ...draftValuesRef.current }
    delete nextDrafts[draftKey]
    editedDraftKeysRef.current.delete(draftKey)
    draftValuesRef.current = nextDrafts
    setDraftState({ projectId, updatedAt: project?.updatedAt, values: nextDrafts })
    setFieldErrors((current) => { const updated = { ...current }; delete updated[draftKey]; return updated })
    activeDraftRef.current = null
    if (localDirtyRef.current && queue.getState().status === 'saved') {
      localDirtyRef.current = false
      setHasUnsavedEdits(false)
      latestAdjustmentsRef.current = sourceAdjustments
      draftValuesRef.current = {}
      editedDraftKeysRef.current.clear()
      setDraftState({ projectId, updatedAt: project?.updatedAt, values: {} })
      setOptimistic(null)
    }
  }

  const retrySave = () => {
    const committed = commitActiveDraftRef.current()
    if (!committed) return
    const generation = ++saveGenerationRef.current
    const currentSaveState = queue.getState().status
    const retry = currentSaveState === 'saving'
      ? queue.flush()
      : localDirtyRef.current && projectId
        ? queue.enqueue(projectId, latestAdjustmentsRef.current)
        : queue.retry()
    void retry.then(() => {
      if (generation === saveGenerationRef.current) {
        localDirtyRef.current = false
        setHasUnsavedEdits(false)
        setOptimistic(null)
        setSaveStatus({ status: 'saved', error: '' })
      }
    }).catch(() => {})
  }

  const closePdfPreview = () => {
    setPdfPreview(null)
    if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current)
    pdfPreviewUrlRef.current = null
  }
  const prepareCostSheetReport = async () => {
    if (!commitActiveDraftRef.current()) throw new Error('Correct the active adjustment before exporting the report.')
    if (localDirtyRef.current && queue.getState().status !== 'saving') await queue.enqueue(projectId, latestAdjustmentsRef.current)
    await queue.flush()
    await presentationQueue.flush()
    const current = useWorkspaceStore.getState()
    if (current.project?.id !== projectId) throw new Error('Project changed while preparing the report. Try again.')
    const fresh = costSheetScope(current.project, current.sheets, scope.ids)
    if (fresh.label !== scope.label) throw new Error('Worksheets changed. Review the selection and try again.')
    const sameSnapshot = current.project === project && current.sheets === sheets
    const { summary: freshSummary, calculated: freshCalculated } = costSheetData(current.project, current.sheets, fresh, sameSnapshot ? pricing : null, sameSnapshot ? manualBases : null)
    return buildCostSheetPdfReport({
      worksheetLabel: fresh.label,
      project: current.project, summary: freshSummary, calculated: freshCalculated, mode,
      boqIndex: mode === 'management' ? buildCostSheetBoqIndex(fresh) : null,
      presentation: normalizeCostSheetPresentation(current.project.costSheetPresentation), hideZeroCost,
      preferences: useUiStore.getState().preferences,
    })
  }
  const copyReport = async () => {
    if (exportLockRef.current) return
    exportLockRef.current = true
    const generation = ++copyGenerationRef.current
    const isCurrent = () => generation === copyGenerationRef.current && useWorkspaceStore.getState().project?.id === projectId
    setCopyState({ copying: true, message: '', error: '' })
    try {
      const report = await prepareCostSheetReport()
      if (!isCurrent()) return
      await copyCostSheetText(buildCostSheetClipboardText(report))
      if (isCurrent()) setCopyState({ copying: false, message: 'Report copied. Paste into Excel starting at cell A1.', error: '' })
    } catch (error) {
      if (isCurrent()) setCopyState({ copying: false, message: '', error: error instanceof Error ? error.message : 'Clipboard access is unavailable.' })
    } finally {
      exportLockRef.current = false
      if (isCurrent()) setCopyState((current) => ({ ...current, copying: false }))
    }
  }
  const previewPdf = async () => {
    if (exportLockRef.current) return
    exportLockRef.current = true
    const generation = ++pdfGenerationRef.current
    setPdfState({ creating: true, error: '' })
    try {
      const report = await prepareCostSheetReport()
      if (generation !== pdfGenerationRef.current || useWorkspaceStore.getState().project?.id !== projectId) return
      const { exportCostSheetPdf } = await import('../features/cost-sheet/exportCostSheetPdf.js')
      const { blob, filename } = await exportCostSheetPdf(report)
      if (generation !== pdfGenerationRef.current || useWorkspaceStore.getState().project?.id !== projectId) return
      if (pdfPreviewUrlRef.current) URL.revokeObjectURL(pdfPreviewUrlRef.current)
      const url = URL.createObjectURL(blob)
      pdfPreviewUrlRef.current = url
      setPdfPreview({ url, filename })
      setPdfState({ creating: false, error: '' })
    } catch (error) {
      if (generation === pdfGenerationRef.current) setPdfState({ creating: false, error: error.message || 'Unable to create the Cost Sheet PDF.' })
    } finally {
      exportLockRef.current = false
    }
  }

  if (!project) return <div className="placeholder-panel">Loading workspace...</div>
  const changeScope = ids => {
    if (exportLockRef.current || !commitActiveDraftRef.current()) return
    closePdfPreview()
    setPdfState({ creating: false, error: '' })
    setCopyState({ copying: false, message: '', error: '' })
    setOpenFilter(null)
    setGroupMenu(null)
    reporting.setTarget(null)
    setSelectedMaterials([])
    setSelectedFabrications([])
    setWorksheetIds(ids)
  }
  const priceLabel = preview ? 'Selected worksheets price' : 'Total project price'
  const focusAdjustmentInput = (key, field) => {
    activeDraftRef.current = { key, field }
  }

  const factorRow = item => <CostSheetAdjustmentRow key={item.key} item={item} currency={currency} readOnly={readOnly} adjustments={adjustments} calculated={calculated} drafts={drafts} fieldErrors={fieldErrors} onFocusInput={focusAdjustmentInput} onChange={updateDraft} onCommit={commitDraft} onCancel={cancelDraft} activeDraftRef={activeDraftRef} />
  const factorHead = <thead><tr><th>Description</th><th>Percentage (%)</th><th>Amount ({currency})</th></tr></thead>
  const externalRows = summary.externals.filter(row => !hideZeroCost || row.totalCost !== 0)
  const margin = calculated.margin === null ? '—' : `${number(calculated.margin, 2)}%`
  return <div className="page-wrap cost-sheet-page">
    <header className="cost-sheet-heading"><div><p className="eyebrow">PROJECT COST BREAKDOWN</p><h1>Cost Sheet</h1><p>{project.name} · {preview ? 'Worksheet preview' : 'All project worksheets and unassigned items'}</p></div><div className="cost-sheet-heading-actions"><button type="button" className="primary-button cost-sheet-pdf-action" disabled={pdfState.creating || copyState.copying} onClick={() => void previewPdf()}>{pdfState.creating ? 'Creating PDF…' : 'Preview PDF'}</button><button type="button" className="secondary-button cost-sheet-copy-action" disabled={pdfState.creating || copyState.copying} onClick={() => void copyReport()}>{copyState.copying ? 'Copying…' : 'Copy to Excel'}</button><Link className="secondary-button" to={projectRoutePath(project)}>Open Cost Load</Link></div></header>
    {(preview || sheets.length > 1 || project.unassignedItems?.length > 0) && <CostSheetWorksheetSelector sheets={sheets} scope={scope} onChange={changeScope}
      disabled={pdfState.creating || copyState.copying || hasUnsavedEdits || saveStatus.status !== 'saved' || presentationSaveStatus.status !== 'saved'} />}
    {preview && !scope.sheets.some(sheet => sheet.data.rows.some(row => row.resource)) && <p className="cost-sheet-notice">No resources in the selected worksheets.</p>}
    <dl className="sheet-commercial">
      <div><dt>Total cost</dt><dd>{money(calculated.totalCost)}</dd></div>
      <div><dt>Estimated profit</dt><dd>{money(calculated.estimatedProfit)}</dd></div>
      <div><dt>Effective margin</dt><dd>{margin}</dd></div>
      <div><dt>{priceLabel}</dt><dd>{money(calculated.sellingPrice)}</dd></div>
    </dl>
    {!!calculated.issues.length && <p className="cost-sheet-notice" role="status">Review pricing: {calculated.issues.join(' · ')}. The summary includes only priced BOQ allocations. Resource tables show all known costs.</p>}
    {pdfState.error && <p className="cost-sheet-error" role="alert">PDF preview failed: {pdfState.error}</p>}
    {copyState.message && <p className="cost-sheet-save-status" role="status" aria-live="polite">{copyState.message}</p>}
    {copyState.error && <p className="cost-sheet-error" role="alert">Could not copy report: {copyState.error}</p>}
    <div className="cost-sheet-view-actions">
      <CostSheetViewToggle mode={mode} onSwitch={switchMode} canReset={!editingPresentationDisabled && Boolean(presentation.reporting?.material.length || presentation.reporting?.fabrication.length)} onReset={() => savePresentation(resetCostSheetReporting(presentation))} />
      <label className="cost-sheet-zero-toggle"><input type="checkbox" checked={hideZeroCost} onChange={(event) => updateSessionView({ ...sessionView, hideZeroCost: event.target.checked })} /> Hide zero-cost resources</label><span>When hidden, zero-cost rows are also omitted from PDF and Excel copies. Totals always include all resources.</span>
    </div>
    {reportingIssues.length > 0 && <div className="cost-sheet-error report-issues" role="alert">
      Review reporting settings before exporting:
      {reportingIssues.map((issue) => <button type="button" key={`${issue.table}:${issue.rowId}`} onClick={() => reporting.setTarget(issue)}>{issue.name}: {issue.issues[0].message}</button>)}
    </div>}
    {materialRows.length > 12 && <p className="cost-sheet-notice cost-sheet-fit-warning" role="status">This report has {printMaterialRows.length} material rows in the PDF and may extend beyond one A4 page. Totals include every resource.</p>}
    {project.costRevisionState === 'released' && <p className="cost-sheet-notice" role="status">This released revision is read-only. Open <Link to={projectRoutePath(project, 'revisions')}>Revisions</Link> to start an editable revision.</p>}
    {summary.incompleteCostLines + summary.incompleteQuantityLines > 0 && <p className="cost-sheet-notice" role="status">{summary.incompleteCostLines} named resource line(s) have incomplete costs; {summary.incompleteQuantityLines} have incomplete effective quantities. Known costs may still contribute to cost totals when quantity inputs are incomplete.</p>}
    {(summary.unnamedCostLineCount > 0 || summary.unnamedIncompleteCostLines > 0) && <p className="cost-sheet-notice" role="status">{summary.unnamedCostLineCount} unnamed line(s) with known costs totaling {money(summary.unnamedKnownCost)} are excluded from this Cost Sheet until given a resource name. {summary.unnamedIncompleteCostLines > 0 && `${summary.unnamedIncompleteCostLines} additional unnamed line(s) have incomplete costs.`}</p>}
    {saveStatus.status === 'saving' && <p className="cost-sheet-save-status" role="status">Saving adjustments…</p>}
    {saveStatus.status === 'saved' && !hasUnsavedEdits && <p className="cost-sheet-save-status" role="status">Adjustments saved.</p>}
    {saveStatus.status === 'failed' && <div className="cost-sheet-error" role="alert"><span>Save failed: {saveStatus.error} The displayed price includes unsaved changes.</span><button type="button" onClick={retrySave}>Retry save</button></div>}
    {presentationSaveStatus.status === 'saving' && <p className="cost-sheet-save-status" role="status">Saving Cost Sheet layout…</p>}
    {presentationSaveStatus.status === 'failed' && <p className="cost-sheet-error" role="alert">Layout save failed: {presentationSaveStatus.error}<button type="button" onClick={() => void presentationQueue.retry().catch(() => {})}>Retry layout save</button></p>}
    {presentationError && <p className="cost-sheet-error" role="alert">{presentationError}</p>}
    <p className="cost-sheet-visually-hidden" role="status" aria-live="polite">{groupAnnouncement}</p>
    <section className="cost-sheet-section"><div className="cost-sheet-section-heading"><h2>Material</h2><div className="cost-sheet-heading-actions">{costSheetFilterIsActive(filters.material) && <button type="button" className="cost-sheet-clear-filters" onClick={() => clearTableFilters('material')}>Clear filters</button>}{!readOnly && <><button type="button" className="secondary-button" disabled={editingPresentationDisabled || selectableMaterialKeys.length === 0} onClick={() => setSelectedMaterials(selectableMaterialKeys)}>Select all filtered Material rows</button><button type="button" className="cost-sheet-clear-filters" disabled={!validSelectedMaterials.length} onClick={() => setSelectedMaterials([])}>Clear selection</button><span className="cost-sheet-selection-count" role="status" aria-live="polite">{validSelectedMaterials.length} selected</span><button type="button" className="secondary-button" disabled={editingPresentationDisabled || validSelectedMaterials.length < 2} onClick={mergeSelected}>Merge selected</button></>}</div></div>
      {(costSheetFilterIsActive(filters.material) || hideZeroCost) && <p className="cost-sheet-filter-count" role="status">Showing {visibleMaterialRows.length} of {materialRows.length} material rows</p>}
      <DndContext sensors={sensors} collisionDetection={costSheetCollisionDetection} onDragStart={(event) => startRowDrag('material', event)} onDragOver={(event) => handleGroupDragOver('material', event)} onDragCancel={cancelRowDrag} onDragEnd={handleMaterialDragEnd}>
        <SortableContext items={visibleMaterialRows.map((row) => row.rowId)} strategy={verticalListSortingStrategy}>
          <div className="cost-sheet-table-scroll cost-sheet-detail-scroll">
            <table className="cost-sheet-table cost-sheet-screen-table cost-sheet-sticky-table"><thead><tr>
              {renderFilterHeaders('material')}
              {!readOnly && <th scope="col" className="cost-sheet-row-controls">Controls</th>}
            </tr></thead><tbody>
               {visibleMaterialRows.map((resource) => renderResource('material', resource))}
               {!visibleMaterialRows.length && <tr><td colSpan={readOnly ? 5 : 6} className="cost-sheet-no-results">{materialRows.length ? 'No resources match the current view.' : 'No material resources.'}{costSheetFilterIsActive(filters.material) && <button type="button" onClick={() => clearTableFilters('material')}>Clear filters</button>}</td></tr>}
            </tbody><tfoot><tr><th colSpan={4}>Total Material Cost</th><td>{money(summary.materialCost)}</td>{!readOnly && <td />}</tr></tfoot></table>
          </div>
        </SortableContext>
      </DndContext>
      <p className="cost-sheet-visually-hidden" id="cost-sheet-reorder-help">Focus a row and press Space, then use the arrow keys to reorder it. Press Space again to drop or Escape to cancel.</p>
      <div className="cost-sheet-table-scroll cost-sheet-print-table"><table className="cost-sheet-table"><thead><tr><th>Resource</th><th>Unit</th><th>Total Quantity</th><th>Average Cost</th><th>Total Cost</th></tr></thead><tbody>
        {printMaterialRows.map((resource) => <tr key={resource.rowId}><th scope="row">{resource.name}{resource.memberCount === 1 && <small> · 1 member remains</small>}{resource.memberCount > 1 && <small> · {resource.memberCount} members</small>}</th><td>{resource.unit || '—'}</td><td>{halfNumber(resource.totalQuantity, resource)}</td><td>{halfMoney(resource.averageCost, resource)}</td><td>{halfMoney(resource.totalCost, resource)}</td></tr>)}
        {!printMaterialRows.length && <tr><td colSpan="5">No material resources to print.</td></tr>}
      </tbody><tfoot><tr><th colSpan="4">Total Material Cost</th><td>{money(summary.materialCost)}</td></tr></tfoot></table></div>
    </section>
    <section className="cost-sheet-section"><h2>Material wastage</h2><p className="cost-sheet-help">{preview ? 'Project adjustments are allocated to the selected worksheets.' : !readOnly && 'Edit the percentage or enter a fixed amount. The shaded field determines the price.'}</p><div className="cost-sheet-table-scroll"><table className="cost-sheet-table cost-sheet-adjustment-table">{factorHead}<tbody>{factorRow(FIELDS[0])}</tbody><tfoot><tr><th colSpan="2">Priced materials including wastage</th><td>{money(calculated.materialIncludingWastage)}</td></tr></tfoot></table></div></section>
    <section className="cost-sheet-section"><div className="cost-sheet-section-heading"><h2>Fabrication &amp; Installation</h2><div className="cost-sheet-heading-actions">{costSheetFilterIsActive(filters.fabrication) && <button type="button" className="cost-sheet-clear-filters" onClick={() => clearTableFilters('fabrication')}>Clear filters</button>}{!readOnly && <><button type="button" className="secondary-button" disabled={editingPresentationDisabled || !selectableFabricationKeys.length} onClick={() => setSelectedFabrications(selectableFabricationKeys)}>Select all filtered rows</button><button type="button" className="cost-sheet-clear-filters" disabled={!validSelectedFabrications.length} onClick={() => setSelectedFabrications([])}>Clear selection</button><span className="cost-sheet-selection-count" role="status" aria-live="polite">{validSelectedFabrications.length} selected</span><button type="button" className="secondary-button" disabled={editingPresentationDisabled || validSelectedFabrications.length < 2} onClick={mergeSelectedFabrications}>Merge selected</button></>}</div></div>
      {(costSheetFilterIsActive(filters.fabrication) || hideZeroCost) && <p className="cost-sheet-filter-count" role="status">Showing {visibleFabricationRows.length} of {fabricationRows.length} resources</p>}
      <DndContext sensors={sensors} collisionDetection={costSheetCollisionDetection} onDragStart={(event) => startRowDrag('fabrication', event)} onDragOver={(event) => handleGroupDragOver('fabrication', event)} onDragCancel={cancelRowDrag} onDragEnd={handleFabricationDragEnd}>
        <SortableContext items={visibleFabricationRows.map((row) => row.rowId)} strategy={verticalListSortingStrategy}>
          {labourTables(visibleFabricationRows).map(({ title, rows }) => <div key={title} className="cost-sheet-table-scroll cost-sheet-detail-scroll"><table className="cost-sheet-table cost-sheet-screen-table cost-sheet-sticky-table"><caption className="sheet-labour-title">{title}</caption><thead><tr>
            {renderFilterHeaders('fabrication', title)}
            <th scope="col">Category</th>{!readOnly && <th scope="col" className="cost-sheet-row-controls">Controls</th>}
          </tr></thead><tbody>{rows.map((resource) => renderResource('fabrication', resource))}
            {!rows.length && <tr><td colSpan={readOnly ? 6 : 7} className="cost-sheet-no-results">No visible {title} resources.</td></tr>}
          </tbody></table></div>)}
        </SortableContext>
      </DndContext>
      <div className="cost-sheet-table-scroll cost-sheet-print-table"><table className="cost-sheet-table"><thead><tr><th>Resource</th><th>Unit</th><th>Total Quantity</th><th>Unit Cost ({currency})</th><th>Total Cost ({currency})</th><th>Category</th></tr></thead><tbody>{printFabricationRows.map((resource) => <CostSummaryResourceRow key={resource.rowId} resource={resource} halfMoney={halfMoney} halfNumber={halfNumber} number={number} />)}
        {!printFabricationRows.length && <tr><td colSpan="6">No Fabrication or Installation resources to print.</td></tr>}
      </tbody></table></div>
      <div className="cost-sheet-category-totals"><p><span>Total Fabrication Cost</span><strong>{money(summary.fabricationCost)}</strong></p><p><span>Total Installation Cost</span><strong>{money(summary.installationCost)}</strong></p></div>
    </section>
    <section className="cost-sheet-section"><h2>External Works</h2>
      <div className="cost-sheet-table-scroll"><table className="cost-sheet-table">
        <thead><tr><th>Resource</th><th>Unit</th><th>Total quantity</th><th>Unit cost ({currency})</th><th>Total cost ({currency})</th></tr></thead>
        <tbody>{externalRows.map(row => <tr key={row.key}><th scope="row">{row.name}</th><td>{row.unit || '—'}</td><td>{number(row.totalQuantity, 4)}</td><td>{number(row.unitCost, 4)}</td><td>{number(row.totalCost, 2)}</td></tr>)}
          {!externalRows.length && <tr><td colSpan={5}>No visible external resources. Mark External Works in Cost Load.</td></tr>}</tbody>
        <tfoot><tr><th colSpan={4}>Total External Works cost</th><td>{money(summary.externalCost)}</td></tr></tfoot>
      </table></div>
    </section>
    <section className="cost-sheet-section"><h2>Internal pricing factors</h2>
      <p className="cost-sheet-help">Shared with Resources. Transportation and overhead both use adjusted cost. Profit is a margin on the selling price.</p>
      <div className="cost-sheet-table-scroll"><table className="cost-sheet-table cost-sheet-adjustment-table">{factorHead}<tbody>
        <tr><th colSpan={2}>Adjusted internal cost including wastage</th><td>{money(calculated.adjusted)}</td></tr>
        {factorRow(FIELDS[1])}{factorRow(FIELDS[2])}
        <tr><th colSpan={2}>Internal cost before profit</th><td>{money(calculated.internalCost)}</td></tr>
        {factorRow(FIELDS[3])}
      </tbody><tfoot><tr><th colSpan={2}>Internal selling price</th><td>{money(calculated.internalSelling)}</td></tr></tfoot></table></div>
    </section>
    <section className="cost-sheet-section"><h2>External Works pricing</h2>
      <div className="cost-sheet-table-scroll"><table className="cost-sheet-table cost-sheet-adjustment-table">{factorHead}<tbody>
        <tr><th colSpan={2}>Priced external cost</th><td>{money(calculated.externalCost)}</td></tr>{factorRow(FIELDS[4])}
      </tbody><tfoot><tr><th colSpan={2}>External selling price</th><td>{money(calculated.externalSelling)}</td></tr></tfoot></table></div>
    </section>
    <section className="cost-sheet-section cost-sheet-final"><h2>{preview ? 'Selected worksheets summary' : 'Final project summary'}</h2>
      <div className="cost-sheet-table-scroll"><table className="cost-sheet-table"><tbody>
        {calculated.rows.map(([label, value, type]) => <AmountRow key={label} label={label} value={value} money={type === 'percent' ? () => margin : money} />)}
        <AmountRow label={priceLabel} value={calculated.sellingPrice} money={money} emphasis />
      </tbody></table></div>
    </section>
    {activeMenu && <CostSheetGroupMenu menu={activeMenu} items={editingPresentationDisabled ? [] : menuItems} onChoose={handleMenuChoice} onClose={closeGroupMenu}
      readOnly={editingPresentationDisabled} hasOverride={Boolean(getReportingOverride(presentation.reporting, activeMenu.table, activeMenu.rowId))}
      onSettings={() => { closeGroupMenu(true); reporting.setTarget({ table: activeMenu.table, rowId: activeMenu.rowId }) }}
      onReset={() => { closeGroupMenu(true); savePresentation(removeReportingOverride(presentation, activeMenu.table, activeMenu.rowId)) }} />}
    {reporting.dialog && <CostSheetReportingDialog {...reporting.dialog} currency={currency} readOnly={editingPresentationDisabled} onClose={() => reporting.setTarget(null)} onApply={applyReporting} />}
    {groupDialog && <Modal title={`${groupDialog.type === 'merge' ? 'Merge' : 'Rename'} ${groupDialog.table === 'fabrication' ? 'Fabrication / Installation' : 'Material'} ${groupDialog.type === 'merge' ? 'resources' : 'group'}`} onClose={() => setGroupDialog(null)}>
      <form className="modal-body cost-sheet-group-form" onSubmit={submitGroupDialog}>
        <label htmlFor="cost-sheet-group-name">Group name</label>
         <textarea id="cost-sheet-group-name" autoFocus rows={3} maxLength={COST_SHEET_GROUP_NAME_LIMIT} value={groupName} onChange={(event) => setGroupName(event.target.value)} required />
        <p className="cost-sheet-help">{groupDialog.type === 'merge' ? `${groupDialog.memberKeys.length} resources will appear as one Cost Sheet row. Source resources remain unchanged.` : 'Renaming changes only the Cost Sheet label.'}</p>
        {presentationError && <p className="cost-sheet-error" role="alert">{presentationError}</p>}
        <footer className="modal-actions"><button type="button" className="secondary-button" onClick={() => setGroupDialog(null)}>Cancel</button><button type="submit" className="primary-button" disabled={editingPresentationDisabled}>{groupDialog.type === 'merge' ? 'Merge resources' : 'Save name'}</button></footer>
      </form>
    </Modal>}
    {pdfPreview && <Modal title="Cost Sheet PDF preview" size="wide" className="cost-sheet-pdf-preview-dialog" onClose={closePdfPreview}>
      <div className="cost-sheet-pdf-preview-body"><iframe title="Cost Sheet PDF" src={pdfPreview.url} /><p>If the PDF does not appear, <a href={pdfPreview.url} target="_blank" rel="noopener noreferrer">open it in a new tab</a>.</p></div>
      <footer className="modal-actions"><button type="button" className="secondary-button" onClick={closePdfPreview}>Close</button><a className="primary-button" href={pdfPreview.url} download={pdfPreview.filename}>Download PDF</a></footer>
    </Modal>}
  </div>
}

function CostSheetAdjustmentRow({ item, currency, readOnly, adjustments, calculated, drafts, fieldErrors, onFocusInput, onChange, onCommit, onCancel, activeDraftRef }) {
  return <tr><th scope="row"><span title={item.formula} className="sheet-formula">{item.label}</span></th>{['percentage', 'amount'].map((field) => {
    const draftKey = `${item.key}:${field}`
    const id = `${item.key}-${field}`
    const adjustment = adjustments[item.key]
    const resolved = adjustment.mode === field && !readOnly ? adjustment.value : calculated[item.key][field]
    const value = drafts[draftKey] ?? (resolved === null || resolved === undefined ? '' : formatCostSheetAdjustmentValue(resolved, field))
    return <td key={field}>
      <label className="cost-sheet-visually-hidden" htmlFor={id}>{item.label} {field === 'percentage' ? 'percentage' : `amount in ${currency}`}</label>
      <input id={id} className={adjustment.mode === field ? 'is-source' : ''} type="number" min="0" step="any" inputMode="decimal" disabled={readOnly} value={value}
        aria-invalid={Boolean(fieldErrors[draftKey])} aria-describedby={fieldErrors[draftKey] ? `${id}-error` : undefined}
        onFocus={event => { onFocusInput(item.key, field); event.currentTarget.select() }}
        onChange={(event) => onChange(item.key, field, event.target.value)}
        onBlur={() => { if (activeDraftRef.current?.key === item.key && activeDraftRef.current?.field === field) onCommit(item.key, field) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
          if (event.key === 'Escape') { event.preventDefault(); onCancel(item.key, field); event.currentTarget.blur() }
        }} />
      {fieldErrors[draftKey] && <small id={`${id}-error`} className="cost-sheet-error" role="alert">{fieldErrors[draftKey]}</small>}
    </td>
  })}</tr>
}

function AmountRow({ label, value, money, emphasis = false }) {
  return <tr className={emphasis ? 'is-emphasis' : ''}><th scope="row">{label}</th><td>{money(value)}</td></tr>
}

function CostSheetFilterButton({ active, label, expanded, onClick }) {
  return <button type="button" className="column-filter-trigger cost-sheet-filter-button" aria-label={`Filter ${label}${active ? ', filter active' : ''}`} aria-expanded={expanded} title={`Filter ${label}`} onClick={onClick}><Filter size={13} aria-hidden="true" />{active && <i />}</button>
}

function CostSummaryResourceRow({ resource, halfMoney, halfNumber, number }) {
  return <tr><th scope="row">{resource.name}{resource.memberCount > 1 && <small> · {resource.memberCount} members</small>}</th><td>{resource.unit || '—'}</td><td>{halfNumber(resource.totalQuantity, resource)}</td><td>{number(resource.unitCost, resource.reportingMeta ? 6 : undefined)}{resource.incompleteQuantityLines > 0 && <small className="cost-sheet-partial">Partial quantity</small>}</td><td>{halfMoney(resource.totalCost, resource)}</td><td>{resource.category}</td></tr>
}

function SortableCostRow({ table, resource, disabled, readOnly, override, selected, number, halfNumber, halfMoney, groupTarget, groupArrival, showGroupDropZone, onMenu, onMenuButton, onSelect, onRename, onUnmerge }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: resource.rowId, disabled })
  const style = { transform: CSS.Transform.toString(transform), transition }
  const isResource = resource.rowId.startsWith('resource:')
  const material = table === 'material'
  const meta = resource.reportingMeta
  const original = meta?.original ?? resource
  const originalAmount = original.unit === 'Mixed units' ? '' : formatNumber(original.totalQuantity)
  const tooltip = override && `Original: ${originalAmount} ${original.unit} · Reporting: ${meta ? formatNumber(resource.totalQuantity) : ''} ${override.displayUnit ?? original.unit} · Source: ${override.quantitySource}`
  const drag = disabled ? {} : listeners
  const menu = <button type="button" className="cost-sheet-menu-trigger" aria-label={`Actions for ${resource.name}`} aria-haspopup="menu" onClick={onMenuButton}>⋯</button>
  return <tr ref={setNodeRef} data-cost-sheet-row data-cost-sheet-id={resource.rowId} style={style} className={[isDragging && 'is-dragging', groupTarget && 'is-group-target', groupArrival && 'is-group-arrival'].filter(Boolean).join(' ')} onContextMenu={onMenu}>
    <th scope="row" className="cost-sheet-drag-surface" {...drag} {...(!disabled ? attributes : {})} aria-describedby="cost-sheet-reorder-help">
      {resource.name}{override && <span className="report-indicator" title={tooltip} aria-label={tooltip}>{meta?.valid === false ? ' ⚠' : ' ⇄'}</span>}
      {resource.memberCount === 1 && <small> · 1 member remains</small>}{resource.memberCount > 1 && <small> · {resource.memberCount} members</small>}{readOnly && menu}
    </th>
    <td className="cost-sheet-drag-surface" {...drag}>{resource.unit || '—'}</td>
    <td className="cost-sheet-drag-surface" {...drag}>{halfNumber(resource.totalQuantity, resource)}</td>
    {material ? <td className="cost-sheet-drag-surface" {...drag}>{halfMoney(resource.averageCost, resource)}</td> : <td>{number(resource.unitCost, meta ? 6 : undefined)}{resource.incompleteQuantityLines > 0 && <small className="cost-sheet-partial">Partial quantity</small>}</td>}
    <td className="cost-sheet-drag-surface" {...(material ? drag : {})}>{halfMoney(resource.totalCost, resource)}</td>{!material && <td>{resource.category}</td>}
    {!readOnly && <td className="cost-sheet-row-controls">
      {!disabled && <button type="button" className="cost-sheet-drag-handle" aria-label={`Reorder ${resource.name}`} {...attributes} {...listeners}>⠿</button>}
      {isResource && <input type="checkbox" aria-label={`Select ${resource.name} to merge`} disabled={disabled} checked={selected} onChange={(event) => onSelect(event.target.checked)} />}
      {menu}
      {!isResource && (showGroupDropZone ? <span className="cost-sheet-group-drop-zone" aria-hidden="true">Drop to add</span> : <span className="cost-sheet-group-actions"><button type="button" disabled={disabled} onClick={onRename}>Rename</button><button type="button" disabled={disabled} onClick={onUnmerge}>Unmerge</button></span>)}
    </td>}
  </tr>
}
