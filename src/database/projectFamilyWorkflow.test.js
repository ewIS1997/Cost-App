import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createNextProjectRevision, createProjectWithFirstSheet, deleteProject, deleteProjectRevision, exportAllProjectsSnapshot, exportProjectFamilySnapshot, importProjectFamilyAsNew, listAllProjectsWithSheetCounts, listDeletedProjectRevisions, listProjectRevisionFamily, listProjectsWithSheetCounts, renameProject, replaceAllProjects, restoreDeletedProjectRevision, saveProjectMetadata, saveSheetAndProjectTimestamp, selectProjectRevision } from './repositories.js'
import { createBlankRow } from '../domain/normalization.js'
import { createEmptyRfiDocument, createRfiRow } from '../domain/rfiDocument.js'
import { saveCoordinator } from './repositories.js'
import { validateAllProjectsBackup } from '../domain/validation.js'

test('project families list once, select revisions, delete without renumbering, and keep numbering monotonic', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Family workflow')
    const rev1 = await createNextProjectRevision(project.id)
    const rev2 = await createNextProjectRevision(rev1.project.id)

    assert.equal((await listProjectsWithSheetCounts()).length, 1)
    assert.equal((await listAllProjectsWithSheetCounts()).length, 3)
    await selectProjectRevision(project.id, rev1.project.id)
    assert.equal((await listProjectRevisionFamily(project.id)).find((item) => item.selected).id, rev1.project.id)

    await deleteProjectRevision(project.id, rev1.project.id)
    assert.deepEqual((await listProjectRevisionFamily(project.id)).map((item) => item.projectRevisionNumber), [0, 2])
    assert.equal((await listProjectsWithSheetCounts())[0].selectedRevisionId, rev2.project.id)

    const rev3 = await createNextProjectRevision(rev2.project.id)
    assert.equal(rev3.project.projectRevisionNumber, 3)
    const result = await deleteProjectRevision(project.id, project.id)
    assert.equal(result.deletedFamily, false)
    assert.equal(result.nextRevisionId, rev3.project.id)
    assert.deepEqual((await listProjectRevisionFamily(rev3.project.id)).map((item) => item.projectRevisionNumber), [2, 3])
  } finally {
    await database.delete()
  }
})

test('the final project revision cannot be deleted', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Final revision')
    await assert.rejects(deleteProjectRevision(project.id, project.id), /last revision cannot be deleted/i)
    assert.ok(await database.projectFamilies.get(project.id))
    assert.ok(await database.projects.get(project.id))
    assert.equal(await listDeletedProjectRevisions(project.id).then((items) => items.length), 0)
  } finally {
    await database.delete()
  }
})

test('deleted revisions persist and restore original data, IDs, selection, and numbering', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Restore workflow')
    const revision = await createNextProjectRevision(project.id)
    await selectProjectRevision(project.id, revision.project.id)
    const result = await deleteProjectRevision(project.id, revision.project.id)
    assert.equal(result.nextRevisionId, project.id)
    assert.equal((await listDeletedProjectRevisions(project.id)).length, 1)
    await database.close()
    await database.open()
    const restored = await restoreDeletedProjectRevision(project.id, revision.project.id)
    assert.equal(restored.project.id, revision.project.id)
    assert.equal(restored.project.projectRevisionNumber, 1)
    assert.equal(restored.selected, true)
    assert.equal((await listProjectRevisionFamily(project.id)).length, 2)
    assert.equal((await listDeletedProjectRevisions(project.id)).length, 0)
    const next = await createNextProjectRevision(revision.project.id)
    assert.equal(next.project.projectRevisionNumber, 2)
  } finally {
    await database.delete()
  }
})

test('explicit family deletion also removes its deleted revisions', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Trash cleanup')
    const revision = await createNextProjectRevision(project.id)
    await deleteProjectRevision(project.id, revision.project.id)
    await deleteProject(project.id)
    assert.equal(await database.deletedProjectRevisions.where('familyId').equals(project.id).count(), 0)
  } finally {
    await database.delete()
  }
})

