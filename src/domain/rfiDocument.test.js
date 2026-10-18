import test from 'node:test'
import assert from 'node:assert/strict'
import { clearRfiRowSerial, createEmptyRfiDocument, createRfiRow, createRfiSheet, deleteRfiSheet, deleteRfiRow, displayedRfiSerial, duplicateRfiRowValue, extractRfiCellPlainText, insertRfiRow, migrateRfiDocumentV1, migrateRfiDocumentV2, migrateRfiDocumentV3, migrateRfiDocumentV4, migrateRfiDocumentV5, moveRfiRow, moveRfiSheet, renameRfiSheet, setRfiRowSerial, validateRfiDocument, validateRfiDocumentV2 } from './rfiDocument.js'

const timestamp = '2026-04-03T12:00:00.000Z'
const createDocWithRows = (count = 0) => {
  let document = createEmptyRfiDocument('p', timestamp)
  for (let i = 0; i < count; i++) document = createRfiRow(document, timestamp).document
  return document
}

test('default serials follow order; custom serials remain stable and collisions are rejected', () => {
  let document = createDocWithRows(3)
  assert.deepEqual(document.sheets[0].rows.map(displayedRfiSerial), ['1', '2', '3'])
  const second = document.sheets[0].rows[1].id
  document = setRfiRowSerial(document, second, 'TECH-A')
  document = moveRfiRow(document, document.sheets[0].rows[0].id, 2)
  assert.deepEqual(document.sheets[0].rows.map(displayedRfiSerial), ['TECH-A', '2', '3'])
  document = clearRfiRowSerial(document, second)
  assert.deepEqual(document.sheets[0].rows.map(displayedRfiSerial), ['1', '2', '3'])
  assert.throws(() => setRfiRowSerial(document, document.sheets[0].rows[0].id, '2'), /already used/)
  assert.throws(() => moveRfiRow(setRfiRowSerial(document, document.sheets[0].rows[2].id, '2'), document.sheets[0].rows[0].id, 1), /already used/)
})

test('add, duplicate and delete preserve contiguous automatic numbering', () => {
  let document = createDocWithRows(2)
  const source = document.sheets[0].rows[0]
  const copy = duplicateRfiRowValue(document, source.id, timestamp)
  document = copy.document
  assert.deepEqual(document.sheets[0].rows.map(displayedRfiSerial), ['1', '2', '3'])
  assert.equal(copy.row.serialOverride, null)
  assert.equal(extractRfiCellPlainText(copy.row.cells.response), '')
  document = deleteRfiRow(document, copy.row.id)
  assert.deepEqual(document.sheets[0].rows.map(displayedRfiSerial), ['1', '2'])
  const next = createRfiRow(document, timestamp)
  assert.equal(displayedRfiSerial(next.row), '3')
  assert.equal(insertRfiRow(document, next.row, 0).sheets[0].rows.length, 3)
})

test('deletion refuses a new collision between a custom and shifted automatic serial', () => {
  const document = createDocWithRows(4)
  let changed = setRfiRowSerial(document, document.sheets[0].rows[2].id, 'X')
  changed = setRfiRowSerial(changed, changed.sheets[0].rows[0].id, '3')
  assert.deepEqual(changed.sheets[0].rows.map(displayedRfiSerial), ['3', '2', 'X', '4'])
  assert.throws(() => deleteRfiRow(changed, changed.sheets[0].rows[1].id), /already used/)
  assert.deepEqual(changed.sheets[0].rows.map(displayedRfiSerial), ['3', '2', 'X', '4'], 'failed deletion does not mutate its input')
  assert.deepEqual(deleteRfiRow(document, document.sheets[0].rows[1].id).sheets[0].rows.map(displayedRfiSerial), ['1', '2', '3'])
})

test('validation rejects unsupported content, bad serials, duplicate IDs and malformed images', () => {
  const document = createDocWithRows(1)
  const malformed = structuredClone(document)
  malformed.sheets[0].rows[0].cells.inquiry.blocks[0].richText.content[0].content = [{ type: 'text', text: 'bad', marks: [{ type: 'link', attrs: { href: 'https://example.test' } }] }]
  assert.match(validateRfiDocument(malformed, 'p').join(' '), /unsupported text mark/)
  const invalid = structuredClone(document); invalid.sheets[0].rows[0].cells.extra = { blocks: [] }
  assert.match(validateRfiDocument(invalid, 'p').join(' '), /cells must contain inquiry and response/)
  const dup = structuredClone(document); dup.sheets[0].rows[0].serialOverride = 'CUSTOM'; dup.sheets[0].rows.push({ ...structuredClone(dup.sheets[0].rows[0]), id: 'different', position: 1 })
  assert.match(validateRfiDocument(dup, 'p').join(' '), /serial is blank or duplicated/)
  const broken = structuredClone(document); broken.sheets[0].rows[0].cells.inquiry.blocks = [{ type: 'image', imageId: 'missing', displayWidth: 101, annotations: [] }]
  assert.match(validateRfiDocument(broken, 'p').join(' '), /image width is invalid/)
  const aligned = structuredClone(document); aligned.sheets[0].rows[0].cells.inquiry.blocks = [{ type: 'image', imageId: 'image-a', displayWidth: 50, alignment: 'center', annotations: [] }]
  assert.deepEqual(validateRfiDocument(aligned, 'p'), [])
  aligned.sheets[0].rows[0].cells.inquiry.blocks[0].alignment = 'justify'
  assert.match(validateRfiDocument(aligned, 'p').join(' '), /image alignment is invalid/)
})

