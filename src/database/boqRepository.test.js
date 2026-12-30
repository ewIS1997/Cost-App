import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import Dexie from 'dexie'
import { database } from './database.js'
import { loadBoqWorkbookBlob, savePricingFactor, sheetHasImageAttachments } from './boqRepository.js'
import { createBlankRow, createId, createProjectRecord, createSheetRecord } from '../domain/normalization.js'
import { executeResourceReplacement } from '../features/cost-grid/executeResourceReplacement.js'
import { DATABASE_NAME } from '../domain/constants.js'
import { commitOriginalBoqImport, isProjectPristineForBoqImport, isSheetPristineForBoqImport } from './boqRepository.js'
import { clearLearnedRemarkWords, combineSheetRowDeletionIntents, createNextProjectRevision, createProjectWithFirstSheet, createSheetRowDeletionIntent, deleteAllLocalData, deleteProject, duplicateProject, duplicateSheet, exportAllProjectsSnapshot, exportProjectSnapshot, importProjectAsNew, listLearnedRemarkWords, replaceAllProjects, saveReportTableChanges, saveSheetAndProjectTimestamp, saveSheetsAndProjectTimestamp, selectProjectRevision } from './repositories.js'
import { createSaveCoordinator } from './saveCoordinator.js'
import { validateAllProjectsBackup } from '../domain/validation.js'
import { migrateBackup } from './migrations.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { buildBoqImportPlan } from '../features/upload-boq/boqImportPlan.js'
import { createProjectSummaryRows } from '../domain/reportRows.js'

async function fixture() {
  await database.delete()
  await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('BOQ lifecycle test')
  const sourceItemId = 'source-test'
  const row = { ...createBlankRow(), sourceItemId, boqCode: '0012', boqQty: 0 }
  const candidateSheet = { ...sheets[0], data: { ...sheets[0].data, rows: [row], reportItemText: { [sourceItemId]: { description: 'Test', remark: 'BackupImportedZentraflex' } } } }
  const workbookId = 'workbook-test'
  const metadata = { projectId: project.id, workbookId, fileName: 'source.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' }, importedAt: new Date().toISOString(), references: [{ sourceItemId, workbookId, worksheetName: 'BOQ', worksheetIndex: 0, excelRow: 2, originalCode: '0012', originalCodeCellText: '0012', importBoqQty: 0 }] }
  const blob = new Blob(['original bytes'], { type: metadata.mimeType })
  return { project, sheet: sheets[0], candidateSheet, metadata, blob }
}

async function realXlsxFixture() {
  const value = await fixture()
  const workbook = new ExcelJS.Workbook()
  const boq = workbook.addWorksheet('BOQ')
  boq.addRow(['Code', 'Description', 'Qty', 'Unit', 'Rate', 'Amount', 'Remark'])
  boq.addRow(['0012', 'Test', 0, 'ea', 99, 0, 'Original remark'])
  boq.addRow(['0012', 'Second Test', 2, 'ea', 88, 176, 'Second original remark'])
  workbook.addWorksheet('Notes').getCell('A1').value = 'Untouched tab'
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer())
  const blob = new Blob([bytes], { type: value.metadata.mimeType })
  const secondSourceItemId = 'source-test-two'
  const secondRow = { ...createBlankRow(), sourceItemId: secondSourceItemId, boqCode: '0012', boqQty: 2 }
  const candidateSheet = { ...value.candidateSheet, data: { ...value.candidateSheet.data, rows: [...value.candidateSheet.data.rows, secondRow], reportItemText: { ...value.candidateSheet.data.reportItemText, [secondSourceItemId]: { description: 'Second Test', remark: 'Second independent note' } } } }
  const secondReference = { ...value.metadata.references[0], sourceItemId: secondSourceItemId, excelRow: 3, originalCode: '0012', originalCodeCellText: '0012', importBoqQty: 2 }
  const metadata = { ...value.metadata, sheetNames: ['BOQ', 'Notes'], lastRow: 3, references: [...value.metadata.references, secondReference] }
  return { ...value, candidateSheet, metadata, blob, bytes }
}

test('pricing factor patches only the latest project and rejects invalid values', async () => {
  const value = await fixture()
  const latest = { ...value.project, unassignedItems: [{ id: 'later-edit', boqCode: 'B', description: '', remark: '', rows: [{ ...createBlankRow(), boqCode: 'B' }], attachmentSheetId: null, attachmentCode: '' }] }
  await database.projects.put(latest)
  const saved = await savePricingFactor(value.project.id, 0.65)
  assert.equal(saved.pricingFactor, 0.65)
  assert.equal(saved.unassignedItems[0].id, 'later-edit')
  await assert.rejects(savePricingFactor(value.project.id, 0), /greater than 0/)
  await database.close(); await database.delete()
})

test('sheet image availability checks only attachment metadata for the requested worksheet', async () => {
  const value = await fixture()
  assert.equal(await sheetHasImageAttachments(value.sheet.id), false)
  await database.attachments.put({ id: 'image-on-other-sheet', projectId: value.project.id, sheetId: 'another-sheet' })
  assert.equal(await sheetHasImageAttachments(value.sheet.id), false)
  await database.attachments.put({ id: 'image-on-target-sheet', projectId: value.project.id, sheetId: value.sheet.id })
  assert.equal(await sheetHasImageAttachments(value.sheet.id), true)
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }), /Remove existing worksheet images/)
  assert.equal(await database.boqSheetWorkbooks.get(value.sheet.id), undefined)
  await database.close(); await database.delete()
})

test('BOQ import is project-scoped, persisted atomically, and second upload is refused', async () => {
  const value = await fixture()
  assert.equal(isProjectPristineForBoqImport(value.project, [value.sheet]), true)
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).workbookId, value.metadata.workbookId)
  assert.equal(await (await database.boqWorkbookBlobs.get(value.metadata.workbookId)).blob.text(), 'original bytes')
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }), /already has an original BOQ/)
  await database.close(); await database.delete()
})