test('version 12 workspace backup preserves deleted revision blobs through JSON restore', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Backup deleted revision')
    const revision = await createNextProjectRevision(project.id)
    const sheet = await database.sheets.where('projectId').equals(revision.project.id).first()
    const attachmentId = 'deleted-revision-image'
    await database.attachments.add({ id: attachmentId, projectId: revision.project.id, sheetId: sheet.id, boqCode: 'A', originCode: 'A',
      position: 0, mimeType: 'image/png', width: 1, height: 1, itemRowIds: [], createdAt: new Date().toISOString() })
    await database.attachmentBlobs.add({ id: attachmentId, projectId: revision.project.id, sheetId: sheet.id, blob: new Blob(['backup image bytes'], { type: 'image/png' }) })
    const workbookId = 'deleted-revision-workbook'
    const workbook = { projectId: revision.project.id, sheetId: sheet.id, workbookId, fileName: 'source.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0,
      firstRow: 2, lastRow: 2, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' },
      importedAt: new Date().toISOString(), references: [{ sourceItemId: 'source-backup-item', workbookId, worksheetName: 'BOQ', worksheetIndex: 0,
        excelRow: 2, originalCode: 'A', originalCodeCellText: 'A', importBoqQty: 1 }] }
    await database.boqSheetWorkbooks.add(workbook)
    await database.boqWorkbookBlobs.add({ projectId: revision.project.id, workbookId, blob: new Blob(['backup workbook bytes'], { type: workbook.mimeType }) })
    await deleteProjectRevision(project.id, revision.project.id)
    const snapshot = await exportAllProjectsSnapshot()
    const backup = JSON.parse(JSON.stringify({ backupType: 'boq-cost-load-all-projects', schemaVersion: 12,
      exportedAt: new Date().toISOString(), ...snapshot }))
    assert.equal(backup.deletedProjectRevisions[0].records.attachmentBlobs[0].blobData.length > 0, true)
    assert.deepEqual(validateAllProjectsBackup(backup), [])
    assert.equal(backup.deletedProjectRevisions[0].records.boqWorkbookBlobs[0].blobData.length > 0, true)
    await replaceAllProjects(backup)
    const deleted = (await listDeletedProjectRevisions(project.id))[0]
    assert.ok(deleted)
    await restoreDeletedProjectRevision(project.id, revision.project.id)
    assert.equal(await (await database.attachmentBlobs.get(attachmentId)).blob.text(), 'backup image bytes')
    assert.equal(await (await database.boqWorkbookBlobs.get(workbookId)).blob.text(), 'backup workbook bytes')
  } finally {
    await database.delete()
  }
})

test('workspace backup restores revisions after a selected survivor was subsequently deleted', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Successive deletions')
    const rev1 = await createNextProjectRevision(project.id)
    const rev2 = await createNextProjectRevision(rev1.project.id)
    await selectProjectRevision(project.id, rev1.project.id)
    await deleteProjectRevision(project.id, rev1.project.id)
    await deleteProjectRevision(project.id, rev2.project.id)
    const snapshot = await exportAllProjectsSnapshot()
    const backup = JSON.parse(JSON.stringify({ backupType: 'boq-cost-load-all-projects', schemaVersion: 12,
      exportedAt: new Date().toISOString(), ...snapshot }))
    assert.deepEqual(validateAllProjectsBackup(backup), [])
    await replaceAllProjects(backup)
    assert.deepEqual((await listProjectRevisionFamily(project.id)).map((revision) => revision.id), [project.id])
    assert.equal((await listDeletedProjectRevisions(project.id)).length, 2)
    const restoredFirst = await restoreDeletedProjectRevision(project.id, rev1.project.id)
    assert.equal(restoredFirst.selected, false)
    assert.equal((await database.projectFamilies.get(project.id)).selectedRevisionId, project.id)
    const restoredSecond = await restoreDeletedProjectRevision(project.id, rev2.project.id)
    assert.equal(restoredSecond.selected, true)
    assert.equal((await database.projectFamilies.get(project.id)).selectedRevisionId, rev2.project.id)
    assert.deepEqual((await listProjectRevisionFamily(project.id)).map((revision) => revision.projectRevisionNumber), [0, 1, 2])
    const damaged = structuredClone(backup)
    damaged.deletedProjectRevisions.find((revision) => revision.revisionId === rev1.project.id).selectedSurvivorId = 'unknown-revision'
    assert.match(validateAllProjectsBackup(damaged).join(' '), /invalid selected survivor/i)
  } finally { await database.delete() }
})

