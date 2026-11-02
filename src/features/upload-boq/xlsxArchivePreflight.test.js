import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import ExcelJS from 'exceljs'
import { parseBoqWorkbook, parseBoqWorkbookForPreview } from './boqWorkbookParse.js'
import { loadXlsxWorkbookForInspection } from './xlsxWorkbookInspection.js'
import { buildBoqImportPlan } from './boqImportPlan.js'
import { createSheetRecord } from '../../domain/normalization.js'
import { preflightXlsxArchive, preflightXlsxDefinedNames, XLSX_ARCHIVE_LIMITS, xlsxPreflightUserMessage } from './xlsxArchivePreflight.js'

function zipFixture(entries, { comment = new Uint8Array() } = {}) {
  const encodedEntries = entries.map((entry) => {
    const name = new TextEncoder().encode(entry.name)
    const payload = entry.compressedPayload ?? entry.payload ?? new Uint8Array([1])
    const uncompressedSize = entry.uncompressedSize ?? entry.uncompressedPayload?.length ?? payload.length
    const local = new Uint8Array(30 + name.length + payload.length)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(6, entry.flags ?? 0, true)
    localView.setUint16(8, entry.method ?? 0, true)
    localView.setUint32(18, payload.length, true)
    localView.setUint32(22, uncompressedSize, true)
    localView.setUint16(26, name.length, true)
    local.set(name, 30)
    local.set(payload, 30 + name.length)

    const central = new Uint8Array(46 + name.length + (entry.extra?.length ?? 0))
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(8, entry.flags ?? 0, true)
    centralView.setUint16(10, entry.method ?? 0, true)
    centralView.setUint32(20, payload.length, true)
    centralView.setUint32(24, uncompressedSize, true)
    centralView.setUint16(28, name.length, true)
    centralView.setUint16(30, entry.extra?.length ?? 0, true)
    central.set(name, 46)
    if (entry.extra) central.set(entry.extra, 46 + name.length)
    return { local, central }
  })

  const localLength = encodedEntries.reduce((total, entry) => total + entry.local.length, 0)
  const directoryLength = encodedEntries.reduce((total, entry) => total + entry.central.length, 0)
  const output = new Uint8Array(localLength + directoryLength + 22 + comment.length)
  let localOffset = 0
  let centralOffset = localLength
  for (let index = 0; index < encodedEntries.length; index += 1) {
    const { local, central } = encodedEntries[index]
    output.set(local, localOffset)
    const centralCopy = central.slice()
    new DataView(centralCopy.buffer).setUint32(42, localOffset, true)
    output.set(centralCopy, centralOffset)
    localOffset += local.length
    centralOffset += central.length
  }
  const eocdOffset = localLength + directoryLength
  const eocd = new DataView(output.buffer)
  eocd.setUint32(eocdOffset, 0x06054b50, true)
  eocd.setUint16(eocdOffset + 8, entries.length, true)
  eocd.setUint16(eocdOffset + 10, entries.length, true)
  eocd.setUint32(eocdOffset + 12, directoryLength, true)
  eocd.setUint32(eocdOffset + 16, localLength, true)
  eocd.setUint16(eocdOffset + 20, comment.length, true)
  output.set(comment, eocdOffset + 22)
  return output.buffer
}

function entry(name, options = {}) { return { name, ...options } }

function workbookArchive(xml, { compressed = true, declaredSize = undefined, duplicates = 1 } = {}) {
  const text = new TextEncoder().encode(xml)
  const compressedPayload = compressed ? deflateRawSync(text) : text
  const entries = Array.from({ length: duplicates }, () => entry('xl/workbook.xml', {
    method: compressed ? 8 : 0,
    compressedPayload,
    uncompressedSize: declaredSize ?? text.length,
  }))
  return zipFixture(entries)
}

function mockFile(buffer) {
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  return { name: 'fixture.xlsx', size: blob.size, type: blob.type, arrayBuffer: () => blob.arrayBuffer(), slice: (...args) => blob.slice(...args) }
}