test('mapped workbook BOQ units survive import, reload, and project backup with duplicate codes', async () => {
  const value = await fixture()
  const workbook = new ExcelJS.Workbook()
  const boq = workbook.addWorksheet('BOQ')
  boq.addRow(['Code', 'Description', 'Qty', 'Unit'])
  boq.addRow(['DUP', 'First', 2, 'm²'])
  boq.addRow(['DUP', 'Second', 3, 'm³'])
  const bytes = await workbook.xlsx.writeBuffer()
  const parsed = new ExcelJS.Workbook()
  await parsed.xlsx.load(bytes)
  const plan = buildBoqImportPlan({ workbook: parsed, worksheetIndex: 0, firstRow: 2, lastRow: 3, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D' }, targetSheet: value.sheet })
  const metadata = { ...value.metadata, firstRow: 2, lastRow: 3, columns: plan.mapping, references: plan.references.map((reference) => ({ ...reference, workbookId: value.metadata.workbookId })) }
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: plan.candidateSheet, metadata, blob: new Blob([bytes], { type: value.metadata.mimeType }) })
  const saved = await database.sheets.get(value.sheet.id)
  const sourceId = plan.rows[0].sourceItemId
  saved.data.rows.push({ ...createBlankRow(), sourceItemId: sourceId, boqCode: 'DUP', unit: 'hr', boqQty: 2 })
  assert.deepEqual(createProjectSummaryRows([saved]).map((item) => item.unit), ['m²', 'm³'])
  await database.sheets.put(saved)
  const reloaded = await database.sheets.get(value.sheet.id)
  assert.deepEqual(createProjectSummaryRows([reloaded]).map((item) => item.unit), ['m²', 'm³'])
  const snapshot = await exportProjectSnapshot(value.project.id)
  assert.deepEqual(createProjectSummaryRows(snapshot.sheets).map((item) => item.unit), ['m²', 'm³'])
  await database.close(); await database.delete()
})

test('unit-only worksheet rows block BOQ upload without changing persisted data', async () => {
  const value = await fixture()
  assert.equal(isSheetPristineForBoqImport(value.project, value.sheet), true)
  assert.equal(isProjectPristineForBoqImport(value.project, [value.sheet]), true)

  const unitOnlyRow = { ...createBlankRow(), unit: 'm²' }
  const targetSheet = { ...value.sheet, data: { ...value.sheet.data, rows: [unitOnlyRow] } }
  await database.sheets.put(targetSheet)
  assert.equal(isSheetPristineForBoqImport(value.project, targetSheet), false)
  assert.equal(isProjectPristineForBoqImport(value.project, [targetSheet]), false)

  await assert.rejects(commitOriginalBoqImport({
    projectId: value.project.id,
    expectedSheetId: targetSheet.id,
    expectedProjectUpdatedAt: value.project.updatedAt,
    expectedSheetUpdatedAt: targetSheet.updatedAt,
    candidateSheet: value.candidateSheet,
    metadata: value.metadata,
    blob: value.blob,
  }), /Upload BOQ is available only for an empty worksheet/)

  assert.deepEqual((await database.sheets.get(targetSheet.id)).data.rows, [unitOnlyRow])
  assert.equal(await database.boqSheetWorkbooks.get(targetSheet.id), undefined)
  assert.equal(await database.boqWorkbookBlobs.get(value.metadata.workbookId), undefined)
  await database.close(); await database.delete()
})

test('project snapshot, import-as-new and duplication retain and remap workbook ownership', async () => {
  const value = await realXlsxFixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const snapshot = await exportProjectSnapshot(value.project.id)
  const backup = { backupType: 'boq-cost-load-project', schemaVersion: 9, exportedAt: new Date().toISOString(), ...snapshot }
  const legacyRecord = snapshot.boqWorkbooks[0]
  const legacyV8 = { ...snapshot, backupType: 'boq-cost-load-project', schemaVersion: 8, exportedAt: new Date().toISOString(), boqWorkbook: {
    ...legacyRecord,
    metadata: Object.fromEntries(Object.entries(legacyRecord.metadata).filter(([key]) => key !== 'sheetId')),
  } }
  delete legacyV8.boqWorkbooks
  const migratedV8 = migrateBackup(legacyV8)
  assert.equal(migratedV8.schemaVersion, 9)
  assert.equal(migratedV8.boqWorkbooks[0].metadata.sheetId, value.sheet.id)
  assert.equal(migratedV8.boqWorkbooks[0].data, legacyRecord.data)
  await clearLearnedRemarkWords()
  const persistedSource = await database.sheets.get(value.sheet.id)
  await database.sheets.put({ ...persistedSource, data: { ...persistedSource.data, reportItemText: {} } })
  const imported = await importProjectAsNew(backup)
  assert.equal((await listLearnedRemarkWords()).find((entry) => entry.key === 'backupimportedzentraflex')?.frequency, 1, 'backup import collects imported Reports Remarks')
  const importedMetadata = await database.boqSheetWorkbooks.get(imported.sheets[0].id)
  assert.equal(importedMetadata.projectId, imported.project.id)
  assert.notEqual(importedMetadata.references[0].sourceItemId, value.metadata.references[0].sourceItemId)
  assert.equal(new Set(importedMetadata.references.map((reference) => reference.sourceItemId)).size, 2)
  assert.deepEqual(importedMetadata.references.map(({ excelRow }) => excelRow), [2, 3])
  const importedSheet = (await database.sheets.where('projectId').equals(imported.project.id).toArray())[0]
  assert.deepEqual(Object.keys(importedSheet.data.reportItemText).sort(), importedMetadata.references.map((reference) => reference.sourceItemId).sort())
  assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(imported.project.id, imported.sheets[0].id)).arrayBuffer()), value.bytes)
  const restoredSourceSheet = await database.sheets.get(value.sheet.id)
  await database.sheets.put({ ...restoredSourceSheet, data: { ...restoredSourceSheet.data, reportItemText: value.candidateSheet.data.reportItemText } })
  const duplicate = await duplicateProject(value.project.id, 'BOQ lifecycle copy')
  const duplicateMetadata = await database.boqSheetWorkbooks.get(duplicate.sheets[0].id)
  assert.notEqual(duplicateMetadata.workbookId, value.metadata.workbookId)
  assert.equal(new Set(duplicateMetadata.references.map((reference) => reference.sourceItemId)).size, 2)
  assert.ok(duplicateMetadata.references.every((reference) => !value.metadata.references.some((original) => original.sourceItemId === reference.sourceItemId)))
  assert.deepEqual(duplicateMetadata.references.map(({ excelRow }) => excelRow), [2, 3])
  const duplicateSheetData = duplicate.sheets[0]
  assert.deepEqual(Object.keys(duplicateSheetData.data.reportItemText).sort(), duplicateMetadata.references.map((reference) => reference.sourceItemId).sort())
  assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(duplicate.project.id, duplicate.sheets[0].id)).arrayBuffer()), value.bytes)
  await assert.rejects(duplicateSheet(value.sheet.id, 'Unsafe copy'), /cannot be duplicated independently/)
  const allSnapshot = await exportAllProjectsSnapshot()
  const allBackup = { backupType: 'boq-cost-load-all-projects', schemaVersion: 9, exportedAt: new Date().toISOString(), ...allSnapshot }
  assert.deepEqual(validateAllProjectsBackup(allBackup), [])
  const legacyAllV8 = { ...allSnapshot, backupType: 'boq-cost-load-all-projects', schemaVersion: 8, exportedAt: new Date().toISOString(),
    boqWorkbooks: allSnapshot.boqWorkbooks.map((record) => ({ ...record, metadata: Object.fromEntries(Object.entries(record.metadata).filter(([key]) => key !== 'sheetId')) })) }
  const migratedAllV8 = migrateBackup(legacyAllV8)
  assert.equal(migratedAllV8.schemaVersion, 9)
  assert.ok(migratedAllV8.boqWorkbooks.every((record) => record.metadata.sheetId))
  await replaceAllProjects(allBackup)
  const workbookIds = await database.boqSheetWorkbooks.toArray()
  assert.equal(workbookIds.length, 3)
  assert.equal(new Set(workbookIds.map((record) => record.workbookId)).size, 3)
  const itemIds = workbookIds.flatMap((record) => record.references.map((reference) => reference.sourceItemId))
  assert.equal(new Set(itemIds).size, 6)
  for (const record of workbookIds) assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(record.projectId, record.sheetId)).arrayBuffer()), value.bytes)
  await database.close()
  await database.open()
  assert.deepEqual(await database.boqSheetWorkbooks.get(value.sheet.id), workbookIds.find((record) => record.projectId === value.project.id))
  assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(value.project.id, value.sheet.id)).arrayBuffer()), value.bytes)
  await database.close(); await database.delete()
})