test('invalid deleted attachment backup does not replace live projects or deleted history', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Atomic invalid backup')
    const revision = await createNextProjectRevision(project.id)
    const sheet = await database.sheets.where('projectId').equals(revision.project.id).first()
    const id = 'atomic-invalid-image'
    await database.attachments.add({ id, projectId: revision.project.id, sheetId: sheet.id, boqCode: 'A', originCode: 'A', position: 0,
      mimeType: 'image/png', width: 1, height: 1, itemRowIds: [], createdAt: new Date().toISOString() })
    await database.attachmentBlobs.add({ id, projectId: revision.project.id, sheetId: sheet.id, blob: new Blob(['private bytes'], { type: 'image/png' }) })
    await deleteProjectRevision(project.id, revision.project.id)
    const snapshot = await exportAllProjectsSnapshot()
    const valid = JSON.parse(JSON.stringify({ backupType: 'boq-cost-load-all-projects', schemaVersion: 12, exportedAt: new Date().toISOString(), ...snapshot }))
    const damaged = structuredClone(valid)
    damaged.deletedProjectRevisions[0].records.attachmentBlobs = []
    const existingProjectIds = (await database.projects.toArray()).map((item) => item.id)
    await assert.rejects(replaceAllProjects(damaged), /missing|orphan|attachment/i)
    assert.deepEqual((await database.projects.toArray()).map((item) => item.id), existingProjectIds)
    assert.equal((await listDeletedProjectRevisions(project.id)).length, 1)
    const remainingDeleted = await database.deletedProjectRevisions.get(revision.project.id)
    assert.equal(await remainingDeleted.records.attachmentBlobs[0].blob.text(), 'private bytes')
  } finally { await database.delete() }
})

test('restore assigns a route identity free of live project aliases', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Route family')
    const revision = await createNextProjectRevision(project.id)
    const originalSlug = revision.project.routeSlug
    const other = await createProjectWithFirstSheet('Other family')
    const otherProject = await database.projects.get(other.project.id)
    await database.projects.put({ ...otherProject, routeAliases: [...(otherProject.routeAliases ?? []), originalSlug] })
    await deleteProjectRevision(project.id, revision.project.id)
    const restored = await restoreDeletedProjectRevision(project.id, revision.project.id)
    assert.notEqual(restored.project.routeSlug, originalSlug)
    assert.ok((await database.projects.get(other.project.id)).routeAliases.includes(originalSlug))
    assert.equal((await listProjectRevisionFamily(project.id)).find((item) => item.id === revision.project.id).id, revision.project.id)
  } finally {
    await database.delete()
  }
})

test('failed late restore insert rolls back and keeps the deleted revision recoverable', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Failed restore')
    const revision = await createNextProjectRevision(project.id)
    const targetSheet = await database.sheets.where('projectId').equals(revision.project.id).first()
    const imageId = 'restore-failure-image'
    await database.attachments.add({ id: imageId, projectId: revision.project.id, sheetId: targetSheet.id, boqCode: 'A', originCode: 'A', position: 0,
      mimeType: 'image/png', width: 1, height: 1, itemRowIds: [], createdAt: new Date().toISOString() })
    await database.attachmentBlobs.add({ id: imageId, projectId: revision.project.id, sheetId: targetSheet.id, blob: new Blob(['failure bytes'], { type: 'image/png' }) })
    await deleteProjectRevision(project.id, revision.project.id)
    const originalBulkAdd = database.attachmentBlobs.bulkAdd
    database.attachmentBlobs.bulkAdd = () => Promise.reject(new Error('injected restore failure'))
    try { await assert.rejects(restoreDeletedProjectRevision(project.id, revision.project.id), /injected restore failure/) }
    finally { database.attachmentBlobs.bulkAdd = originalBulkAdd }
    assert.equal(await database.projects.get(revision.project.id), undefined)
    assert.equal((await listDeletedProjectRevisions(project.id)).length, 1)
    assert.equal(await database.sheets.where('projectId').equals(revision.project.id).count(), 0)
  } finally {
    await database.delete()
  }
})

test('version 11 workspace backup remains restorable and starts with no deleted revisions', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Legacy backup')
    const snapshot = await exportAllProjectsSnapshot()
    const legacySnapshot = { ...snapshot }
    delete legacySnapshot.deletedProjectRevisions
    const backup = { backupType: 'boq-cost-load-all-projects', schemaVersion: 11, exportedAt: new Date().toISOString(), ...legacySnapshot }
    await replaceAllProjects(backup)
    assert.equal(await database.deletedProjectRevisions.count(), 0)
    assert.ok(await database.projects.get(project.id))
  } finally {
    await database.delete()
  }
})