test('side-by-side image blocks retain adjacent half-width layout in persisted cells', () => {
  const document = createDocWithRows(1)
  document.sheets[0].rows[0].cells.inquiry.blocks = [
    { type: 'image', imageId: 'left-image', displayWidth: 50, alignment: 'left', annotations: [] },
    { type: 'image', imageId: 'right-image', displayWidth: 50, alignment: 'left', annotations: [] },
  ]
  assert.deepEqual(validateRfiDocument(document, 'p'), [])
  assert.deepEqual(document.sheets[0].rows[0].cells.inquiry.blocks.map(({ imageId, displayWidth }) => [imageId, displayWidth]), [['left-image', 50], ['right-image', 50]])
})

test('schema-5 documents validate bounded Excel tables, rich responses and project widths', () => {
  const document = createDocWithRows(1)
  const cell = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text, marks: [{ type: 'bold' }] }] : [] }] })
  const valid = structuredClone(document)
  valid.sheets[0].rows[0].cells.response.blocks = [{ type: 'text', richText: cell('Approved\nSubject to revised drawing.') }]
  valid.sheets[0].rows[0].cells.inquiry.blocks.push({ type: 'table', displayWidth: 100, rows: [[cell('Item'), cell('Clarification')], [cell('1'), cell('Provide detail A-101')]] })
  assert.deepEqual(validateRfiDocument(valid, 'p'), [])
  const ragged = structuredClone(valid); ragged.sheets[0].rows[0].cells.inquiry.blocks.at(-1).rows[1].pop()
  assert.match(validateRfiDocument(ragged, 'p').join(' '), /same number of cells/)
  const badWidth = structuredClone(valid); badWidth.sheets[0].columnWidths[1] = 1
  assert.match(validateRfiDocument(badWidth, 'p').join(' '), /column percentages are invalid/)
  const overlongResponse = structuredClone(valid); overlongResponse.sheets[0].rows[0].cells.response.blocks = [{ type: 'text', richText: cell('x'.repeat(800 * 1024)) }]
  assert.match(validateRfiDocument(overlongResponse, 'p').join(' '), /rich text exceeds/)
})

test('migration combines all legacy cells in order and preserves images, annotations, and manual serials', () => {
  const imageId = 'image-1'
  const text = (value) => ({ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] } })
  const legacy = { projectId: 'p', schemaVersion: 1, revision: 4, nextRefNumber: 6, updatedAt: timestamp, rows: [{ id: 'row', ref: 'TECH-22', position: 0, createdAt: timestamp, updatedAt: timestamp, cells: { issue: { blocks: [text('Issue')] }, details: { blocks: [{ type: 'image', imageId, displayWidth: 50, annotations: [] }] }, inquiry: { blocks: [text('Ask')] } } }] }
  const migrated = migrateRfiDocumentV1(legacy)
  assert.equal(migrated.schemaVersion, 2)
  assert.equal(migrated.rows[0].serialOverride, 'TECH-22')
  assert.deepEqual(migrated.rows[0].cells.inquiry.blocks.filter((b) => b.type === 'image').map((b) => b.imageId), [imageId])
  assert.equal(extractRfiCellPlainText(migrated.rows[0].cells.inquiry), 'Issue / Technical discrepancy:\nIssue\nSupporting details / references:\nInquiry / proposed action:\nAsk')
  assert.deepEqual(validateRfiDocumentV2(migrated, 'p'), [])
  const auto = migrateRfiDocumentV1({ ...legacy, rows: legacy.rows.map((row) => ({ ...row, ref: 'RFI-001' })) })
  assert.equal(auto.rows[0].serialOverride, null)
})

