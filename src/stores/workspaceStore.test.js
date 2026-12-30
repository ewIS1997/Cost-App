import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from '../database/database.js'
import { createProjectWithFirstSheet, saveCoordinator } from '../database/repositories.js'
import { startCostRevision } from '../database/costRevisionRepository.js'
import { useWorkspaceStore } from './workspaceStore.js'
import { createBlankRow, createSheetRecord } from '../domain/normalization.js'
import { HISTORY_ENTRY_LIMIT } from '../domain/constants.js'
import { buildResourceScenarioPreview } from '../domain/resourceScenarios.js'
import { getProjectResourceKey } from '../domain/projectResources.js'

test('resource clipboard follows worksheet changes but cannot cross project sessions', async () => {
  const state = useWorkspaceStore.getState
  state().clear()
  await database.delete(); await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Clipboard source')
    const second = createSheetRecord(project.id, 'Second', 1)
    await database.sheets.add(second)
    const other = await createProjectWithFirstSheet('Other project')
    await state().load(project.id)
    const clipboard = { projectId: project.id, sheetId: state().activeSheetId, sourceCode: 'A', rows: [createBlankRow()] }
    state().setResourceClipboard(clipboard)
    await state().activateSheet(second.id)
    await state().load(project.id, true)
    assert.equal(state().resourceClipboard, clipboard)
    await state().load(other.project.id)
    assert.equal(state().resourceClipboard, null)
    assert.equal(state().setResourceClipboard(clipboard), false)
    await state().load(project.id)
    assert.equal(state().resourceClipboard, null)
  } finally { state().clear(); await database.delete() }
})

test('cached project load returns the same shape and preserves legacy baseline state', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Cached workspace load')
    await database.projects.put({ ...project, legacyBaselinePending: true })

    const firstLoad = await useWorkspaceStore.getState().load(project.id)
    assert.equal(firstLoad.project.id, project.id)
    assert.deepEqual(firstLoad.sheets.map((sheet) => sheet.id), sheets.map((sheet) => sheet.id))
    assert.ok(Array.isArray(firstLoad.assemblies))

    const cachedLoad = await useWorkspaceStore.getState().load(project.id)
    assert.equal(cachedLoad.project.id, project.id)
    assert.deepEqual(cachedLoad.sheets.map((sheet) => sheet.id), sheets.map((sheet) => sheet.id))
    assert.ok(Array.isArray(cachedLoad.assemblies))
    assert.equal(cachedLoad.project.legacyBaselinePending, true)
    assert.equal(cachedLoad.project.costRevisionState, firstLoad.project.costRevisionState)
    assert.equal(useWorkspaceStore.getState().project.id, project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    await database.delete()
  }
})

test('opening a released cached project force-loads its transitioned editable state', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Released cached project')
    await database.projects.put({ ...project, costRevisionState: 'released', latestCostRevisionNumber: 0 })
    const releasedLoad = await useWorkspaceStore.getState().load(project.id)
    assert.equal(releasedLoad.project.costRevisionState, 'released')

    await useWorkspaceStore.getState().guardNavigation()
    await startCostRevision(project.id)
    const editableLoad = await useWorkspaceStore.getState().load(project.id, true)
    assert.equal(editableLoad.project.costRevisionState, 'draft')
    assert.equal(useWorkspaceStore.getState().project.costRevisionState, 'draft')
    assert.equal((await database.projects.get(project.id)).latestCostRevisionNumber, 0)
  } finally {
    useWorkspaceStore.getState().clear()
    await database.delete()
  }
})