test('a real small ExcelJS workbook passes preflight and remains parseable', async () => {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('BOQ').addRow(['Code', 'Description', 'Qty'])
  const bytes = await workbook.xlsx.writeBuffer()
  const result = preflightXlsxArchive(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  assert.ok(result.entryCount > 0)
  const parsed = await parseBoqWorkbook(mockFile(bytes))
  assert.deepEqual(parsed.worksheets.map((sheet) => sheet.name), ['BOQ'])
  assert.deepEqual(new Uint8Array(await parsed.originalBlob.arrayBuffer()), new Uint8Array(bytes))
})

test('an image-bearing workbook is inspected without changing its saved original bytes or formula cells', async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.addRow(['Code', 'Description', 'Qty', 'Unit', 'Rate', 'Amount'])
  sheet.addRow(['IMG-1', 'Illustrated item', 4, 'ea', { formula: '4*2', result: 8 }, { formula: 'C2*E2', result: 32 }])
  const imageId = workbook.addImage({
    base64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=',
    extension: 'png',
  })
  sheet.addImage(imageId, 'G2:G4')
  const bytes = await workbook.xlsx.writeBuffer()
  const parsed = await parseBoqWorkbook(mockFile(bytes))
  assert.equal(parsed.importable, true)
  assert.equal(parsed.workbook.getWorksheet('BOQ').getCell('A2').value, 'IMG-1')
  assert.deepEqual(parsed.workbook.getWorksheet('BOQ').getCell('E2').value, { formula: '4*2', result: 8 })
  assert.deepEqual(parsed.workbook.getWorksheet('BOQ').getCell('F2').value, { formula: 'C2*E2', result: 32 })
  const plan = buildBoqImportPlan({ workbook: parsed.workbook, worksheetIndex: 0, firstRow: 2, lastRow: 2,
    columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: null },
    targetSheet: createSheetRecord('project', 'Sheet 1', 0) })
  assert.equal(plan.imported, 1)
  assert.equal(plan.rows[0].rate, null)
  assert.equal(plan.rows[0].override, null)
  assert.deepEqual(new Uint8Array(await parsed.originalBlob.arrayBuffer()), new Uint8Array(bytes))
})

test('declared uncompressed total over the limit is rejected before ExcelJS load', async () => {
  const max = XLSX_ARCHIVE_LIMITS.maxTotalUncompressedBytes
  const bytes = zipFixture([entry('xl/worksheets/sheet1.xml', { uncompressedSize: max + 1 })])
  assert.throws(() => preflightXlsxArchive(bytes), /expands beyond the 32 MiB safe upload limit/)
  await assert.rejects(parseBoqWorkbook(mockFile(bytes)), /Create a new workbook containing only the required BOQ worksheet/)
})

test('worksheet XML limit and entry-count limit reject at the boundary', () => {
  const worksheetBytes = zipFixture([entry('xl/worksheets/sheet1.xml', { uncompressedSize: XLSX_ARCHIVE_LIMITS.maxWorksheetUncompressedBytes + 1 })])
  assert.throws(() => preflightXlsxArchive(worksheetBytes), /worksheet exceeds the 16 MiB safe preview limit/)

  const twoEntries = zipFixture([entry('one'), entry('two')])
  assert.throws(() => preflightXlsxArchive(twoEntries, { ...XLSX_ARCHIVE_LIMITS, maxEntries: 1 }), /more than 1 entries/)
  assert.equal(preflightXlsxArchive(twoEntries, { ...XLSX_ARCHIVE_LIMITS, maxEntries: 2 }).entryCount, 2)
})

test('declared size limits are inclusive and an EOCD comment is accepted', () => {
  const worksheetBytes = zipFixture([entry('xl/worksheets/sheet1.xml', { uncompressedSize: XLSX_ARCHIVE_LIMITS.maxWorksheetUncompressedBytes })])
  const totalBytes = zipFixture([entry('xl/sharedStrings.xml', { uncompressedSize: XLSX_ARCHIVE_LIMITS.maxTotalUncompressedBytes })])
  const commentedBytes = zipFixture([entry('xl/workbook.xml')], { comment: new TextEncoder().encode('valid comment') })
  assert.equal(preflightXlsxArchive(worksheetBytes).totalUncompressedBytes, XLSX_ARCHIVE_LIMITS.maxWorksheetUncompressedBytes)
  assert.equal(preflightXlsxArchive(totalBytes).totalUncompressedBytes, XLSX_ARCHIVE_LIMITS.maxTotalUncompressedBytes)
  assert.equal(preflightXlsxArchive(commentedBytes).entryCount, 1)
})

