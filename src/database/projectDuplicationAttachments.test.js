import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createBlankRow } from '../domain/normalization.js'
import {
  addImageAttachment,
  createNextProjectRevision,
  createProjectWithFirstSheet,
  createSheet,
  duplicateProject,
  duplicateSheet,
  saveProjectMetadata,
  saveSheetAndProjectTimestamp,
} from './repositories.js'

const copyOperations = [
  { name: 'project duplication', copy: (id) => duplicateProject(id, 'Copy') },
  { name: 'new revision', copy: createNextProjectRevision },
]

function databaseTest(name, run) {
  test(name, async () => {
    await database.delete()
    await database.open()
    try {
      await run()
    } finally {
      await database.delete()
    }
  })
}

async function attachImage(projectId, sheet, rowId) {
  return addImageAttachment({
    projectId, sheetId: sheet.id, rowId, boqCode: 'A-1',
    blob: new Blob(['test image bytes'], { type: 'image/png' }),
    mimeType: 'image/png', width: 1, height: 1,
  })
}

async function createImageFixture(remainingRows = 1, imageCount = 1) {
  const { project, sheets: [sheet] } = await createProjectWithFirstSheet('Image ownership')
  const rows = [
    { ...createBlankRow(), boqCode: 'A-1', resource: 'First resource' },
    { ...createBlankRow(), boqCode: 'A-1', resource: 'Second resource' },
  ]
  const populated = { ...sheet, data: { ...sheet.data, rows } }
  await saveSheetAndProjectTimestamp(populated)
  const attachment = await attachImage(project.id, populated, rows[0].id)
  for (let index = 1; index < imageCount; index++) await attachImage(project.id, populated, rows[0].id)
  await saveSheetAndProjectTimestamp({
    ...populated, data: { ...populated.data, rows: rows.slice(2 - remainingRows) },
  })
  return { project, sheet, rows, attachment }
}

async function readDatabaseState() {
  return Promise.all(database.tables.map(async (table) => ({ name: table.name, rows: await table.toArray() })))
}

async function readSourceState(projectId) {
  return {
    project: await database.projects.get(projectId),
    sheets: await database.sheets.where('projectId').equals(projectId).toArray(),
    attachments: await database.attachments.where('projectId').equals(projectId).toArray(),
    images: await Promise.all((await database.attachmentBlobs.where('projectId').equals(projectId).toArray())
      .map(async ({ blob, ...metadata }) => ({ ...metadata, bytes: [...new Uint8Array(await blob.arrayBuffer())] }))),
  }
}

function assertFreshOwnerIds(actual, sourceIds) {
  assert.equal(actual.length, sourceIds.length)
  assert.equal(new Set(actual).size, actual.length)
  for (const id of actual) {
    assert.equal(typeof id, 'string')
    assert.ok(id.length > 0)
    assert.ok(!sourceIds.includes(id))
  }
}