test('project deletion removes workbook metadata and Blob atomically', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  await deleteProject(value.project.id)
  assert.equal(await database.boqSheetWorkbooks.get(value.sheet.id), undefined)
  assert.equal(await database.boqWorkbookBlobs.get(value.metadata.workbookId), undefined)
  await database.close(); await database.delete()
})

test('persisted whole-sheet replacement cannot detach imported workbook identities', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const replacement = { ...value.candidateSheet, data: { ...value.candidateSheet.data, rows: [{ ...createBlankRow(), boqCode: 'OTHER' }], reportItemText: {} } }
  await assert.rejects(saveSheetAndProjectTimestamp(replacement), /Whole-sheet replacement is blocked/)
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows[0].sourceItemId, 'source-test')
  await database.close(); await database.delete()
})

test('a deletion intent cannot authorize a new row to claim an imported identity with no surviving owner', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const original = await database.sheets.get(value.sheet.id)
  const replacementRow = { ...createBlankRow(), boqCode: 'OTHER', sourceItemId: 'source-test' }
  const replacement = { ...original, data: { ...original.data, rows: [replacementRow], reportItemText: {} } }
  const intent = createSheetRowDeletionIntent(original, [original.data.rows[0].id])
  await assert.rejects(saveSheetAndProjectTimestamp(replacement, undefined, intent), /Whole-sheet replacement is blocked/)
  assert.deepEqual(await database.sheets.get(original.id), original)
  assert.equal((await database.boqSheetWorkbooks.get(original.id)).references[0].sourceItemId, 'source-test')
  await database.close(); await database.delete()
})

test('single-save empty replacement rejects and preserves workbook records', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const originalSheet = await database.sheets.get(value.sheet.id)
  const originalMetadata = await database.boqSheetWorkbooks.get(value.sheet.id)
  const originalBlob = await database.boqWorkbookBlobs.get(value.metadata.workbookId)
  const replacement = { ...originalSheet, data: { ...originalSheet.data, rows: [], reportItemText: {} } }
  await assert.rejects(saveSheetAndProjectTimestamp(replacement), /Whole-sheet replacement is blocked/)
  assert.deepEqual(await database.sheets.get(value.sheet.id), originalSheet)
  assert.deepEqual(await database.boqSheetWorkbooks.get(value.sheet.id), originalMetadata)
  assert.equal(await (await database.boqWorkbookBlobs.get(value.metadata.workbookId)).blob.text(), await originalBlob.blob.text())
  await database.close(); await database.delete()
})

test('grouped save rejects replacement retaining only an unrelated old row ID', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const addedRow = { ...createBlankRow(), boqCode: 'UNRELATED' }
  const original = await database.sheets.get(value.sheet.id)
  await saveSheetAndProjectTimestamp({ ...original, data: { ...original.data, rows: [...original.data.rows, addedRow] } })
  const originalSheet = await database.sheets.get(value.sheet.id)
  const originalMetadata = await database.boqSheetWorkbooks.get(value.sheet.id)
  const originalBlob = await database.boqWorkbookBlobs.get(value.metadata.workbookId)
  const replacement = { ...originalSheet, data: { ...originalSheet.data, rows: [originalSheet.data.rows[1]], reportItemText: {} } }
  await assert.rejects(saveSheetsAndProjectTimestamp([replacement]), /Whole-sheet replacement is blocked/)
  assert.deepEqual(await database.sheets.get(value.sheet.id), originalSheet)
  assert.deepEqual(await database.boqSheetWorkbooks.get(value.sheet.id), originalMetadata)
  assert.equal(await (await database.boqWorkbookBlobs.get(value.metadata.workbookId)).blob.text(), await originalBlob.blob.text())
  await database.close(); await database.delete()
})

test('grouped empty replacement and single-save unrelated-row replacement both reject', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const original = await database.sheets.get(value.sheet.id)
  const unrelated = { ...createBlankRow(), boqCode: 'UNRELATED' }
  await saveSheetAndProjectTimestamp({ ...original, data: { ...original.data, rows: [...original.data.rows, unrelated] } })
  const saved = await database.sheets.get(value.sheet.id)
  const metadata = await database.boqSheetWorkbooks.get(value.sheet.id)
  const originalBytes = await (await database.boqWorkbookBlobs.get(value.metadata.workbookId)).blob.arrayBuffer()
  for (const [save, rows] of [
    [saveSheetsAndProjectTimestamp, []],
    [saveSheetAndProjectTimestamp, [unrelated]],
  ]) {
    const replacement = { ...saved, data: { ...saved.data, rows, reportItemText: {} } }
    await assert.rejects(save === saveSheetsAndProjectTimestamp ? save([replacement]) : save(replacement), /Whole-sheet replacement is blocked/)
    assert.deepEqual(await database.sheets.get(value.sheet.id), saved)
    assert.deepEqual(await database.boqSheetWorkbooks.get(value.sheet.id), metadata)
    assert.deepEqual(await (await database.boqWorkbookBlobs.get(value.metadata.workbookId)).blob.arrayBuffer(), originalBytes)
  }
  await database.close(); await database.delete()
})

