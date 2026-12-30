import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { buildBoqImportPlan } from './boqImportPlan.js'
import { createBlankRow, createSheetRecord } from '../../domain/normalization.js'
import { NUMERIC_ABSOLUTE_LIMIT } from '../../domain/constants.js'
import { buildBoqSampleRows, columnLetterToNumber, getSelectedBoqWorksheet, normalizeBoqMapping, validateBoqRange } from './boqWorkbookParse.js'

function workbookFixture() {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Chosen')
  workbook.addWorksheet('Not chosen')
  sheet.addRow(['Code', 'Description', 'Qty', 'Unit', 'Rate', 'Amount', 'Remark'])
  sheet.addRow(['0012', 'Alpha', 0, 'm', 5, 0, 'first'])
  sheet.addRow([])
  sheet.addRow(['DUP', 'Same', 1.23456, 'ea', 7, 8, 'A'])
  sheet.addRow(['DUP', 'Same', { formula: '1+1', result: 2 }, 'ea', 9, 18, 'B'])
  sheet.addRow(['', '', 1])
  sheet.addRow(['NO-QTY'])
  sheet.addRow(['TEXT-QTY', '', '4'])
  return workbook
}

test('column letters, mapping and inclusive range validation are explicit', () => {
  assert.equal(columnLetterToNumber('aa'), 27)
  assert.throws(() => columnLetterToNumber('XFE'))
  assert.deepEqual(normalizeBoqMapping({ boqCode: 'a', boqQty: 'c' }).boqQty, 'C')
  assert.throws(() => normalizeBoqMapping({ boqCode: 'A', boqQty: 'A' }), /different Excel column/)
  assert.throws(() => validateBoqRange(2, 10002), /10,000/)
  assert.deepEqual(validateBoqRange(1048576, 1048576), { firstRow: 1048576, lastRow: 1048576 })
  assert.throws(() => validateBoqRange(1048577, 1048577), /Excel rows cannot extend/)
  assert.throws(() => validateBoqRange(1048576, 1048577), /Excel rows cannot extend/)
})

test('worksheet sample selection requires an explicit choice and reads numeric columns without creating cells', () => {
  const workbook = new ExcelJS.Workbook()
  const firstSheet = workbook.addWorksheet('First')
  const secondSheet = workbook.addWorksheet('Second')
  firstSheet.getCell('A2').value = 'FIRST'
  firstSheet.getCell('AA2').value = 'LATER COLUMN'
  secondSheet.getCell('A2').value = 'SECOND'
  const worksheets = [{ index: 0, name: 'First' }, { index: 1, name: 'Second' }]

  assert.equal(getSelectedBoqWorksheet(worksheets, ''), undefined)
  assert.equal(getSelectedBoqWorksheet(worksheets, '0'), worksheets[0])
  assert.equal(getSelectedBoqWorksheet(worksheets, '1'), worksheets[1])

  const beforeRows = firstSheet._rows.length
  const beforeCells = firstSheet.findCell(2, 2)
  const sample = buildBoqSampleRows(firstSheet, {
    firstRow: 2,
    lastRow: 3,
    columns: { boqCode: 'A', description: 'AA', unit: null },
  })
  assert.deepEqual(sample, [
    { row: 2, cells: [{ key: 'boqCode', column: 'A', text: 'FIRST' }, { key: 'description', column: 'AA', text: 'LATER COLUMN' }] },
    { row: 3, cells: [{ key: 'boqCode', column: 'A', text: '' }, { key: 'description', column: 'AA', text: '' }] },
  ])
  assert.equal(firstSheet._rows.length, beforeRows)
  assert.equal(firstSheet.findCell(2, 2), beforeCells)
  assert.equal(buildBoqSampleRows(secondSheet, { firstRow: 2, lastRow: 2, columns: { boqCode: 'A' } })[0].cells[0].text, 'SECOND')
})

test('worksheet sample skips invalid mappings and out-of-range row numbers safely', () => {
  const worksheet = new ExcelJS.Workbook().addWorksheet('Sparse')
  worksheet.getCell('A1').value = 'CODE'
  assert.equal(buildBoqSampleRows(worksheet, { firstRow: 1, lastRow: 1, columns: { boqCode: 'A', description: 'A??', unit: 'XFE' } })[0].cells[1].text, '')
  assert.deepEqual(buildBoqSampleRows(worksheet, { firstRow: 1048577, lastRow: 1048577, columns: { boqCode: 'A' } }), [])
  assert.deepEqual(buildBoqSampleRows(worksheet, { firstRow: 2, lastRow: 1, columns: { boqCode: 'A' } }), [])
})