for (const { name, copy } of copyOperations) {
  for (const remainingRows of [1, 0]) {
    databaseTest(`${name} preserves images after deleting ${remainingRows ? 'one owner row' : 'all owner rows'}`, async () => {
      const { project, sheet, rows, attachment } = await createImageFixture(remainingRows)
      const sourceState = await readSourceState(project.id)
      const result = await copy(project.id)
      const copiedSheet = result.sheets[0]
      const copiedImage = await database.attachments.where('projectId').equals(result.project.id).first()

      assert.equal(copiedSheet.data.rows.length, remainingRows)
      assertFreshOwnerIds(copiedImage.itemRowIds, rows.map((row) => row.id))
      assert.notEqual(copiedImage.id, attachment.id)
      assert.notEqual(copiedSheet.id, sheet.id)
      assert.equal(copiedImage.sheetId, copiedSheet.id)
      assert.deepEqual(copiedImage, {
        ...attachment, id: copiedImage.id, projectId: result.project.id,
        sheetId: copiedSheet.id, itemRowIds: copiedImage.itemRowIds,
      })
      assert.equal(await (await database.attachmentBlobs.get(copiedImage.id)).blob.text(), 'test image bytes')
      assert.ok(!copiedSheet.data.rows.some((row) => row.id === copiedImage.itemRowIds[0]))
      if (remainingRows) assert.equal(copiedImage.itemRowIds[1], copiedSheet.data.rows[0].id)
      assert.deepEqual(await readSourceState(project.id), sourceState)
    })
  }

  databaseTest(`${name} preserves shared historical ownership across attachments and sheets`, async () => {
    const { project, rows } = await createImageFixture(1, 2)
    const secondSheet = await createSheet(project.id, 'Second sheet')
    await saveSheetAndProjectTimestamp({ ...secondSheet, data: { ...secondSheet.data, rows: [{ ...createBlankRow(), boqCode: 'A-1' }] } })
    const foreignImage = await attachImage(project.id, secondSheet, (await database.sheets.get(secondSheet.id)).data.rows[0].id)
    // Historical ownership can outlive row movement; it must remain shared across the copy.
    await database.attachments.update(foreignImage.id, { itemRowIds: [rows[0].id] })

    const result = await copy(project.id)
    const copiedImages = await database.attachments.where('projectId').equals(result.project.id).toArray()
    assert.equal(copiedImages.length, 3)
    const historicalIds = copiedImages.map((image) => image.itemRowIds[0])
    assert.equal(new Set(historicalIds).size, 1)
    assertFreshOwnerIds([historicalIds[0]], [rows[0].id])
  })

  databaseTest(`${name} keeps absent and empty ownership metadata without guessing owners`, async () => {
    const { project, sheet, rows, attachment } = await createImageFixture()
    const legacy = { ...await database.attachments.get(attachment.id) }
    delete legacy.itemRowIds
    await database.attachments.put(legacy)
    const empty = await attachImage(project.id, sheet, rows[1].id)
    await database.attachments.update(empty.id, { itemRowIds: [] })

    const result = await copy(project.id)
    const copiedImages = (await database.attachments.where('projectId').equals(result.project.id).toArray())
      .sort((a, b) => a.position - b.position)
    assert.equal(copiedImages.length, 2)
    assert.equal(Object.hasOwn(copiedImages[0], 'itemRowIds'), false)
    assert.deepEqual(copiedImages[1].itemRowIds, [])
    for (const image of copiedImages) assert.equal(await (await database.attachmentBlobs.get(image.id)).blob.text(), 'test image bytes')
  })

  databaseTest(`${name} still cancels atomically when an image file is missing`, async () => {
    const { project, attachment } = await createImageFixture()
    await database.attachmentBlobs.delete(attachment.id)
    const before = await readDatabaseState()
    await assert.rejects(copy(project.id), /image attachment is missing its file data/)
    assert.deepEqual(await readDatabaseState(), before)
  })

  for (const [label, itemRowIds] of [
    ['non-string', [null]],
    ['empty', ['']],
    ['duplicate', ['same-id', 'same-id']],
  ]) {
    databaseTest(`${name} rejects ${label} owner IDs without writing destination data`, async () => {
      const { project, attachment } = await createImageFixture()
      await database.attachments.update(attachment.id, { itemRowIds })
      const before = await readDatabaseState()
      await assert.rejects(copy(project.id), /invalid row ownership/)
      assert.deepEqual(await readDatabaseState(), before)
    })
  }

  databaseTest(`${name} rolls back a late image write failure without advancing revision selection or numbering`, async () => {
    const { project } = await createImageFixture()
    const before = await readDatabaseState()
    const sourceBefore = await readSourceState(project.id)
    const originalBulkAdd = database.attachmentBlobs.bulkAdd
    database.attachmentBlobs.bulkAdd = () => Promise.reject(new Error('injected image copy failure'))
    try {
      await assert.rejects(copy(project.id), /injected image copy failure/)
    } finally {
      database.attachmentBlobs.bulkAdd = originalBulkAdd
    }
    assert.deepEqual(await readDatabaseState(), before)
    assert.deepEqual(await readSourceState(project.id), sourceBefore)
  })

  databaseTest(`${name} retains correct Unassigned ownership alongside historical ownership`, async () => {
    const { project, sheet, rows, attachment } = await createImageFixture()
    const savedProject = await database.projects.get(project.id)
    await saveProjectMetadata({ ...savedProject, unassignedItems: [{
      id: 'unassigned-item', boqCode: 'A-1', description: 'Unassigned', remark: '',
      rows: [rows[1]], attachmentSheetId: sheet.id, attachmentCode: 'A-1',
    }] })
    const currentSheet = await database.sheets.get(sheet.id)
    await saveSheetAndProjectTimestamp({ ...currentSheet, data: { ...currentSheet.data, rows: [] } })

    const result = await copy(project.id)
    const copiedImage = await database.attachments.where('projectId').equals(result.project.id).first()
    assertFreshOwnerIds(copiedImage.itemRowIds, attachment.itemRowIds)
    assert.equal(copiedImage.itemRowIds[1], result.project.unassignedItems[0].rows[0].id)
    assert.equal(result.sheets[0].data.rows.length, 0)
  })
}

databaseTest('separate and repeated project copies use independent historical identities', async () => {
  const { project } = await createImageFixture()
  const first = await duplicateProject(project.id, 'First copy')
  const second = await duplicateProject(project.id, 'Second copy')
  const third = await duplicateProject(first.project.id, 'Third generation')
  const images = await Promise.all([first, second, third].map((result) => database.attachments.where('projectId').equals(result.project.id).first()))
  assert.equal(new Set(images.map((image) => image.itemRowIds[0])).size, 3)
  for (const [index, result] of [first, second, third].entries()) {
    assert.equal(images[index].itemRowIds.length, 2)
    assert.equal(images[index].itemRowIds[1], result.sheets[0].data.rows[0].id)
    assert.equal(await (await database.attachmentBlobs.get(images[index].id)).blob.text(), 'test image bytes')
  }
})

databaseTest('independent worksheet duplication remaps retained historical attachment ownership', async () => {
  const { project, sheet, rows } = await createImageFixture()
  const before = await readSourceState(project.id)
  const copiedSheet = await duplicateSheet(sheet.id, 'Copied sheet')
  const copiedImage = await database.attachments.where('sheetId').equals(copiedSheet.id).first()
  assert.equal(copiedSheet.data.rows.length, 1)
  assertFreshOwnerIds(copiedImage.itemRowIds, rows.map((row) => row.id))
  assert.equal(copiedImage.itemRowIds[1], copiedSheet.data.rows[0].id)
  assert.equal(await (await database.attachmentBlobs.get(copiedImage.id)).blob.text(), 'test image bytes')
  assert.deepEqual(await database.attachments.where('sheetId').equals(sheet.id).toArray(), before.attachments)
  const sourceSheet = await database.sheets.get(sheet.id)
  assert.deepEqual(sourceSheet.data, before.sheets[0].data)
})