test('project-wide Reports save cannot detach all imported references by replacement', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const project = await database.projects.get(value.project.id)
  const sheet = await database.sheets.get(value.sheet.id)
  const replacement = { ...sheet, data: { ...sheet.data, rows: [], reportItemText: {} } }
  await assert.rejects(saveReportTableChanges({ project, sheets: [replacement] }), /Whole-sheet replacement is blocked/)
  assert.deepEqual(await database.sheets.get(sheet.id), sheet)
  await database.close(); await database.delete()
})

test('Reports move into unassigned keeps the same imported row and workbook reference', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const project = await database.projects.get(value.project.id)
  const sheet = await database.sheets.get(value.sheet.id)
  const moved = { id: 'moved-item', sourceItemId: 'source-test', boqCode: '0012', description: 'Test', remark: '', rows: [sheet.data.rows[0]], attachmentSheetId: null, attachmentCode: '' }
  const nextProject = { ...project, unassignedItems: [moved] }
  const nextSheet = { ...sheet, data: { ...sheet.data, rows: [], reportItemText: {} } }
  await assert.doesNotReject(saveReportTableChanges({ project: nextProject, sheets: [nextSheet] }))
  assert.equal((await database.projects.get(project.id)).unassignedItems[0].rows[0].sourceItemId, 'source-test')
  assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references[0].sourceItemId, 'source-test')
  await database.close(); await database.delete()
})

test('intentional deletion of the last imported row remains possible and keeps its orphan reference', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const saved = await database.sheets.get(value.sheet.id)
  const deleted = { ...saved, data: { ...saved.data, rows: [], reportItemText: {} } }
  await assert.doesNotReject(saveSheetAndProjectTimestamp(deleted, undefined, createSheetRowDeletionIntent(saved, [saved.data.rows[0].id])))
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 0)
  assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references[0].sourceItemId, 'source-test')
  await database.close(); await database.delete()
})

test('editing the trailing blank resource code persists independently and supports undo and redo', async () => {
  const value = await fixture()
  const { project, sheet, candidateSheet, metadata, blob } = value
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: sheet.id, candidateSheet, metadata, blob })
  const store = useWorkspaceStore.getState()
  await store.load(project.id, true)
  store.mutateSheet(sheet.id, draft => {
    draft.rows[0].resource = 'Coating anodised'
    draft.rows.push({ ...createBlankRow(), boqCode: '0012', sourceItemId: 'source-test' })
  })
  const saved = async () => {
    await store.flushProject(project.id)
    return (await database.sheets.get(sheet.id)).data
  }
  const before = await saved()
  store.mutateSheet(sheet.id, draft => { draft.rows[1].boqCode = '081116.01-56' })
  const edited = await saved()
  assert.deepEqual(edited.rows[0], before.rows[0])
  assert.deepEqual(edited.reportItemText, before.reportItemText)
  assert.equal(edited.rows[1].boqCode, '081116.01-56')
  assert.equal(edited.rows[1].sourceItemId, undefined)
  store.undoSheet(sheet.id)
  assert.deepEqual((await saved()).rows, before.rows)
  store.redoSheet(sheet.id)
  assert.deepEqual((await saved()).rows, edited.rows)
  store.clear()
  await database.close(); await database.delete()
})

test('last imported row deletion can be undone and redone without losing source metadata', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const store = useWorkspaceStore.getState()
  await store.load(value.project.id, true)
  store.deleteRows(value.sheet.id, [value.candidateSheet.data.rows[0].id])
  assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === value.sheet.id).data.rows.length, 0)
  await useWorkspaceStore.getState().flushProject(value.project.id)
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 0)
  useWorkspaceStore.getState().undoSheet(value.sheet.id)
  assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === value.sheet.id).data.rows[0].sourceItemId, 'source-test')
  await useWorkspaceStore.getState().flushProject(value.project.id)
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows[0].sourceItemId, 'source-test')
  useWorkspaceStore.getState().redoSheet(value.sheet.id)
  assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === value.sheet.id).data.rows.length, 0)
  await useWorkspaceStore.getState().flushProject(value.project.id)
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 0)
  assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references[0].sourceItemId, 'source-test')
  useWorkspaceStore.getState().clear()
  await database.close(); await database.delete()
})

