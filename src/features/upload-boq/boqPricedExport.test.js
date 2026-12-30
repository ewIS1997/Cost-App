import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { applyArchiveTargetIssues, buildBoqPricedWorkbook, haveSameBlobBytes, inspectBoqPricedExport, pricedBoqFilename } from './boqPricedExport.js'
import { buildBoqImportPlan } from './boqImportPlan.js'
import { planBoqPricing } from './boqPricing.js'
import { createSheetRecord } from '../../domain/normalization.js'
import { preflightXlsxArchive, readXlsxEntry } from './xlsxArchivePreflight.js'
import { inspectWorksheetTargetCompatibility, patchWorksheetXml } from './xlsxPricedArchive.js'

const metadata = {
  fileName: 'client.xlsx', workbookId: 'book', sheetNames: ['BOQ', 'Notes'], selectedSheetName: 'BOQ', selectedSheetIndex: 0,
  firstRow: 2, lastRow: 3, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' },
  references: [
    { sourceItemId: 'one', workbookId: 'book', worksheetIndex: 0, worksheetName: 'BOQ', excelRow: 2, originalCode: '0012', originalCodeCellText: '0012', importBoqQty: 5 },
    { sourceItemId: 'two', workbookId: 'book', worksheetIndex: 0, worksheetName: 'BOQ', excelRow: 3, originalCode: '0012', originalCodeCellText: '0012', importBoqQty: 2 },
  ],
}
const pricing = { pricingFactor: 0.65, items: [
  { ...metadata.references[0], status: 'priced', sellingUnitPrice: 153.85, sellingTotalAmount: 769.25, remark: 'Updated note' },
  { ...metadata.references[1], status: 'priced', sellingUnitPrice: 9.25, sellingTotalAmount: 18.5, remark: '' },
] }

async function fixture() {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.addRow(['Code', 'Description', 'Qty', 'Unit', 'Rate', 'Amount', 'Remark'])
  sheet.addRow(['0012', 'Door', 5, 'ea', 10, 50, 'old'])
  sheet.addRow(['0012', 'Window', 2, 'ea', 20, 40, 'old 2'])
  sheet.getCell('H2').value = { formula: 'C2*2', result: 10 }
  sheet.getCell('A2').font = { bold: true }
  sheet.mergeCells('I1:J1')
  const notes = workbook.addWorksheet('Notes')
  notes.getCell('A1').value = 'Keep this sheet'
  return { workbook, blob: new Blob([await workbook.xlsx.writeBuffer()]) }
}

test('safe export uses source identities, mapped cells, preserves other values and leaves original bytes unchanged', async () => {
  const { blob } = await fixture()
  const before = await blob.arrayBuffer()
  const result = await buildBoqPricedWorkbook(blob, metadata, pricing)
  assert.equal(result.exportPlan.readyCount, 2)
  assert.equal(result.mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  assert.equal(result.exportPlan.overwrites.length, 6)
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array(before))
  const output = new ExcelJS.Workbook()
  await output.xlsx.load(result.buffer)
  const sheet = output.getWorksheet('BOQ')
  assert.equal(sheet.getCell('E2').value, 153.85)
  assert.equal(sheet.getCell('F3').value, 18.5)
  assert.equal(sheet.getCell('G2').value, 'Updated note')
  assert.equal(sheet.getCell('G3').value, null)
  assert.equal(sheet.getCell('C2').value, 5)
  assert.equal(sheet.getCell('H2').value.result, 10)
  assert.equal(sheet.getCell('A2').font.bold, true)
  assert.deepEqual(output.worksheets.map((item) => item.name), ['BOQ', 'Notes'])
  assert.equal(output.getWorksheet('Notes').getCell('A1').value, 'Keep this sheet')
})

