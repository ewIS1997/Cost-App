// Owns loaded workspace, grouped history and dirty/failed save state; persistence stays in repositories.
import { create } from 'zustand'
import { saveResourcePricing } from '../database/repositories.js'
import { HISTORY_BYTE_LIMIT, HISTORY_ENTRY_LIMIT, SHEET_NAME_LIMIT } from '../domain/constants.js'
import { validateWorksheet } from '../domain/validation.js'
import { projectVisibleRowIds } from '../domain/projection.js'
import { hasActiveFilters, reconcileNewVisibleIds } from '../features/filtering/visibleRowSnapshot.js'
import { getProjectResourceKey, summarizeProjectResources } from '../domain/projectResources.js'
import { updateWorksheetRowRate } from '../domain/worksheetRates.js'
import { areScenarioRowsCurrent, buildResourceScenarioPreview } from '../domain/resourceScenarios.js'
import { reconcileReportRemarks } from '../domain/reportRemarks.js'
import { resourceCodeMoves } from '../domain/boqCodeEdits.js'
import { reconcileReportDescriptions } from '../domain/reportDescriptions.js'
import { reconcileReportItemText as reconcileItemText } from '../domain/reportItemText.js'
import { assertCostDraft } from '../domain/costRevisions.js'
import { assertReportMutationBase, createReportMutationBase } from '../domain/reportMutationBase.js'
import { createId } from '../domain/normalization.js'
import { reconcileProjectBoqCategories, reconcileSheetBoqCategories } from '../domain/boqCategories.js'
import { applyProjectResourceRates, createAssembly, createSheet, createSheetRowDeletionIntent, deleteAssembly, deleteSheet, duplicateSheet, loadProjectWithSheets, readSettings, renameAssembly, renameSheet, renameProjectResource, saveProjectMetadata, saveProjectResourceCategories, saveProjectResourceCategoryDefinition, saveProjectCostSheetAdjustments, saveProjectCostSheetPresentation, saveBoqCategoryChange, saveCoordinator, saveReportTableChanges } from '../database/repositories.js'
import { flushResourceScenarioDocument } from '../database/resourceScenarioRepository.js'

const clone = (value) => structuredClone(value)
const uniqueSheetName = (sheets, base) => {
  const name = String(base).trim()
  if (!name || name.length > SHEET_NAME_LIMIT) throw new Error(`Sheet names must be 1-${SHEET_NAME_LIMIT} characters.`)
  if (sheets.some((sheet) => sheet.name.localeCompare(name, undefined, { sensitivity: 'accent' }) === 0)) throw new Error('Sheet names must be unique.')
  return name
}
const historySize = (entries) => entries.reduce((total, entry) => total + JSON.stringify(entry).length, 0)
const sameViewValue = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Only column criteria and sort belong to the saved worksheet. Category choices
// and the captured membership of a filtered view live in this session.
function viewSnapshot(state, sheet) {
  const { filters, sort = null, rows } = sheet.data
  const session = state.costViews[sheet.id]
  let ids = null
  if (hasActiveFilters(filters)) {
    ids = session?.ids ? reconcileNewVisibleIds({ rows, knownIds: session.knownIds, visibleIds: session.ids, filters, sort }).visibleIds
      : projectVisibleRowIds(rows, filters, sort)
  }
  return { kind: 'cost-view', filters, sort, ids, categoryId: session?.categoryId ?? 'all', categorySort: session?.categorySort ?? null }
}
const historyComparable = (data) => {
  const comparable = clone(data)
  delete comparable.filters
  delete comparable.sort
  return comparable
}
const sameHistoryData = (left, right) => JSON.stringify(historyComparable(left)) === JSON.stringify(historyComparable(right))
let loadGeneration = 0
const deriveSaveStatus = (dirtySheetIds, failedSheetIds) => failedSheetIds.length ? 'Save failed' : dirtySheetIds.length ? 'Saving...' : 'Saved'
let syncSaveSubscriptions = () => {}

