import test from 'node:test'
import assert from 'node:assert/strict'
import { createProjectRecord, createSheetRecord } from './normalization.js'
import { createEmptyRfiDocument, createRfiRow } from './rfiDocument.js'
import { validateProjectBackup } from './validation.js'
import { migrateBackup } from '../database/migrations.js'

function projectFixture() {
  const timestamp = new Date().toISOString(), projectId = 'project-1'
  const sheet = createSheetRecord(projectId, 'Sheet 1', 0, timestamp)
  const project = { ...createProjectRecord('Project', sheet.id, false, timestamp), id: projectId }
  const base = { backupType: 'boq-cost-load-project', schemaVersion: 7, exportedAt: timestamp, project, sheets: [sheet], assemblies: [], attachments: [], rfiDocuments: [], rfiImages: [] }
  return { base, projectId }
}

test('version-7 RFI project backup requires matching document and image references', () => {
  const { base, projectId } = projectFixture()
  const { document, row } = createRfiRow(createEmptyRfiDocument(projectId))
  const rfi = { ...document, sheets: document.sheets.map((sheet) => ({ ...sheet, rows: [row] })) }
  rfi.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'image', imageId: 'img-1', displayWidth: 50, annotations: [] })
  const image = { id: 'img-1', projectId, mimeType: 'image/png', width: 10, height: 10, createdAt: new Date().toISOString(), data: 'aW1hZ2U=' }
  const backup = { ...base, rfiDocuments: [rfi], rfiImages: [image] }
  assert.deepEqual(validateProjectBackup(backup), [])
  assert.match(validateProjectBackup({ ...backup, rfiImages: [] }).join(' '), /missing or unrelated image/)
  assert.match(validateProjectBackup({ ...backup, rfiImages: [{ ...image, projectId: 'another-project' }] }).join(' '), /missing or unrelated image/)
})

test('version-1 project backups validate first, then migrate to empty RFI arrays', () => {
  const { base } = projectFixture()
  const legacy = { ...base, schemaVersion: 1 }
  delete legacy.rfiDocuments
  delete legacy.rfiImages
  const migrated = migrateBackup(legacy)
  assert.equal(migrated.schemaVersion, 7)
  assert.deepEqual(migrated.rfiDocuments, [])
  assert.deepEqual(migrated.rfiImages, [])
  assert.throws(() => migrateBackup({ ...legacy, project: { ...legacy.project, name: '' } }), /Project name must be non-empty/)
})

test('version-5 backup cannot omit RFI arrays or silently migrate an unknown version', () => {
  const { base } = projectFixture()
  const version5 = { ...base, schemaVersion: 5 }; delete version5.rfiDocuments
  assert.throws(() => migrateBackup(version5), /RFI backup documents and images must be arrays/)
  assert.throws(() => migrateBackup({ ...base, schemaVersion: 8 }), /Unsupported project backup/)
})

test('version-2 backup converts legacy RFI documents to the merged inquiry schema', () => {
  const { base, projectId } = projectFixture()
  const { document, row } = createRfiRow(createEmptyRfiDocument(projectId))
  const textCell = (text) => ({ blocks: [{ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } }] })
  const legacyRow = { ...row, ref: 'RFI-001', cells: { issue: textCell('Issue'), details: textCell('Detail'), inquiry: textCell('Question') } }; delete legacyRow.serialOverride; delete legacyRow.clientResponse
  const legacy = { projectId, schemaVersion: 1, revision: document.revision, nextRefNumber: 2, updatedAt: document.updatedAt, rows: [legacyRow] }
  const old = { ...base, schemaVersion: 2, rfiDocuments: [legacy] }
  const migrated = migrateBackup(old)
  assert.equal(migrated.schemaVersion, 7)
  assert.equal(migrated.rfiDocuments[0].schemaVersion, 6)
  assert.equal(migrated.rfiDocuments[0].sheets[0].rows[0].serialOverride, null)
  assert.deepEqual(migrated.rfiDocuments[0].sheets[0].rows[0].cells.response.blocks[0].richText.content, [{ type: 'paragraph', content: [] }])
  assert.deepEqual(migrated.rfiDocuments[0].sheets[0].columnWidths, [7, 56, 37])
  assert.match(migrated.rfiDocuments[0].sheets[0].rows[0].cells.inquiry.blocks.map((block) => block.richText?.content?.[0]?.content?.[0]?.text ?? '').join(' '), /Issue.*Detail.*Question/)
})

test('version-4 backup migrates pixel widths to bounded page proportions', () => {
  const { base, projectId } = projectFixture()
  const { document, row } = createRfiRow(createEmptyRfiDocument(projectId))
  const oldRow = { ...row, clientResponse: '', cells: { inquiry: row.cells.inquiry } }
  const oldDocument = { projectId, schemaVersion: 3, revision: 6, columnWidths: [100, 800, 300], updatedAt: document.updatedAt, rows: [oldRow] }
  const migrated = migrateBackup({ ...base, schemaVersion: 4, rfiDocuments: [oldDocument] })
  assert.equal(migrated.rfiDocuments[0].schemaVersion, 6)
  assert.deepEqual(migrated.rfiDocuments[0].sheets[0].rows[0].cells.response.blocks[0].richText.content, [{ type: 'paragraph', content: [] }])
  assert.deepEqual(migrated.rfiDocuments[0].sheets[0].columnWidths, [8, 67, 25])
})