test('plan retains duplicate identities, exact quantities, text IDs, and skipped reasons', () => {
  const workbook = workbookFixture()
  const targetSheet = createSheetRecord('project', 'Sheet 1', 0)
  const plan = buildBoqImportPlan({ workbook, worksheetIndex: 0, firstRow: 2, lastRow: 8, columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G' }, targetSheet })
  assert.equal(plan.examined, plan.imported + plan.skipped)
  assert.equal(plan.imported, 3)
  assert.equal(plan.skipped, 4)
  assert.equal(plan.rows[0].boqCode, '0012')
  assert.equal(plan.rows[0].boqQty, 0)
  assert.notEqual(plan.rows[1].sourceItemId, plan.rows[2].sourceItemId)
  assert.equal(plan.rows[1].boqQty, 1.23456)
  assert.equal(plan.rows[2].boqQty, 2)
  assert.equal(plan.rows[0].rate, null)
  assert.equal(plan.rows[0].unit, 'm')
  assert.equal(plan.reportItemText[plan.rows[0].sourceItemId].unit, 'm')
  assert.equal(plan.reportItemText[plan.rows[1].sourceItemId].unit, 'ea')
  assert.equal(plan.rows[0].override, null)
  assert.equal(plan.rows[0].resource, '')
  assert.equal(plan.reportItemText[plan.rows[1].sourceItemId].remark, 'A')
  assert.equal(plan.references[0].excelRow, 2)
  assert.deepEqual(plan.reasonCounts, { missingCode: 2, invalidQuantity: 3 })
})

test('non-replacement import plan retains unit-only rows while replacement intentionally clears them', () => {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('BOQ')
  worksheet.addRow(['Code', 'Quantity'])
  worksheet.addRow(['NEW-ITEM', 3])
  const targetSheet = createSheetRecord('project', 'Sheet 1', 0)
  const unitOnlyRow = { ...createBlankRow(), id: 'unit-only-row', unit: 'm²' }
  targetSheet.data.rows = [unitOnlyRow]
  const args = {
    workbook,
    worksheetIndex: 0,
    firstRow: 2,
    lastRow: 2,
    columns: { boqCode: 'A', boqQty: 'B' },
    targetSheet,
  }

  const appendPlan = buildBoqImportPlan(args)
  assert.equal(appendPlan.candidateSheet.data.rows.length, 2)
  assert.deepEqual(appendPlan.candidateSheet.data.rows[0], unitOnlyRow)

  const replacePlan = buildBoqImportPlan({ ...args, replace: true })
  assert.equal(replacePlan.candidateSheet.data.rows.length, 1)
  assert.equal(replacePlan.candidateSheet.data.rows[0].boqCode, 'NEW-ITEM')
})

test('explicit later-column Unit mapping is stored on the imported item; unmapped Unit stays empty', () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.getCell('A2').value = 'CODE'
  sheet.getCell('B2').value = 3
  sheet.getCell('AA2').value = { richText: [{ text: 'm' }, { text: '³' }] }
  const args = { workbook, worksheetIndex: 0, firstRow: 2, lastRow: 2, targetSheet: createSheetRecord('p', 'Sheet 1', 0) }
  const mapped = buildBoqImportPlan({ ...args, columns: { boqCode: 'A', boqQty: 'B', unit: 'AA' } })
  assert.equal(mapped.rows[0].unit, 'm³')
  assert.equal(mapped.candidateSheet.data.reportItemText[mapped.rows[0].sourceItemId].unit, 'm³')
  const unmapped = buildBoqImportPlan({ ...args, columns: { boqCode: 'A', boqQty: 'B' } })
  assert.equal(unmapped.candidateSheet.data.reportItemText[unmapped.rows[0].sourceItemId].unit, '')
})

test('optional text limit and ambiguous numeric code block the whole batch', () => {
  const workbook = workbookFixture()
  workbook.worksheets[0].getCell('B2').value = 'x'.repeat(1001)
  const args = { workbook, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'C', description: 'B' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) }
  assert.throws(() => buildBoqImportPlan(args), (error) => error.blockingErrors?.some((message) => message.includes('character limit')))
  workbook.worksheets[0].getCell('B2').value = 'ok'
  workbook.worksheets[0].getCell('A2').value = 12
  assert.throws(() => buildBoqImportPlan(args), (error) => error.blockingErrors?.some((message) => message.includes('ambiguous numeric BOQ Code')))
})

