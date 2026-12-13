import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { database } from './database.js'
import { duplicateProject, exportProjectSnapshot, importProjectAsNew, saveReportTableChanges } from './repositories.js'
import { createBlankRow, createProjectRecord, createSheetRecord } from '../domain/normalization.js'
import { planUnassignedReportAssignment } from '../domain/reportAssignment.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { createBoqEntryRow, planBoqEntryAppend } from '../domain/boqEntryDraft.js'
import { createReportMutationBase } from '../domain/reportMutationBase.js'

const reportBase = (state) => ({
  projectId: state.project.id,
  unassignedItems: structuredClone(state.project.unassignedItems ?? []),
  sheets: state.sheets.map(({ id, data }) => ({ id, data: structuredClone(data) })),
})
const deferred = () => {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

test('BOQ entry appends once, persists, undoes/redoes, and survives backup/duplication', async () => {
  await database.delete(); await database.open()
  try {
    const sheet = createSheetRecord('project', 'Destination', 0)
    sheet.data.rows = [{ ...createBlankRow(), boqCode: 'OLD' }]
    sheet.data.reportDescriptions = { OLD: 'Keep me' }
    const other = createSheetRecord('project', 'Other', 1)
    other.data.rows.push({ ...createBlankRow(), boqCode: 'OTHER' })
    const assignmentKey = `legacy:${other.id}:OTHER`
    const project = { ...createProjectRecord('Entry', sheet.id), id: 'project', boqCategoryDefinitions: [{ id: 'category', name: 'Existing category' }], boqCategoryAssignments: { [assignmentKey]: 'category' } }
    await database.projects.put(project); await database.sheets.bulkAdd([sheet, other])
    await useWorkspaceStore.getState().load(project.id)
    const current = useWorkspaceStore.getState()
    const rows = ['NEW-1', 'NEW-2'].map((boqCode) => ({ ...createBoqEntryRow(), boqCode, description: 'New work\nwrapped', unit: 'm', boqQty: '2.125' }))
    const plan = planBoqEntryAppend({ project: current.project, sheets: current.sheets, rows, destinationSheetId: sheet.id })
    await current.applyReportTableChanges({ project: current.project, sheets: [plan.sheet], expectedBase: createReportMutationBase(current.project, current.sheets) })
    assert.equal(useWorkspaceStore.getState().reportUndoCount, 1)
    assert.equal(useWorkspaceStore.getState().project.boqCategoryAssignments[assignmentKey], 'category')
    assert.equal((await database.projects.get(project.id)).boqCategoryAssignments[assignmentKey], 'category')
    assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 3)
    assert.deepEqual((await database.sheets.get(other.id)).data, other.data)
    assert.equal(await useWorkspaceStore.getState().undoReportTableChange(), true)
    assert.deepEqual((await database.sheets.get(sheet.id)).data, sheet.data)
    assert.equal(await useWorkspaceStore.getState().redoReportTableChange(), true)
    await useWorkspaceStore.getState().load(project.id, { force: true })
    assert.equal(useWorkspaceStore.getState().sheets[0].data.reportDescriptions['NEW-1'], 'New work\nwrapped')
    const snapshot = await exportProjectSnapshot(project.id)
    const imported = await importProjectAsNew({ ...snapshot, backupType: 'boq-cost-load-project', schemaVersion: 7, exportedAt: new Date().toISOString(), rfiDocuments: snapshot.rfiDocuments ?? [], rfiImages: snapshot.rfiImages ?? [] })
    const copy = await duplicateProject(project.id, 'Entry Copy')
    for (const id of [imported.project.id, copy.project.id]) {
      const copiedSheets = await database.sheets.where('projectId').equals(id).toArray()
      const copied = copiedSheets.find((item) => item.name === 'Destination')
      assert.equal(copied.data.rows.length, 3)
      assert.equal(copied.data.reportDescriptions['NEW-2'], 'New work\nwrapped')
    }
  } finally { useWorkspaceStore.getState().clear(); database.close(); await database.delete() }
})