test('exports price calculated from differing resource quantities into the original BOQ row', async () => {
  const { blob } = await fixture()
  const originalBytes = await blob.arrayBuffer()
  const sourceRows = [
    { sourceItemId: 'one', boqCode: '0012', boqQty: 5, cqbi: 1, cr: 1, rate: 10, override: null },
    { sourceItemId: 'one', boqCode: '0012', boqQty: 8, cqbi: 1, cr: 1, rate: 20, override: null },
  ]
  const calculated = planBoqPricing({
    project: { pricingFactor: 0.5 },
    sheets: [{ id: 'sheet', data: { rows: sourceRows } }],
    metadata: { ...metadata, references: [metadata.references[0]] },
  })
  assert.equal(calculated.items[0].status, 'priced')
  assert.equal(calculated.items[0].finalUnitCost, 26.25)
  assert.equal(calculated.items[0].sellingUnitPrice, 52.5)
  assert.equal(calculated.items[0].sellingTotalAmount, 262.5)

  const result = await buildBoqPricedWorkbook(blob, { ...metadata, references: [metadata.references[0]] }, calculated)
  const output = new ExcelJS.Workbook()
  await output.xlsx.load(result.buffer)
  const sheet = output.getWorksheet('BOQ')
  assert.equal(result.exportPlan.readyCount, 1)
  assert.equal(sheet.getCell('E2').value, 52.5)
  assert.equal(sheet.getCell('F2').value, 262.5)
  assert.equal(sheet.getCell('C2').value, 5)
  assert.equal(sheet.getCell('E3').value, 20)
  assert.equal(sheet.getCell('F3').value, 40)
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array(originalBytes))
})

test('original workbook comparison checks Blob bytes and size', async () => {
  assert.equal(await haveSameBlobBytes(new Blob(['same']), new Blob(['same'])), true)
  assert.equal(await haveSameBlobBytes(new Blob(['same']), new Blob(['diff'])), false)
  assert.equal(await haveSameBlobBytes(new Blob(['small']), new Blob(['larger'])), false)
  assert.equal(await haveSameBlobBytes(null, new Blob(['same'])), false)
})

test('partial priced export updates only ready items and leaves unfinished source values unchanged', async () => {
  const { blob } = await fixture()
  const partialPricing = {
    ...pricing,
    items: [pricing.items[0], { ...pricing.items[1], status: 'unpriced', sellingUnitPrice: null, sellingTotalAmount: null, reason: 'One or more resource rows have no finite used cost.' }],
  }
  const result = await buildBoqPricedWorkbook(blob, metadata, partialPricing)
  assert.equal(result.exportPlan.readyCount, 1)
  const output = new ExcelJS.Workbook()
  await output.xlsx.load(result.buffer)
  const sheet = output.getWorksheet('BOQ')
  assert.equal(sheet.getCell('E2').value, pricing.items[0].sellingUnitPrice)
  assert.equal(sheet.getCell('F2').value, pricing.items[0].sellingTotalAmount)
  assert.equal(sheet.getCell('G2').value, pricing.items[0].remark)
  assert.equal(sheet.getCell('E3').value, 20)
  assert.equal(sheet.getCell('F3').value, 40)
  assert.equal(sheet.getCell('G3').value, 'old 2')
})

test('partial download writes both mapped prices for priced items while preserving unfinished workbook values', async () => {
  const { blob } = await fixture()
  const partialPricing = {
    ...pricing,
    items: [pricing.items[0], { ...pricing.items[1], status: 'unpriced', sellingUnitPrice: null, sellingTotalAmount: null, reason: 'Resources are not fully priced.' }],
  }
  const result = await buildBoqPricedWorkbook(blob, metadata, partialPricing)
  const downloaded = new ExcelJS.Workbook()
  await downloaded.xlsx.load(result.buffer)

  assert.equal(result.exportPlan.readyCount, 1)
  assert.equal(result.exportPlan.entries[0].exportStatus, 'ready')
  assert.equal(result.exportPlan.entries[1].exportStatus, 'unpriced')
  assert.equal(downloaded.getWorksheet('BOQ').getCell('E2').value, 153.85)
  assert.equal(downloaded.getWorksheet('BOQ').getCell('F2').value, 769.25)
  assert.equal(downloaded.getWorksheet('BOQ').getCell('E3').value, 20)
  assert.equal(downloaded.getWorksheet('BOQ').getCell('F3').value, 40)
})