test('family backup preserves revision gaps, selection, and next-number allocation', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Backup family')
    const rev1 = await createNextProjectRevision(project.id)
    const rev2 = await createNextProjectRevision(rev1.project.id)
    await deleteProjectRevision(project.id, rev1.project.id)
    await selectProjectRevision(project.id, rev2.project.id)

    const backup = await exportProjectFamilySnapshot(project.id)
    const restored = await importProjectFamilyAsNew(backup)
    const revisions = await listProjectRevisionFamily(restored.project.id)
    assert.deepEqual(revisions.map((item) => item.projectRevisionNumber), [0, 2])
    assert.equal(revisions.find((item) => item.selected).id, restored.project.id)
    const next = await createNextProjectRevision(revisions.find((item) => item.selected).id)
    assert.equal(next.project.projectRevisionNumber, 3)
  } finally {
    await database.delete()
  }
})

test('family import commits all prepared revisions atomically when a later database write fails', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Atomic family')
    await createNextProjectRevision(project.id)
    const backup = await exportProjectFamilySnapshot(project.id)
    const originalBulkAdd = database.sheets.bulkAdd
    let calls = 0
    database.sheets.bulkAdd = function (...args) {
      calls++
      if (calls === 2) return Promise.reject(new Error('injected family import failure'))
      return originalBulkAdd.apply(this, args)
    }
    try {
      await assert.rejects(importProjectFamilyAsNew(backup), /injected family import failure/)
    } finally {
      database.sheets.bulkAdd = originalBulkAdd
    }
    assert.equal((await database.projects.toArray()).length, 2)
    assert.equal((await database.projectFamilies.toArray()).length, 1)
    assert.equal((await listProjectsWithSheetCounts()).length, 1)
  } finally {
    await database.delete()
  }
})