test('resource replacement persists one-to-one, longer-source and shorter-source BOQ items through undo/redo', async () => {
  const scenarios = [
    { sourceCount: 1, destinationCount: 1, preserveDestinationCqbi: false },
    { sourceCount: 3, destinationCount: 1, preserveDestinationCqbi: true },
    { sourceCount: 2, destinationCount: 3, preserveDestinationCqbi: false },
    { sourceCount: 2, destinationCount: 3, preserveDestinationCqbi: true },
  ]
  for (const { sourceCount, destinationCount, preserveDestinationCqbi } of scenarios) {
    const value = await fixture()
    const sourceItemId = 'source-costed'
    const destinationItemId = 'source-destination'
    const makeRow = (id, boqCode, owner, resource, cqbi, rate) => ({
      ...createBlankRow(), id, boqCode, sourceItemId: owner, resource, cqbi, rate,
      boqQty: boqCode === 'A' ? 10 : 25,
    })
    const importedRows = [
      ...Array.from({ length: sourceCount }, (_, index) => makeRow(`source-a${index + 1}`, 'A', sourceItemId, ['Labor', 'Material', 'Plant'][index], index + 2, 100 - index * 50)),
      ...Array.from({ length: destinationCount }, (_, index) => makeRow(`destination-b${index + 1}`, 'B', destinationItemId, `Old ${index + 1}`, 7 + index, 1)),
    ]
    const candidateSheet = {
      ...value.sheet,
      data: {
        ...value.sheet.data,
        rows: importedRows,
        reportItemText: {
          [sourceItemId]: { description: 'Source item', remark: '' },
          [destinationItemId]: { description: 'Destination item', remark: '' },
        },
      },
    }
    const workbookId = value.metadata.workbookId
    const metadata = {
      ...value.metadata,
      lastRow: 3,
      references: [sourceItemId, destinationItemId].map((id, index) => ({
        ...value.metadata.references[0], sourceItemId: id, workbookId,
        worksheetName: 'BOQ', worksheetIndex: 0, excelRow: index + 2,
        originalCode: index ? 'B' : 'A', originalCodeCellText: index ? 'B' : 'A', importBoqQty: index ? 25 : 10,
      })),
    }
    await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet, metadata, blob: value.blob })
    await useWorkspaceStore.getState().load(value.project.id, true)
    const state = useWorkspaceStore.getState()
    const currentSheet = state.sheets.find((item) => item.id === value.sheet.id)
    const expectedColumnWidth = currentSheet.data.columnWidths[0] + (sourceCount === 3 ? 1 : 0)
    if (sourceCount === 3) state.mutateSheet(currentSheet.id, (draft) => { draft.columnWidths[0] += 1 })
    const sourceRows = currentSheet.data.rows.filter((row) => row.boqCode === 'A')
    const destinationRows = currentSheet.data.rows.filter((row) => row.boqCode === 'B')
    const expectedRetainedIds = destinationRows.slice(0, Math.min(sourceCount, destinationCount)).map((row) => row.id)
    await executeResourceReplacement({
      store: useWorkspaceStore, sheetId: currentSheet.id, projectId: value.project.id,
      destinationCode: 'B', sourceRows, preserveDestinationCqbi, createRowId: createId,
    })
    await useWorkspaceStore.getState().flushProject(value.project.id)
    let saved = await database.sheets.get(value.sheet.id)
    let savedDestination = saved.data.rows.filter((row) => row.boqCode === 'B')
    assert.deepEqual(savedDestination.map((row) => row.id).slice(0, expectedRetainedIds.length), expectedRetainedIds)
    assert.equal(savedDestination.length, sourceCount)
    assert.ok(savedDestination.every((row) => row.sourceItemId === destinationItemId))
    assert.deepEqual(savedDestination.map((row) => row.cqbi), preserveDestinationCqbi
      ? Array(sourceCount).fill(7)
      : Array.from({ length: sourceCount }, (_, index) => index + 2))
    assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references.length, 2)
    if (sourceCount === 3) assert.equal(saved.data.columnWidths[0], expectedColumnWidth)

    useWorkspaceStore.getState().undoSheet(value.sheet.id)
    await useWorkspaceStore.getState().flushProject(value.project.id)
    assert.equal((await database.sheets.get(value.sheet.id)).data.rows.filter((row) => row.boqCode === 'B').length, destinationCount)
    useWorkspaceStore.getState().redoSheet(value.sheet.id)
    await useWorkspaceStore.getState().flushProject(value.project.id)
    saved = await database.sheets.get(value.sheet.id)
    savedDestination = saved.data.rows.filter((row) => row.boqCode === 'B')
    assert.deepEqual(savedDestination.map((row) => row.id).slice(0, expectedRetainedIds.length), expectedRetainedIds)
    assert.equal(savedDestination.length, sourceCount)
    assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references.length, 2)
    useWorkspaceStore.getState().clear()
    await database.close(); await database.delete()
  }
})

test('a normal cell edit after explicit deletion retains the pending deletion intent', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  await useWorkspaceStore.getState().load(value.project.id, true)
  useWorkspaceStore.getState().deleteRows(value.sheet.id, [value.candidateSheet.data.rows[0].id])
  useWorkspaceStore.getState().mutateSheet(value.sheet.id, (draft) => { draft.columnWidths[0] = 160 })
  await useWorkspaceStore.getState().flushProject(value.project.id)
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 0)
  useWorkspaceStore.getState().clear()
  await database.close(); await database.delete()
})

test('two rapid explicit row deletions compose into one authorized save', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const saved = await database.sheets.get(value.sheet.id)
  const unrelated = { ...createBlankRow(), boqCode: 'OTHER' }
  await saveSheetAndProjectTimestamp({ ...saved, data: { ...saved.data, rows: [...saved.data.rows, unrelated] } })
  await useWorkspaceStore.getState().load(value.project.id, true)
  useWorkspaceStore.getState().deleteRows(value.sheet.id, [unrelated.id])
  useWorkspaceStore.getState().deleteRows(value.sheet.id, [value.candidateSheet.data.rows[0].id])
  await useWorkspaceStore.getState().flushProject(value.project.id)
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 0)
  assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references.length, 1)
  useWorkspaceStore.getState().clear()
  await database.close(); await database.delete()
})

test('failed in-flight imported row deletion retains subsequent deletion authorization on retry', async () => {
  const value = await fixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const saved = await database.sheets.get(value.sheet.id)
  const other = { ...createBlankRow(), boqCode: 'OTHER' }
  await saveSheetAndProjectTimestamp({ ...saved, data: { ...saved.data, rows: [...saved.data.rows, other] } })
  const original = await database.sheets.get(value.sheet.id)
  const afterFirst = { ...original, data: { ...original.data, rows: original.data.rows.slice(1), reportItemText: {} } }
  const afterSecond = { ...afterFirst, data: { ...afterFirst.data, rows: [] } }
  let signalStarted, failWrite
  const started = new Promise((resolve) => { signalStarted = resolve })
  const firstWrite = new Promise((_, reject) => { failWrite = reject })
  let attempts = 0
  const coordinator = createSaveCoordinator(async (sheet, timestamp, intent) => {
    if (++attempts === 1) { signalStarted(); await firstWrite }
    return saveSheetAndProjectTimestamp(sheet, timestamp, intent)
  }, saveSheetsAndProjectTimestamp, combineSheetRowDeletionIntents)
  try {
    const saving = coordinator.saveNow(afterFirst, createSheetRowDeletionIntent(original, [original.data.rows[0].id]))
    await started
    coordinator.schedule(afterSecond, createSheetRowDeletionIntent(afterFirst, [other.id]))
    failWrite(new Error('storage unavailable'))
    await assert.rejects(saving, /storage unavailable/)
    assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 2)
    await coordinator.retry(value.sheet.id)
    assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 0)
    assert.equal((await database.boqSheetWorkbooks.get(value.sheet.id)).references.length, 1)
  } finally { await database.close(); await database.delete() }
})

for (const column of ['Y', 'Z', 'AA', 'YZ', 'ZZ', 'XFD']) test(`import commit accepts valid ${column} mapping`, async () => {
  const value = await fixture()
  const columns = { ...value.metadata.columns, description: column, unit: null, rate: null, totalAmount: null, remark: null }
  const metadata = { ...value.metadata, columns }
  await assert.doesNotReject(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata, blob: value.blob }))
  await database.close(); await database.delete()
})

test('import commit rejects XFE mapping', async () => {
  const value = await fixture()
  const metadata = { ...value.metadata, columns: { ...value.metadata.columns, description: 'XFE' } }
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata, blob: value.blob }), /column mapping/i)
  await database.close(); await database.delete()
})

test('import commit rejects duplicate and unrecognized mapping keys', async () => {
  const value = await fixture()
  for (const columns of [
    { ...value.metadata.columns, description: 'A' },
    { ...value.metadata.columns, extra: 'H' },
    { ...value.metadata.columns, unit: undefined, extra: 'D' },
  ]) {
    await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: { ...value.metadata, columns }, blob: value.blob }), /column mapping/i)
  }
  assert.equal(await database.boqSheetWorkbooks.get(value.sheet.id), undefined)
  await database.close(); await database.delete()
})