test('preflight rejects malformed directory metadata, truncated entries, and invalid local offsets', () => {
  const valid = new Uint8Array(zipFixture([entry('xl/workbook.xml')]))
  assert.throws(() => preflightXlsxArchive(valid.buffer.slice(0, valid.length - 1)), /directory is missing or malformed/)

  const truncated = new Uint8Array(zipFixture([entry('xl/workbook.xml')]))
  const eocdOffset = truncated.length - 22
  new DataView(truncated.buffer).setUint32(eocdOffset + 12, 47, true)
  assert.throws(() => preflightXlsxArchive(truncated.buffer), /truncated/)

  const invalidLocal = new Uint8Array(zipFixture([entry('xl/workbook.xml')]))
  const localLength = 30 + new TextEncoder().encode('xl/workbook.xml').length + 1
  new DataView(invalidLocal.buffer).setUint32(localLength + 42, localLength, true)
  assert.throws(() => preflightXlsxArchive(invalidLocal.buffer), /invalid local header/)
})

test('preflight rejects encrypted, unsupported compression, and ZIP64 archives', () => {
  assert.throws(() => preflightXlsxArchive(zipFixture([entry('xl/workbook.xml', { flags: 1 })])), /encrypted/)
  assert.throws(() => preflightXlsxArchive(zipFixture([entry('xl/workbook.xml', { method: 12 })])), /unsupported compression/)
  const zip64Extra = new Uint8Array([1, 0, 0, 0])
  assert.throws(() => preflightXlsxArchive(zipFixture([entry('xl/workbook.xml', { extra: zip64Extra })])), /ZIP64/)
  const zip64Count = new Uint8Array(zipFixture([entry('xl/workbook.xml')]))
  new DataView(zip64Count.buffer).setUint16(zip64Count.length - 22 + 8, 0xffff, true)
  new DataView(zip64Count.buffer).setUint16(zip64Count.length - 22 + 10, 0xffff, true)
  assert.throws(() => preflightXlsxArchive(zip64Count.buffer), /ZIP64/)
  const zip64Locator = new Uint8Array(zipFixture([entry('xl/workbook.xml')]))
  new DataView(zip64Locator.buffer).setUint32(zip64Locator.length - 22 - 20, 0x07064b50, true)
  assert.throws(() => preflightXlsxArchive(zip64Locator.buffer), /ZIP64/)
})

test('defined-name scan accepts normal, zero, and exactly-at-limit XML names', async () => {
  const limits = { ...XLSX_ARCHIVE_LIMITS, maxDefinedNames: 2 }
  for (const [names, expected] of [[0, 0], [1, 1], [2, 2]]) {
    const xml = `<workbook><definedNames>${Array.from({ length: names }, (_, i) => `<definedName name="n${i}">'BOQ'!$A$1</definedName>`).join('')}</definedNames></workbook>`
    const bytes = workbookArchive(xml)
    const archive = preflightXlsxArchive(bytes)
    assert.equal((await preflightXlsxDefinedNames(bytes, archive.workbookXml, limits)).definedNameCount, expected)
  }
})