test('automatic sheet view maintenance stays outside user history', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Filter-independent undo')
    await useWorkspaceStore.getState().load(project.id)
    const sheet = sheets[0]
    const row = { ...createBlankRow(), unit: '2 mm' }
    useWorkspaceStore.getState().mutateSheet(sheet.id, (draft) => { draft.rows = [row] })
    const initialUndoCount = useWorkspaceStore.getState().histories[sheet.id].undo.length
    useWorkspaceStore.getState().updateSheetView(sheet.id, (draft) => {
      draft.filters.unit = { search: '', condition: '', conditionValue: '', conditionValue2: '', selected: ['2 mm'] }
    })
    assert.equal(useWorkspaceStore.getState().histories[sheet.id].undo.length, initialUndoCount)

    useWorkspaceStore.getState().mutateSheet(sheet.id, (draft) => { draft.rows[0].unit = '3 mm' })
    useWorkspaceStore.getState().updateSheetView(sheet.id, (draft) => {
      draft.filters.unit = { search: '', condition: '', conditionValue: '', conditionValue2: '', selected: ['2 mm'] }
    })
    assert.equal(useWorkspaceStore.getState().undoSheet(sheet.id), 'applied')
    const restored = useWorkspaceStore.getState().sheets.find((item) => item.id === sheet.id)
    assert.equal(restored.data.rows[0].unit, '2 mm')
    assert.deepEqual(restored.data.filters.unit.selected, ['2 mm'])
    assert.equal(useWorkspaceStore.getState().redoSheet(sheet.id), 'applied')
    assert.equal(useWorkspaceStore.getState().sheets.find((item) => item.id === sheet.id).data.rows[0].unit, '3 mm')
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('Cost Load filters, edits and clear all undo and redo in order, including an empty result', async () => {
  const state = useWorkspaceStore.getState
  state().clear()
  await database.delete(); await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('View history')
    await state().load(project.id)
    const id = state().sheets[0].id
    const sheet = () => state().sheets[0].data
    const original = sheet().filters
    const topsoil = { ...createBlankRow(), resource: 'Topsoil', unit: 'kg', rate: 2.8 }
    state().mutateSheet(id, draft => { draft.rows = [topsoil, { ...createBlankRow(), resource: 'Glass', unit: 'm²' }] })
    const kg = { ...original, unit: { ...original.unit, selected: ['kg'] } }
    const both = { ...kg, resource: { ...original.resource, selected: ['Topsoil'] } }
    const edit = value => state().mutateSheet(id, draft => { draft.rows[0].rate = value })
    const apply = filters => state().changeCostView(id, { filters })
    apply(kg); edit(25); apply(both); edit(35); apply(original)
    const check = (filters, rate) => {
      assert.deepEqual(sheet().filters, filters)
      assert.equal(sheet().rows[0].rate, rate)
      assert.deepEqual(state().costViews[id].ids, filters === original ? null : [topsoil.id])
    }
    const steps = [[original, 2.8], [kg, 2.8], [kg, 25], [both, 25], [both, 35], [original, 35]]
    for (const step of steps.slice(0, -1).reverse()) { state().undoSheet(id); check(...step) }
    for (const step of steps.slice(1)) { state().redoSheet(id); check(...step) }
    state().undoSheet(id)
    assert.equal(apply(both), false)
    assert.equal(state().redoSheet(id), 'applied')
    state().undoSheet(id)
    apply({ ...both, resource: { ...original.resource, selected: ['Glass'] } })
    assert.deepEqual(state().costViews[id].ids, [])
    assert.equal(state().redoSheet(id), 'not-applicable')
    state().undoSheet(id); check(both, 35)
    await saveCoordinator.flushProject(project.id)
    assert.deepEqual((await database.sheets.get(id)).data.filters, both)
  } finally { state().clear(); await database.delete() }
})

test('category and sort actions are worksheet-local and respect grouped edit boundaries and history limits', async () => {
  const state = useWorkspaceStore.getState
  state().clear()
  await database.delete(); await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('View and grouped history')
    await database.sheets.add(createSheetRecord(project.id, 'Second', 1))
    await state().load(project.id)
    const [a,b] = state().sheets.map(sheet => sheet.id)
    state().applySheetGroup(state().sheets.map(sheet => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), rate: 10 }] } })))
    const view = change => state().changeCostView(a, change)
    view({ categoryId: 'none' }); view({ categorySort: 'asc' }); view({ sort: { col: 1, direction: 'desc' } })
    assert.equal(state().costViews[b], undefined)
    assert.equal(state().undoSheet(b), 'blocked')
    state().undoSheet(a); assert.equal(state().sheets[0].data.sort, null)
    state().undoSheet(a); assert.equal(state().costViews[a].categorySort, null)
    state().undoSheet(a); assert.equal(state().costViews[a].categoryId, 'all')
    assert.equal(state().undoSheet(b), 'applied')
    assert.ok(state().sheets.every(sheet => !sheet.data.rows.length))
    view({ categoryId: 'none' })
    assert.equal(state().redoSheet(b), 'not-applicable')
    for (let i = 0; i < HISTORY_ENTRY_LIMIT + 3; i++) view({ categorySort: i % 2 ? 'asc' : 'desc' })
    for (let i = 0; i < HISTORY_ENTRY_LIMIT; i++) assert.equal(state().undoSheet(a), 'applied')
    assert.equal(state().undoSheet(a), 'not-applicable')
    await saveCoordinator.flushProject(project.id)
  } finally { state().clear(); await database.delete() }
})

