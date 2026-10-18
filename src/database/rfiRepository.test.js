import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { commitRfiDocument, duplicateRfiRow, getRfiImage, loadRfiDocument } from './rfiRepository.js'
import { deleteAllLocalData, deleteProject, duplicateProject, exportAllProjectsSnapshot, exportProjectSnapshot, importProjectAsNew, replaceAllProjects } from './repositories.js'
import { createAppSettings, createProjectRecord, createSheetRecord } from '../domain/normalization.js'
import { createEmptyRfiDocument, createRfiRow, createRfiSheet } from '../domain/rfiDocument.js'

const timestamp = () => new Date().toISOString()
async function reset() { await database.delete(); await database.open(); await database.projects.put({ id: 'p1', name: 'Project' }); await database.projects.put({ id: 'p2', name: 'Other' }) }
async function cleanup() { database.close(); await database.delete() }
function image(id = 'image-1', projectId = 'p1') { return { id, projectId, blob: new Blob(['image bytes'], { type: 'image/png' }), mimeType: 'image/png', width: 120, height: 80, createdAt: timestamp() } }
function documentWithRow(projectId = 'p1') { return createRfiRow(createEmptyRfiDocument(projectId)).document }

test('RFI document and referenced image commit atomically and are project-scoped', async () => {
  await reset()
  try {
    const draft = documentWithRow()
    draft.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'image-1', displayWidth: 60, annotations: [] })
    const result = await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft, newBlobs: [image()] })
    assert.equal(result.document.revision, 1)
    assert.equal((await getRfiImage('image-1', 'p1')).blob.size, 11)
    assert.equal(await getRfiImage('image-1', 'p2'), null)
    assert.equal((await loadRfiDocument('p2')).sheets[0].rows.length, 0)
  } finally { await cleanup() }
})

test('revision mismatch does not overwrite, and unreferenced images are removed on commit', async () => {
  await reset()
  try {
    const draft = documentWithRow()
    draft.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'image-1', displayWidth: 50, annotations: [] })
    const first = await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft, newBlobs: [image()] })
    const conflict = await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft, newBlobs: [image('image-2')] })
    assert.equal(conflict.conflict, true)
    const next = structuredClone(first.document)
    next.sheets[0].rows[0].cells.inquiry.blocks = []
    const saved = await commitRfiDocument({ projectId: 'p1', expectedRevision: 1, document: next })
    assert.equal(saved.document.revision, 2)
    assert.equal(await getRfiImage('image-1', 'p1'), null)
  } finally { await cleanup() }
})

test('row duplication gives copied image data independent ownership and IDs', async () => {
  await reset()
  try {
    const draft = documentWithRow()
    draft.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'image-1', displayWidth: 40, annotations: [{ id: 'annotation-1', type: 'arrow', geometry: { start: { x: 0.1, y: 0.2 }, end: { x: 0.8, y: 0.9 } }, color: '#d62828', strokeWidth: 2 }] })
    const saved = await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft, newBlobs: [image()] })
    const result = await duplicateRfiRow({ projectId: 'p1', expectedRevision: saved.document.revision, document: saved.document, sheetId: saved.document.sheets[0].id, rowId: saved.document.sheets[0].rows[0].id })
    assert.equal(result.document.sheets[0].rows.length, 2)
    const sourceImageId = saved.document.sheets[0].rows[0].cells.inquiry.blocks[1].imageId
    const copyBlock = result.document.sheets[0].rows[1].cells.inquiry.blocks[1]
    assert.notEqual(copyBlock.imageId, sourceImageId)
    assert.notEqual(copyBlock.annotations[0].id, 'annotation-1')
    assert.equal((await getRfiImage(copyBlock.imageId, 'p1')).blob.size, 11)
  } finally { await cleanup() }
})