test('a 2,000-row import is not rejected for a valid late-column mapping', async () => {
  const value = await fixture()
  const rows = Array.from({ length: 2000 }, (_, index) => ({ ...createBlankRow(), boqCode: `CODE-${index}`, boqQty: index, sourceItemId: `source-${index}` }))
  const candidateSheet = { ...value.candidateSheet, data: { ...value.candidateSheet.data, rows, reportItemText: {} } }
  const metadata = { ...value.metadata, lastRow: 2001, columns: { ...value.metadata.columns, description: 'YZ' }, references: rows.map((row, index) => ({ sourceItemId: row.sourceItemId, workbookId: value.metadata.workbookId, worksheetName: 'BOQ', worksheetIndex: 0, excelRow: index + 2, originalCode: row.boqCode, originalCodeCellText: row.boqCode, importBoqQty: row.boqQty })) }
  await assert.doesNotReject(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet, metadata, blob: value.blob }))
  assert.equal((await database.sheets.get(value.sheet.id)).data.rows.length, 2000)
  await database.close(); await database.delete()
})

test('real XLSX bytes and source references survive IndexedDB close and reopen', async () => {
  const value = await realXlsxFixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  await database.close()
  await database.open()
  const savedBlob = await loadBoqWorkbookBlob(value.project.id, value.sheet.id)
  assert.deepEqual(new Uint8Array(await savedBlob.arrayBuffer()), value.bytes)
  const savedMetadata = await database.boqSheetWorkbooks.get(value.sheet.id)
  assert.deepEqual(savedMetadata.sheetNames, ['BOQ', 'Notes'])
  assert.equal(savedMetadata.references[0].excelRow, 2)
  assert.equal(savedMetadata.references[0].originalCodeCellText, '0012')
  await database.close(); await database.delete()
})

test('real XLSX import rolls back sheet, metadata, and Blob when a late transaction write fails', async () => {
  const value = await realXlsxFixture()
  const beforeProject = await database.projects.get(value.project.id)
  const beforeSheet = await database.sheets.get(value.sheet.id)
  const failProjectWrite = () => { throw new Error('injected final project write failure') }
  database.projects.hook('updating', failProjectWrite)
  try {
    await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }), /injected final project write failure/)
  } finally {
    database.projects.hook('updating').unsubscribe(failProjectWrite)
  }
  assert.deepEqual(await database.projects.get(value.project.id), beforeProject)
  assert.deepEqual(await database.sheets.get(value.sheet.id), beforeSheet)
  assert.equal(await database.boqSheetWorkbooks.get(value.sheet.id), undefined)
  assert.equal(await database.boqWorkbookBlobs.get(value.metadata.workbookId), undefined)
  await database.close(); await database.delete()
})

test('stale import snapshots and competing commits fail closed', async () => {
  const value = await realXlsxFixture()
  const changedProject = { ...value.project, updatedAt: '2000-01-01T00:00:00.000Z' }
  await database.projects.put(changedProject)
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }), /project changed during import/i)
  assert.equal(await database.boqSheetWorkbooks.get(value.sheet.id), undefined)
  await database.projects.put(value.project)
  const staleSheet = { ...value.sheet, updatedAt: '2001-01-01T00:00:00.000Z' }
  await database.sheets.put(staleSheet)
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }), /project changed during import/i)
  await database.sheets.put(value.sheet)
  await database.projects.put({ ...value.project, activeSheetId: 'different-active-sheet' })
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }), /active worksheet changed/i)
  await database.projects.put(value.project)
  const args = { projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob }
  const results = await Promise.allSettled([commitOriginalBoqImport(args), commitOriginalBoqImport(args)])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1)
  const savedMetadata = await database.boqSheetWorkbooks.get(value.sheet.id)
  const savedBlob = await database.boqWorkbookBlobs.get(savedMetadata.workbookId)
  assert.equal(savedBlob.projectId, value.project.id)
  assert.deepEqual(new Uint8Array(await savedBlob.blob.arrayBuffer()), value.bytes)
  await database.close(); await database.delete()
})

test('import after deleting every imported row remains blocked and preserves original workbook bytes', async () => {
  const value = await realXlsxFixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, expectedProjectUpdatedAt: value.project.updatedAt, expectedSheetUpdatedAt: value.sheet.updatedAt, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const savedSheet = await database.sheets.get(value.sheet.id)
  const deletedSheet = { ...savedSheet, data: { ...savedSheet.data, rows: [], reportItemText: {} } }
  await saveSheetAndProjectTimestamp(deletedSheet, undefined, createSheetRowDeletionIntent(savedSheet, savedSheet.data.rows.map((row) => row.id)))
  const metadataBefore = await database.boqSheetWorkbooks.get(value.sheet.id)
  assert.equal(metadataBefore.references.length, 2)
  const nextWorkbookId = 'next-workbook'
  const nextMetadata = { ...value.metadata, workbookId: nextWorkbookId, references: value.metadata.references.map((reference) => ({ ...reference, workbookId: nextWorkbookId })) }
  await assert.rejects(commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: nextMetadata, blob: value.blob }), /already has an original BOQ/i)
  assert.deepEqual(await database.boqSheetWorkbooks.get(value.sheet.id), metadataBefore)
  assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(value.project.id, value.sheet.id)).arrayBuffer()), value.bytes)
  await database.close(); await database.delete()
})

test('original BOQ import requires only its target worksheet to be empty', async () => {
  for (const scenario of ['target-sheet-row', 'other-sheet-row', 'unassigned-item']) {
    const value = await realXlsxFixture()
    if (scenario === 'target-sheet-row' || scenario === 'other-sheet-row') {
      const otherSheet = createSheetRecord(value.project.id, 'Other sheet', 1, value.project.updatedAt)
      if (scenario === 'target-sheet-row') {
        value.sheet.data.rows = [{ ...createBlankRow(), boqCode: 'EXISTING' }]
        await database.sheets.put(value.sheet)
      } else {
        otherSheet.data.rows = [{ ...createBlankRow(), boqCode: 'EXISTING' }]
        await database.sheets.add(otherSheet)
      }
    } else {
      const row = { ...createBlankRow(), boqCode: 'EXISTING' }
      const unassigned = { id: 'existing-unassigned', boqCode: 'EXISTING', description: '', remark: '', rows: [row], attachmentSheetId: null, attachmentCode: '' }
      await database.projects.put({ ...value.project, unassignedItems: [unassigned] })
    }
    const shouldReject = scenario === 'target-sheet-row'
    const operation = commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
    if (shouldReject) await assert.rejects(operation, /available only for an empty worksheet/i, scenario)
    else await assert.doesNotReject(operation, scenario)
    assert.equal(Boolean(await database.boqSheetWorkbooks.get(value.sheet.id)), !shouldReject)
    await database.close(); await database.delete()
  }
})