test('unpriced items export their Report remarks without changing original prices', async () => {
  const { blob } = await fixture()
  const partialPricing = {
    ...pricing,
    items: [pricing.items[0], { ...pricing.items[1], status: 'unpriced', sellingUnitPrice: null, sellingTotalAmount: null, remark: 'Report-only note' }],
  }
  const result = await buildBoqPricedWorkbook(blob, metadata, partialPricing)
  assert.equal(result.exportPlan.readyCount, 1)
  assert.equal(result.exportPlan.remarkCount, 2)
  assert.equal(result.exportPlan.remarkOnlyCount, 1)
  const output = new ExcelJS.Workbook()
  await output.xlsx.load(result.buffer)
  const sheet = output.getWorksheet('BOQ')
  assert.equal(sheet.getCell('E3').value, 20)
  assert.equal(sheet.getCell('F3').value, 40)
  assert.equal(sheet.getCell('G3').value, 'Report-only note')
})

test('remarks-only download is allowed when every item is unpriced', async () => {
  const { blob } = await fixture()
  const unpriced = { ...pricing, items: pricing.items.map((item) => ({ ...item, status: 'unpriced', sellingUnitPrice: null, sellingTotalAmount: null, remark: `Note ${item.sourceItemId}` })) }
  const result = await buildBoqPricedWorkbook(blob, metadata, unpriced)
  assert.equal(result.exportPlan.readyCount, 0)
  assert.equal(result.exportPlan.targetCount, 2)
  const output = new ExcelJS.Workbook()
  await output.xlsx.load(result.buffer)
  const sheet = output.getWorksheet('BOQ')
  assert.equal(sheet.getCell('E2').value, 10)
  assert.equal(sheet.getCell('F2').value, 50)
  assert.equal(sheet.getCell('G2').value, 'Note one')
  assert.equal(sheet.getCell('E3').value, 20)
  assert.equal(sheet.getCell('F3').value, 40)
  assert.equal(sheet.getCell('G3').value, 'Note two')
})

test('empty remark on an unpriced item preserves original workbook remark', async () => {
  const { blob } = await fixture()
  const unpriced = { ...pricing, items: pricing.items.map((item) => ({ ...item, status: 'unpriced', sellingUnitPrice: null, sellingTotalAmount: null, remark: '' })) }
  const plan = await inspectBoqPricedExport(blob, metadata, unpriced)
  assert.equal(plan.targetCount, 0)
  assert.equal(plan.entries[0].targets.some((target) => target.key === 'remark'), false)
  await assert.rejects(buildBoqPricedWorkbook(blob, metadata, unpriced), /No safely mapped prices or remarks/)
})

test('archive compatibility issue on price target preserves safe remark write', () => {
  const plan = { entries: [{ sourceItemId: 'one', status: 'priced', exportStatus: 'ready', priceReady: true, targets: [{ key: 'rate', address: 'E2' }, { key: 'totalAmount', address: 'F2' }, { key: 'remark', address: 'G2' }], overwriteWarnings: ['E2 contains a value that will be replaced.', 'G2 contains a value that will be replaced.'], exportIssues: [] }], unmapped: [] }
  const result = applyArchiveTargetIssues(plan, [{ address: 'E2', message: 'Unsupported Rate target.' }])
  assert.equal(result.remarkOnlyCount, 1)
  assert.equal(result.targetCount, 1)
  assert.deepEqual(result.entries[0].targets.map((target) => target.address), ['G2'])
})

test('priced export blocks a row when either calculated price is missing or non-finite', async () => {
  const { blob } = await fixture()
  for (const invalid of [
    { sellingUnitPrice: null },
    { sellingTotalAmount: Number.POSITIVE_INFINITY },
  ]) {
    const invalidPricing = {
      ...pricing,
      items: [{ ...pricing.items[0], ...invalid }, pricing.items[1]],
    }
    const plan = await inspectBoqPricedExport(blob, metadata, invalidPricing)
    assert.equal(plan.entries[0].exportStatus, 'remark-only')
    assert.match(plan.entries[0].exportIssues[0], /Rate and Amount must both be finite numbers/)
    assert.equal(plan.entries[1].exportStatus, 'ready')
    assert.equal(plan.readyCount, 1)
  }
})