export const useWorkspaceStore = create((set, get) => {
  const subscriptions = new Map()
  const navigationGuards = new Set()
  const runNavigationGuards = async () => {
    for (const guard of [...navigationGuards]) if (!await guard()) return false
    return true
  }
  const rateOperations = { undo: [], redo: [] }
  const groupedHistoryMarkers = new Map()
  const reportOperations = { undo: [], redo: [] }
  let reportWriteInProgress = false
  const assertNoReportWrite = () => {
    if (reportWriteInProgress) throw new Error('A Report edit is being saved. Wait for it to finish, then try again.')
  }
  const deletionHistory = new Map()
  const historyMarkersFor = (sheetId) => {
    if (!groupedHistoryMarkers.has(sheetId)) groupedHistoryMarkers.set(sheetId, { undo: [], redo: [] })
    return groupedHistoryMarkers.get(sheetId)
  }
  const alignHistoryMarkers = (markers, history) => history.length ? markers.slice(-history.length) : []
  function applyView(state, sheet, view, histories) {
    const { filters, sort, ids, categorySort } = view
    const categoryId = ['all', 'none'].includes(view.categoryId) || state.project.boqCategoryDefinitions?.some(c => c.id === view.categoryId) ? view.categoryId : 'all'
    const session = { categoryId, categorySort, ids, knownIds: ids ? sheet.data.rows.map(row => row.id) : null }
    const changed = !sameViewValue(filters, sheet.data.filters) || !sameViewValue(sort, sheet.data.sort ?? null)
    const next = changed ? { ...sheet, data: { ...sheet.data, filters, sort } } : sheet
    set({ histories, costViews: { ...state.costViews, [sheet.id]: session },
      sheets: changed ? state.sheets.map(item => item.id === sheet.id ? next : item) : state.sheets })
    if (changed) saveCoordinator.schedule(next)
  }
  const invalidateGroupedRedoFor = (sheetIds, histories) => {
    const affected = new Set(sheetIds)
    let expanded = true
    while (expanded) {
      expanded = false
      for (const operation of rateOperations.redo) {
        if (!operation.changes.some((change) => affected.has(change.sheetId))) continue
        for (const change of operation.changes) {
          if (!affected.has(change.sheetId)) { affected.add(change.sheetId); expanded = true }
        }
      }
    }
    const invalidated = rateOperations.redo.filter((operation) => operation.changes.some((change) => affected.has(change.sheetId)))
    if (!invalidated.length) return histories

    rateOperations.redo = rateOperations.redo.filter((operation) => !invalidated.includes(operation))
    for (const sheetId of affected) {
      const groupMarkers = historyMarkersFor(sheetId)
      groupMarkers.redo = []
      const deletionMarkers = deletionHistory.get(sheetId)
      if (deletionMarkers) deletionMarkers.redo = []
      const history = histories[sheetId] ?? { undo: [], redo: [] }
      histories[sheetId] = { ...history, redo: [] }
    }
    return histories
  }
  const clearGroupedHistoryFor = (sheetId) => {
    const affected = new Set([sheetId])
    let changed = true
    while (changed) {
      changed = false
      for (const direction of ['undo', 'redo']) for (const operation of rateOperations[direction]) {
        if (operation.changes.some((change) => affected.has(change.sheetId))) {
          for (const change of operation.changes) if (!affected.has(change.sheetId)) { affected.add(change.sheetId); changed = true }
        }
      }
    }
    for (const id of affected) {
      groupedHistoryMarkers.set(id, { undo: [], redo: [] })
      deletionHistory.delete(id)
    }
    for (const direction of ['undo', 'redo']) rateOperations[direction] = rateOperations[direction].filter((operation) => !operation.changes.some((change) => affected.has(change.sheetId)))
    return affected
  }
  // Grouped edits cross sheet boundaries and must be saved/undone as one operation.
  const commitSheetGroup = (changes) => {
    assertNoReportWrite()
    const current = get()
    assertCostDraft(current.project)
    const prepared = changes.map(({ sheetId, data }) => {
      const sheet = current.sheets.find((item) => item.id === sheetId)
      if (!sheet) throw new Error('A worksheet in this project is no longer available.')
      data.reportRemarks = reconcileReportRemarks(data.reportRemarks, sheet.data.rows, data.rows)
      data.reportDescriptions = reconcileReportDescriptions(data.reportDescriptions, sheet.data.rows, data.rows)
      data.reportItemText = reconcileItemText(data.reportItemText, sheet.data.rows, data.rows)
      const errors = validateWorksheet(data)
      if (errors.length) throw new Error(errors[0])
      return { before: clone(sheet.data), sheet: { ...sheet, data: clone(data) } }
    }).filter(({ before, sheet }) => JSON.stringify(before) !== JSON.stringify(sheet.data))
    if (!prepared.length) return []
    const groupId = createId()
    let histories = invalidateGroupedRedoFor(prepared.map(({ sheet }) => sheet.id), { ...current.histories })
    const dirty = new Set(current.dirtySheetIds), failed = new Set(current.failedSheetIds)
    for (const { before, sheet } of prepared) {
      const undo = [...(histories[sheet.id]?.undo ?? []), before]
      while (undo.length > HISTORY_ENTRY_LIMIT || historySize(undo) > HISTORY_BYTE_LIMIT) undo.shift()
      histories[sheet.id] = { undo, redo: [] }
      const groupMarkers = historyMarkersFor(sheet.id)
      groupMarkers.undo = alignHistoryMarkers([...groupMarkers.undo, groupId], undo)
      groupMarkers.redo = []
      const markers = deletionHistory.get(sheet.id) ?? { undo: [], redo: [] }
      markers.undo = alignHistoryMarkers([...markers.undo, null], undo)
      markers.redo = []
      deletionHistory.set(sheet.id, markers)
      dirty.add(sheet.id); failed.delete(sheet.id)
    }
    rateOperations.undo.push({ id: groupId, changes: prepared.map(({ before, sheet }) => ({ sheetId: sheet.id, before, after: clone(sheet.data) })) })
     const boqCategoryAssignments = prepared.reduce((assignments, change) => reconcileSheetBoqCategories(assignments, change.sheet.id, change.before.rows, change.sheet.data.rows), current.project.boqCategoryAssignments ?? {})
     set({ project: { ...current.project, boqCategoryAssignments }, sheets: current.sheets.map((item) => prepared.find((change) => change.sheet.id === item.id)?.sheet ?? item), histories, dirtySheetIds: [...dirty], failedSheetIds: [...failed], saveStatus: deriveSaveStatus([...dirty], [...failed]) })
    const affectedIds = prepared.map(({ sheet }) => sheet.id)
    saveCoordinator.saveGroup(() => {
      const latest = get().sheets
      return affectedIds.map((id) => latest.find((sheet) => sheet.id === id)).filter(Boolean)
    }).catch(() => {
      const latest = get(), failedIds = new Set(latest.failedSheetIds), dirtyIds = new Set(latest.dirtySheetIds)
      prepared.forEach(({ sheet }) => { failedIds.add(sheet.id); dirtyIds.add(sheet.id) })
      set({ failedSheetIds: [...failedIds], dirtySheetIds: [...dirtyIds], saveStatus: 'Save failed' })
    })
    return prepared.map(({ sheet }) => sheet.id)
  }
  const applyGroupedRateHistory = (sheetId, direction) => {
    assertNoReportWrite()
    const source = direction === 'undo' ? rateOperations.undo : rateOperations.redo
    const target = direction === 'undo' ? rateOperations.redo : rateOperations.undo
    const markersForSheet = historyMarkersFor(sheetId)
    const groupId = markersForSheet[direction].at(-1)
    if (!groupId) return 'not-applicable'
    const operationIndex = source.findIndex((item) => item.id === groupId)
    if (operationIndex < 0) return 'blocked'
    const operation = source[operationIndex]
    const state = get()
    assertCostDraft(state.project)
    const boundary = direction === 'undo' ? 'after' : 'before'
    const historyBoundary = direction === 'undo' ? 'before' : 'after'
    // A later ordinary edit has its own history entry and remains independently
    // undoable. Only intercept when this group's snapshot is the next boundary.
    if (operation.changes.some((change) => {
      const memberHistory = state.histories[change.sheetId] ?? { undo: [], redo: [] }
      return historyMarkersFor(change.sheetId)[direction].at(-1) !== groupId
        || !sameHistoryData(memberHistory[direction].at(-1), change[historyBoundary])
    })) return 'blocked'
    const matches = operation.changes.every((change) => sameHistoryData(state.sheets.find((sheet) => sheet.id === change.sheetId)?.data, change[boundary]))
    if (!matches) return 'blocked'
    const changes = operation.changes.map((change) => {
      const current = state.sheets.find((sheet) => sheet.id === change.sheetId)?.data
      const data = clone(change[direction === 'undo' ? 'before' : 'after'])
      data.filters = clone(current?.filters ?? {})
      data.sort = clone(current?.sort ?? null)
      return { sheetId: change.sheetId, data }
    })
    for (const change of changes) {
      const errors = validateWorksheet(change.data)
      if (errors.length) throw new Error(errors[0])
    }
    const histories = { ...state.histories }, dirty = new Set(state.dirtySheetIds), failed = new Set(state.failedSheetIds)
    for (const change of changes) {
      const history = histories[change.sheetId] ?? { undo: [], redo: [] }
      const current = state.sheets.find((sheet) => sheet.id === change.sheetId).data
      if (direction === 'undo') {
        histories[change.sheetId] = { undo: history.undo.slice(0, -1), redo: [...history.redo, current] }
      } else histories[change.sheetId] = { undo: [...history.undo, clone(current)], redo: history.redo.slice(0, -1) }
      const markers = deletionHistory.get(change.sheetId) ?? { undo: [], redo: [] }
      markers[direction === 'undo' ? 'redo' : 'undo'].push(markers[direction === 'undo' ? 'undo' : 'redo'].pop() ?? null)
      deletionHistory.set(change.sheetId, markers)
      const groupMarkers = historyMarkersFor(change.sheetId)
      groupMarkers[direction === 'undo' ? 'redo' : 'undo'].push(groupMarkers[direction === 'undo' ? 'undo' : 'redo'].pop() ?? null)
      dirty.add(change.sheetId); failed.delete(change.sheetId)
    }
     const boqCategoryAssignments = changes.reduce((assignments, change) => reconcileSheetBoqCategories(assignments, change.sheetId, state.sheets.find((sheet) => sheet.id === change.sheetId).data.rows, change.data.rows), state.project.boqCategoryAssignments ?? {})
     set({ project: { ...state.project, boqCategoryAssignments }, sheets: state.sheets.map((sheet) => { const change = changes.find((item) => item.sheetId === sheet.id); return change ? { ...sheet, data: change.data } : sheet }), histories, dirtySheetIds: [...dirty], failedSheetIds: [...failed], saveStatus: deriveSaveStatus([...dirty], [...failed]) })
    source.splice(operationIndex, 1); target.push(operation)
    const affectedIds = changes.map((change) => change.sheetId)
    saveCoordinator.saveGroup(() => {
      const latest = get().sheets
      return affectedIds.map((id) => latest.find((sheet) => sheet.id === id)).filter(Boolean)
    }).catch(() => {
      const latest = get(), failed = new Set(latest.failedSheetIds), dirty = new Set(latest.dirtySheetIds)
      affectedIds.forEach((id) => { failed.add(id); dirty.add(id) })
      set({ failedSheetIds: [...failed], dirtySheetIds: [...dirty], saveStatus: 'Save failed' })
    })
    return 'applied'
  }
  const applyReportHistory = async (direction) => {
    assertNoReportWrite()
    assertCostDraft(get().project)
    reportWriteInProgress = true
    try {
      const source = direction === 'undo' ? reportOperations.undo : reportOperations.redo
      const target = direction === 'undo' ? reportOperations.redo : reportOperations.undo
      const operation = source.at(-1)
      if (!operation) return false
      const expected = direction === 'undo' ? operation.after : operation.before
      const replacement = direction === 'undo' ? operation.before : operation.after
      const current = get()
      if (current.project?.id !== expected.project.id || JSON.stringify(current.project.unassignedItems ?? []) !== JSON.stringify(expected.project.unassignedItems ?? []) || JSON.stringify(current.project.boqCategoryAssignments ?? {}) !== JSON.stringify(expected.project.boqCategoryAssignments ?? {})) return false
      const expectedById = new Map(expected.sheets.map((sheet) => [sheet.id, sheet]))
      if (expected.sheets.some((sheet) => JSON.stringify(current.sheets.find((item) => item.id === sheet.id)?.data) !== JSON.stringify(sheet.data))) return false

      // History restores replace content too: protect them with the same durable
      // baseline as new Reports edits, not only the in-memory checks above.
      const expectedBase = createReportMutationBase(current.project, current.sheets)
      await get().flushProject(current.project.id)
      const latestBefore = get()
      assertReportMutationBase(latestBefore.project, latestBefore.sheets, expectedBase)
      assertCostDraft(latestBefore.project)
      if (JSON.stringify(latestBefore.project.boqCategoryAssignments ?? {}) !== JSON.stringify(expected.project.boqCategoryAssignments ?? {})) return false
      const replacementProject = { ...latestBefore.project, unassignedItems: clone(replacement.project.unassignedItems ?? []), boqCategoryAssignments: clone(replacement.project.boqCategoryAssignments ?? {}) }
      const replacementSheets = replacement.sheets.map((snapshot) => {
        const currentSheet = latestBefore.sheets.find((sheet) => sheet.id === snapshot.id)
        return { ...currentSheet, data: clone(snapshot.data) }
      })
      const moves = direction === 'undo' ? operation.after.attachmentMoves.map((move) => ({ fromSheetId: move.toSheetId, fromCode: move.toCode, toSheetId: move.fromSheetId, toCode: move.fromCode, rowIds: move.rowIds })) : operation.after.attachmentMoves
      await saveReportTableChanges({ project: replacementProject, sheets: replacementSheets.filter((sheet) => expectedById.has(sheet.id)), attachmentMoves: moves, expectedBase })
      const latest = get()
      if (latest.project?.id !== expected.project.id) {
        const error = new Error('The Report history edit was saved, but the active project changed. Reopen the original project to review it before retrying.')
        error.code = 'REPORT_SAVED_REOPEN'
        throw error
      }
      const replacementsById = new Map(replacementSheets.map((sheet) => [sheet.id, sheet]))
      const nextSheets = latest.sheets.map((sheet) => replacementsById.has(sheet.id) ? { ...sheet, data: clone(replacementsById.get(sheet.id).data) } : sheet)
      const nextProject = { ...latest.project, unassignedItems: replacementProject.unassignedItems, boqCategoryAssignments: replacementProject.boqCategoryAssignments }
      set({ project: nextProject, sheets: nextSheets, saveStatus: 'Saved' })
      source.pop(); target.push(operation)
      set({ reportUndoCount: reportOperations.undo.length, reportRedoCount: reportOperations.redo.length })
      return true
    } finally {
      reportWriteInProgress = false
    }
  }
  const onSheetSave = (sheetId, status) => {
    const state = get()
    if (!state.project || !state.sheets.some((sheet) => sheet.id === sheetId)) return
    const dirty = new Set(state.dirtySheetIds)
    const failed = new Set(state.failedSheetIds)
    if (status === 'Saved') { dirty.delete(sheetId); failed.delete(sheetId) }
    else {
      dirty.add(sheetId)
      if (status === 'Save failed') failed.add(sheetId)
    }
    set({ dirtySheetIds: [...dirty], failedSheetIds: [...failed], saveStatus: deriveSaveStatus([...dirty], [...failed]) })
  }
  syncSaveSubscriptions = () => {
    const state = get()
    const wanted = new Set(state.project ? state.sheets.map((sheet) => sheet.id) : [])
    for (const [sheetId, unsubscribe] of subscriptions) {
      if (!wanted.has(sheetId)) {
        unsubscribe()
        subscriptions.delete(sheetId)
      }
    }
    for (const sheetId of wanted) {
      if (!subscriptions.has(sheetId)) {
        subscriptions.set(sheetId, saveCoordinator.subscribe(sheetId, (status) => onSheetSave(sheetId, status)))
      }
    }
  }
  return ({
   project: null, sheets: [], assemblies: [], activeSheetId: null, histories: {}, costViews: {}, reportUndoCount: 0, reportRedoCount: 0, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved', loading: false, navigationGuard: runNavigationGuards,
  get activeSheet() { return get().sheets.find((sheet) => sheet.id === get().activeSheetId) ?? null },
    async load(projectId, force = false) {
      assertNoReportWrite()
     const generation = ++loadGeneration
     const current = get()
      if (current.project?.id === projectId && !force) {
        return { project: current.project, sheets: current.sheets, assemblies: current.assemblies }
      }
      if (current.project) await get().guardNavigation()
      assertNoReportWrite()
      if (generation !== loadGeneration) return null
      if (current.project && current.dirtySheetIds.length) await get().flushProject(current.project.id)
      assertNoReportWrite()
      if (generation !== loadGeneration) return null
      set({ loading: true, ...(current.project?.id !== projectId && { resourceClipboard: null }) })
      const loaded = await loadProjectWithSheets(projectId)
      assertNoReportWrite()
     if (generation !== loadGeneration) return null
     if (!loaded) {
        rateOperations.undo = []; rateOperations.redo = []; groupedHistoryMarkers.clear()
       set({ project: null, resourceClipboard: null, sheets: [], assemblies: [], activeSheetId: null, histories: {}, costViews: {}, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved', loading: false })
       syncSaveSubscriptions()
       return null
     }
     const activeSheetId = loaded.sheets.some((sheet) => sheet.id === loaded.project.activeSheetId) ? loaded.project.activeSheetId : loaded.sheets[0].id
     const histories = current.project?.id === projectId ? Object.fromEntries(Object.entries(current.histories).filter(([sheetId]) => loaded.sheets.some((sheet) => sheet.id === sheetId))) : {}
       if (current.project?.id !== projectId) { rateOperations.undo = []; rateOperations.redo = []; groupedHistoryMarkers.clear(); reportOperations.undo = []; reportOperations.redo = []; deletionHistory.clear() }
     set({ ...loaded, assemblies: loaded.assemblies ?? [], activeSheetId, histories, costViews: {}, reportUndoCount: reportOperations.undo.length, reportRedoCount: reportOperations.redo.length, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved', loading: false })
    syncSaveSubscriptions()
    return loaded
  },
    resourceClipboard: null,
    setResourceClipboard(clipboard) {
      const state = get()
      if (clipboard && (state.loading || clipboard.projectId !== state.project?.id || clipboard.sheetId !== state.activeSheetId)) return false
      set({ resourceClipboard: clipboard })
      return true
    },
    clear() { assertNoReportWrite(); loadGeneration++; rateOperations.undo=[];rateOperations.redo=[];groupedHistoryMarkers.clear();reportOperations.undo=[];reportOperations.redo=[];deletionHistory.clear();set({ project: null, resourceClipboard: null, sheets: [], assemblies: [], activeSheetId: null, histories: {}, costViews: {}, reportUndoCount: 0, reportRedoCount: 0, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved', navigationGuard: runNavigationGuards, loading: false }); syncSaveSubscriptions() },
    clearSheetHistory(sheetId) {
      const histories = { ...get().histories }
      for (const id of clearGroupedHistoryFor(sheetId)) delete histories[id]
      histories[sheetId] = { undo: [], redo: [] }
     reportOperations.undo = []; reportOperations.redo = []
     deletionHistory.delete(sheetId)
     const costViews = { ...get().costViews }
     delete costViews[sheetId]
     set({ histories, costViews, reportUndoCount: 0, reportRedoCount: 0 })
   },
    syncProject(project) { if (get().project?.id === project.id) set({ project }) },
    async changePricing(projectId, change) {
      if (get().project?.id !== projectId) throw new Error('The active project changed.')
      assertCostDraft(get().project)
      const saved = await saveResourcePricing(projectId, change)
      if (get().project?.id === projectId) set({ project: { ...get().project, ...saved } })
    },
    async changeBoqCategory(projectId, change) {
      assertNoReportWrite()
      if (get().project?.id !== projectId) throw new Error('The active project changed. Select the BOQ items again.')
      await get().flushProject(projectId)
      assertNoReportWrite()
      const saved = await saveBoqCategoryChange(projectId, change)
      if (get().project?.id !== projectId) throw new Error('The active project changed while saving categories.')
      set((state) => ({ project: {
        ...state.project,
        boqCategoryDefinitions: saved.project.boqCategoryDefinitions,
        boqCategoryAssignments: saved.project.boqCategoryAssignments,
        updatedAt: saved.project.updatedAt,
      } }))
      return saved.categoryId
    },
    async createResourceCategory(projectId, name) {
      if (get().project?.id !== projectId) throw new Error('The active project changed before the category could be saved.')
      const saved = await saveProjectResourceCategoryDefinition(projectId, name)
      if (get().project?.id !== projectId) throw new Error('The active project changed while the category was being saved.')
      const nextProject = { ...get().project, resourceCategoryDefinitions: saved.resourceCategoryDefinitions, updatedAt: saved.updatedAt }
      set({ project: nextProject })
      return nextProject
    },
    async setResourceCategories(projectId, assignments) {
     const state = get()
     if (!state.project || state.project.id !== projectId) throw new Error('The active project changed before categories could be saved.')
     if (!Array.isArray(assignments) || !assignments.length) return state.project
     const availableKeys = new Set(summarizeProjectResources(state.sheets, state.project.unassignedItems ?? []).map((resource) => resource.key))
     if (assignments.some(({ key }) => !availableKeys.has(key))) throw new Error('A selected resource is no longer available. Refresh the table and try again.')
      const saved = await saveProjectResourceCategories(projectId, assignments)
      if (get().project?.id !== projectId) throw new Error('The active project changed while categories were being saved.')
      const latest = get().project
      const nextProject = { ...latest, resourceCategories: saved.resourceCategories, updatedAt: saved.updatedAt }
      set({ project: nextProject })
      return nextProject
   },
   async renameResource(projectId, preview, resolutions, expectedRevision) {
     assertNoReportWrite()
     const state = get()
     if (state.project?.id !== projectId) throw new Error('The active project changed. Reopen the rename.')
     assertCostDraft(state.project)
     await get().flushProject(projectId)
     await flushResourceScenarioDocument(projectId)
     assertNoReportWrite()
     if (get().project?.id !== projectId) throw new Error('The active project changed. Reopen the rename.')
     const saved = await renameProjectResource(projectId, preview, resolutions, expectedRevision)
     if (get().project?.id !== projectId) throw new Error('The active project changed while renaming. Reload the project.')
     const changedById = new Map(saved.sheets.map((sheet) => [sheet.id, sheet]))
     set((current) => ({ project: saved.project, sheets: current.sheets.map((sheet) => changedById.get(sheet.id) ?? sheet) }))
     for (const sheet of saved.sheets) get().clearSheetHistory(sheet.id)
     return saved
   },
   async activateSheet(sheetId) {
    const { project, sheets } = get(); if (!project || !sheets.some((sheet) => sheet.id === sheetId)) return
    await get().guardNavigation()
    if (project.activeSheetId !== sheetId) {
      const next = { ...project, activeSheetId: sheetId }
      const saved = await saveProjectMetadata(next)
      const latest = get().project
       const nextProject = latest?.id === project.id ? { ...saved, resourceCategories: latest.resourceCategories ?? saved.resourceCategories, resourceCategoryDefinitions: latest.resourceCategoryDefinitions ?? saved.resourceCategoryDefinitions, boqCategoryDefinitions: latest.boqCategoryDefinitions ?? saved.boqCategoryDefinitions, boqCategoryAssignments: latest.boqCategoryAssignments ?? saved.boqCategoryAssignments } : saved
      set({ project: nextProject, activeSheetId: sheetId })
    } else set({ activeSheetId: sheetId })
  },
   async flushProject(projectId) {
     try {
       await saveCoordinator.flushProject(projectId)
     } catch (error) {
       set({ saveStatus: 'Save failed' })
       throw new Error(`Unable to save pending worksheet changes: ${error.message}`, { cause: error })
     }
   },
    async addSheet(name) {
      const { project, sheets } = get()
      assertCostDraft(project)
     await get().guardNavigation()
     await get().flushProject(project.id)
     const settings = await readSettings()
     const sheet = await createSheet(project.id, uniqueSheetName(sheets, name), settings.defaultRemarkVisible)
     await get().load(project.id, true)
     return sheet
   },
    async renameSheet(sheetId, name) {
      const { sheets, project } = get()
      assertCostDraft(project)
     await get().guardNavigation()
     await get().flushProject(project.id)
     const updated = await renameSheet(sheetId, uniqueSheetName(sheets.filter((sheet) => sheet.id !== sheetId), name))
     set({ sheets: get().sheets.map((sheet) => sheet.id === sheetId ? updated : sheet) })
     syncSaveSubscriptions()
   },
    async duplicateSheet(sheetId, name) {
      const { sheets, project } = get()
      assertCostDraft(project)
     await get().guardNavigation()
     await get().flushProject(project.id)
     const copy = await duplicateSheet(sheetId, uniqueSheetName(sheets, name))
     await get().load(project.id, true)
     await get().activateSheet(copy.id)
   },
    async deleteSheet(sheetId) {
      const { project, histories } = get()
      assertCostDraft(project)
     await get().guardNavigation()
     await get().flushProject(project.id)
      const active = await deleteSheet(sheetId)
      const loaded = await loadProjectWithSheets(project.id)
      reportOperations.undo = []; reportOperations.redo = []
      const nextHistories = { ...histories }
      for (const id of clearGroupedHistoryFor(sheetId)) delete nextHistories[id]
      set({ ...loaded, activeSheetId: active, histories: nextHistories, reportUndoCount: 0, reportRedoCount: 0, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved' })
     syncSaveSubscriptions()
   },
   async retryFailedSaves() { const state=get(); if (state.project && state.failedSheetIds.length) await get().flushProject(state.project.id) },
     async saveAssembly(assembly) { const saved=await createAssembly(assembly); set((state)=>({assemblies:[...state.assemblies,saved].sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'}))})); return saved },
  async renameAssembly(assemblyId,name) { const saved=await renameAssembly(assemblyId,name); set((state)=>({assemblies:state.assemblies.map((item)=>item.id===assemblyId?saved:item).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'}))})); return saved },
  async deleteAssembly(assemblyId) { await deleteAssembly(assemblyId); set((state)=>({assemblies:state.assemblies.filter((item)=>item.id!==assemblyId)})) },
   applySheetGroup(changes) { return commitSheetGroup(changes) },
    async applyReportTableChanges({ project, sheets, expectedBase, attachmentMoves = [] }) {
      assertNoReportWrite()
      reportWriteInProgress = true
      try {
       const current = get()
       if (!current.project || current.project.id !== project.id) throw new Error('The active project changed before the Report edit could be saved.')
       assertCostDraft(current.project)
      const assertExpectedBase = (state) => assertReportMutationBase(state.project, state.sheets, expectedBase)
      assertExpectedBase(current)
      const initialSheetData = new Map(current.sheets.map((sheet) => [sheet.id, JSON.stringify(sheet.data)]))
      await get().flushProject(project.id)
      const latestBefore = get()
      if (!latestBefore.project || latestBefore.project.id !== project.id) throw new Error('The active project changed before the Report edit could be saved.')
      assertExpectedBase(latestBefore)
      for (const [sheetId, initialData] of initialSheetData) {
        const latestSheet = latestBefore.sheets.find((item) => item.id === sheetId)
        if (!latestSheet || JSON.stringify(latestSheet.data) !== initialData) {
          throw new Error('The worksheet changed while preparing this Report edit. Review the latest data and try again.')
        }
      }
      const changedSheets = sheets.filter((sheet) => JSON.stringify(latestBefore.sheets.find((item) => item.id === sheet.id)?.data) !== JSON.stringify(sheet.data))
       const replacements = new Map(changedSheets.map((sheet) => [sheet.id, sheet]))
       const finalSheets = latestBefore.sheets.map((sheet) => replacements.get(sheet.id) ?? sheet)
       const boqCategoryAssignments = reconcileProjectBoqCategories(latestBefore.project.boqCategoryAssignments, latestBefore.sheets, latestBefore.project.unassignedItems, finalSheets, project.unassignedItems)
      const nextProject = { ...latestBefore.project, unassignedItems: clone(project.unassignedItems ?? []), boqCategoryAssignments }
     const before = { project: clone(latestBefore.project), sheets: clone(changedSheets.map((sheet) => latestBefore.sheets.find((item) => item.id === sheet.id))), attachmentMoves: clone(attachmentMoves) }
      await saveReportTableChanges({ project: nextProject, sheets: changedSheets, attachmentMoves, expectedBase })
      const latest = get()
      if (latest.project?.id !== project.id) {
        const error = new Error('The Report edit was saved, but the active project changed. Reopen the original project to review it before retrying.')
        error.code = 'REPORT_SAVED_REOPEN'
        throw error
      }
     const afterSheets = new Map(changedSheets.map((sheet) => [sheet.id, sheet]))
     const nextSheets = latest.sheets.map((sheet) => afterSheets.get(sheet.id) ? { ...sheet, data: clone(afterSheets.get(sheet.id).data) } : sheet)
     set({ project: nextProject, sheets: nextSheets, saveStatus: 'Saved' })
     reportOperations.undo.push({ before, after: { project: clone(nextProject), sheets: clone(nextSheets.filter((sheet) => afterSheets.has(sheet.id))), attachmentMoves: clone(attachmentMoves) } })
     if (reportOperations.undo.length > HISTORY_ENTRY_LIMIT) reportOperations.undo.shift()
     reportOperations.redo = []
      set({ reportUndoCount: reportOperations.undo.length, reportRedoCount: 0 })
      } finally {
        reportWriteInProgress = false
      }
   },
   async undoReportTableChange() { return applyReportHistory('undo') },
   async redoReportTableChange() { return applyReportHistory('redo') },
   registerNavigationGuard(guard) { navigationGuards.add(guard); return ()=>navigationGuards.delete(guard) },
    async guardNavigation() {
        assertNoReportWrite()
       if (!await runNavigationGuards()) throw new Error('Finish or correct the active edit before leaving this page.')
      assertNoReportWrite()
      const { project, dirtySheetIds } = get()
      if (project && dirtySheetIds.length) await get().flushProject(project.id)
      assertNoReportWrite()
     return true
   },
      deleteRows(sheetId, rowIds) {
      const sheet = get().sheets.find((item) => item.id === sheetId)
      if (!sheet) throw new Error('The worksheet is no longer available.')
      const intent = createSheetRowDeletionIntent(sheet, rowIds)
      const removing = new Set(rowIds)
      get().mutateSheet(sheetId, (draft) => { draft.rows = draft.rows.filter((row) => !removing.has(row.id)) }, intent, rowIds)
    },
    async setCostSheetAdjustments(projectId, adjustments) {
      const state = get()
      if (!state.project || state.project.id !== projectId) throw new Error('The active project changed before Cost Sheet adjustments could be saved.')
      const saved = await saveProjectCostSheetAdjustments(projectId, adjustments)
      const latest = get().project
      if (!latest || latest.id !== projectId) throw new Error('The active project changed while Cost Sheet adjustments were being saved.')
      const project = { ...latest, costSheetAdjustments: saved.costSheetAdjustments, updatedAt: saved.updatedAt }
      set({ project })
      return project
    },
    async setCostSheetPresentation(projectId, presentation) {
      const state = get()
      if (!state.project || state.project.id !== projectId) throw new Error('The active project changed before Cost Sheet presentation could be saved.')
      const saved = await saveProjectCostSheetPresentation(projectId, presentation)
      const latest = get().project
      if (!latest || latest.id !== projectId) throw new Error('The active project changed while Cost Sheet presentation was being saved.')
      const project = { ...latest, costSheetPresentation: saved.costSheetPresentation, updatedAt: saved.updatedAt }
      set({ project })
      return project
    },
    captureCostProjection(sheetId, ids, rows) {
      const state = get()
      set({ costViews: { ...state.costViews, [sheetId]: { ...state.costViews[sheetId], ids, knownIds: rows.map(row => row.id) } } })
    },
    changeCostView(sheetId, change) {
      assertNoReportWrite()
      const state = get()
      const sheet = state.sheets.find(item => item.id === sheetId)
      if (!sheet) return false
      const before = viewSnapshot(state, sheet)
      const next = { ...before, ...clone(change) }
      const filtering = !sameViewValue(before.filters, next.filters)
      const sorting = !sameViewValue(before.sort, next.sort)
      if (!filtering && !sorting && before.categoryId === next.categoryId && before.categorySort === next.categorySort) return false
      if (filtering || sorting) {
        assertCostDraft(state.project)
        const errors = validateWorksheet({ ...sheet.data, filters: next.filters, sort: next.sort })
        if (errors.length) throw new Error(errors[0])
      }
      if (filtering) next.ids = hasActiveFilters(next.filters) ? projectVisibleRowIds(sheet.data.rows, next.filters, next.sort) : null
      // Released revisions allow temporary category browsing only.
      if (state.project.costRevisionState === 'released') {
        applyView(state, sheet, next, state.histories)
        return true
      }
      const undo = [...(state.histories[sheetId]?.undo ?? []), before]
      while (undo.length > HISTORY_ENTRY_LIMIT || historySize(undo) > HISTORY_BYTE_LIMIT) undo.shift()
      const histories = invalidateGroupedRedoFor([sheetId], { ...state.histories })
      histories[sheetId] = { undo, redo: [] }
      const deletions = deletionHistory.get(sheetId) ?? { undo: [], redo: [] }
      for (const markers of [deletions, historyMarkersFor(sheetId)]) {
        markers.undo = alignHistoryMarkers([...markers.undo, null], undo)
        markers.redo = []
      }
      deletionHistory.set(sheetId, deletions)
      applyView(state, sheet, next, histories)
      return true
    },
    updateSheetView(sheetId, mutation) {
      assertNoReportWrite()
      const state = get()
      assertCostDraft(state.project)
      const sheet = state.sheets.find((item) => item.id === sheetId)
      if (!sheet) return false
      const data = clone(sheet.data)
      mutation(data)
      const errors = validateWorksheet(data)
      if (errors.length) throw new Error(errors[0])
      if (JSON.stringify(data) === JSON.stringify(sheet.data)) return true
      const nextSheet = { ...sheet, data }
      set({ sheets: state.sheets.map((item) => item.id === sheetId ? nextSheet : item) })
      saveCoordinator.schedule(nextSheet)
      return true
    },
      mutateSheet(sheetId, mutation, deletionIntent, removedRowIds) {
       assertNoReportWrite()
      const state = get()
      assertCostDraft(state.project)
     const sheet = state.sheets.find((item) => item.id === sheetId)
     if (!sheet) return
      const before = clone(sheet.data)
      const draft = clone(sheet.data)
      mutation(draft)
      if (before.rows.some(row => row.sourceItemId)) {
        const moves = resourceCodeMoves(before.rows, draft.rows)
        for (const row of draft.rows) {
          if (!moves.has(row.id)) continue
          if (moves.get(row.id)) row.sourceItemId = moves.get(row.id)
          else delete row.sourceItemId
        }
      }
       draft.reportRemarks = reconcileReportRemarks(draft.reportRemarks, before.rows, draft.rows)
        draft.reportDescriptions = reconcileReportDescriptions(draft.reportDescriptions, before.rows, draft.rows)
        draft.reportItemText = reconcileItemText(draft.reportItemText, before.rows, draft.rows)
     const errors = validateWorksheet(draft)
     if (errors.length) throw new Error(errors[0])
     if (JSON.stringify(before) === JSON.stringify(draft)) return
       const history = [...(state.histories[sheetId]?.undo ?? []), before]
      while (history.length > HISTORY_ENTRY_LIMIT || historySize(history) > HISTORY_BYTE_LIMIT) history.shift()
       const histories = invalidateGroupedRedoFor([sheetId], { ...state.histories })
       const groupMarkers = historyMarkersFor(sheetId)
        groupMarkers.undo = alignHistoryMarkers([...groupMarkers.undo, null], history)
       groupMarkers.redo = []
      const markers = deletionHistory.get(sheetId) ?? { undo: [], redo: [] }
       const beforeIds = new Set(before.rows.map((row) => row.id))
       const addedRowIds = draft.rows.filter((row) => !beforeIds.has(row.id)).map((row) => row.id)
        const sortChanged = !sameViewValue(before.sort, draft.sort)
        markers.undo = alignHistoryMarkers([...markers.undo, removedRowIds?.length || addedRowIds.length || sortChanged ? { removedRowIds: [...(removedRowIds ?? [])], addedRowIds, sortChanged } : null], history)
      markers.redo = []
      deletionHistory.set(sheetId, markers)
     const nextSheet = { ...sheet, data: draft }
     const dirty = new Set(state.dirtySheetIds); dirty.add(sheetId)
     const failed = new Set(state.failedSheetIds); failed.delete(sheetId)
      histories[sheetId] = { undo: history, redo: [] }
       const boqCategoryAssignments = reconcileSheetBoqCategories(state.project.boqCategoryAssignments, sheetId, before.rows, draft.rows)
       set({ project: { ...state.project, boqCategoryAssignments }, sheets: state.sheets.map((item) => item.id === sheetId ? nextSheet : item), histories, dirtySheetIds: [...dirty], failedSheetIds: [...failed], saveStatus: deriveSaveStatus([...dirty], [...failed]) })
      saveCoordinator.schedule(nextSheet, deletionIntent)
  },
   async setResourceRate(resourceKey, rate, expression = null) {
     const state = get()
    assertCostDraft(state.project)
    const candidates = state.sheets.map((sheet) => {
      const data = clone(sheet.data)
      let changed = false
      for (const row of data.rows) {
        if (getProjectResourceKey(row.resource, row.unit) !== resourceKey || (row.rate === rate && (row.expressions?.rate ?? null) === expression)) continue
        updateWorksheetRowRate(data, row.id, rate, expression)
        changed = true
      }
      if (changed) {
        const errors = validateWorksheet(data)
        if (errors.length) throw new Error(errors[0])
      }
      return changed ? { sheet, data } : null
    }).filter(Boolean)
     const hasUnassignedMatch = (state.project.unassignedItems ?? []).some((item) => (item.rows ?? []).some((row) => getProjectResourceKey(row.resource, row.unit) === resourceKey))
     if (hasUnassignedMatch) {
       const expectedRows = buildResourceScenarioPreview(state.sheets, {}, state.project.unassignedItems ?? []).expectedRows
       await get().flushProject(state.project.id)
       const saved = await applyProjectResourceRates(state.project.id, [{ key: resourceKey, rate, expression }], expectedRows)
       set({ project: saved.project, sheets: saved.sheets, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved', histories: {} })
       for (const sheet of state.sheets) clearGroupedHistoryFor(sheet.id)
       reportOperations.undo = []; reportOperations.redo = []
       set({ reportUndoCount: 0, reportRedoCount: 0 })
       return
     }
     if (!candidates.length) return
    commitSheetGroup(candidates.map(({sheet,data})=>({sheetId:sheet.id,data})))
  },
   async applyResourceScenario(projectId, changes, expectedRows) {
    const state = get()
    assertCostDraft(state.project)
    if (!state.project || state.project.id !== projectId) throw new Error('The active project changed before the scenario could be applied.')
    if (!Array.isArray(changes) || !changes.length) throw new Error('Add at least one valid resource rate before applying this scenario.')
     if (!Array.isArray(expectedRows) || !areScenarioRowsCurrent(state.sheets, expectedRows, changes.map((change) => change.key), state.project.unassignedItems ?? [])) throw new Error('Project costs changed; refresh the preview and confirm again.')
     if ((state.project.unassignedItems ?? []).some((item) => (item.rows ?? []).some((row) => changes.some((change) => getProjectResourceKey(row.resource, row.unit) === change.key)))) {
       await get().flushProject(projectId)
       const saved = await applyProjectResourceRates(projectId, changes, expectedRows)
       set({ project: saved.project, sheets: saved.sheets, dirtySheetIds: [], failedSheetIds: [], saveStatus: 'Saved', histories: {} })
       for (const sheet of state.sheets) clearGroupedHistoryFor(sheet.id)
       reportOperations.undo = []; reportOperations.redo = []
       set({ reportUndoCount: 0, reportRedoCount: 0 })
       return { rowCount: changes.reduce((sum, change) => sum + expectedRows.filter((row) => getProjectResourceKey(row.resource, row.unit) === change.key).length, 0), sheetCount: state.sheets.filter((sheet) => sheet.data.rows.some((row) => changes.some((change) => getProjectResourceKey(row.resource, row.unit) === change.key))).length, resourceCount: changes.length }
     }
    const changesByKey = new Map(changes.map((change) => [change.key, change]))
    const candidates = state.sheets.map((sheet) => {
      const data = clone(sheet.data)
      let changed = false
      for (const row of data.rows) {
        const update = changesByKey.get(getProjectResourceKey(row.resource, row.unit))
        if (!update || (row.rate === update.rate && (row.expressions?.rate ?? null) === update.expression)) continue
        updateWorksheetRowRate(data, row.id, update.rate, update.expression)
        changed = true
      }
      if (changed) {
        const errors = validateWorksheet(data)
        if (errors.length) throw new Error(errors[0])
      }
      return changed ? { sheet, data } : null
    }).filter(Boolean)
    const rowCount = candidates.reduce((total, candidate) => total + candidate.data.rows.filter((row) => changesByKey.has(getProjectResourceKey(row.resource, row.unit))).length, 0)
    const sheetCount = candidates.length
    if (candidates.length) commitSheetGroup(candidates.map(({sheet,data})=>({sheetId:sheet.id,data})))
    return { rowCount, sheetCount, resourceCount: changes.length }
  },
    undoSheet(sheetId) {
      assertNoReportWrite()
      const result = applyGroupedRateHistory(sheetId, 'undo')
      if (result !== 'not-applicable') return result
      const beforeCount = get().histories[sheetId]?.undo.length ?? 0
      get().applyHistory(sheetId, 'undo')
      return beforeCount > (get().histories[sheetId]?.undo.length ?? 0) ? 'applied' : 'not-applicable'
    },
    redoSheet(sheetId) {
      assertNoReportWrite()
      const result = applyGroupedRateHistory(sheetId, 'redo')
      if (result !== 'not-applicable') return result
      const beforeCount = get().histories[sheetId]?.redo.length ?? 0
      get().applyHistory(sheetId, 'redo')
      return beforeCount > (get().histories[sheetId]?.redo.length ?? 0) ? 'applied' : 'not-applicable'
    },
    applyHistory(sheetId, direction) {
       assertNoReportWrite()
      const state = get()
      assertCostDraft(state.project)
     const sheet = state.sheets.find((item) => item.id === sheetId)
      const history = state.histories[sheetId] ?? { undo: [], redo: [] }
      const source = direction === 'undo' ? 'undo' : 'redo'
      const target = direction === 'undo' ? 'redo' : 'undo'
      if (!sheet || !history[source].length) return
      if (historyMarkersFor(sheetId)[source].at(-1)) return 'blocked'
      const snapshot = clone(history[source].at(-1))
      const isView = snapshot.kind === 'cost-view'
      if (!isView) {
        snapshot.filters = clone(sheet.data.filters ?? {})
        // Inserting beside a sorted row automatically clears the sort as part of that edit.
        if (!deletionHistory.get(sheetId)?.[source].at(-1)?.sortChanged) snapshot.sort = clone(sheet.data.sort ?? null)
        const errors = validateWorksheet(snapshot)
        if (errors.length) throw new Error(errors[0])
      }
      const current = isView ? viewSnapshot(state, sheet) : clone(sheet.data)
     const nextStack = [...history[source].slice(0, -1)]
      const opposite = [...history[target], current]
      while (opposite.length > HISTORY_ENTRY_LIMIT || historySize(opposite) > HISTORY_BYTE_LIMIT) opposite.shift()
       const groupMarkers = historyMarkersFor(sheetId)
       const movedGroup = groupMarkers[source].pop() ?? null
       groupMarkers[target].push(movedGroup)
       while (groupMarkers[target].length > opposite.length) groupMarkers[target].shift()
      const nextSheet = { ...sheet, data: snapshot }
      const markers = deletionHistory.get(sheetId) ?? { undo: [], redo: [] }
       const moved = markers[source].pop() ?? null
       markers[target] = alignHistoryMarkers([...markers[target], moved], opposite)
       deletionHistory.set(sheetId, markers)
       if (isView) {
         applyView(state, sheet, snapshot, { ...state.histories, [sheetId]: { [source]: nextStack, [target]: opposite } })
         return
       }
       const authorizedRemovals = direction === 'undo' ? moved?.addedRowIds : moved?.removedRowIds
       const intent = authorizedRemovals?.length ? createSheetRowDeletionIntent(sheet, authorizedRemovals) : undefined
     const dirty = new Set(state.dirtySheetIds); dirty.add(sheetId)
     const failed = new Set(state.failedSheetIds); failed.delete(sheetId)
      const boqCategoryAssignments = reconcileSheetBoqCategories(state.project.boqCategoryAssignments, sheetId, current.rows, snapshot.rows)
      set({ project: { ...state.project, boqCategoryAssignments }, sheets: state.sheets.map((item) => item.id === sheetId ? nextSheet : item), histories: { ...state.histories, [sheetId]: { [source]: nextStack, [target]: opposite } }, dirtySheetIds: [...dirty], failedSheetIds: [...failed], saveStatus: deriveSaveStatus([...dirty], [...failed]) })
      saveCoordinator.schedule(nextSheet, intent)
  },
  })
})
