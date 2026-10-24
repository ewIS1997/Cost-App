import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, createSheet, duplicateProject, exportAllProjectsSnapshot, exportProjectSnapshot, importProjectAsNew, saveReportTableChanges } from './repositories.js'
import { createBlankRow } from '../domain/normalization.js'
import { commitOriginalBoqImport, loadBoqExportSnapshot, loadBoqWorkbookMetadata, removeOriginalBoq } from './boqRepository.js'
import { validateAllProjectsBackup, validateProjectBackup } from '../domain/validation.js'

function importedFixture(project, sheet, code, workbookId) {
  const sourceItemId = `source-${code}`
  const row = { ...createBlankRow(), boqCode: code, boqQty: 2, resource: 'Labor', rate: 10, sourceItemId }
  const candidateSheet = { ...sheet, data: { ...sheet.data, rows: [row], reportItemText: { [sourceItemId]: { description: '', remark: '' } } } }
  const metadata = {
    projectId: project.id, sheetId: sheet.id, workbookId, fileName: `${code}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2,
    columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' }, importedAt: new Date().toISOString(),
    references: [{ sourceItemId, workbookId, worksheetName: 'BOQ', worksheetIndex: 0, excelRow: 2, originalCode: code, originalCodeCellText: code, importBoqQty: 2 }],
  }
  return { candidateSheet, metadata, blob: new Blob([workbookId], { type: metadata.mimeType }) }
}

test('each Cost Load sheet owns an independent BOQ; replacement and removal are sheet-scoped', async () => {
  await database.delete(); await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('Per-sheet BOQs')
  const sheetA = sheets[0]
  const sheetB = await createSheet(project.id, 'Sheet 2')
  await database.projects.update(project.id, { activeSheetId: sheetA.id })
  const a = importedFixture(project, sheetA, 'A', 'workbook-a')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: sheetA.id, candidateSheet: a.candidateSheet, metadata: a.metadata, blob: a.blob })
  await database.projects.update(project.id, { activeSheetId: sheetB.id })
  const b = importedFixture(project, sheetB, 'B', 'workbook-b')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: sheetB.id, candidateSheet: b.candidateSheet, metadata: b.metadata, blob: b.blob })
  assert.equal((await loadBoqExportSnapshot(project.id, sheetA.id)).metadata.fileName, 'A.xlsx')
  assert.equal((await loadBoqExportSnapshot(project.id, sheetB.id)).metadata.fileName, 'B.xlsx')

  const projectSnapshot = await exportProjectSnapshot(project.id)
  const projectBackup = { backupType: 'boq-cost-load-project', schemaVersion: 9, exportedAt: new Date().toISOString(), ...projectSnapshot }
  assert.deepEqual(validateProjectBackup(projectBackup), [])
  const importedProject = await importProjectAsNew(projectBackup)
  assert.equal((await database.boqSheetWorkbooks.where('projectId').equals(importedProject.project.id).count()), 2)
  const duplicate = await duplicateProject(project.id, 'Per-sheet BOQs copy')
  assert.equal((await database.boqSheetWorkbooks.where('projectId').equals(duplicate.project.id).count()), 2)
  const allSnapshot = await exportAllProjectsSnapshot()
  assert.equal(validateAllProjectsBackup({ backupType: 'boq-cost-load-all-projects', schemaVersion: 9, exportedAt: new Date().toISOString(), ...allSnapshot }).length, 0)

  await database.projects.update(project.id, { activeSheetId: sheetA.id })
  const aMetadata = await loadBoqWorkbookMetadata(project.id, sheetA.id)
  const replacement = importedFixture(project, { ...sheetA, data: { ...sheetA.data, rows: [] } }, 'A2', 'workbook-a2')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: sheetA.id, operation: 'replace', expectedWorkbookId: aMetadata.workbookId, candidateSheet: replacement.candidateSheet, metadata: replacement.metadata, blob: replacement.blob })
  assert.equal((await loadBoqExportSnapshot(project.id, sheetA.id)).metadata.fileName, 'A2.xlsx')
  assert.equal((await loadBoqExportSnapshot(project.id, sheetB.id)).metadata.fileName, 'B.xlsx')

  const replacedMetadata = await loadBoqWorkbookMetadata(project.id, sheetA.id)
  const persistedSheetA = await database.sheets.get(sheetA.id)
  await removeOriginalBoq({ projectId: project.id, sheetId: sheetA.id, expectedWorkbookId: replacedMetadata.workbookId, expectedSheetUpdatedAt: persistedSheetA.updatedAt })
  assert.equal(await loadBoqWorkbookMetadata(project.id, sheetA.id), null)
  assert.equal((await database.sheets.get(sheetA.id)).data.rows.length, 0)
  assert.equal((await loadBoqExportSnapshot(project.id, sheetB.id)).metadata.fileName, 'B.xlsx')
  await database.close(); await database.delete()
})

test('BOQ removal rejects stale or missing worksheet versions without writes', async () => {
  await database.delete(); await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('Stale BOQ removal')
  const target = sheets[0]
  const imported = importedFixture(project, target, 'STALE', 'stale-workbook')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: target.id, candidateSheet: imported.candidateSheet, metadata: imported.metadata, blob: imported.blob })
  const metadata = await loadBoqWorkbookMetadata(project.id, target.id)
  const originalSheet = await database.sheets.get(target.id)
  const laterSheet = { ...originalSheet, data: { ...originalSheet.data, rows: originalSheet.data.rows.map((row) => ({ ...row, resource: 'Later edit' })) }, updatedAt: '2099-01-01T00:00:00.000Z' }
  await database.sheets.put(laterSheet)

  await assert.rejects(removeOriginalBoq({ projectId: project.id, sheetId: target.id, expectedWorkbookId: metadata.workbookId, expectedSheetUpdatedAt: originalSheet.updatedAt }), /worksheet changed since you opened Remove BOQ/i)
  await assert.rejects(removeOriginalBoq({ projectId: project.id, sheetId: target.id, expectedWorkbookId: metadata.workbookId }), /worksheet changed since you opened Remove BOQ/i)
  assert.deepEqual(await database.sheets.get(target.id), laterSheet)
  assert.deepEqual(await database.boqSheetWorkbooks.get(target.id), metadata)
  assert.equal(await (await database.boqWorkbookBlobs.get(metadata.workbookId)).blob.text(), 'stale-workbook')

  await removeOriginalBoq({ projectId: project.id, sheetId: target.id, expectedWorkbookId: metadata.workbookId, expectedSheetUpdatedAt: laterSheet.updatedAt })
  assert.equal((await database.sheets.get(target.id)).data.rows.length, 0)
  assert.equal(await database.boqSheetWorkbooks.get(target.id), undefined)
  assert.equal(await database.boqWorkbookBlobs.get(metadata.workbookId), undefined)
  await database.close(); await database.delete()
})

test('moved and unassigned BOQ items remain backup-valid and block destructive BOQ actions', async () => {
  await database.delete(); await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('Moved BOQ items')
  const ownerSheet = sheets[0]
  const secondSheet = await createSheet(project.id, 'Second')
  await database.projects.update(project.id, { activeSheetId: ownerSheet.id })
  const a = importedFixture(project, ownerSheet, 'A', 'moved-a')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: ownerSheet.id, candidateSheet: a.candidateSheet, metadata: a.metadata, blob: a.blob })

  const savedSheet = await database.sheets.get(ownerSheet.id)
  const movedItem = { id: 'unassigned-a', sourceItemId: a.metadata.references[0].sourceItemId, boqCode: 'A', description: '', remark: '', rows: [savedSheet.data.rows[0]], attachmentSheetId: null, attachmentCode: '' }
  await saveReportTableChanges({
    project: { ...project, unassignedItems: [movedItem] },
    sheets: [{ ...savedSheet, data: { ...savedSheet.data, rows: [], reportItemText: {} } }],
  })

  const snapshot = await exportProjectSnapshot(project.id)
  const backup = { backupType: 'boq-cost-load-project', schemaVersion: 9, exportedAt: new Date().toISOString(), ...snapshot }
  assert.deepEqual(validateProjectBackup(backup), [])
  const metadata = await loadBoqWorkbookMetadata(project.id, ownerSheet.id)
  const ownerSheetNow = await database.sheets.get(ownerSheet.id)
  await assert.rejects(removeOriginalBoq({ projectId: project.id, sheetId: ownerSheet.id, expectedWorkbookId: metadata.workbookId, expectedSheetUpdatedAt: ownerSheetNow.updatedAt }), /another worksheet or in Unassigned/i)
  assert.equal(await database.boqSheetWorkbooks.get(ownerSheet.id).then((record) => record.workbookId), metadata.workbookId)
  assert.equal((await database.sheets.get(secondSheet.id)).data.rows.length, 0)
  await database.close(); await database.delete()
})

test('a sheet reset cannot delete rows owned by another sheet BOQ', async () => {
  await database.delete(); await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('Foreign BOQ ownership')
  const first = sheets[0]
  const second = await createSheet(project.id, 'Second')
  await database.projects.update(project.id, { activeSheetId: first.id })
  const a = importedFixture(project, first, 'A', 'foreign-a')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: first.id, candidateSheet: a.candidateSheet, metadata: a.metadata, blob: a.blob })
  await database.projects.update(project.id, { activeSheetId: second.id })
  const b = importedFixture(project, second, 'B', 'foreign-b')
  await commitOriginalBoqImport({ projectId: project.id, expectedSheetId: second.id, candidateSheet: b.candidateSheet, metadata: b.metadata, blob: b.blob })
  await database.projects.update(project.id, { activeSheetId: first.id })

  const storedFirst = await database.sheets.get(first.id)
  const storedSecond = await database.sheets.get(second.id)
  const movedForeignRow = storedSecond.data.rows[0]
  await saveReportTableChanges({
    project: await database.projects.get(project.id),
    sheets: [
      { ...storedFirst, data: { ...storedFirst.data, rows: [...storedFirst.data.rows, movedForeignRow], reportItemText: { ...storedFirst.data.reportItemText, [movedForeignRow.sourceItemId]: { description: '', remark: '' } } } },
      { ...storedSecond, data: { ...storedSecond.data, rows: [], reportItemText: {} } },
    ],
  })

  const metadataA = await loadBoqWorkbookMetadata(project.id, first.id)
  const resetCandidate = importedFixture(project, { ...storedFirst, data: { ...storedFirst.data, rows: [] } }, 'A2', 'foreign-a2')
  await assert.rejects(commitOriginalBoqImport({ projectId: project.id, expectedSheetId: first.id, operation: 'replace', expectedWorkbookId: metadataA.workbookId, candidateSheet: resetCandidate.candidateSheet, metadata: resetCandidate.metadata, blob: resetCandidate.blob }), /owned by another BOQ/i)
  const metadataB = await loadBoqWorkbookMetadata(project.id, second.id)
  const firstSheetNow = await database.sheets.get(first.id)
  await assert.rejects(removeOriginalBoq({ projectId: project.id, sheetId: first.id, expectedWorkbookId: metadataA.workbookId, expectedSheetUpdatedAt: firstSheetNow.updatedAt }), /owned by another BOQ/i)
  assert.equal((await database.sheets.get(first.id)).data.rows.some((row) => row.sourceItemId === movedForeignRow.sourceItemId), true)
  assert.equal((await database.boqSheetWorkbooks.get(second.id)).workbookId, metadataB.workbookId)
  await database.close(); await database.delete()
})
