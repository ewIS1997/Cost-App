import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { database } from './database.js'
import { duplicateProject, exportProjectSnapshot, importProjectAsNew, saveReportTableChanges } from './repositories.js'
import { createBlankRow, createProjectRecord, createSheetRecord } from '../domain/normalization.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'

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
    const row = { ...createBlankRow(), boqCode: 'CW-1', rate: 5, boqQty: 2 }
    const item = { id: 'report-item', boqCode: 'CW-1', description: 'Work', remark: '', rows: [row], attachmentSheetId: null, attachmentCode: '' }
    await useWorkspaceStore.getState().applyReportTableChanges({ project: { ...project, unassignedItems: [item] }, sheets: [{ ...sheet, data: { ...sheet.data, rows: [row] } }] })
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