test('grouped undo finds an earlier disjoint group and changes every member together', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Grouped history')
    const second = createSheetRecord(project.id, 'Second', 1)
    const third = createSheetRecord(project.id, 'Third', 2)
    const fourth = createSheetRecord(project.id, 'Fourth', 3)
    await database.sheets.bulkAdd([second, third, fourth])
    await useWorkspaceStore.getState().load(project.id)
    const all = useWorkspaceStore.getState().sheets
    const groupedChanges = (members, rate) => members.map((sheet) => ({
      sheetId: sheet.id,
      data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate }] },
    }))
    useWorkspaceStore.getState().applySheetGroup(groupedChanges([all[0], all[1]], 10))
    useWorkspaceStore.getState().applySheetGroup(groupedChanges([all[2], all[3]], 20))

    assert.equal(useWorkspaceStore.getState().undoSheet(all[0].id), 'applied')
    const afterUndo = useWorkspaceStore.getState().sheets
    assert.equal(afterUndo[0].data.rows.length, 0)
    assert.equal(afterUndo[1].data.rows.length, 0)
    assert.equal(afterUndo[2].data.rows[0].rate, 20)
    assert.equal(afterUndo[3].data.rows[0].rate, 20)

    assert.equal(useWorkspaceStore.getState().redoSheet(all[0].id), 'applied')
    const afterRedo = useWorkspaceStore.getState().sheets
    assert.equal(afterRedo[0].data.rows[0].rate, 10)
    assert.equal(afterRedo[1].data.rows[0].rate, 10)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('clearing one sheet history invalidates linked grouped snapshots on every member', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Cleared grouped history')
    const second = createSheetRecord(project.id, 'Second', 1)
    const third = createSheetRecord(project.id, 'Third', 2)
    await database.sheets.bulkAdd([second, third])
    await useWorkspaceStore.getState().load(project.id)
    const [firstSheet, secondSheet, thirdSheet] = useWorkspaceStore.getState().sheets
    const change = (sheet, rate) => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate }] } })
    useWorkspaceStore.getState().applySheetGroup([change(firstSheet, 10), change(secondSheet, 10)])
    useWorkspaceStore.getState().applySheetGroup([change(secondSheet, 20), change(thirdSheet, 20)])

    useWorkspaceStore.getState().clearSheetHistory(firstSheet.id)
    assert.equal(useWorkspaceStore.getState().undoSheet(secondSheet.id), 'not-applicable')
    assert.equal(useWorkspaceStore.getState().applyHistory(thirdSheet.id, 'undo'), undefined)
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data.rows[0].rate, 20)
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === thirdSheet.id).data.rows[0].rate, 20)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('editing a grouped Redo member invalidates its connected groups but preserves disjoint Redo', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Connected grouped redo')
    const extras = ['B', 'C', 'D', 'E'].map((name, index) => createSheetRecord(project.id, name, index + 1))
    await database.sheets.bulkAdd(extras)
    await useWorkspaceStore.getState().load(project.id)
    const [a, b, c, d, e] = useWorkspaceStore.getState().sheets
    const change = (sheet, rate) => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate }] } })
    useWorkspaceStore.getState().applySheetGroup([change(a, 1), change(b, 1)])
    useWorkspaceStore.getState().applySheetGroup([change(b, 2), change(c, 2)])
    useWorkspaceStore.getState().applySheetGroup([change(d, 3), change(e, 3)])
    assert.equal(useWorkspaceStore.getState().undoSheet(d.id), 'applied')
    assert.equal(useWorkspaceStore.getState().undoSheet(b.id), 'applied')
    assert.equal(useWorkspaceStore.getState().undoSheet(a.id), 'applied')

    useWorkspaceStore.getState().mutateSheet(a.id, (draft) => { draft.rows = [{ ...createBlankRow(), boqCode: 'new A', rate: 9 }] })
    for (const sheet of [b, c]) {
      const before = useWorkspaceStore.getState().sheets.find((item) => item.id === sheet.id).data
      assert.notEqual(useWorkspaceStore.getState().redoSheet(sheet.id), 'applied')
      assert.deepEqual(useWorkspaceStore.getState().sheets.find((item) => item.id === sheet.id).data, before)
    }
    assert.equal(useWorkspaceStore.getState().redoSheet(d.id), 'applied')
    assert.equal(useWorkspaceStore.getState().sheets.find((item) => item.id === e.id).data.rows[0].rate, 3)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('grouped edits invalidate connected Redo as one operation', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Grouped edit clears Redo')
    const second = createSheetRecord(project.id, 'Second', 1)
    await database.sheets.add(second)
    await useWorkspaceStore.getState().load(project.id)
    const [firstSheet, secondSheet] = useWorkspaceStore.getState().sheets
    const change = (sheet, rate) => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate }] } })
    useWorkspaceStore.getState().applySheetGroup([change(firstSheet, 1), change(secondSheet, 1)])
    assert.equal(useWorkspaceStore.getState().undoSheet(firstSheet.id), 'applied')
    useWorkspaceStore.getState().applySheetGroup([change(firstSheet, 2)])

    const secondBeforeRedo = useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data
    assert.notEqual(useWorkspaceStore.getState().redoSheet(secondSheet.id), 'applied')
    assert.deepEqual(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data, secondBeforeRedo)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('history trimming cannot partially undo a grouped operation', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Trimmed grouped history')
    const second = createSheetRecord(project.id, 'Second', 1)
    await database.sheets.add(second)
    await useWorkspaceStore.getState().load(project.id)
    const [firstSheet, secondSheet] = useWorkspaceStore.getState().sheets
    useWorkspaceStore.getState().applySheetGroup([firstSheet, secondSheet].map((sheet) => ({
      sheetId: sheet.id,
      data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate: 1 }] },
    })))
    for (let index = 0; index <= HISTORY_ENTRY_LIMIT; index += 1) {
      useWorkspaceStore.getState().mutateSheet(firstSheet.id, (draft) => { draft.rows[0].remark = `edit ${index}` })
    }

    const before = useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data
    assert.equal(useWorkspaceStore.getState().undoSheet(secondSheet.id), 'blocked')
    assert.equal(useWorkspaceStore.getState().applyHistory(secondSheet.id, 'undo'), 'blocked')
    assert.deepEqual(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data, before)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('equal grouped snapshots are distinguished by operation identity', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Equal grouped snapshots')
    const extras = ['B', 'C', 'D'].map((name, index) => createSheetRecord(project.id, name, index + 1))
    await database.sheets.bulkAdd(extras)
    await useWorkspaceStore.getState().load(project.id)
    const [a, b, c, d] = useWorkspaceStore.getState().sheets
    const equalChange = (sheet) => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: 'same', rate: 5 }] } })
    useWorkspaceStore.getState().applySheetGroup([equalChange(a), equalChange(b)])
    useWorkspaceStore.getState().applySheetGroup([equalChange(c), equalChange(d)])

    assert.equal(useWorkspaceStore.getState().undoSheet(a.id), 'applied')
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === b.id).data.rows.length, 0)
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === c.id).data.rows[0].rate, 5)
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === d.id).data.rows[0].rate, 5)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('a new edit invalidates grouped Redo for every member without changing partner data', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Grouped redo invalidation')
    const second = createSheetRecord(project.id, 'Second', 1)
    await database.sheets.add(second)
    await useWorkspaceStore.getState().load(project.id)
    const [firstSheet, secondSheet] = useWorkspaceStore.getState().sheets
    const makeChange = (sheet) => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate: 12 }] } })

    useWorkspaceStore.getState().applySheetGroup([makeChange(firstSheet), makeChange(secondSheet)])
    assert.equal(useWorkspaceStore.getState().undoSheet(firstSheet.id), 'applied')
    useWorkspaceStore.getState().mutateSheet(firstSheet.id, (draft) => {
      draft.rows = [{ ...createBlankRow(), boqCode: 'Independent edit', rate: 3 }]
    })

    const secondBeforeRedo = useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data
    assert.equal(useWorkspaceStore.getState().redoSheet(secondSheet.id), 'not-applicable')
    assert.deepEqual(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data, secondBeforeRedo)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('an ordinary edit after a grouped edit is undone before the complete group', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Grouped undo ordering')
    const second = createSheetRecord(project.id, 'Second', 1)
    await database.sheets.add(second)
    await useWorkspaceStore.getState().load(project.id)
    const [firstSheet, secondSheet] = useWorkspaceStore.getState().sheets
    const grouped = (sheet) => ({ sheetId: sheet.id, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: sheet.name, rate: 12 }] } })
    useWorkspaceStore.getState().applySheetGroup([grouped(firstSheet), grouped(secondSheet)])
    useWorkspaceStore.getState().mutateSheet(firstSheet.id, (draft) => { draft.rows[0].remark = 'ordinary edit' })

    assert.equal(useWorkspaceStore.getState().undoSheet(firstSheet.id), 'applied')
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === firstSheet.id).data.rows[0].remark, '')
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data.rows[0].rate, 12)
    assert.equal(useWorkspaceStore.getState().undoSheet(firstSheet.id), 'applied')
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === firstSheet.id).data.rows.length, 0)
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === secondSheet.id).data.rows.length, 0)
    await saveCoordinator.flushProject(project.id)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('scenario rate application atomically updates worksheet and unassigned rows and survives reload', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Unassigned scenario rates')
    const unassignedRow = { ...createBlankRow(), id: 'unassigned-row', boqCode: 'U-1', resource: 'Concrete', unit: 'm³', cqbi: 1, cr: 1, rate: 100, boqQty: 10 }
    const unassignedItems = [{ id: 'unassigned-item', boqCode: 'U-1', description: '', remark: '', attachmentCode: '', attachmentSheetId: null, rows: [unassignedRow] }]
    await database.projects.put({ ...project, unassignedItems })
    await database.sheets.put({ ...sheets[0], data: { ...sheets[0].data, rows: [{ ...createBlankRow(), id: 'sheet-row', resource: 'Concrete', unit: 'm³', cqbi: 1, cr: 1, rate: 100, boqQty: 2 }] } })
    await useWorkspaceStore.getState().load(project.id, true)
    const state = useWorkspaceStore.getState()
    const key = getProjectResourceKey('Concrete', 'm³')
    const preview = buildResourceScenarioPreview(state.sheets, { [key]: '120' }, state.project.unassignedItems)
    assert.equal(preview.currentKnownCost, 1200)
    assert.equal(preview.projectedKnownCost, 1440)
    const result = await useWorkspaceStore.getState().applyResourceScenario(project.id, [{ key, rate: 120, expression: null }], preview.expectedRows)
    assert.equal(result.rowCount, 2)
    assert.equal(result.sheetCount, 1)
    assert.equal(useWorkspaceStore.getState().project.unassignedItems[0].rows[0].rate, 120)
    await useWorkspaceStore.getState().load(project.id, true)
    assert.equal(useWorkspaceStore.getState().project.unassignedItems[0].rows[0].rate, 120)
    assert.equal(useWorkspaceStore.getState().sheets[0].data.rows[0].rate, 120)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('resource fill batch applies different rates across sheets and unassigned rows, rejecting stale snapshots', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Filled resource rates')
    const second = createSheetRecord(project.id, 'Second', 1)
    const row = (id, resource, rate) => ({ ...createBlankRow(), id, resource, unit: 'pcs', cqbi: 1, cr: 1, boqQty: 2, rate })
    await database.sheets.put({ ...sheets[0], data: { ...sheets[0].data, rows: [row('first-bolt', 'Bolt', 1), row('first-nut', 'Nut', 2)] } })
    await database.sheets.add({ ...second, data: { ...second.data, rows: [row('second-bolt', 'Bolt', 1)] } })
    await database.projects.put({ ...project, unassignedItems: [{ id: 'unassigned-item', boqCode: 'U-1', description: '', remark: '', attachmentCode: '', attachmentSheetId: null, rows: [{ ...row('unassigned-nut', 'Nut', 2), boqCode: 'U-1' }] }] })
    await useWorkspaceStore.getState().load(project.id, true)
    const snapshot = () => {
      const state = useWorkspaceStore.getState()
      return buildResourceScenarioPreview(state.sheets, {}, state.project.unassignedItems).expectedRows
    }
    const changes = [
      { key: getProjectResourceKey('Bolt', 'pcs'), rate: 40, expression: '20*2' },
      { key: getProjectResourceKey('Nut', 'pcs'), rate: 60, expression: null },
    ]
    const stale = snapshot()
    useWorkspaceStore.getState().mutateSheet(sheets[0].id, (draft) => { draft.rows[0].rate = 3 })
    await assert.rejects(useWorkspaceStore.getState().applyResourceScenario(project.id, changes, stale), /changed/)
    assert.equal(useWorkspaceStore.getState().project.unassignedItems[0].rows[0].rate, 2)
    const result = await useWorkspaceStore.getState().applyResourceScenario(project.id, changes, snapshot())
    assert.equal(result.resourceCount, 2)
    assert.equal(result.rowCount, 4)
    assert.equal(useWorkspaceStore.getState().project.unassignedItems[0].rows[0].rate, 60)
    await useWorkspaceStore.getState().load(project.id, true)
    const rows = useWorkspaceStore.getState().sheets.flatMap((sheet) => sheet.data.rows)
    assert.deepEqual(rows.filter((item) => item.resource === 'Bolt').map((item) => [item.rate, item.expressions?.rate]), [[40, '20*2'], [40, '20*2']])
    assert.equal(rows.find((item) => item.resource === 'Nut').rate, 60)
    assert.equal(useWorkspaceStore.getState().project.unassignedItems[0].rows[0].rate, 60)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})