test('creating a revision copies incomplete project values, BOQ files, attachments, reports, and RFI images independently', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Complete copy')
    const sourceItemId = 'source-item-1'
    const sourceRow = { ...createBlankRow(), id: 'source-row-1', sourceItemId, boqCode: 'A-1', resource: 'Unfinished resource', rate: null }
    const sourceSheet = { ...sheets[0], data: { ...sheets[0].data, rows: [sourceRow], reportRemarks: { 'A-1': 'Review this item' } } }
    await saveSheetAndProjectTimestamp(sourceSheet)
    const workbookId = 'source-workbook'
    const workbookMetadata = { projectId: project.id, sheetId: sourceSheet.id, workbookId, fileName: 'source.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0,
      firstRow: 2, lastRow: 2, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' },
      importedAt: new Date().toISOString(), references: [{ sourceItemId, workbookId, worksheetName: 'BOQ', worksheetIndex: 0,
        excelRow: 2, originalCode: 'A-1', originalCodeCellText: 'A-1', importBoqQty: 1 }] }
    await database.boqSheetWorkbooks.add(workbookMetadata)
    await database.boqWorkbookBlobs.add({ projectId: project.id, workbookId, blob: new Blob(['exact workbook bytes'], { type: workbookMetadata.mimeType }) })
    await database.attachments.add({ id: 'source-image', projectId: project.id, sheetId: sourceSheet.id, boqCode: 'A-1', originCode: 'A-1', position: 0,
      mimeType: 'image/png', width: 1, height: 1, itemRowIds: [sourceRow.id], createdAt: new Date().toISOString() })
    await database.attachmentBlobs.add({ id: 'source-image', projectId: project.id, sheetId: sourceSheet.id, blob: new Blob(['exact attachment bytes'], { type: 'image/png' }) })
    const unassignedRow = { ...createBlankRow(), id: 'unassigned-row', resource: 'Partial unassigned resource' }
    await saveProjectMetadata({ ...project, unassignedItems: [{ id: 'unassigned-item', boqCode: '', description: 'Incomplete item', remark: '',
      rows: [unassignedRow], attachmentSheetId: null, attachmentCode: '' }] })
    await database.assemblies.add({ id: 'source-assembly', projectId: project.id, name: 'Crew', sourceSheetName: 'Sheet 1', sourceBoqCode: 'A-1',
      rows: [{ resource: 'Worker', cqbi: 1, unit: 'day', cr: 1, rate: 5, override: null, boqQty: null, remark: '' }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    const rfiImageId = 'source-rfi-image'
    const initialRfi = createEmptyRfiDocument(project.id)
    const { document: withRow, row } = createRfiRow(initialRfi)
    row.cells.inquiry.blocks = [{ type: 'image', imageId: rfiImageId, displayWidth: 100, alignment: 'center', annotations: [] }]
    await database.rfiDocuments.add({ ...withRow, revision: 0 })
    await database.rfiImageBlobs.add({ id: rfiImageId, projectId: project.id, mimeType: 'image/png', width: 1, height: 1,
      blob: new Blob(['exact RFI bytes'], { type: 'image/png' }), createdAt: new Date().toISOString() })

    const created = await createNextProjectRevision(project.id)
    const copyId = created.project.id
    const copiedSheet = await database.sheets.where('projectId').equals(copyId).first()
    const copiedRow = copiedSheet.data.rows[0]
    assert.equal(copiedRow.resource, 'Unfinished resource')
    assert.equal(copiedRow.rate, null)
    assert.deepEqual(copiedSheet.data.reportRemarks, { 'A-1': 'Review this item' })
    assert.notEqual(copiedSheet.id, sourceSheet.id)
    assert.notEqual(copiedRow.id, sourceRow.id)
    assert.notEqual(copiedRow.sourceItemId, sourceItemId)
    const copiedBoq = await database.boqSheetWorkbooks.where('projectId').equals(copyId).first()
    assert.equal(copiedBoq.references[0].sourceItemId, copiedRow.sourceItemId)
    assert.equal(await (await database.boqWorkbookBlobs.get(copiedBoq.workbookId)).blob.text(), 'exact workbook bytes')
    const copiedAttachment = await database.attachments.where('projectId').equals(copyId).first()
    assert.deepEqual(copiedAttachment.itemRowIds, [copiedRow.id])
    assert.equal(await (await database.attachmentBlobs.get(copiedAttachment.id)).blob.text(), 'exact attachment bytes')
    const copiedProject = await database.projects.get(copyId)
    assert.equal(copiedProject.unassignedItems[0].rows[0].resource, 'Partial unassigned resource')
    assert.notEqual(copiedProject.unassignedItems[0].rows[0].id, unassignedRow.id)
    assert.equal((await database.assemblies.where('projectId').equals(copyId).first()).name, 'Crew')
    const copiedRfi = await database.rfiDocuments.get(copyId)
    const copiedRfiImageId = copiedRfi.sheets[0].rows[0].cells.inquiry.blocks[0].imageId
    assert.notEqual(copiedRfiImageId, rfiImageId)
    assert.equal(await (await database.rfiImageBlobs.get(copiedRfiImageId)).blob.text(), 'exact RFI bytes')

    await saveSheetAndProjectTimestamp({ ...copiedSheet, data: { ...copiedSheet.data, rows: [{ ...copiedRow, resource: 'Edited only in Rev 1' }] } })
    assert.equal((await database.sheets.get(sourceSheet.id)).data.rows[0].resource, 'Unfinished resource')
  } finally {
    await database.delete()
  }
})

test('deleting a family drains pending worksheet writes before removing all revision data', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Pending deletion')
    const revision = await createNextProjectRevision(project.id)
    saveCoordinator.schedule({ ...sheets[0], data: { ...sheets[0].data, rows: [{ ...createBlankRow(), id: 'pending-row', resource: 'Pending save' }] } })
    await deleteProject(project.id)
    assert.equal(await database.projects.count(), 0)
    assert.equal(await database.sheets.count(), 0)
    assert.equal(await database.projectFamilies.count(), 0)
    assert.equal(await database.projects.get(revision.project.id), undefined)
  } finally {
    await database.delete()
  }
})

test('renaming any revision updates the family display name on every revision', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Original name')
    const revision = await createNextProjectRevision(project.id)
    await renameProject(revision.project.id, 'Renamed family')
    const family = await listProjectRevisionFamily(project.id)
    assert.deepEqual(family.map((item) => item.name), ['Renamed family', 'Renamed family'])
    assert.ok(family.every((item) => item.familyName === 'Renamed family'))
    const next = await createNextProjectRevision(project.id)
    assert.equal(next.project.name, 'Renamed family')
  } finally {
    await database.delete()
  }
})