test('preview compatibility assessment rejects an unsupported target but retains safe targets for partial export', () => {
  const worksheetXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:F2"/><sheetData><row r="2"><c r="E2"><extLst><ext uri="unsupported"/></extLst></c><c r="F2"><v>40</v></c></row></sheetData></worksheet>'
  const issues = inspectWorksheetTargetCompatibility(worksheetXml, [
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
    { key: 'totalAmount', address: 'F2', sellingTotalAmount: 75 },
  ])
  assert.equal(issues.length, 1)
  assert.equal(issues[0].address, 'E2')
  assert.match(issues[0].message, /unsupported cell markup/i)
})

test('archive target conflicts are applied before counts and overwrite warnings are summarized', () => {
  const plan = {
    entries: [
      { sourceItemId: 'blocked', status: 'priced', exportStatus: 'ready', priceReady: true, targets: [{ key: 'rate', address: 'E2' }, { key: 'totalAmount', address: 'F2' }, { key: 'remark', address: 'G2' }], overwriteWarnings: ['E2 contains a value.', 'G2 contains a value.'], exportIssues: [] },
      { sourceItemId: 'safe', status: 'priced', exportStatus: 'ready', targets: [{ address: 'F3' }], overwriteWarnings: ['F3 contains a value.'], exportIssues: [] },
    ],
    unmapped: [],
  }
  const result = applyArchiveTargetIssues(plan, [{ address: 'E2', message: 'Target E2 has unsupported cell markup.' }])
  assert.equal(result.entries[0].exportStatus, 'remark-only')
  assert.deepEqual(result.entries[0].targets.map((target) => target.key), ['remark'])
  assert.deepEqual(result.entries[0].overwriteWarnings, ['G2 contains a value.'])
  assert.equal(result.entries[1].exportStatus, 'ready')
  assert.equal(result.readyCount, 1)
  assert.equal(result.conflictCount, 1)
  assert.deepEqual(result.overwrites, ['G2 contains a value.', 'F3 contains a value.'])
})

test('preview compatibility assessment allows sorted insertions but reports a missing target row', () => {
  const worksheetXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A2"/><sheetData><row r="2"><c r="A2"><v>value</v></c></row></sheetData></worksheet>'
  const inserted = inspectWorksheetTargetCompatibility(worksheetXml, [
    { key: 'remark', address: 'G2', remark: 'A note' },
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
    { key: 'totalAmount', address: 'F2', sellingTotalAmount: 75 },
  ])
  assert.deepEqual(inserted, [])
  const missingRow = inspectWorksheetTargetCompatibility(worksheetXml, [
    { key: 'rate', address: 'E3', sellingUnitPrice: 15 },
  ])
  assert.equal(missingRow.length, 1)
  assert.equal(missingRow[0].address, 'E3')
  assert.match(missingRow[0].message, /row 3 is absent/i)
})

test('inserts absent cells before trailing row extension elements and in ascending column order', () => {
  const worksheetXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A2"/><sheetData><row r="2"><c r="A2"><v>value</v></c><extLst><ext uri="row-extension"/></extLst></row></sheetData></worksheet>'
  const targets = [
    { key: 'totalAmount', address: 'F2', sellingTotalAmount: 75 },
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
  ]

  assert.deepEqual(inspectWorksheetTargetCompatibility(worksheetXml, targets), [])
  const patched = patchWorksheetXml(worksheetXml, targets)
  const rateIndex = patched.indexOf('<c r="E2"')
  const amountIndex = patched.indexOf('<c r="F2"')
  const extensionIndex = patched.indexOf('<extLst>')
  assert.ok(rateIndex >= 0 && amountIndex > rateIndex)
  assert.ok(extensionIndex > amountIndex)
  assert.match(patched, /<c r="E2"><v>15<\/v><\/c>/)
  assert.match(patched, /<c r="F2"><v>75<\/v><\/c>/)
})