test('transaction-level stale report base aborts append without publishing rows/history', async () => {
  await database.delete(); await database.open()
  try {
    const sheet = createSheetRecord('project', 'Destination', 0)
    const project = { ...createProjectRecord('Entry', sheet.id), id: 'project' }
    await database.projects.put(project); await database.sheets.put(sheet)
    await useWorkspaceStore.getState().load(project.id)
    const current = useWorkspaceStore.getState()
    const base = createReportMutationBase(current.project, current.sheets)
    const rows = [{ ...createBoqEntryRow(), boqCode: 'NEW', boqQty: '3' }]
    const plan = planBoqEntryAppend({ project: current.project, sheets: current.sheets, rows, destinationSheetId: sheet.id })
    const external = structuredClone(sheet)
    external.data.rows.push({ ...createBlankRow(), boqCode: 'EXTERNAL' })
    await database.sheets.put(external)
    await assert.rejects(current.applyReportTableChanges({ project: current.project, sheets: [plan.sheet], expectedBase: base }), { code: 'REPORT_BASE_CHANGED' })
    assert.deepEqual((await database.sheets.get(sheet.id)).data, external.data)
    assert.equal(useWorkspaceStore.getState().reportUndoCount, 0)
    assert.equal(useWorkspaceStore.getState().sheets[0].data.rows.length, 0)
    await database.sheets.put(sheet)
    await database.projects.put({ ...project, unassignedItems: [{ id: 'external', boqCode: 'OTHER', rows: [], description: '', remark: '' }] })
    await assert.rejects(saveReportTableChanges({ project, sheets: [plan.sheet], expectedBase: base }), { code: 'REPORT_BASE_CHANGED' })
    assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 0)
    await database.projects.put({ ...project, costRevisionState: 'released' })
    await assert.rejects(saveReportTableChanges({ project, sheets: [plan.sheet], expectedBase: base }), /read-only/)
  } finally { useWorkspaceStore.getState().clear(); database.close(); await database.delete() }
})

test('append to workbook-backed sheet keeps source records and bytes intact, including undo', async () => {
  await database.delete(); await database.open()
  try {
    const sheet = createSheetRecord('project', 'Linked', 0)
    sheet.data.rows.push({ ...createBlankRow(), boqCode: 'ORIGINAL', sourceItemId: 'source-1', boqQty: 1 })
    const project = { ...createProjectRecord('Entry', sheet.id), id: 'project' }
    const metadata = { sheetId: sheet.id, projectId: project.id, workbookId: 'workbook-1', references: [{ sourceItemId: 'source-1' }] }
    await database.projects.put(project); await database.sheets.put(sheet)
    await database.boqSheetWorkbooks.put(metadata)
    await database.boqWorkbookBlobs.put({ workbookId: metadata.workbookId, projectId: project.id, blob: new Blob(['unchanged original']) })
    await useWorkspaceStore.getState().load(project.id)
    const current = useWorkspaceStore.getState()
    const plan = planBoqEntryAppend({ project: current.project, sheets: current.sheets, rows: [{ ...createBoqEntryRow(), boqCode: 'NEW', boqQty: '4' }], destinationSheetId: sheet.id })
    await current.applyReportTableChanges({ project: current.project, sheets: [plan.sheet], expectedBase: createReportMutationBase(current.project, current.sheets) })
    const saved = await database.sheets.get(sheet.id)
    assert.deepEqual(saved.data.rows[0], sheet.data.rows[0])
    assert.equal(saved.data.rows[1].sourceItemId, undefined)
    assert.deepEqual(await database.boqSheetWorkbooks.get(sheet.id), metadata)
    assert.equal(await (await database.boqWorkbookBlobs.get(metadata.workbookId)).blob.text(), 'unchanged original')
    assert.equal(await useWorkspaceStore.getState().undoReportTableChange(), true)
    assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 1)
    assert.equal(await useWorkspaceStore.getState().redoReportTableChange(), true)
  } finally { useWorkspaceStore.getState().clear(); database.close(); await database.delete() }
})

test('content-based Reports save preserves concurrent sheet metadata changes', async () => {
  await database.delete(); await database.open()
  try {
    const sheet = createSheetRecord('project', 'Original name', 0)
    const project = { ...createProjectRecord('Entry', sheet.id), id: 'project' }
    await database.projects.put(project); await database.sheets.put({ ...sheet, name: 'Renamed externally' })
    const plan = planBoqEntryAppend({ project, sheets: [sheet], rows: [{ ...createBoqEntryRow(), boqCode: 'NEW', boqQty: '1' }], destinationSheetId: sheet.id })
    await saveReportTableChanges({ project, sheets: [plan.sheet], expectedBase: createReportMutationBase(project, [sheet]) })
    assert.equal((await database.sheets.get(sheet.id)).name, 'Renamed externally')
  } finally { database.close(); await database.delete() }
})

