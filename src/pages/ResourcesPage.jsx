import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownAZ, ArrowUpAZ, Check, Copy, Filter, Plus, Trash2, X } from 'lucide-react'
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

const EMPTY_UNASSIGNED_ITEMS = []

const resourceColumns = [
  { key: 'resource', label: 'Resource', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'resource') },
  { key: 'unit', label: 'Unit', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'unit') },
  { key: 'boqQty', label: 'Total Quantity', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'boqQty') },
  { key: 'rate', label: 'Rate', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'rate') },
  { key: 'resourceTotalCost', label: 'Total Cost', index: COLUMN_DEFINITIONS.length },
  { key: 'costPercentage', label: 'Cost %', index: COLUMN_DEFINITIONS.length + 1 },
  { key: 'remark', label: 'Status', index: COLUMN_DEFINITIONS.findIndex((column) => column.key === 'remark') },
]
const defaultResourceWidths = [300, 95, 155, 140, 165, 105, 170]
const resourceWidthStorageKey = (projectId) => `project-resources-columns-v1:${projectId}`
const scenarioDocumentPayload = ({ projectId, scenarios, decisions }) => ({ projectId, scenarios, decisions })

export function ResourcesPage() {
  const project = useWorkspaceStore((state) => state.project)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const setResourceRate = useWorkspaceStore((state) => state.setResourceRate)
  const applyResourceScenario = useWorkspaceStore((state) => state.applyResourceScenario)
  const preferences = useUiStore((state) => state.preferences)
  const [drafts, setDrafts] = useState({})
  const [errors, setErrors] = useState({})
  const [filters, setFilters] = useState({})
  const [sort, setSort] = useState({ col: resourceColumns[0].index, direction: 'asc' })
  const [resourceSnapshot, setResourceSnapshot] = useState(null)
  const [openFilter, setOpenFilter] = useState(null)
  const [editingKey, setEditingKey] = useState(null)
  const [columnWidths, setColumnWidths] = useState(defaultResourceWidths)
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
  const unassignedItems = project?.unassignedItems ?? EMPTY_UNASSIGNED_ITEMS
  const resources = useMemo(() => summarizeProjectResources(sheets, unassignedItems), [sheets, unassignedItems])
  const livePreview = useMemo(() => buildResourceScenarioPreview(sheets, {}, unassignedItems), [sheets, unassignedItems])
  // Adapter rows are ephemeral: they map resource aggregates to worksheet filter keys.
  const resourceFilterRows = useMemo(() => resources.map((resource) => ({
    ...resource,
    id: resource.key,
    resource: resource.name,
    boqQty: resource.quantity,
    rate: resource.rateStatus === 'consistent' ? resource.rate : null,
    resourceTotalCost: resource.totalCost,
    costPercentage: resource.costPercentage,
    remark: resourceRateStatusLabel(resource.rateStatus),
  })), [resources])
  const filteredResourceIds = resourceSnapshot?.projectId === project?.id ? resourceSnapshot.ids : null
  const visibleResourceIds = useMemo(() => filteredResourceIds === null
    ? projectVisibleRowIds(resourceFilterRows, filters, sort)
    : filteredResourceIds.filter((id) => resourceFilterRows.some((row) => row.id === id)), [resourceFilterRows, filters, sort, filteredResourceIds])
  const resourceByKey = useMemo(() => new Map(resources.map((resource) => [resource.key, resource])), [resources])
  const filteredResources = resolveVisibleRows(resources.map((resource) => ({ ...resource, id: resource.key })), visibleResourceIds)
  const selectedScenario = scenarios.find((scenario) => scenario.id === selectedScenarioId) ?? null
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
        ? [saved[0], saved[1], saved[2], saved[3], defaultResourceWidths[4], defaultResourceWidths[5], saved[4]]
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
  const beginRateEdit = (resource) => {
    setEditingKey(resource.key)
    setDrafts((current) => ({ ...current, [resource.key]: resource.rateExpression ?? (resource.rates.length === 1 ? String(resource.rates[0]) : '') }))
    setErrors((current) => ({ ...current, [resource.key]: '' }))
  }
  const rateStatusText = (resource) => resource.rateStatus === 'multiple'
    ? `Multiple rates across ${resource.lineCount} matching rows: ${resource.rates.map(String).join(', ')}${resource.blankRateLines ? `; ${resource.blankRateLines} row${resource.blankRateLines === 1 ? '' : 's'} missing a rate` : ''}`
    : resource.rateStatus === 'missing' ? 'No rate entered'
      : resource.rateStatus === 'incomplete' ? `${resource.blankRateLines} line${resource.blankRateLines === 1 ? '' : 's'} missing a rate`
        : 'Shared rate'

  const updateRate = async (resource) => {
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
      const currentState = useWorkspaceStore.getState()
      const currentResource = summarizeProjectResources(currentState.sheets, currentState.project?.unassignedItems ?? []).find((item) => item.key === resource.key)
      const rowCount = currentResource?.lineCount ?? 0
      const sheetCount = new Set((currentResource?.references ?? []).map((reference) => reference.sheetId)).size
      await setResourceRate(resource.key, parsed.value, parsed.expression)
      setDrafts((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setErrors((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setEditingKey(null)
      notify(`Applied ${resource.name} rate to ${rowCount} matching row${rowCount === 1 ? '' : 's'} across ${sheetCount} worksheet${sheetCount === 1 ? '' : 's'}.`)
    } catch (error) { setErrors((current) => ({ ...current, [resource.key]: error.message })) }
  }

  const clearRate = async (resource) => {
    try {
      const currentState = useWorkspaceStore.getState()
      const currentResource = summarizeProjectResources(currentState.sheets, currentState.project?.unassignedItems ?? []).find((item) => item.key === resource.key)
      const rowCount = currentResource?.lineCount ?? 0
      const sheetCount = new Set((currentResource?.references ?? []).map((reference) => reference.sheetId)).size
      await setResourceRate(resource.key, null)
      setDrafts((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setErrors((current) => { const next = { ...current }; delete next[resource.key]; return next })
      setEditingKey(null)
      notify(`Cleared the rate for ${rowCount} matching row${rowCount === 1 ? '' : 's'} across ${sheetCount} worksheet${sheetCount === 1 ? '' : 's'}.`)
    } catch (error) { setErrors((current) => ({ ...current, [resource.key]: error.message })) }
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

  const updateScenario = (updater) => setScenarios((current) => current.map((scenario) => scenario.id === selectedScenarioId ? updater(scenario) : scenario))
  const createScenario = () => {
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
    if (!selectedScenario) return
    const name = window.prompt('Rename scenario', selectedScenario.name)
    if (name === null) return
    const error = validateScenarioName(name, scenarios, selectedScenario.id)
    if (error) { setScenarioNotice(error); return }
    updateScenario((scenario) => ({ ...scenario, name: name.trim() }))
    setScenarioNotice('')
  }
  const duplicateScenario = () => {
    if (!selectedScenario) return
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
    if (!selectedScenario || !window.confirm(`Delete scenario “${selectedScenario.name}”? This does not change Cost Load rates.`)) return
    const remaining = scenarios.filter((scenario) => scenario.id !== selectedScenario.id)
    setScenarios(remaining)
    setSelectedScenarioId(remaining[0]?.id ?? null)
    setCompareScenarioIds((current) => current.filter((id) => id !== selectedScenario.id))
  }
  const addScenarioOverride = () => {
    if (!selectedScenario || !newOverrideKey) return
    if (Object.keys(selectedScenario.rates).length >= 100) { setScenarioNotice('A scenario can contain up to 100 resource overrides.'); return }
    const resource = resourceByKey.get(newOverrideKey)
    if (!resource) return
    updateScenario((scenario) => ({ ...scenario, rates: { ...scenario.rates, [newOverrideKey]: resource.rateExpression ?? (resource.rates.length === 1 ? String(resource.rates[0]) : '') }, quotes: { ...(scenario.quotes ?? {}), [newOverrideKey]: { supplier: '', quoteReference: '', quoteDate: '', validUntil: '', currency: '', note: '' } } }))
    setNewOverrideKey('')
  }
  const beginApplyScenario = () => {
    if (!selectedScenario || Object.keys(scenarioPreview.errors).length || !scenarioPreview.items.length) return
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
    if (!applyConfirmation) return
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

  return <div className="page-wrap resources-page">
    <header className="page-heading resources-heading">
      <div><p className="eyebrow">PROJECT WORKSPACE</p><h1>Resources</h1><p className="subtitle">{project.name} · Aggregated from all Cost Load sheets.</p></div>
      <div className="resources-heading-actions"><button type="button" className="secondary-button" onClick={createScenario}><Plus aria-hidden="true" /> New scenario</button><Link className="secondary-button" to={projectRoutePath(project)}>Open Cost Load</Link></div>
    </header>
    <section className="resource-scenario-panel" aria-labelledby="resource-scenario-title">
      <div className="resource-scenario-heading"><div><h2 id="resource-scenario-title">What-if scenarios</h2><p>Test alternative rates without changing the live estimate. Scenarios are saved in this browser for this project only.</p></div>
        <div className="resource-scenario-controls"><label htmlFor="resource-scenario-select">Scenario</label><select id="resource-scenario-select" value={selectedScenarioId ?? ''} onChange={(event) => setSelectedScenarioId(event.target.value || null)}><option value="">Select a scenario</option>{scenarios.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenario.name}</option>)}</select>
        {selectedScenario && <><button type="button" aria-label="Rename scenario" title="Rename" onClick={renameScenario}>Rename</button><button type="button" aria-label="Duplicate scenario" title="Duplicate" onClick={duplicateScenario}><Copy aria-hidden="true" /></button><button type="button" aria-label="Delete scenario" title="Delete" onClick={deleteScenario}><Trash2 aria-hidden="true" /></button></>}</div>
      </div>
      {!scenarioStorageSaved && <p className="resource-error" role="status">Not saved in this browser. The scenario remains available for this visit.</p>}
      {scenarioStorageUnavailable && <p className="resource-warning" role="status">Browser storage is unavailable. Scenarios remain available for this visit but cannot be saved.</p>}
      {scenarioLoadError && <div className="resource-storage-recovery" role="alert"><span>{scenarioLoadError}</span><button type="button" onClick={resetInvalidScenarioStorage}>Discard unreadable data and start fresh</button></div>}
      {!scenarioStorageSaved && !scenarioLoadError && <div className="resource-storage-recovery" role="alert"><span>Scenario changes could not be saved. Navigation and backup are blocked until you reload or resolve this conflict.</span><button type="button" onClick={reloadScenarioDocument}>Discard edits and reload saved data</button></div>}
      {!scenarioStorageCanSave && !scenarioStorageUnavailable && <div className="resource-storage-recovery" role="alert"><span>Saved scenario data could not be read and will not be overwritten automatically.</span><button type="button" onClick={resetInvalidScenarioStorage}>Discard unreadable data and start fresh</button></div>}
      {!decisionStorageSaved && <p className="resource-warning" role="status">Decision history is not saved in this browser.</p>}
      {decisionStorageUnavailable && <p className="resource-warning" role="status">Browser storage is unavailable. Decision notes remain available for this visit but cannot be saved.</p>}
      {!decisionStorageCanSave && !decisionStorageUnavailable && <div className="resource-storage-recovery" role="alert"><span>Saved decision history could not be read and is preserved until you choose an action.</span><button type="button" onClick={resetInvalidDecisionHistory}>Discard unreadable history</button></div>}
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
    </section>
    {!resources.length ? <section className="resources-empty"><h2>No resources yet</h2><p>Add named resources in Cost Load and they will appear here automatically.</p><Link className="primary-button" to={projectRoutePath(project)}>Go to Cost Load</Link></section>
      : <>
        <div className="resources-table-toolbar"><span>{filteredResources.length.toLocaleString()} <span className="resource-count-total">of {resources.length.toLocaleString()} resources</span></span>{activeFilterCount > 0 && <button type="button" onClick={clearAllFilters}>Clear all filters</button>}</div>
        {filteredResources.length === 0 ? <div className="resources-no-results">No matching resources. <button type="button" onClick={clearAllFilters}>Clear filters</button></div>
          : <div className="resources-table-scroll"><table className="resources-table" style={{ width: `${columnWidths.reduce((sum, width) => sum + width, 0)}px`, minWidth: `${columnWidths.reduce((sum, width) => sum + width, 0)}px` }}>
            <colgroup>{columnWidths.map((width, index) => <col key={index} style={{ width: `${width}px` }} />)}</colgroup>
            <thead><tr>{resourceColumns.map((column) => {
              const key = column.key
              const isFiltered = Boolean(filters[key] && (filters[key].search || filters[key].condition || filters[key].selected !== null))
              const sorted = sort?.col === column.index
              const sortIcon = sorted ? sort.direction === 'asc' ? <ArrowUpAZ aria-hidden="true" /> : <ArrowDownAZ aria-hidden="true" /> : <Filter aria-hidden="true" />
              return <th scope="col" key={key} className={isFiltered ? 'has-resource-filter' : ''}>
                <div className={`resource-header-content${['boqQty', 'rate', 'resourceTotalCost', 'costPercentage'].includes(key) ? ' is-numeric' : ''}`}>
                  <span>{column.label}</span>
                  <button type="button" className="resource-filter-button column-filter-trigger" ref={(node) => { filterButtonRefs.current[key] = node }} aria-label={`Filter ${column.label}${isFiltered ? ', filter active' : ''}`} aria-expanded={openFilter === key} title={`Filter ${column.label}`} onClick={() => setOpenFilter((current) => current === key ? null : key)}>{sortIcon}{isFiltered && <i />}</button>
                  <span className="resource-column-resize" role="separator" aria-label={`Resize ${column.label} column`} aria-orientation="vertical" aria-valuemin={COLUMN_WIDTH_MIN} aria-valuemax={COLUMN_WIDTH_MAX} aria-valuenow={columnWidths[resourceColumns.indexOf(column)]} tabIndex={0} onPointerDown={(event) => beginResize(event, resourceColumns.indexOf(column))} onKeyDown={(event) => resizeByKeyboard(event, resourceColumns.indexOf(column))} onDoubleClick={() => resetColumnWidth(resourceColumns.indexOf(column))} />
                </div>
              </th>
             })}</tr></thead>
            <tbody>{filteredResources.map((resource) => {
              const isEditing = editingKey === resource.key
              return <tr key={resource.key}>
                <td className="resource-name-cell" title={`${resource.lineCount} Cost Load lines`}>{resource.name}<small>{resource.lineCount}</small></td>
                <td>{resource.unit || <span className="resource-muted">—</span>}</td>
                <td className="resource-number-cell" title={resource.incompleteQuantityLines ? `${resource.incompleteQuantityLines} line(s) missing CQBI, CR, or BOQ Quantity` : 'All lines have quantity inputs'}>{shownNumber(resource.quantity)}{resource.incompleteQuantityLines > 0 && <span className="resource-inline-warning" aria-label={`${resource.incompleteQuantityLines} incomplete quantity lines`}>!</span>}</td>
               <td className="resource-number-cell">
                   {isEditing ? <div className="resource-rate-editor"><input autoFocus aria-label={`Project-wide unit rate for ${resource.name} ${resource.unit}`} inputMode="text" value={rateText(resource)} aria-invalid={Boolean(errors[resource.key])} onChange={(event) => { setDrafts((current) => ({ ...current, [resource.key]: event.target.value })); setErrors((current) => ({ ...current, [resource.key]: '' })) }} onKeyDown={(event) => { if (event.key === 'Enter') updateRate(resource); if (event.key === 'Escape') { setEditingKey(null); setErrors((current) => ({ ...current, [resource.key]: '' })) } }} /><button type="button" aria-label={`Apply rate to all ${resource.lineCount} matching rows`} title={`Apply rate to all ${resource.lineCount} matching rows`} onClick={() => updateRate(resource)}><Check /></button><button type="button" aria-label="Cancel rate edit" title="Cancel" onClick={() => { setEditingKey(null); setErrors((current) => ({ ...current, [resource.key]: '' })) }}><X /></button>{resource.rates.length > 0 && <button type="button" className="resource-editor-clear" aria-label={`Clear rate for all ${resource.lineCount} matching rows`} title={`Clear rate for all ${resource.lineCount} matching rows`} onClick={() => clearRate(resource)}>Clear all</button>}<small className="resource-rate-scope">Applies to all {resource.lineCount} matching rows across {new Set(resource.references.map((reference) => reference.sheetId)).size} worksheets (same resource and unit).</small>{errors[resource.key] && <span className="resource-error" role="alert">{errors[resource.key]}</span>}</div>
                      : <button type="button" className={`resource-rate-cell${resource.rateStatus === 'multiple' ? ' is-multiple' : ''}`} title={resource.rateStatus === 'multiple' ? `${rateStatusText(resource)}. Click to apply one rate to all matching rows.` : 'Click to apply a rate to all matching rows'} onClick={() => beginRateEdit(resource)} onKeyDown={(event) => { if (event.key === 'Enter') beginRateEdit(resource) }}>{resource.rateStatus === 'consistent' ? shownNumber(resource.rate, preferences?.costDecimals) : resource.rateStatus === 'multiple' ? <span className="resource-multiple-values">Multiple rates</span> : <span className="resource-muted">—</span>}</button>}
                </td>
                <td className="resource-number-cell resource-cost-cell" title={resource.incompleteCostLines ? `${resource.incompleteCostLines} line(s) missing a calculable total cost` : 'Total cost across all matching Cost Load lines'}>{shownCost(resource.totalCost)}{resource.incompleteCostLines > 0 && <span className="resource-inline-warning" aria-label={`${resource.incompleteCostLines} incomplete cost lines`}>!</span>}</td>
                <td className="resource-number-cell">{resource.costPercentage === null ? '—' : `${shownNumber(resource.costPercentage, 2)}%`}</td>
                <td className="resource-status-cell"><span className={`resource-status resource-status-${resource.rateStatus}`} title={rateStatusText(resource)}>{resourceRateStatusLabel(resource.rateStatus)}</span>{resource.rateStatus === 'multiple' && resource.blankRateLines > 0 && <span className="resource-status resource-status-warning" title={`${resource.blankRateLines} matching row(s) are missing a rate`}>{resource.blankRateLines} missing</span>}{resource.incompleteQuantityLines > 0 && <span className="resource-status resource-status-warning" title={`${resource.incompleteQuantityLines} quantity line(s) incomplete`}>Qty partial</span>}</td>
              </tr>
            })}</tbody>
          </table></div>}
      </>}
    {applyDialogOpen && applyConfirmation && <Modal title="Confirm scenario application" onClose={() => { setApplyDialogOpen(false); setApplyConfirmation(null); setApplyError('') }}>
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
        <footer className="modal-actions"><button className="secondary-button" type="button" onClick={() => { setApplyDialogOpen(false); setApplyConfirmation(null); setApplyError('') }}>Cancel</button><button className="primary-button" type="submit" disabled={!scenarioDecisionReason.trim() || scenarioDecisionReason.trim().length > 500 || (confirmationHasExpiredQuote && !expiredQuoteAcknowledged)}>Apply scenario</button></footer>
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