test('inserts absent price cells before replacing an existing Remark at the same XML offset', async () => {
  const worksheetXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:G2"/><sheetData><row r="2"><c r="A2"><v>1</v></c><c r="G2" t="inlineStr"><is><t>Old remark</t></is></c></row></sheetData></worksheet>'
  const targets = [
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
    { key: 'totalAmount', address: 'F2', sellingTotalAmount: 75 },
    { key: 'remark', address: 'G2', remark: 'Updated note' },
  ]

  assert.deepEqual(inspectWorksheetTargetCompatibility(worksheetXml, targets), [])
  const patched = patchWorksheetXml(worksheetXml, targets)
  const rateIndex = patched.indexOf('<c r="E2"')
  const amountIndex = patched.indexOf('<c r="F2"')
  const remarkIndex = patched.indexOf('<c r="G2"')
  assert.ok(rateIndex >= 0 && amountIndex > rateIndex && remarkIndex > amountIndex)
  assert.match(patched, /<c r="E2"><v>15<\/v><\/c>/)
  assert.match(patched, /<c r="F2"><v>75<\/v><\/c>/)
  assert.match(patched, /<c r="G2"[^>]*><is><t xml:space="preserve">Updated note<\/t><\/is><\/c>/)

  const { workbook } = await fixture()
  const sheet = workbook.getWorksheet('BOQ')
  sheet.getCell('E2').value = null
  sheet.getCell('F2').value = null
  const original = new Blob([await workbook.xlsx.writeBuffer()])
  const originalBytes = new Uint8Array(await original.arrayBuffer())
  const inspected = await inspectBoqPricedExport(original, metadata, pricing)
  assert.equal(inspected.entries[0].exportStatus, 'ready')
  const result = await buildBoqPricedWorkbook(original, metadata, pricing)
  const exported = new ExcelJS.Workbook()
  await exported.xlsx.load(result.buffer)
  const exportedSheet = exported.getWorksheet('BOQ')
  assert.equal(exportedSheet.getCell('E2').value, pricing.items[0].sellingUnitPrice)
  assert.equal(exportedSheet.getCell('F2').value, pricing.items[0].sellingTotalAmount)
  assert.equal(exportedSheet.getCell('G2').value, pricing.items[0].remark)
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), originalBytes)
})

test('inserted cells and values retain the worksheet namespace prefix', () => {
  const worksheetXml = '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="2"><x:c r="A2"><x:v>1</x:v></x:c><x:extLst><x:ext uri="row-extension"/></x:extLst></x:row></x:sheetData></x:worksheet>'
  const patched = patchWorksheetXml(worksheetXml, [
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
  ])

  assert.match(patched, /<x:c r="E2"><x:v>15<\/x:v><\/x:c><x:extLst>/)
  assert.deepEqual(inspectWorksheetTargetCompatibility(worksheetXml, [
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
  ]), [])
})

test('preview blocks malformed row child order instead of claiming the target is writable', () => {
  const worksheetXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><extLst><ext uri="row-extension"/></extLst><c r="E2"><v>1</v></c></row></sheetData></worksheet>'
  const issues = inspectWorksheetTargetCompatibility(worksheetXml, [
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
  ])
  assert.equal(issues.length, 1)
  assert.equal(issues[0].address, 'E2')
  assert.match(issues[0].message, /cell after a non-cell element/i)
})

test('XML-invalid Remark text blocks only that target while other safe targets remain inspectable', () => {
  const worksheetXml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="A2"><v>1</v></c></row></sheetData></worksheet>'
  const issues = inspectWorksheetTargetCompatibility(worksheetXml, [
    { key: 'rate', address: 'E2', sellingUnitPrice: 15 },
    { key: 'remark', address: 'G2', remark: 'invalid\u0001remark' },
  ])

  assert.equal(issues.length, 1)
  assert.equal(issues[0].address, 'G2')
  assert.match(issues[0].message, /cannot be represented in Excel worksheet XML/i)
})

test('malformed saved worksheet errors identify the source XML stage', () => {
  assert.throws(
    () => inspectWorksheetTargetCompatibility('<worksheet><sheetData></worksheet>', []),
    /Saved worksheet XML is malformed/,
  )
})