test('saves sheet assignment, project item removal, and image ownership in one transaction', async () => {
  await database.delete()
  await database.open()
  try {
    const source = createSheetRecord('project', 'Source', 0)
    const destination = createSheetRecord('project', 'Destination', 1)
    const row = { ...createBlankRow(), boqCode: 'CW-1', resource: 'Concrete', rate: 4, boqQty: 2 }
    const item = { id: 'unassigned-1', boqCode: 'CW-1', description: 'Work', remark: '', rows: [row], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const project = { ...createProjectRecord('Project', source.id), id: 'project', unassignedItems: [item] }
    const attachment = { id: 'image-1', projectId: 'project', sheetId: source.id, boqCode: 'CW-1', originCode: 'CW-1', itemRowIds: [row.id], position: 0, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() }
    await database.projects.put(project)
    await database.sheets.bulkAdd([source, destination])
    await database.attachments.put(attachment)
    await database.attachmentBlobs.put({ id: attachment.id, projectId: project.id, sheetId: source.id, blob: new Blob(['image'], { type: 'image/png' }) })

    const assigned = { ...destination, data: { ...destination.data, rows: [row], reportDescriptions: { 'CW-1': 'Work' } } }
    await saveReportTableChanges({ project: { ...project, unassignedItems: [] }, sheets: [source, assigned], attachmentMoves: [{ fromSheetId: source.id, fromCode: 'CW-1', toSheetId: destination.id, toCode: 'CW-1', rowIds: [row.id] }] })

    assert.deepEqual((await database.projects.get(project.id)).unassignedItems, [])
    assert.deepEqual((await database.sheets.get(source.id)).data.rows, [])
    assert.equal((await database.sheets.get(destination.id)).data.rows[0].boqCode, 'CW-1')
    assert.equal((await database.attachments.get(attachment.id)).sheetId, destination.id)
    assert.equal((await database.attachmentBlobs.get(attachment.id)).sheetId, destination.id)
  } finally {
    database.close()
    await database.delete()
  }
})

test('moves only matching images when unassigned items share a source BOQ code', async () => {
  await database.delete()
  await database.open()
  try {
    const source = createSheetRecord('project', 'Source', 0)
    const destination = createSheetRecord('project', 'Destination', 1)
    const rowA = { ...createBlankRow(), id: 'resource-a', boqCode: 'CW-1' }
    const rowB = { ...createBlankRow(), id: 'resource-b', boqCode: 'CW-1' }
    const itemA = { id: 'unassigned-a', boqCode: 'CW-1', description: '', remark: '', rows: [rowA], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const itemB = { id: 'unassigned-b', boqCode: 'CW-1', description: '', remark: '', rows: [rowB], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const project = { ...createProjectRecord('Project', source.id), id: 'project', unassignedItems: [itemB] }
    await database.projects.put({ ...project, unassignedItems: [itemA, itemB] })
    await database.sheets.bulkAdd([source, destination])
    for (const [id, row] of [['image-a', rowA], ['image-b', rowB]]) {
      await database.attachments.put({ id, projectId: project.id, sheetId: source.id, boqCode: 'CW-1', itemRowIds: [row.id], position: id === 'image-a' ? 0 : 1, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() })
      await database.attachmentBlobs.put({ id, projectId: project.id, sheetId: source.id, blob: new Blob([id], { type: 'image/png' }) })
    }
    const assignedDestination = { ...destination, data: { ...destination.data, rows: [rowA] } }
    await saveReportTableChanges({
      project,
      sheets: [source, assignedDestination],
      attachmentMoves: [{ fromSheetId: source.id, fromCode: 'CW-1', toSheetId: destination.id, toCode: 'CW-1', rowIds: [rowA.id] }],
    })
    assert.equal((await database.attachments.get('image-a')).sheetId, destination.id)
    assert.equal((await database.attachments.get('image-b')).sheetId, source.id)
    assert.equal((await database.attachmentBlobs.get('image-a')).sheetId, destination.id)
    assert.equal((await database.attachmentBlobs.get('image-b')).sheetId, source.id)
  } finally {
    database.close()
    await database.delete()
  }
})

test('assigns an image-free item when a same-code sibling owns the source images', async () => {
  await database.delete()
  await database.open()
  try {
    const source = createSheetRecord('project', 'Source', 0)
    const destination = createSheetRecord('project', 'Destination', 1)
    const rowA = { ...createBlankRow(), id: 'resource-a', boqCode: 'CW-1' }
    const rowB = { ...createBlankRow(), id: 'resource-b', boqCode: 'CW-1' }
    const itemA = { id: 'unassigned-a', boqCode: 'CW-1', description: '', remark: '', rows: [rowA], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const itemB = { id: 'unassigned-b', boqCode: 'CW-1', description: '', remark: '', rows: [rowB], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const project = { ...createProjectRecord('Project', source.id), id: 'project', unassignedItems: [itemB] }
    const attachment = { id: 'sibling-image', projectId: project.id, sheetId: source.id, boqCode: 'CW-1', itemRowIds: [rowB.id], position: 0, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() }
    const blob = new Blob(['sibling'], { type: 'image/png' })
    await database.projects.put({ ...project, unassignedItems: [itemA, itemB] })
    await database.sheets.bulkAdd([source, destination])
    await database.attachments.put(attachment)
    await database.attachmentBlobs.put({ id: attachment.id, projectId: project.id, sheetId: source.id, blob })

    await saveReportTableChanges({
      project,
      sheets: [source, { ...destination, data: { ...destination.data, rows: [rowA] } }],
      attachmentMoves: [{ fromSheetId: source.id, fromCode: 'CW-1', toSheetId: destination.id, toCode: 'CW-1', rowIds: [rowA.id] }],
    })

    assert.deepEqual((await database.projects.get(project.id)).unassignedItems, [itemB])
    assert.deepEqual((await database.sheets.get(destination.id)).data.rows.map((row) => row.id), [rowA.id])
    assert.equal((await database.attachments.get(attachment.id)).sheetId, source.id)
    assert.deepEqual((await database.attachments.get(attachment.id)).itemRowIds, [rowB.id])
    assert.equal((await database.attachmentBlobs.get(attachment.id)).sheetId, source.id)
    assert.equal(await (await database.attachmentBlobs.get(attachment.id)).blob.text(), 'sibling')
  } finally {
    database.close()
    await database.delete()
  }
})

test('rejects an attachment shared by selected and unselected same-code items atomically', async () => {
  await database.delete()
  await database.open()
  try {
    const source = createSheetRecord('project', 'Source', 0)
    const destination = createSheetRecord('project', 'Destination', 1)
    const rowA = { ...createBlankRow(), id: 'resource-a', boqCode: 'CW-1' }
    const rowB = { ...createBlankRow(), id: 'resource-b', boqCode: 'CW-1' }
    const itemA = { id: 'unassigned-a', boqCode: 'CW-1', description: '', remark: '', rows: [rowA], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const itemB = { id: 'unassigned-b', boqCode: 'CW-1', description: '', remark: '', rows: [rowB], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const project = { ...createProjectRecord('Project', source.id), id: 'project', unassignedItems: [itemA, itemB] }
    const attachment = { id: 'shared-image', projectId: project.id, sheetId: source.id, boqCode: 'CW-1', itemRowIds: [rowA.id, rowB.id], position: 0, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() }
    const blob = new Blob(['shared'], { type: 'image/png' })
    await database.projects.put(project)
    await database.sheets.bulkAdd([source, destination])
    await database.attachments.put(attachment)
    await database.attachmentBlobs.put({ id: attachment.id, projectId: project.id, sheetId: source.id, blob })

    await assert.rejects(saveReportTableChanges({
      project: { ...project, unassignedItems: [itemB] },
      sheets: [source, { ...destination, data: { ...destination.data, rows: [rowA] } }],
      attachmentMoves: [{ fromSheetId: source.id, fromCode: 'CW-1', toSheetId: destination.id, toCode: 'CW-1', rowIds: [rowA.id] }],
    }), /shared across resource rows/)

    assert.deepEqual((await database.projects.get(project.id)).unassignedItems, [itemA, itemB])
    assert.deepEqual((await database.sheets.get(source.id)).data.rows, [])
    assert.deepEqual((await database.sheets.get(destination.id)).data.rows, [])
    assert.deepEqual(await database.attachments.get(attachment.id), attachment)
    const storedBlob = await database.attachmentBlobs.get(attachment.id)
    assert.equal(storedBlob.sheetId, source.id)
    assert.equal(await storedBlob.blob.text(), 'shared')
  } finally {
    database.close()
    await database.delete()
  }
})

test('Report assignment keeps image ownership consistent through undo and redo', async () => {
  await database.delete()
  await database.open()
  try {
    const source = createSheetRecord('project', 'Source', 0)
    const destination = createSheetRecord('project', 'Destination', 1)
    const row = { ...createBlankRow(), id: 'assignment-row', boqCode: 'CW-1', resource: 'Concrete' }
    const item = { id: 'assignment-item', boqCode: 'CW-1', description: 'Work', remark: '', rows: [row], attachmentSheetId: source.id, attachmentCode: 'CW-1' }
    const project = { ...createProjectRecord('Project', source.id), id: 'project', unassignedItems: [item] }
    const attachment = { id: 'assignment-image', projectId: project.id, sheetId: source.id, boqCode: 'CW-1', itemRowIds: [row.id], position: 0, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() }
    await database.projects.put(project)
    await database.sheets.bulkAdd([source, destination])
    await database.attachments.put(attachment)
    await database.attachmentBlobs.put({ id: attachment.id, projectId: project.id, sheetId: source.id, blob: new Blob(['image'], { type: 'image/png' }) })
    await useWorkspaceStore.getState().load(project.id)

    const current = useWorkspaceStore.getState()
    const plan = planUnassignedReportAssignment({ project: current.project, sheets: current.sheets, unassignedItems: current.project.unassignedItems, selectedItemIds: [item.id], destinationSheetId: destination.id })
    await useWorkspaceStore.getState().applyReportTableChanges({
      project: { ...current.project, unassignedItems: plan.unassignedItems },
      sheets: plan.sheets.filter((sheet) => sheet.id === destination.id),
      expectedBase: reportBase(current),
      attachmentMoves: plan.attachmentMoves,
    })
    assert.equal((await database.attachments.get(attachment.id)).sheetId, destination.id)
    assert.equal(await useWorkspaceStore.getState().undoReportTableChange(), true)
    assert.equal((await database.attachments.get(attachment.id)).sheetId, source.id)
    assert.equal((await database.projects.get(project.id)).unassignedItems[0].id, item.id)
    assert.equal(await useWorkspaceStore.getState().redoReportTableChange(), true)
    assert.equal((await database.attachments.get(attachment.id)).sheetId, destination.id)
    assert.deepEqual((await database.projects.get(project.id)).unassignedItems, [])
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('rejects invalid report changes without changing persisted project or worksheet data', async () => {
  await database.delete()
  await database.open()
  try {
    const sheet = createSheetRecord('project', 'Sheet', 0)
    const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.put(sheet)
    const invalid = { ...sheet, data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: 'CW-1', unit: 'x'.repeat(101) }] } }
    await assert.rejects(saveReportTableChanges({ project: { ...project, unassignedItems: [{ id: 'broken' }] }, sheets: [invalid] }), /validation failed/)
    assert.deepEqual((await database.sheets.get(sheet.id)).data.rows, [])
    assert.deepEqual((await database.projects.get(project.id)).unassignedItems, [])
  } finally {
    database.close()
    await database.delete()
  }
})

test('Report-level undo and redo restore project items and worksheet rows together', async () => {
  await database.delete()
  await database.open()
  try {
    const sheet = createSheetRecord('project', 'Sheet', 0)
    const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.put(sheet)
    await useWorkspaceStore.getState().load(project.id)
    const expectedBase = reportBase(useWorkspaceStore.getState())
    const currentSheet = useWorkspaceStore.getState().sheets[0]
    const row = { ...createBlankRow(), boqCode: 'CW-1', rate: 5, boqQty: 2 }
    const item = { id: 'report-item', boqCode: 'CW-1', description: 'Work', remark: '', rows: [row], attachmentSheetId: null, attachmentCode: '' }
    await useWorkspaceStore.getState().applyReportTableChanges({ project: { ...project, unassignedItems: [item] }, sheets: [{ ...currentSheet, data: { ...currentSheet.data, rows: [row] } }], expectedBase })
    assert.equal(useWorkspaceStore.getState().reportUndoCount, 1)
    assert.equal((await database.projects.get(project.id)).unassignedItems.length, 1)
    assert.equal(await useWorkspaceStore.getState().undoReportTableChange(), true)
    assert.deepEqual((await database.projects.get(project.id)).unassignedItems, [])
    assert.deepEqual((await database.sheets.get(sheet.id)).data.rows, [])
    assert.equal(await useWorkspaceStore.getState().redoReportTableChange(), true)
    assert.equal((await database.projects.get(project.id)).unassignedItems.length, 1)
    assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 1)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('Reports transfers legacy category atomically on full sheet move, undo, redo and reopen', async () => {
  await database.delete(); await database.open()
  try {
    const first = createSheetRecord('project', 'First', 0)
    const second = createSheetRecord('project', 'Second', 1)
    const rows = [{ ...createBlankRow(), id: 'row-one', boqCode: 'A' }, { ...createBlankRow(), id: 'row-two', boqCode: 'A' }]
    first.data.rows = rows
    const source = `legacy:${first.id}:A`, destination = `legacy:${second.id}:A`
    const project = { ...createProjectRecord('Project', first.id), id: 'project', boqCategoryDefinitions: [{ id: 'doors', name: 'Doors' }], boqCategoryAssignments: { [source]: 'doors' } }
    await database.projects.put(project); await database.sheets.bulkAdd([first, second])
    await useWorkspaceStore.getState().load(project.id)
    const base = reportBase(useWorkspaceStore.getState())
    const nextSheets = [{ ...first, data: { ...first.data, rows: [] } }, { ...second, data: { ...second.data, rows } }]
    await useWorkspaceStore.getState().applyReportTableChanges({ project, sheets: nextSheets, expectedBase: base })
    assert.deepEqual((await database.projects.get(project.id)).boqCategoryAssignments, { [destination]: 'doors' })
    await useWorkspaceStore.getState().undoReportTableChange()
    assert.deepEqual((await database.projects.get(project.id)).boqCategoryAssignments, { [source]: 'doors' })
    await useWorkspaceStore.getState().redoReportTableChange()
    assert.deepEqual((await database.projects.get(project.id)).boqCategoryAssignments, { [destination]: 'doors' })
    await useWorkspaceStore.getState().load(project.id, { force: true })
    assert.deepEqual(useWorkspaceStore.getState().project.boqCategoryAssignments, { [destination]: 'doors' })
  } finally { await useWorkspaceStore.getState().clear(); database.close(); await database.delete() }
})

test('a conflicting destination category aborts a Reports move without changing rows or assignments', async () => {
  await database.delete(); await database.open()
  try {
    const first = createSheetRecord('project', 'First', 0)
    const second = createSheetRecord('project', 'Second', 1)
    const row = { ...createBlankRow(), id: 'moving-row', boqCode: 'A' }
    first.data.rows = [row]
    const project = { ...createProjectRecord('Project', first.id), id: 'project', boqCategoryDefinitions: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], boqCategoryAssignments: { [`legacy:${first.id}:A`]: 'a', [`legacy:${second.id}:A`]: 'b' } }
    await database.projects.put(project); await database.sheets.bulkAdd([first, second])
    await assert.rejects(saveReportTableChanges({ project, sheets: [{ ...first, data: { ...first.data, rows: [] } }, { ...second, data: { ...second.data, rows: [row] } }] }), /different category/)
    assert.deepEqual((await database.projects.get(project.id)).boqCategoryAssignments, project.boqCategoryAssignments)
    assert.equal((await database.sheets.get(first.id)).data.rows.length, 1)
    assert.equal((await database.sheets.get(second.id)).data.rows.length, 0)
  } finally { database.close(); await database.delete() }
})

test('an in-flight Report save refuses worksheet edits and navigation', async () => {
  await database.delete()
  await database.open()
  try {
    const sheet = createSheetRecord('project', 'Sheet', 0)
    const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.put(sheet)
    await useWorkspaceStore.getState().load(project.id)

    const expectedBase = reportBase(useWorkspaceStore.getState())
    const nextSheet = structuredClone(useWorkspaceStore.getState().sheets[0])
    nextSheet.data.rows = [{ ...createBlankRow(), boqCode: 'CW-1', resource: 'Report edit' }]
    const save = useWorkspaceStore.getState().applyReportTableChanges({ project, sheets: [nextSheet], expectedBase })
    assert.throws(() => useWorkspaceStore.getState().mutateSheet(sheet.id, (draft) => { draft.rows = [] }), /Report edit is being saved/)
    await assert.rejects(useWorkspaceStore.getState().guardNavigation(), /Report edit is being saved/)
    await assert.rejects(useWorkspaceStore.getState().applyReportTableChanges({ project, sheets: [nextSheet], expectedBase }), /Report edit is being saved/)
    await save
    assert.equal((await database.sheets.get(sheet.id)).data.rows[0].resource, 'Report edit')
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('Report worksheet replacement accepts intentional edits based on the current snapshot', async () => {
  await database.delete()
  await database.open()
  try {
    const sheet = createSheetRecord('project', 'Sheet', 0)
    const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.put(sheet)
    await useWorkspaceStore.getState().load(project.id)

    const expectedBase = reportBase(useWorkspaceStore.getState())
    const edited = structuredClone(useWorkspaceStore.getState().sheets[0])
    edited.data.rows = [{ ...createBlankRow(), boqCode: 'CW-1', resource: 'Report edit' }]
    await useWorkspaceStore.getState().applyReportTableChanges({ project, sheets: [edited], expectedBase })
    assert.equal(useWorkspaceStore.getState().sheets[0].data.rows[0].resource, 'Report edit')
    assert.equal((await database.sheets.get(sheet.id)).data.rows[0].resource, 'Report edit')
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('stale Report base is rejected after a newer worksheet edit', async () => {
  await database.delete()
  await database.open()
  try {
    const sheet = createSheetRecord('project', 'Sheet', 0)
    const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.put(sheet)
    await useWorkspaceStore.getState().load(project.id)

    const expectedBase = reportBase(useWorkspaceStore.getState())
    const staleReplacement = structuredClone(useWorkspaceStore.getState().sheets[0])
    staleReplacement.data.rows = [{ ...createBlankRow(), boqCode: 'CW-1', resource: 'Stale Report edit' }]
    useWorkspaceStore.getState().mutateSheet(sheet.id, (draft) => {
      draft.rows = [{ ...createBlankRow(), boqCode: 'CW-1', resource: 'Newer worksheet edit' }]
    })
    await assert.rejects(
      useWorkspaceStore.getState().applyReportTableChanges({ project, sheets: [staleReplacement], expectedBase }),
      /Report data changed/,
    )
    await useWorkspaceStore.getState().flushProject(project.id)
    assert.equal(useWorkspaceStore.getState().sheets[0].data.rows[0].resource, 'Newer worksheet edit')
    assert.equal((await database.sheets.get(sheet.id)).data.rows[0].resource, 'Newer worksheet edit')

    const staleProjectBase = reportBase(useWorkspaceStore.getState())
    const currentState = useWorkspaceStore.getState()
    const nextProject = { ...currentState.project, unassignedItems: [{ id: 'new-item', boqCode: 'CW-2', description: '', remark: '', rows: [] }] }
    useWorkspaceStore.getState().syncProject(nextProject)
    await assert.rejects(
      useWorkspaceStore.getState().applyReportTableChanges({ project: nextProject, sheets: currentState.sheets, expectedBase: staleProjectBase }),
      /Report data changed/,
    )
    await assert.rejects(
      useWorkspaceStore.getState().applyReportTableChanges({ project: nextProject, sheets: currentState.sheets }),
      /Report data changed/,
    )
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('navigation rechecks Report-write state after an asynchronous navigation guard', async () => {
  await database.delete()
  await database.open()
  let restoreFlush = () => {}
  let unregister = () => {}
  try {
    const sheet = createSheetRecord('project', 'Sheet', 0)
    const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.put(sheet)
    await useWorkspaceStore.getState().load(project.id)

    const navigationGate = deferred()
    unregister = useWorkspaceStore.getState().registerNavigationGuard(() => navigationGate.promise)
    const navigation = useWorkspaceStore.getState().guardNavigation()
    const flushGate = deferred()
    const originalFlush = useWorkspaceStore.getState().flushProject
    useWorkspaceStore.setState({ flushProject: () => flushGate.promise })
    restoreFlush = () => useWorkspaceStore.setState({ flushProject: originalFlush })
    const expectedBase = reportBase(useWorkspaceStore.getState())
    const replacement = structuredClone(useWorkspaceStore.getState().sheets[0])
    replacement.data.rows = [{ ...createBlankRow(), boqCode: 'CW-1', resource: 'Report edit' }]
    const reportSave = useWorkspaceStore.getState().applyReportTableChanges({ project, sheets: [replacement], expectedBase })
    navigationGate.resolve(true)
    await assert.rejects(navigation, /Report edit is being saved/)
    flushGate.resolve()
    await reportSave
  } finally {
    restoreFlush()
    unregister()
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('grouped worksheet undo and redo cannot bypass the Report-write guard', async () => {
  await database.delete()
  await database.open()
  let restoreFlush = () => {}
  try {
    const sheetA = createSheetRecord('project', 'A', 0)
    const sheetB = createSheetRecord('project', 'B', 1)
    for (const sheet of [sheetA, sheetB]) sheet.data.rows = [{ ...createBlankRow(), boqCode: 'CW-1', resource: 'Concrete', unit: 'm3', rate: 2 }]
    const project = { ...createProjectRecord('Project', sheetA.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project)
    await database.sheets.bulkAdd([sheetA, sheetB])
    await useWorkspaceStore.getState().load(project.id)
    useWorkspaceStore.getState().setResourceRate(JSON.stringify(['concrete', 'm3']), 3)
    await useWorkspaceStore.getState().flushProject(project.id)

    const flushGate = deferred()
    const originalFlush = useWorkspaceStore.getState().flushProject
    useWorkspaceStore.setState({ flushProject: () => flushGate.promise })
    restoreFlush = () => useWorkspaceStore.setState({ flushProject: originalFlush })
    const state = useWorkspaceStore.getState()
    const expectedBase = reportBase(state)
    const replacement = state.sheets.map((sheet) => structuredClone(sheet))
    replacement[0].data.rows[0].remark = 'Report edit'
    const reportSave = state.applyReportTableChanges({ project: state.project, sheets: replacement, expectedBase })
    assert.throws(() => useWorkspaceStore.getState().undoSheet(sheetA.id), /Report edit is being saved/)
    assert.throws(() => useWorkspaceStore.getState().redoSheet(sheetA.id), /Report edit is being saved/)
    flushGate.resolve()
    await reportSave
    restoreFlush()
    restoreFlush = () => {}
    useWorkspaceStore.getState().undoSheet(sheetA.id)
    await useWorkspaceStore.getState().flushProject(project.id)
    useWorkspaceStore.getState().redoSheet(sheetA.id)
    await useWorkspaceStore.getState().flushProject(project.id)
  } finally {
    restoreFlush()
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})

test('preserves attachment identity when two same-code items exchange sheets in one paste', async () => {
  await database.delete()
  await database.open()
  try {
    const sheetA = createSheetRecord('project', 'Sheet A', 0), sheetB = createSheetRecord('project', 'Sheet B', 1)
    const rowA = { ...createBlankRow(), boqCode: 'CW-1', resource: 'A' }, rowB = { ...createBlankRow(), boqCode: 'CW-1', resource: 'B' }
    sheetA.data.rows = [rowA]; sheetB.data.rows = [rowB]
    const project = { ...createProjectRecord('Project', sheetA.id), id: 'project', unassignedItems: [] }
    await database.projects.put(project); await database.sheets.bulkAdd([sheetA, sheetB])
    for (const [id, sheet, row] of [['image-a', sheetA, rowA], ['image-b', sheetB, rowB]]) {
      await database.attachments.put({ id, projectId: project.id, sheetId: sheet.id, boqCode: 'CW-1', originCode: 'CW-1', itemRowIds: [row.id], position: 0, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() })
      await database.attachmentBlobs.put({ id, projectId: project.id, sheetId: sheet.id, blob: new Blob([id], { type: 'image/png' }) })
    }
    const nextA = { ...sheetA, data: { ...sheetA.data, rows: [rowB] } }, nextB = { ...sheetB, data: { ...sheetB.data, rows: [rowA] } }
    await saveReportTableChanges({ project, sheets: [nextA, nextB], attachmentMoves: [
      { fromSheetId: sheetA.id, fromCode: 'CW-1', toSheetId: sheetB.id, toCode: 'CW-1', rowIds: [rowA.id] },
      { fromSheetId: sheetB.id, fromCode: 'CW-1', toSheetId: sheetA.id, toCode: 'CW-1', rowIds: [rowB.id] },
    ] })
    assert.equal((await database.attachments.get('image-a')).sheetId, sheetB.id)
    assert.deepEqual((await database.attachments.get('image-a')).itemRowIds, [rowA.id])
    assert.equal((await database.attachmentBlobs.get('image-a')).sheetId, sheetB.id)
    assert.equal((await database.attachments.get('image-b')).sheetId, sheetA.id)
    assert.deepEqual((await database.attachments.get('image-b')).itemRowIds, [rowB.id])
    assert.equal((await database.attachmentBlobs.get('image-b')).sheetId, sheetA.id)
  } finally {
    database.close()
    await database.delete()
  }
})

test('project duplication and backup import remap image ownership for unassigned resource rows', async () => {
  await database.delete()
  await database.open()
  try {
    const sourceSheet = createSheetRecord('project', 'Source', 0)
    const row = { ...createBlankRow(), boqCode: 'CW-1', resource: 'Stored while unassigned' }
    const item = { id: 'unassigned-item', boqCode: 'CW-1', description: 'Work', remark: '', rows: [row], attachmentSheetId: sourceSheet.id, attachmentCode: 'CW-1' }
    const project = { ...createProjectRecord('Project', sourceSheet.id), id: 'project', unassignedItems: [item] }
    await database.projects.put(project)
    await database.sheets.put(sourceSheet)
    const attachment = { id: 'unassigned-image', projectId: project.id, sheetId: sourceSheet.id, boqCode: 'CW-1', originCode: 'CW-1', itemRowIds: [row.id], position: 0, mimeType: 'image/png', width: 1, height: 1, createdAt: new Date().toISOString() }
    await database.attachments.put(attachment)
    await database.attachmentBlobs.put({ id: attachment.id, projectId: project.id, sheetId: sourceSheet.id, blob: new Blob(['image'], { type: 'image/png' }) })

    const duplicate = await duplicateProject(project.id, 'Copy')
    const duplicateItem = duplicate.project.unassignedItems[0]
    const duplicateImage = await database.attachments.where('projectId').equals(duplicate.project.id).first()
    assert.notEqual(duplicateItem.rows[0].id, row.id)
    assert.deepEqual(duplicateImage.itemRowIds, [duplicateItem.rows[0].id])

    const snapshot = await exportProjectSnapshot(project.id)
    const backup = { ...snapshot, backupType: 'boq-cost-load-project', schemaVersion: 7, exportedAt: new Date().toISOString(), rfiDocuments: snapshot.rfiDocuments ?? [], rfiImages: snapshot.rfiImages ?? [] }
    const imported = await importProjectAsNew(backup)
    const importedItem = imported.project.unassignedItems[0]
    const importedImage = await database.attachments.where('projectId').equals(imported.project.id).first()
    assert.notEqual(importedItem.rows[0].id, row.id)
    assert.deepEqual(importedImage.itemRowIds, [importedItem.rows[0].id])
  } finally {
    database.close()
    await database.delete()
  }
})