test('Original BOQ commit rejects a revision that is no longer selected in its project family', async () => {
  const value = await fixture()
  const newer = await createNextProjectRevision(value.project.id)
  await selectProjectRevision(value.project.revisionFamilyId ?? value.project.id, value.project.id)
  const target = newer.sheets[0]
  const sourceId = 'stale-revision-source'
  const candidateSheet = { ...target, data: { ...target.data, rows: [{ ...createBlankRow(), sourceItemId: sourceId, boqCode: 'A', boqQty: 1 }] } }
  const metadata = { ...value.metadata, projectId: newer.project.id, references: [{ ...value.metadata.references[0], sourceItemId: sourceId, workbookId: value.metadata.workbookId }] }
  await assert.rejects(commitOriginalBoqImport({ projectId: newer.project.id, expectedSheetId: target.id,
    expectedProjectUpdatedAt: newer.project.updatedAt, expectedSheetUpdatedAt: target.updatedAt,
    candidateSheet, metadata, blob: value.blob }), /no longer the selected project revision/i)
  assert.deepEqual((await database.sheets.get(target.id)).data.rows, [])
  assert.equal(await database.boqSheetWorkbooks.get(target.id), undefined)
  assert.equal(await database.boqWorkbookBlobs.get(value.metadata.workbookId), undefined)
  await database.close(); await database.delete()
})

test('invalid v8 all-project backup is rejected before replacing linked workbook data', async () => {
  const value = await realXlsxFixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const snapshot = await exportAllProjectsSnapshot()
  const invalidBackup = { backupType: 'boq-cost-load-all-projects', schemaVersion: 8, exportedAt: new Date().toISOString(), ...snapshot,
    boqWorkbooks: snapshot.boqWorkbooks.map((record) => ({ ...record, metadata: Object.fromEntries(Object.entries(record.metadata).filter(([key]) => key !== 'sheetId')) })) }
  invalidBackup.boqWorkbooks[0].data = 'not base64!'
  const beforeProjects = await database.projects.toArray()
  const beforeSheets = await database.sheets.toArray()
  await assert.rejects(replaceAllProjects(invalidBackup), /data is invalid|base64/i)
  assert.deepEqual(await database.projects.toArray(), beforeProjects)
  assert.deepEqual(await database.sheets.toArray(), beforeSheets)
  assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(value.project.id, value.sheet.id)).arrayBuffer()), value.bytes)
  await database.close(); await database.delete()
})

test('v7 all-project restore clears obsolete linked workbook tables', async () => {
  const value = await realXlsxFixture()
  await commitOriginalBoqImport({ projectId: value.project.id, expectedSheetId: value.sheet.id, candidateSheet: value.candidateSheet, metadata: value.metadata, blob: value.blob })
  const current = await exportAllProjectsSnapshot()
  const legacy = { ...current, backupType: 'boq-cost-load-all-projects', schemaVersion: 7, exportedAt: new Date().toISOString(), projects: [], sheets: [], assemblies: [], attachments: [], rfiDocuments: [], rfiImages: [] }
  delete legacy.boqWorkbooks
  const migrated = migrateBackup(legacy)
  assert.equal(migrated.schemaVersion, 7)
  await replaceAllProjects(migrated)
  assert.equal(await database.projects.count(), 0)
  assert.equal(await database.boqSheetWorkbooks.count(), 0)
  assert.equal(await database.boqWorkbookBlobs.count(), 0)
  await database.close(); await database.delete()
})

test('project and all-data deletion clean only the requested workbook ownership', async () => {
  const first = await realXlsxFixture()
  await commitOriginalBoqImport({ projectId: first.project.id, expectedSheetId: first.sheet.id, candidateSheet: first.candidateSheet, metadata: first.metadata, blob: first.blob })
  const secondSetup = await createProjectWithFirstSheet('Second linked project')
  const secondSourceId = 'second-project-source'
  const secondRow = { ...createBlankRow(), sourceItemId: secondSourceId, boqCode: '0012', boqQty: 0 }
  const secondCandidate = { ...secondSetup.sheets[0], data: { ...secondSetup.sheets[0].data, rows: [secondRow], reportItemText: { [secondSourceId]: { description: 'Second project', remark: '' } } } }
  const secondWorkbookId = 'second-project-workbook'
  const secondMetadata = { ...first.metadata, projectId: secondSetup.project.id, workbookId: secondWorkbookId, references: first.metadata.references.map((reference) => ({ ...reference, sourceItemId: secondSourceId, workbookId: secondWorkbookId, importBoqQty: 0, excelRow: 2 })).slice(0, 1) }
  await commitOriginalBoqImport({ projectId: secondSetup.project.id, expectedSheetId: secondSetup.sheets[0].id, candidateSheet: secondCandidate, metadata: secondMetadata, blob: first.blob })
  await deleteProject(first.project.id)
  assert.equal(await database.boqSheetWorkbooks.get(first.sheet.id), undefined)
  assert.equal(await database.boqWorkbookBlobs.get(first.metadata.workbookId), undefined)
  assert.equal((await database.boqSheetWorkbooks.get(secondSetup.sheets[0].id)).workbookId, secondWorkbookId)
  assert.deepEqual(new Uint8Array(await (await loadBoqWorkbookBlob(secondSetup.project.id, secondSetup.sheets[0].id)).arrayBuffer()), first.bytes)
  await deleteAllLocalData()
  assert.equal(await database.boqSheetWorkbooks.count(), 0)
  assert.equal(await database.boqWorkbookBlobs.count(), 0)
  await database.close(); await database.delete()
})