test('unsafe target blocks all writes for an item and source mismatch is a conflict', async () => {
  const { workbook, blob } = await fixture()
  workbook.getWorksheet('BOQ').getCell('F2').value = { formula: 'C2*10', result: 50 }
  const formulaBlob = new Blob([await workbook.xlsx.writeBuffer()])
  const inspected = await inspectBoqPricedExport(formulaBlob, metadata, pricing)
   assert.equal(inspected.entries[0].exportStatus, 'remark-only')
  assert.deepEqual(inspected.entries[0].targets.map((target) => target.key), ['remark'])
  assert.equal(inspected.entries[1].exportStatus, 'ready')
  const mismatch = { ...pricing, items: [{ ...pricing.items[0], originalCodeCellText: 'other' }, pricing.items[1]] }
  assert.equal((await inspectBoqPricedExport(blob, metadata, mismatch)).entries[0].exportStatus, 'conflict')
})

test('preserves advanced workbook parts while blocking changes to protected workbooks', async () => {
  const { workbook } = await fixture()
  workbook.getWorksheet('BOQ').addConditionalFormatting({ ref: 'A1:A2', rules: [{ type: 'expression', formulae: ['TRUE'], style: { font: { bold: true } } }] })
  const blob = new Blob([await workbook.xlsx.writeBuffer()])
  const inspected = await inspectBoqPricedExport(blob, metadata, pricing)
  assert.equal(inspected.readyCount, 2)
  assert.equal(pricedBoqFilename('Client: BOQ.xlsx'), 'Client- BOQ-Priced-BOQ.xlsx')
})

test('protection blocks export while otherwise unsupported-by-ExcelJS features remain exportable', async (t) => {
  const cases = [
    ['selected sheet protection', (book) => book.getWorksheet('BOQ').protect('secret'), /protected/i],
    ['unrelated sheet protection', (book) => book.getWorksheet('Notes').protect('secret'), /protected/i],
    ['merged target child', (book) => book.getWorksheet('BOQ').mergeCells('D2:E2'), /merged child/i],
    ['formula price target', (book) => { book.getWorksheet('BOQ').getCell('E2').value = { formula: 'C2*2', result: 10 } }, /formula/i],
  ]
  for (const [label, mutate, expected] of cases) {
    await t.test(label, async () => {
      const { workbook } = await fixture()
      mutate(workbook)
      const bytes = await workbook.xlsx.writeBuffer()
      const reloaded = new ExcelJS.Workbook()
      await reloaded.xlsx.load(bytes)
      const blob = new Blob([bytes])
      const before = new Uint8Array(await blob.arrayBuffer())
      const result = await inspectBoqPricedExport(blob, metadata, pricing)
      assert.equal(result.entries[0].exportStatus, label.includes('protection') ? 'conflict' : 'remark-only')
      assert.match(result.entries[0].exportIssues[0], expected)
      if (label.includes('protection')) {
        assert.equal(result.readyCount, 0)
        assert.equal(result.entries[1].exportStatus, 'conflict')
      } else {
        assert.equal(result.entries[1].exportStatus, 'ready')
      }
      assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), before)
    })
  }
})

test('qualified round-trip preserves hidden tabs, styles, widths, merges, and unrelated formula caches', async () => {
  const { workbook } = await fixture()
  workbook.getWorksheet('Notes').state = 'hidden'
  workbook.getWorksheet('Notes').getColumn(4).width = 27
  workbook.getWorksheet('Notes').mergeCells('A3:B3')
  workbook.getWorksheet('Notes').getCell('A3').value = 'Merged note'
  workbook.getWorksheet('Notes').getCell('C3').value = { formula: '1+2', result: 3 }
  workbook.getWorksheet('Notes').getCell('C3').numFmt = '0.00'
  const original = new Blob([await workbook.xlsx.writeBuffer()])
  const result = await buildBoqPricedWorkbook(original, metadata, pricing)
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(result.buffer)
  assert.equal(reloaded.getWorksheet('Notes').state, 'hidden')
  assert.equal(reloaded.getWorksheet('Notes').getColumn(4).width, 27)
  assert.ok(reloaded.getWorksheet('Notes').model.merges.includes('A3:B3'))
  assert.equal(reloaded.getWorksheet('Notes').getCell('C3').value.result, 3)
  assert.equal(reloaded.getWorksheet('Notes').getCell('C3').numFmt, '0.00')
})