test('schema-2 migration initializes response, proportion widths and table defaults', () => {
  const document = createDocWithRows(1)
  const schema2 = { ...document, ...document.sheets[0], schemaVersion: 2 }
  delete schema2.sheets; delete schema2.id; delete schema2.name; delete schema2.position
  delete schema2.columnWidths; delete schema2.rows[0].clientResponse
  schema2.rows[0].cells.inquiry.blocks.push({ type: 'table', rows: [[{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Excel cell' }] }] }]] })
  const schema3 = migrateRfiDocumentV2(schema2)
  assert.deepEqual(schema3.columnWidths, [72, 650, 430])
  const migrated = migrateRfiDocumentV3(schema3)
  const current = migrateRfiDocumentV4(migrated)
  assert.equal(current.schemaVersion, 5)
  assert.deepEqual(migrated.columnWidths, [7, 56, 37])
  assert.equal(current.rows[0].cells.inquiry.blocks.at(-1).displayWidth, 100)
  assert.match(extractRfiCellPlainText(current.rows[0].cells.inquiry), /Excel cell/)
  assert.deepEqual(validateRfiDocument(migrateRfiDocumentV5(current), 'p'), [])
})

test('schema-4 migration preserves plain responses and initializes editable default headers', () => {
  const current = createDocWithRows(1)
  const schema4 = { ...current, ...current.sheets[0], schemaVersion: 4 }
  delete schema4.sheets; delete schema4.id; delete schema4.name; delete schema4.position
  delete schema4.headers
  schema4.rows[0].clientResponse = 'Approved\nSubject to revised drawing.'
  delete schema4.rows[0].cells.response
  const migrated = migrateRfiDocumentV4(schema4)
  assert.equal(migrated.schemaVersion, 5)
  assert.equal(extractRfiCellPlainText(migrated.rows[0].cells.response), 'Approved\nSubject to revised drawing.')
  assert.deepEqual(migrated.headers, { inquiry: 'Technical Discrepancy / Inquiry', response: 'Client Response' })
  assert.deepEqual(validateRfiDocument(migrateRfiDocumentV5(migrated), 'p'), [])
})

test('migration retains intentional empty paragraphs around legacy image blocks', () => {
  const paragraph = (text = '') => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })
  const at = (richText) => ({ blocks: [{ type: 'text', richText: { type: 'doc', content: richText } }] })
  const doc = { projectId: 'p', schemaVersion: 1, revision: 0, nextRefNumber: 2, updatedAt: timestamp, rows: [{ id: 'r', ref: 'RFI-001', position: 0, createdAt: timestamp, updatedAt: timestamp, cells: {
    issue: at([paragraph('Before'), paragraph()]),
    details: { blocks: [{ type: 'image', imageId: 'image-1', displayWidth: 50, annotations: [] }, { type: 'text', richText: { type: 'doc', content: [paragraph()] } }] },
    inquiry: at([paragraph(), paragraph('After')]),
  } }] }
  const migrated = migrateRfiDocumentV1(doc)
  const blocks = migrated.rows[0].cells.inquiry.blocks
  assert.deepEqual(blocks.filter((block) => block.type === 'image').map((block) => block.imageId), ['image-1'])
  const allParagraphs = blocks.filter((block) => block.type === 'text').flatMap((block) => block.richText.content)
  assert.ok(allParagraphs.some((item) => item.content.length === 0), 'blank paragraphs survive section conversion')
})

test('RFI sheets support isolated creation, rename, ordering and protected default position/deletion', () => {
  let document = createEmptyRfiDocument('p', timestamp)
  const created = createRfiSheet(document, 'Structural')
  document = created.document
  const added = createRfiRow(created.sheet, timestamp)
  document = { ...document, sheets: document.sheets.map((sheet) => sheet.id === created.sheet.id ? added.document : sheet) }
  document = createRfiSheet(document, 'Electrical').document
  assert.deepEqual(document.sheets.map((sheet) => sheet.name), ['RFI Register', 'Structural', 'Electrical'])
  assert.equal(document.sheets[1].rows.length, 1)
  assert.equal(document.sheets[2].rows.length, 0)
  document = renameRfiSheet(document, document.sheets[2].id, 'Power')
  document = moveRfiSheet(document, document.sheets[2].id, 1)
  assert.deepEqual(document.sheets.map((sheet) => sheet.name), ['RFI Register', 'Power', 'Structural'])
  assert.throws(() => renameRfiSheet(document, document.sheets[1].id, 'structural'), /already exists/)
  document = renameRfiSheet(document, document.sheets[0].id, 'Project RFI Register')
  assert.equal(document.sheets[0].name, 'Project RFI Register')
  assert.throws(() => deleteRfiSheet(document, document.sheets[0].id), /cannot be deleted/)
  const deleted = deleteRfiSheet(document, document.sheets[1].id)
  assert.deepEqual(deleted.document.sheets.map((sheet) => [sheet.name, sheet.position]), [['Project RFI Register', 0], ['Structural', 1]])
  assert.deepEqual(validateRfiDocument(document, 'p'), [])
})

test('text extraction follows inquiry block order without image metadata', () => {
  const cell = { blocks: [{ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Before' }] }] } }, { type: 'image', imageId: 'private', displayWidth: 50, annotations: [] }, { type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'After' }] }] } }] }
  assert.equal(extractRfiCellPlainText(cell), 'Before\nAfter')
})
