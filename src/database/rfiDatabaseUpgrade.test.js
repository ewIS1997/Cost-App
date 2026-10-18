import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DATABASE_NAME } from '../domain/constants.js'
import { database } from './database.js'

test('Dexie upgrades legacy RFI documents to schema 5 without altering image blobs', async () => {
  await database.delete()
  const legacyDb = new Dexie(DATABASE_NAME)
  legacyDb.version(9).stores({ projects: 'id', rfiDocuments: 'projectId, updatedAt', rfiImageBlobs: 'id, projectId' })
  try {
    await legacyDb.open()
    const timestamp = new Date().toISOString()
    await legacyDb.projects.put({ id: 'upgrade-project', name: 'Upgrade project' })
    await legacyDb.rfiDocuments.put({ projectId: 'upgrade-project', schemaVersion: 1, revision: 2, nextRefNumber: 2, updatedAt: timestamp, rows: [{ id: 'row-1', ref: 'RFI-001', position: 0, createdAt: timestamp, updatedAt: timestamp, cells: { issue: { blocks: [{ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Existing issue' }] }] } }] }, details: { blocks: [] }, inquiry: { blocks: [] } } }] })
    const blob = new Blob(['image bytes'], { type: 'image/png' })
    await legacyDb.rfiImageBlobs.put({ id: 'img-1', projectId: 'upgrade-project', blob, mimeType: 'image/png', width: 10, height: 10, createdAt: timestamp })
    legacyDb.close()

    await database.open()
    const upgraded = await database.rfiDocuments.get('upgrade-project')
    assert.equal(upgraded.schemaVersion, 6)
    assert.equal(upgraded.sheets[0].name, 'RFI Register')
    assert.equal(upgraded.sheets[0].rows[0].id, 'row-1')
    assert.equal(upgraded.sheets[0].rows[0].serialOverride, null)
    assert.equal(upgraded.sheets[0].rows[0].cells.response.blocks[0].richText.content[0].content.length, 0)
    assert.deepEqual(upgraded.sheets[0].columnWidths, [7, 56, 37])
    assert.match(upgraded.sheets[0].rows[0].cells.inquiry.blocks[1].richText.content[0].content[0].text, /Existing issue/)
    assert.equal((await database.rfiImageBlobs.get('img-1')).blob.size, blob.size)
  } finally {
    legacyDb.close()
    database.close()
    await database.delete()
  }
})