test('patched archive retains unrelated OOXML parts and preserves target formatting and cell styles', async () => {
  const { workbook } = await fixture()
  const sourceSheet = workbook.getWorksheet('BOQ')
  sourceSheet.getCell('E2').numFmt = '$#,##0.000'
  sourceSheet.getCell('E2').font = { bold: true, color: { argb: 'FFFF0000' } }
  sourceSheet.getColumn(5).width = 31
  sourceSheet.getRow(2).height = 29
  const original = new Blob([await workbook.xlsx.writeBuffer()])
  const originalBytes = await original.arrayBuffer()
  const before = preflightXlsxArchive(originalBytes)
  const result = await buildBoqPricedWorkbook(original, metadata, pricing)
  const after = preflightXlsxArchive(result.buffer)
  const originalParts = new Map(before.entries.map((entry) => [entry.path, entry]))
  const resultParts = new Map(after.entries.map((entry) => [entry.path, entry]))
  assert.deepEqual([...resultParts.keys()].sort(), [...originalParts.keys()].sort())
  for (const [path, entry] of originalParts) {
    if (path === 'xl/worksheets/sheet1.xml') continue
    assert.deepEqual(await readXlsxEntry(result.buffer, resultParts.get(path), 32 * 1024 * 1024), await readXlsxEntry(originalBytes, entry, 32 * 1024 * 1024), `${path} should be byte-for-byte unchanged after decompression`)
  }
  const exported = new ExcelJS.Workbook()
  await exported.xlsx.load(result.buffer)
  const exportedSheet = exported.getWorksheet('BOQ')
  assert.equal(exportedSheet.getCell('E2').numFmt, '$#,##0.000')
  assert.equal(exportedSheet.getCell('E2').font.bold, true)
  assert.equal(exportedSheet.getCell('E2').font.color.argb, 'FFFF0000')
  assert.equal(exportedSheet.getColumn(5).width, 31)
  assert.equal(exportedSheet.getRow(2).height, 29)
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), new Uint8Array(originalBytes))
})

test('priced export handles excessive defined names without changing the original workbook metadata', async () => {
  const { workbook } = await fixture()
  for (let index = 0; index < 5001; index += 1) workbook.definedNames.add("'BOQ'!$A$1", `export_name_${index}`)
  const original = new Blob([await workbook.xlsx.writeBuffer()])
  const originalBytes = await original.arrayBuffer()
  const beforeArchive = preflightXlsxArchive(originalBytes)
  const beforeNames = await readXlsxEntry(originalBytes, beforeArchive.workbookXml, 16 * 1024 * 1024)

  const inspected = await inspectBoqPricedExport(original, metadata, pricing)
  assert.equal(inspected.readyCount, 2)
  const result = await buildBoqPricedWorkbook(original, metadata, pricing)
  const afterArchive = preflightXlsxArchive(result.buffer)
  const afterNames = await readXlsxEntry(result.buffer, afterArchive.workbookXml, 16 * 1024 * 1024)
  assert.deepEqual(afterNames, beforeNames)
  assert.deepEqual(new Uint8Array(await original.arrayBuffer()), new Uint8Array(originalBytes))
})

test('inserts absent mapped cells in column order and preserves the worksheet dimension', async () => {
  const { workbook } = await fixture()
  const sheet = workbook.getWorksheet('BOQ')
  sheet.getCell('E2').value = null
  sheet.getCell('F2').value = null
  sheet.getCell('G2').value = null
  const original = new Blob([await workbook.xlsx.writeBuffer()])
  const result = await buildBoqPricedWorkbook(original, metadata, pricing)
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(result.buffer)
  assert.equal(reloaded.getWorksheet('BOQ').getCell('E2').value, 153.85)
  assert.equal(reloaded.getWorksheet('BOQ').getCell('F2').value, 769.25)
  assert.equal(reloaded.getWorksheet('BOQ').getCell('G2').value, 'Updated note')
})