test('missing/cross-project image references fail without committing a document', async () => {
  await reset()
  try {
    const draft = documentWithRow()
    draft.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'foreign-image', displayWidth: 40, annotations: [] })
    await database.rfiImageBlobs.put(image('foreign-image', 'p2'))
    await assert.rejects(commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft }), /unavailable image/)
    assert.equal(await database.rfiDocuments.get('p1'), undefined)
    const recoverable = documentWithRow()
    recoverable.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'recovered-image', displayWidth: 40, annotations: [] })
    await assert.rejects(commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: recoverable, newBlobs: [{ ...image('recovered-image'), blob: new Blob(['bad'], { type: 'text/plain' }), mimeType: 'image/png' }] }), /image data is invalid/)
    const saved = await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: recoverable, newBlobs: [image('recovered-image')] })
    assert.equal(saved.document.revision, 1, 'a corrected write can recover without losing the draft')
  } finally { await cleanup() }
})

test('project export/import, duplication, workspace restore and deletion remap and clean RFI ownership', async () => {
  await reset()
  try {
    const projectId = 'p1', at = timestamp(), sheet = createSheetRecord(projectId, 'Sheet 1', 0, at)
    const project = { ...createProjectRecord('Project One', sheet.id, false, at), id: projectId }
    await database.projects.put(project); await database.sheets.put(sheet)
    const draft = documentWithRow(projectId)
    draft.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'image-export', displayWidth: 70, annotations: [] })
    const extraSheet = createRfiSheet(draft, 'Structural')
    const extraRow = createRfiRow(extraSheet.sheet)
    draft.sheets = [...extraSheet.document.sheets.slice(0, -1), extraRow.document]
    await commitRfiDocument({ projectId, expectedRevision: 0, document: draft, newBlobs: [image('image-export')] })
    const projectSnapshot = await exportProjectSnapshot(projectId)
    const imported = await importProjectAsNew({ backupType: 'boq-cost-load-project', schemaVersion: 7, exportedAt: at, ...projectSnapshot })
    const importedDocument = await database.rfiDocuments.get(imported.project.id)
    assert.deepEqual(importedDocument.sheets.map((item) => item.name), ['RFI Register', 'Structural'])
    assert.equal(importedDocument.sheets[1].rows.length, 1)
    assert.notEqual(importedDocument.sheets[1].id, draft.sheets[1].id)
    assert.notEqual(importedDocument.sheets[0].rows[0].id, draft.sheets[0].rows[0].id)
    const importedImageId = importedDocument.sheets[0].rows[0].cells.inquiry.blocks[1].imageId
    assert.notEqual(importedImageId, 'image-export')
    assert.equal((await getRfiImage(importedImageId, imported.project.id)).projectId, imported.project.id)

    const duplicate = await duplicateProject(projectId, 'Project One Copy')
    const duplicateDocument = await database.rfiDocuments.get(duplicate.project.id)
    assert.deepEqual(duplicateDocument.sheets.map((item) => item.name), ['RFI Register', 'Structural'])
    assert.equal(duplicateDocument.sheets[1].rows.length, 1)
    assert.notEqual(duplicateDocument.sheets[0].rows[0].id, draft.sheets[0].rows[0].id)
    assert.notEqual(duplicateDocument.sheets[0].rows[0].cells.inquiry.blocks[1].imageId, 'image-export')

    await database.projects.delete('p2')
    await database.settings.put(createAppSettings())
    const workspace = await exportAllProjectsSnapshot()
    const result = await replaceAllProjects({ backupType: 'boq-cost-load-all-projects', schemaVersion: 7, exportedAt: at, ...workspace })
    assert.equal(result.clearWorkspace, true)
    assert.ok(await database.rfiDocuments.get(projectId))
    await deleteProject(imported.project.id)
    assert.equal(await database.rfiDocuments.get(imported.project.id), undefined)
    assert.equal(await database.rfiImageBlobs.where('projectId').equals(imported.project.id).count(), 0)
    await deleteAllLocalData()
    assert.equal(await database.rfiDocuments.count(), 0)
    assert.equal(await database.rfiImageBlobs.count(), 0)
  } finally { await cleanup() }
})