test('later-column mappings work and uncached formulas and numeric-looking text stay ineligible', () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Mapped')
  sheet.getCell('AA1').value = 'BOQ-X'
  sheet.getCell('AB1').value = 'Description'
  sheet.getCell('AC1').value = { formula: '4+1' }
  sheet.getCell('AA2').value = 'BOQ-Y'
  sheet.getCell('AC2').value = '5'
  const planArgs = { workbook, worksheetIndex: 0, firstRow: 1, lastRow: 2, columns: { boqCode: 'aa', description: 'AB', boqQty: 'AC', unit: null, rate: null, totalAmount: null, remark: null }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) }
  assert.throws(() => buildBoqImportPlan(planArgs), (error) => error.skipped === 2 && error.reasonCounts.invalidQuantity === 2)
})

test('formatted numeric code survives ExcelJS writeBuffer and reload with its padded fingerprint', async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.getCell('A2').value = 12
  sheet.getCell('A2').numFmt = '0000'
  sheet.getCell('B2').value = 7
  const buffer = await workbook.xlsx.writeBuffer()
  const loaded = new ExcelJS.Workbook()
  await loaded.xlsx.load(buffer)
  assert.equal(loaded.getWorksheet('BOQ').getCell('A2').text, '12') // ExcelJS does not apply the display number format to .text.
  const plan = buildBoqImportPlan({ workbook: loaded, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'B' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) })
  assert.equal(plan.references[0].originalCodeCellText, '0012')
})

test('rich-text BOQ code with numeric quantity is not classified as missing', () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.getCell('A2').value = { richText: [{ text: 'R-' }, { text: '12' }] }
  sheet.getCell('B2').value = 3
  const plan = buildBoqImportPlan({ workbook, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'B' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) })
  assert.equal(plan.imported, 1)
  assert.equal(plan.rows[0].boqCode, 'R-12')
})

test('blank rich-text codes are skipped and unsupported nonblank code blocks an eligible batch', () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.getCell('A2').value = { richText: [{ text: ' ' }, { text: '\t' }] }
  sheet.getCell('B2').value = 3
  const args = { workbook, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'B' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) }
  assert.throws(() => buildBoqImportPlan(args), (error) => error.reasonCounts?.missingCode === 1)
  sheet.getCell('A2').value = { formula: '"CODE"', result: 'CODE' }
  assert.throws(() => buildBoqImportPlan(args), (error) => error.blockingErrors?.some((message) => /A2/.test(message) && /Text and resave/.test(message)))
})

test('quantity above the application numeric limit is skipped as invalid', () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('BOQ')
  sheet.getCell('A2').value = 'VALID'
  sheet.getCell('B2').value = NUMERIC_ABSOLUTE_LIMIT + 1
  const args = { workbook, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'B' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) }
  assert.throws(() => buildBoqImportPlan(args), (error) => error.reasonCounts?.invalidQuantity === 1 && error.skipped === 1)
})

for (const [code, format] of [[12, '#,##0'], [12.5, '0000'], [Number.MAX_SAFE_INTEGER + 1, '0000']]) {
  test(`numeric code ${code} with format ${format} blocks ambiguous display after reload`, async () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('BOQ')
    sheet.getCell('A2').value = code
    sheet.getCell('A2').numFmt = format
    sheet.getCell('B2').value = 3
    const loaded = new ExcelJS.Workbook()
    await loaded.xlsx.load(await workbook.xlsx.writeBuffer())
    assert.throws(() => buildBoqImportPlan({ workbook: loaded, worksheetIndex: 0, firstRow: 2, lastRow: 2, columns: { boqCode: 'A', boqQty: 'B' }, targetSheet: createSheetRecord('p', 'Sheet 1', 0) }), (error) => error.blockingErrors?.some((message) => message.includes('A2') && /Text/.test(message)), `${code} formatted ${format}`)
  })
}