for (const column of ['Y', 'Z', 'AA', 'YZ', 'ZZ', 'XFD']) test(`export accepts valid ${column} mapping`, async () => {
  const { blob } = await fixture()
  const columns = { ...metadata.columns, rate: column }
  const result = await inspectBoqPricedExport(blob, { ...metadata, columns }, pricing)
  assert.equal(result.readyCount, 2, `${column} should be accepted`)
})

test('export rejects XFE and duplicate mapped columns', async () => {
  const { blob } = await fixture()
  await assert.rejects(inspectBoqPricedExport(blob, { ...metadata, columns: { ...metadata.columns, rate: 'XFE' } }, pricing), /mapping/i)
  await assert.rejects(inspectBoqPricedExport(blob, { ...metadata, columns: { ...metadata.columns, rate: 'A' } }, pricing), /mapping/i)
  await assert.rejects(inspectBoqPricedExport(blob, { ...metadata, columns: { ...metadata.columns, extra: 'H' } }, pricing), /mapping/i)
})

test('duplicate source coordinates and forged reference ownership fail closed', async () => {
  const { blob } = await fixture()
  const colliding = {
    ...metadata,
    references: [
      { ...metadata.references[0], worksheetIndex: 0, worksheetName: 'BOQ' },
      { ...metadata.references[1], sourceItemId: 'other', excelRow: 2, worksheetIndex: 0, worksheetName: 'BOQ' },
    ],
  }
  const collisionPricing = { ...pricing, items: [pricing.items[0], { ...pricing.items[1], sourceItemId: 'other', excelRow: 2 }] }
  await assert.rejects(inspectBoqPricedExport(blob, colliding, collisionPricing), /duplicate source coordinates/i)
})

test('forged worksheet ownership is rejected before export planning', async () => {
  const { blob } = await fixture()
  const forged = { ...metadata, references: metadata.references.map((reference) => ({ ...reference, worksheetIndex: 1, worksheetName: 'Notes' })) }
  await assert.rejects(inspectBoqPricedExport(blob, forged, pricing), /invalid ownership/i)
})

test('pricing item must match its own saved reference and source quantity must be finite numeric data', async () => {
  const { blob, workbook } = await fixture()
  const forged = { ...pricing, items: [{ ...pricing.items[0], excelRow: 3 }, pricing.items[1]] }
  const forgedPlan = await inspectBoqPricedExport(blob, metadata, forged)
  assert.equal(forgedPlan.entries[0].exportStatus, 'conflict')
  workbook.getWorksheet('BOQ').getCell('C2').value = '5'
  const textQty = new Blob([await workbook.xlsx.writeBuffer()])
  const invalidQtyPlan = await inspectBoqPricedExport(textQty, metadata, pricing)
  assert.equal(invalidQtyPlan.entries[0].exportStatus, 'conflict')
})

test('padded numeric source code remains exportable after XLSX serialization and reload', async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.getCell('A2').value = 12
  sheet.getCell('A2').numFmt = '0000'
  sheet.getCell('C2').value = 5
  const blob = new Blob([await workbook.xlsx.writeBuffer()])
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(await blob.arrayBuffer())
  const importPlan = buildBoqImportPlan({ workbook: reloaded, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'C', rate: 'E' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) })
  assert.equal(importPlan.references[0].originalCodeCellText, '0012')
  const paddedMetadata = {
    ...metadata,
    sheetNames: ['BOQ'],
    firstRow: 2,
    lastRow: 2,
    columns: { boqCode: 'A', description: null, boqQty: 'C', unit: null, rate: 'E', totalAmount: null, remark: null },
    references: [{ ...importPlan.references[0], workbookId: 'book' }],
  }
  const paddedPricing = { items: [{ ...pricing.items[0], ...paddedMetadata.references[0] }] }
  const result = await inspectBoqPricedExport(blob, paddedMetadata, paddedPricing)
  assert.equal(result.readyCount, 1)
})