test('defined-name scanner reports one over the limit while import uses a sanitized inspection copy', async () => {
  const xml = `<workbook><definedNames>${Array.from({ length: 3 }, (_, i) => `<definedName name="n${i}">'BOQ'!$A$1</definedName>`).join('')}</definedNames></workbook>`
  const bytes = workbookArchive(xml)
  const archive = preflightXlsxArchive(bytes)
  await assert.rejects(preflightXlsxDefinedNames(bytes, archive.workbookXml, { ...XLSX_ARCHIVE_LIMITS, maxDefinedNames: 2 }), /more than 2 Excel defined names/)
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.addRow(['Code', 'Qty'])
  for (let row = 2; row <= 401; row += 1) sheet.addRow([`BOQ-${row}`, row])
  for (let index = 0; index <= XLSX_ARCHIVE_LIMITS.maxDefinedNames; index += 1) workbook.definedNames.add("'BOQ'!$A$1", `n${index}`)
  const sourceBytes = await workbook.xlsx.writeBuffer()
  const file = mockFile(sourceBytes)
  const parsed = await parseBoqWorkbookForPreview(file)
  assert.equal(parsed.importable, true)
  assert.deepEqual(parsed.worksheets.map(({ name }) => name), ['BOQ'])
  assert.equal(parsed.workbook.getWorksheet('BOQ').getCell('A401').value, 'BOQ-401')
  const importPlan = buildBoqImportPlan({ workbook: parsed.workbook, worksheetIndex: 0, firstRow: 2, lastRow: 401, columns: { boqCode: 'A', boqQty: 'B' }, targetSheet: createSheetRecord('project', 'Sheet 1', 0) })
  assert.equal(importPlan.imported, 400)
  assert.equal(importPlan.references[399].excelRow, 401)
  assert.deepEqual(new Uint8Array(await parsed.originalBlob.arrayBuffer()), new Uint8Array(sourceBytes))
  const inspection = await loadXlsxWorkbookForInspection(sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength))
  assert.equal(inspection.usedInspectionCopy, true)
  assert.equal(inspection.definedNameCount, XLSX_ARCHIVE_LIMITS.maxDefinedNames + 1)
})

test('defined-name scan ignores comments and CDATA text and rejects malformed XML', async () => {
  const xml = '<workbook><!-- <definedName name="comment"/> --><note><![CDATA[<definedName name="cdata"/>]]></note><definedName name="actual">x</definedName></workbook>'
  const bytes = workbookArchive(xml, { compressed: false })
  const archive = preflightXlsxArchive(bytes)
  assert.equal((await preflightXlsxDefinedNames(bytes, archive.workbookXml)).definedNameCount, 1)

  const malformed = workbookArchive('<workbook><definedName name="missing-close"></workbook>')
  const malformedArchive = preflightXlsxArchive(malformed)
  await assert.rejects(preflightXlsxDefinedNames(malformed, malformedArchive.workbookXml), /malformed/)
})

test('defined-name scan enforces actual inflate size and rejects missing or duplicate workbook XML', async () => {
  const expanded = workbookArchive('<workbook>expanded</workbook>', { declaredSize: 10 })
  const expandedArchive = preflightXlsxArchive(expanded)
  await assert.rejects(preflightXlsxDefinedNames(expanded, expandedArchive.workbookXml), /expands beyond its declared safe size/)

  const missing = zipFixture([entry('xl/worksheets/sheet1.xml')])
  await assert.rejects(preflightXlsxDefinedNames(missing, preflightXlsxArchive(missing).workbookXml), /does not contain xl\/workbook.xml/)

  const duplicate = workbookArchive('<workbook/>', { duplicates: 2 })
  assert.throws(() => preflightXlsxArchive(duplicate), /duplicate workbook metadata/)
})

test('declared workbook XML size is bounded before inflation', () => {
  const bytes = workbookArchive('<workbook/>', { declaredSize: XLSX_ARCHIVE_LIMITS.maxWorkbookXmlUncompressedBytes + 1 })
  assert.throws(() => preflightXlsxArchive(bytes), /workbook metadata exceeds the 16 MiB safe inspection limit/)
})

test('inclusive archive safety limits pass and rejection message preserves the original', () => {
  const bytes = zipFixture([entry('xl/worksheets/sheet1.xml', { uncompressedSize: 20 })])
  assert.equal(preflightXlsxArchive(bytes, { maxEntries: 1, maxTotalUncompressedBytes: 20, maxWorksheetUncompressedBytes: 20 }).totalUncompressedBytes, 20)
  assert.match(xlsxPreflightUserMessage(new Error('archive too large')), /original file is unchanged/)
})
