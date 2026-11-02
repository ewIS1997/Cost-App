import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, createNextProjectRevision, listProjectRevisionFamily, saveProjectMetadata, saveSheetAndProjectTimestamp } from './repositories.js'
import { commitCostRevision, loadCostState, materializeReleasedRevision, startCostRevision } from './costRevisionRepository.js'
import { summarizeCostSnapshot } from '../domain/costRevisions.js'
import { createBlankRow } from '../domain/normalization.js'

test('project revisions are independent editable project workspaces', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Revision family')
    const first = await createNextProjectRevision(project.id)
    const second = await createNextProjectRevision(first.project.id)
    const concurrent = await Promise.all([createNextProjectRevision(second.project.id), createNextProjectRevision(second.project.id)])

    assert.equal(first.project.projectRevisionNumber, 1)
    assert.equal(second.project.projectRevisionNumber, 2)
    assert.equal(first.project.revisionFamilyId, project.id)
    assert.equal(second.project.revisionFamilyId, project.id)
    assert.equal(first.project.sourceProjectId, project.id)
    assert.equal(second.project.sourceProjectId, first.project.id)
    assert.deepEqual(concurrent.map((item) => item.project.projectRevisionNumber).sort((a, b) => a - b), [3, 4])
    assert.notEqual(first.sheets[0].id, sheets[0].id)
    assert.notEqual(second.sheets[0].id, first.sheets[0].id)

    const changedSheet = { ...first.sheets[0], data: { ...first.sheets[0].data, rows: [{ id: 'new-row', boqCode: '', resource: 'Only Rev 1', cqbi: null, unit: '', cr: null, rate: null, override: null, boqQty: null, remark: '' }] } }
    await saveSheetAndProjectTimestamp(changedSheet)
    assert.equal((await database.sheets.get(sheets[0].id)).data.rows.length, 0)
    assert.equal((await database.sheets.get(second.sheets[0].id)).data.rows.length, 0)
    assert.equal((await database.sheets.get(first.sheets[0].id)).data.rows[0].resource, 'Only Rev 1')

    const family = await listProjectRevisionFamily(second.project.id)
    assert.deepEqual(family.map((item) => item.projectRevisionNumber), [0, 1, 2, 3, 4])
  } finally {
    await database.delete()
  }
})

test('opening an older released snapshot creates an editable project without changing release data', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Released revision')
    const sourceItemId = 'historical-boq-item'
    const sheet = { ...sheets[0], data: { ...sheets[0].data, rows: [{ ...createBlankRow(), id: 'historical-row', sourceItemId, boqCode: 'A', resource: 'Imported resource' }] } }
    await saveSheetAndProjectTimestamp(sheet)
    const workbookId = 'historical-workbook'
    const metadata = { projectId: project.id, sheetId: sheet.id, workbookId, fileName: 'source.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' }, importedAt: new Date().toISOString(), references: [{ sourceItemId, workbookId, worksheetName: 'BOQ', worksheetIndex: 0, excelRow: 2, originalCode: 'A', originalCodeCellText: 'A', importBoqQty: 1 }] }
    await database.boqSheetWorkbooks.add(metadata)
    await database.boqWorkbookBlobs.add({ projectId: project.id, workbookId, blob: new Blob(['original BOQ bytes'], { type: metadata.mimeType }) })
    await database.attachments.add({ id: 'historical-image', projectId: project.id, sheetId: sheet.id, boqCode: 'A', originCode: 'A', position: 0, mimeType: 'image/png', width: 1, height: 1, itemRowIds: ['historical-row'], createdAt: new Date().toISOString() })
    await database.attachmentBlobs.add({ id: 'historical-image', projectId: project.id, sheetId: sheet.id, blob: new Blob(['image bytes'], { type: 'image/png' }) })
    const unassignedRow = { ...createBlankRow(), id: 'unassigned-row', boqCode: 'B', resource: 'Unassigned resource' }
    await saveProjectMetadata({ ...project, unassignedItems: [{ id: 'unassigned-item', boqCode: 'B', description: 'Unassigned BOQ', remark: '', rows: [unassignedRow], attachmentSheetId: null, attachmentCode: '' }] })
    await database.assemblies.add({ id: 'historical-assembly', projectId: project.id, name: 'Concrete crew', sourceSheetName: 'Sheet 1', sourceBoqCode: 'A', rows: [{ resource: 'Concrete worker', cqbi: 1, unit: 'day', cr: 1, rate: 25, override: null, boqQty: null, remark: '' }], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    const captured = await loadCostState(project.id)
    const result = await commitCostRevision({
      projectId: project.id,
      expectedProject: captured.project,
      expectedSnapshot: { snapshot: captured.snapshot, assets: captured.assets, summary: summarizeCostSnapshot(captured.snapshot) },
      note: 'Issued Rev 0',
    })
    await startCostRevision(project.id)
    const secondCapture = await loadCostState(project.id)
    await commitCostRevision({ projectId: project.id, expectedProject: secondCapture.project,
      expectedSnapshot: { snapshot: secondCapture.snapshot, assets: secondCapture.assets, summary: summarizeCostSnapshot(secondCapture.snapshot) },
      note: 'Issued Rev 1' })
    const workspace = await materializeReleasedRevision(result.revision.id)
    assert.equal(workspace.costRevisionState, 'draft')
    assert.equal(workspace.projectRevisionNumber, 1)
    assert.equal(workspace.sourceReleaseId, result.revision.id)
    assert.equal((await materializeReleasedRevision(result.revision.id)).id, workspace.id)
    assert.equal((await database.costRevisions.get(result.revision.id)).note, 'Issued Rev 0')
    assert.notEqual(workspace.id, project.id)
    const copiedWorkbook = await database.boqSheetWorkbooks.where('projectId').equals(workspace.id).first()
    assert.ok(copiedWorkbook)
    assert.notEqual(copiedWorkbook.workbookId, workbookId)
    const copiedBlob = await database.boqWorkbookBlobs.get(copiedWorkbook.workbookId)
    assert.equal(await copiedBlob.blob.text(), 'original BOQ bytes')
    assert.equal(copiedWorkbook.references[0].sourceItemId, (await database.sheets.where('projectId').equals(workspace.id).first()).data.rows[0].sourceItemId)
    const copiedImage = await database.attachments.where('projectId').equals(workspace.id).first()
    assert.equal(copiedImage.itemRowIds[0], (await database.sheets.where('projectId').equals(workspace.id).first()).data.rows[0].id)
    assert.equal(await (await database.attachmentBlobs.get(copiedImage.id)).blob.text(), 'image bytes')
    const copiedProject = await database.projects.get(workspace.id)
    assert.equal(copiedProject.unassignedItems[0].rows[0].resource, 'Unassigned resource')
    assert.notEqual(copiedProject.unassignedItems[0].rows[0].id, unassignedRow.id)
    const copiedAssembly = await database.assemblies.where('projectId').equals(workspace.id).first()
    assert.equal(copiedAssembly.name, 'Concrete crew')
    assert.notEqual(copiedAssembly.id, 'historical-assembly')
  } finally {
    await database.delete()
  }
})