test('real v14 IndexedDB fixture upgrades to v20 and marks a legacy cost baseline', async () => {
  await database.close(); await database.delete()
  const legacy = new Dexie(DATABASE_NAME)
  legacy.version(14).stores({
    projects: 'id, updatedAt, createdAt, name',
    sheets: 'id, projectId, [projectId+position], updatedAt',
    settings: 'id',
    assemblies: 'id, projectId, [projectId+name]',
    attachments: 'id, projectId, sheetId, [sheetId+boqCode], [projectId+sheetId]',
    attachmentBlobs: 'id, projectId, sheetId',
    learnedRemarkPhrases: 'key, frequency, lastUsedAt',
    learnedRemarkWords: 'key, frequency, lastUsedAt',
    remarkWordHistoryMeta: 'key',
    rfiDocuments: 'projectId, updatedAt',
    rfiImageBlobs: 'id, projectId',
  })
  const timestamp = '2025-01-01T00:00:00.000Z'
  const sheet = createSheetRecord('upgrade-project', 'Sheet 1', 0, timestamp)
  const project = { ...createProjectRecord('Upgrade fixture', sheet.id, false, timestamp), id: 'upgrade-project' }
  try {
    await legacy.open()
    await legacy.projects.add(project)
    await legacy.sheets.add(sheet)
    await legacy.close()
    await database.open()
    assert.deepEqual(await database.projects.get(project.id), { ...project, costRevisionState: 'draft', latestCostRevisionNumber: null, legacyBaselinePending: true, revisionFamilyId: project.id, projectRevisionNumber: 0, sourceProjectId: null, sourceReleaseId: null })
    assert.deepEqual(await database.sheets.get(sheet.id), sheet)
    assert.equal(await database.boqSheetWorkbooks.count(), 0)
    assert.equal(await database.boqWorkbookBlobs.count(), 0)
    assert.deepEqual(database.tables.map((table) => table.name).filter((name) => name === 'boqWorkbookBlobs' || name === 'boqSheetWorkbooks').sort(), ['boqSheetWorkbooks', 'boqWorkbookBlobs'].sort())
  } finally {
    legacy.close()
    await database.close(); await database.delete()
  }
})

test('v20 repairs v19 root workspace numbers without changing release checkpoints', async () => {
  await database.close(); await database.delete()
  const legacy = new Dexie(DATABASE_NAME)
  legacy.version(19).stores({
    projects: 'id, updatedAt, createdAt, name, revisionFamilyId, [revisionFamilyId+projectRevisionNumber]',
    sheets: 'id, projectId, [projectId+position], updatedAt', settings: 'id', assemblies: 'id, projectId, [projectId+name]',
    attachments: 'id, projectId, sheetId, [sheetId+boqCode], [projectId+sheetId]', attachmentBlobs: 'id, projectId, sheetId',
    learnedRemarkPhrases: 'key, frequency, lastUsedAt', learnedRemarkWords: 'key, frequency, lastUsedAt', remarkWordHistoryMeta: 'key',
    rfiDocuments: 'projectId, updatedAt', rfiImageBlobs: 'id, projectId', boqWorkbooks: null,
    boqSheetWorkbooks: '&sheetId, projectId, &workbookId', boqWorkbookBlobs: '&workbookId, projectId',
    costRevisions: '&id, projectId, [projectId+number], releasedAt', costRevisionAssets: '&id, revisionId, projectId, kind',
  })
  const timestamp = '2025-01-01T00:00:00.000Z'
  const root = { ...createProjectRecord('Migrated root', 'root-sheet', false, timestamp), id: 'root', revisionFamilyId: 'root', projectRevisionNumber: 2, sourceProjectId: null, sourceReleaseId: null, costRevisionState: 'released', latestCostRevisionNumber: 1, legacyBaselinePending: false }
  const child = { ...createProjectRecord('Old copy', 'child-sheet', false, timestamp), id: 'child', revisionFamilyId: 'root', projectRevisionNumber: 0, sourceProjectId: 'root', sourceReleaseId: 'release-0', costRevisionState: 'draft', latestCostRevisionNumber: null, legacyBaselinePending: false }
  const release = { id: 'release-0', projectId: 'root', number: 0, releasedAt: timestamp, note: 'Immutable checkpoint' }
  try {
    await legacy.open(); await legacy.projects.bulkAdd([root, child]); await legacy.costRevisions.add(release); await legacy.close()
    await database.open()
    assert.equal((await database.projects.get('root')).projectRevisionNumber, 0)
    assert.equal((await database.projects.get('child')).projectRevisionNumber, 1)
    assert.deepEqual(await database.costRevisions.get(release.id), release)
  } finally { legacy.close(); await database.close(); await database.delete() }
})

test('v15 workbook migration preserves split references, chooses a stable owner, and removes the legacy table', async () => {
  await database.close(); await database.delete()
  const legacy = new Dexie(DATABASE_NAME)
  legacy.version(15).stores({
    projects: 'id, updatedAt, createdAt, name', sheets: 'id, projectId, [projectId+position], updatedAt', settings: 'id',
    assemblies: 'id, projectId, [projectId+name]', attachments: 'id, projectId, sheetId, [sheetId+boqCode], [projectId+sheetId]',
    attachmentBlobs: 'id, projectId, sheetId', learnedRemarkPhrases: 'key, frequency, lastUsedAt', learnedRemarkWords: 'key, frequency, lastUsedAt',
    remarkWordHistoryMeta: 'key', rfiDocuments: 'projectId, updatedAt', rfiImageBlobs: 'id, projectId',
    boqWorkbooks: '&projectId, workbookId', boqWorkbookBlobs: '&workbookId, projectId',
  })
  const timestamp = '2025-01-01T00:00:00.000Z'
  const first = createSheetRecord('legacy-boq-project', 'First', 0, timestamp)
  const second = createSheetRecord('legacy-boq-project', 'Second', 1, timestamp)
  first.data.rows = [{ ...createBlankRow(), sourceItemId: 'legacy-source-a', boqCode: 'A' }]
  second.data.rows = [{ ...createBlankRow(), sourceItemId: 'legacy-source-b', boqCode: 'B' }]
  const project = { ...createProjectRecord('Legacy BOQ', second.id, false, timestamp), id: 'legacy-boq-project' }
  const metadata = { projectId: project.id, workbookId: 'legacy-workbook', references: [
    { sourceItemId: 'legacy-source-a' }, { sourceItemId: 'legacy-source-b' },
  ] }
  const bytes = new Blob(['preserved legacy workbook bytes'])
  try {
    await legacy.open()
    await legacy.projects.add(project)
    await legacy.sheets.bulkAdd([first, second])
    await legacy.boqWorkbooks.add(metadata)
    await legacy.boqWorkbookBlobs.add({ workbookId: metadata.workbookId, projectId: project.id, blob: bytes })
    await legacy.close()
    await database.open()
    const migrated = await database.boqSheetWorkbooks.get(first.id)
    assert.equal(migrated.legacySheetAssignment, true)
    assert.deepEqual(migrated.references, metadata.references)
    assert.equal(await (await database.boqWorkbookBlobs.get(metadata.workbookId)).blob.text(), await bytes.text())
    assert.equal(await database.tables.some((table) => table.name === 'boqWorkbooks'), false)
  } finally {
    legacy.close()
    await database.close(); await database.delete()
  }
})
