import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { createCostLoadWorkbook, parseCostLoadExcel } from './excelExchange.js'

const createRow = (boqCode, resource, values = {}) => ({
  id: `${boqCode}-${resource}`,
  boqCode,
  resource,
  cqbi: 1,
  unit: 'm²',
  cr: 2,
  rate: 10,
  override: null,
  boqQty: 3,
  remark: '',
  ...values,
})

const sourceSheet = {
  name: 'Level 1',
  data: {
    columnWidths: [128, 190, 100, 100, 90, 110, 120, 110, 125, 105, 145, 220],
    rows: [
      createRow(' A.01 ', 'Concrete', { cqbi: 0, rate: 0, boqQty: 0, remark: 'Zero values stay valid\nSecond remark line' }),
      createRow('a.01', 'Labour', { cqbi: 4, expressions: { cqbi: '2+2' } }),
      createRow('B.01', 'Steel', { override: 12.5 }),
      createRow('', 'Uncoded note'),
      createRow('A.01', 'Later item run'),
    ],
  },
}

function workbookFile(sheets) {
  const workbook = XLSX.utils.book_new()
  for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name)
  const result = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })
  const buffer = result instanceof ArrayBuffer ? result : result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength)
  return { size: buffer.byteLength, arrayBuffer: async () => buffer }
}

function displayedValue(cell) {
  // ExcelJS's value getter omits a cached result of 0; the underlying model retains it.
  return cell.type === ExcelJS.ValueType.Formula ? cell.model.result ?? '' : cell.value
}

test('exports report-aligned BQ summaries with their resources on one review worksheet', async () => {
  const sheet = { ...sourceSheet, id: 'sheet-1', data: {
    ...sourceSheet.data,
    reportDescriptions: { 'A.01': 'Foundation work', 'B.01': 'Steelwork' },
    reportRemarks: { 'A.01': 'Report remark\nSecond line' },
  } }
  const workbook = await createCostLoadWorkbook('Sample project', sheet, ExcelJS)
  const buffer = await workbook.xlsx.writeBuffer()
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(buffer)

  assert.equal(reloaded.worksheets.length, 1)
  const worksheet = reloaded.getWorksheet('Cost Load')
  assert.ok(worksheet)
  assert.deepEqual(worksheet.getRow(1).values.slice(1), [
    'BQ Code', 'BQ Item Description', 'Unit Price', 'Total Price', 'Remark', 'BOQ Quantity',
  ])
  assert.equal(worksheet.getCell('A2').value, 'A.01')
  assert.equal(worksheet.getCell('B2').value, 'Foundation work')
  assert.equal(displayedValue(worksheet.getCell('C2')), 100)
  assert.equal(displayedValue(worksheet.getCell('D2')), 300)
  assert.equal(worksheet.getCell('C2').value.formula, 'IF(AND(ISNUMBER(F2),F2<>0),D2/F2,"")')
  assert.equal(worksheet.getCell('D2').value.formula, 'SUM(G4:G6)')
  assert.equal(worksheet.getCell('E2').value, 'Report remark\nSecond line')
  assert.equal(worksheet.getCell('F2').value, 3)
  assert.deepEqual(worksheet.getRow(3).values.slice(1), [
    'Resource Name', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'Total Cost',
  ])
  assert.equal(worksheet.getCell('A4').value, 'Concrete')
  assert.equal(worksheet.getCell('B4').value, 0)
  assert.equal(worksheet.getCell('E4').value, 0)
  assert.equal(displayedValue(worksheet.getCell('F4')), 0)
  assert.equal(displayedValue(worksheet.getCell('G4')), 0)
  assert.equal(worksheet.getCell('B5').value.formula, '2+2')
  assert.equal(displayedValue(worksheet.getCell('B5')), 4)
  assert.equal(displayedValue(worksheet.getCell('G5')), 240)
  assert.equal(worksheet.getCell('A6').value, 'Later item run')
  assert.equal(worksheet.getCell('A8').value, 'BQ Code')
  assert.equal(worksheet.getCell('A9').value, 'B.01')
  assert.equal(worksheet.getCell('B9').value, 'Steelwork')
  assert.equal(displayedValue(worksheet.getCell('C9')), 20)
  assert.equal(displayedValue(worksheet.getCell('D9')), 60)
  assert.equal(worksheet.getCell('D9').value.formula, 'SUM(G11:G11)')
  assert.equal(displayedValue(worksheet.getCell('F11')), 20)
  assert.equal(displayedValue(worksheet.getCell('G11')), 60)
  assert.equal(worksheet.getCell('A14').value, 'Unassigned')
  assert.equal(worksheet.getCell('A16').value, 'Uncoded note')
  assert.equal(worksheet.getCell('A1').fill.fgColor.argb, 'FF17324D')
  assert.equal(worksheet.getCell('A1').font.bold, true)
  assert.equal(worksheet.getCell('A1').border.top.style, 'medium')
  assert.equal(worksheet.getCell('A2').border.left.style, 'medium')
  assert.equal(worksheet.getCell('F2').border.bottom.style, 'medium')
  assert.equal(worksheet.getCell('A3').fill.fgColor.argb, 'FF0D6B72')
  assert.equal(worksheet.getCell('A3').border.bottom.style, 'medium')
  assert.equal(worksheet.getCell('B4').fill.fgColor.argb, 'FFF0F7FB')
  for (const edge of ['top', 'bottom', 'left', 'right']) assert.equal(worksheet.getCell('B4').border[edge].style, 'thin')
  assert.equal(worksheet.getCell('F4').fill.fgColor.argb, 'FFE8F3F2')
  assert.equal(worksheet.getCell('F2').fill.fgColor.argb, 'FFF1F3F5')
  assert.equal(worksheet.getCell('A7').border?.bottom, undefined)
  assert.equal(worksheet.autoFilter, undefined)
  assert.notEqual(worksheet.views[0].state, 'frozen')
  assert.equal(worksheet.views[0].showGridLines, false)
  assert.equal(worksheet.getColumn(2).width, 36)
  assert.equal(worksheet.getColumn(8).hidden, true)
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  const roundTrip = await parseCostLoadExcel({ size: arrayBuffer.byteLength, arrayBuffer: async () => arrayBuffer })
  assert.equal(roundTrip.rows.length, 5)
  assert.ok(roundTrip.rows.every((row) => row.override === null))
  assert.equal(roundTrip.rows.reduce((sum, row) => sum + (row.cqbi * row.cr * row.rate * row.boqQty), 0), 420)
  assert.equal(roundTrip.rows.at(-1).boqCode, '')
})

test('Excel export serializes item images below resources without overlap', async () => {
  const rows=[createRow('CW-01','Frame'),createRow('CW-01','Glass'),createRow('CW-02','Fixings')]
  const sheet={id:'facade',name:'Facade',data:{...sourceSheet.data,rows}}
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTl8AAAAASUVORK5CYII=','base64')
  const attachments=[
    {id:'photo-1',boqCode:'CW-01',position:0,mimeType:'image/png',width:2000,height:100,blob:new Blob([png],{type:'image/png'})},
    {id:'photo-2',boqCode:'CW-01',position:1,mimeType:'image/png',width:2000,height:100,blob:new Blob([png],{type:'image/png'})},
  ]
  const workbook=await createCostLoadWorkbook('Facade project',sheet,ExcelJS,attachments)
  const buffer=await workbook.xlsx.writeBuffer()
  const reopened=new ExcelJS.Workbook()
  await reopened.xlsx.load(buffer)
  const worksheet=reopened.getWorksheet('Cost Load')
  assert.equal(worksheet.getCell('A5').value,'Glass')
  assert.equal(worksheet.getCell('A8').value,'BQ Code')
  assert.equal(worksheet.getCell('A9').value,'CW-02')
  assert.equal(worksheet.getImages().length,2)
  assert.equal(worksheet.getImages()[0].range.tl.nativeRow,5)
  assert.equal(worksheet.getImages()[1].range.tl.nativeRow,5)
  assert.ok(worksheet.getImages()[0].range.ext.width<=worksheet.columns.slice(0,4).reduce((sum,column)=>sum+(column.width??10)*7,0))
  assert.ok(worksheet.getImages()[1].range.tl.nativeCol>=4)
})

test('keeps separate imported identities, empty items, and unnamed cost-bearing resources', async () => {
  const sheet = { id: 'distinct', name: 'Same codes', data: { rows: [
    createRow('X', 'First', { sourceItemId: 'item-1', boqQty: 0 }),
    createRow('X', '', { sourceItemId: 'item-2', cqbi: null, cr: null, rate: null, unit: '', boqQty: 4 }),
    createRow('X', '', { sourceItemId: 'item-1', override: 7, boqQty: 0 }),
  ], reportItemText: { 'item-1': { description: 'First item', remark: 'One' }, 'item-2': { description: 'Second item', remark: 'Two' } } } }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS)
  const worksheet = workbook.getWorksheet('Cost Load')
  assert.equal(worksheet.getCell('B2').value, 'First item')
  assert.equal(worksheet.getCell('E2').value, 'One')
  assert.equal(worksheet.getCell('F2').value, 0)
  assert.equal(worksheet.getCell('A5').value, '')
  assert.equal(displayedValue(worksheet.getCell('G5')), 0)
  assert.equal(worksheet.getCell('B8').value, 'Second item')
  assert.equal(worksheet.getCell('E8').value, 'Two')
  assert.equal(worksheet.getCell('F8').value, 4)
  assert.equal(worksheet.getCell('A9').value, 'Resource Name')
  assert.equal(worksheet.getCell('A10').value, null)
})

test('Cost Load workbook keeps unnamed costs in cached totals and live formulas', async () => {
  const sheet = { id: 'unnamed', name: 'Unchanged worksheet costs', data: { rows: [
    createRow('A', 'Steel', { cqbi: 1, cr: 1, rate: 100, boqQty: 2 }),
    createRow('A', '', { cqbi: 1, cr: 1, rate: 50, boqQty: 2 }),
  ] } }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS)
  const worksheet = workbook.getWorksheet('Cost Load')
  assert.equal(displayedValue(worksheet.getCell('D2')), 300)
  assert.equal(displayedValue(worksheet.getCell('C2')), 150)
  assert.equal(worksheet.getCell('D2').value.formula, 'SUM(G4:G5)')
  assert.equal(displayedValue(worksheet.getCell('G5')), 100)
})

test('places a same-code image with its owning imported item, not the last matching code', async () => {
  const rows = [
    createRow('SAME', 'First', { id: 'owner-row', sourceItemId: 'first' }),
    createRow('SAME', 'Second', { id: 'other-row', sourceItemId: 'second' }),
  ]
  const sheet = { id: 'image-sheet', name: 'Images', data: { rows } }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTl8AAAAASUVORK5CYII=', 'base64')
  const attachment = { id: 'owned-image', boqCode: 'SAME', itemRowIds: ['owner-row'], position: 0,
    mimeType: 'image/png', width: 100, height: 100, blob: new Blob([png], { type: 'image/png' }) }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS, [attachment])
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer())
  const worksheet = reopened.getWorksheet('Cost Load')
  assert.equal(worksheet.getImages().length, 1)
  assert.equal(worksheet.getImages()[0].range.tl.nativeRow, 4)
  assert.equal(worksheet.getCell('A7').value, 'BQ Code')
  assert.equal(worksheet.getCell('A8').value, 'SAME')

  await assert.rejects(createCostLoadWorkbook('Project', sheet, ExcelJS, [{ ...attachment, itemRowIds: [] }]), /ambiguous image ownership/)
  await assert.rejects(createCostLoadWorkbook('Project', sheet, ExcelJS, [{ ...attachment, itemRowIds: ['owner-row', 'other-row'] }]), /ambiguous image ownership/)
})

test('resource costs and rates remain visibly precise while summary prices retain money formatting', async () => {
  const sheet = { id: 'precision', name: 'Precision', data: { rows: [
    createRow('P', 'Fractional', { rate: 0.004, cr: 1, boqQty: 2 }),
  ] } }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS)
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer())
  const worksheet = reopened.getWorksheet('Cost Load')
  assert.equal(worksheet.getCell('E4').value, 0.004)
  assert.equal(displayedValue(worksheet.getCell('F4')), 0.004)
  assert.equal(displayedValue(worksheet.getCell('G4')), 0.008)
  for (const column of ['E', 'F', 'G']) {
    assert.equal(worksheet.getCell(`${column}4`).numFmt, '#,##0.########;[Red]-#,##0.########;0')
  }
  assert.equal(worksheet.getCell('C2').numFmt, '#,##0.00;[Red]-#,##0.00;0.00')
})

test('live formulas preserve mixed resource quantities and blank inputs, ignoring legacy overrides', async () => {
  const sheet = { id: 'formulas', name: 'Formulas', data: { rows: [
    createRow('A', 'Overridden', { override: 0, boqQty: 5 }),
    createRow('A', 'Mixed quantity', { cqbi: 2, cr: 3, rate: 4, boqQty: 3 }),
    createRow('A', 'Unpriced', { rate: null, boqQty: 2 }),
    createRow('B', 'Zero quantity', { boqQty: 0 }),
    createRow('C', '', { cqbi: null, unit: '', cr: null, rate: null, boqQty: null }),
  ] } }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS)
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer())
  const worksheet = reopened.getWorksheet('Cost Load')
  assert.equal(worksheet.getColumn(8).hidden, true)
  assert.equal(worksheet.getCell('F2').value, 5)
  assert.equal(worksheet.getCell('H4').value, 5)
  assert.equal(worksheet.getCell('H5').value, 3)
  assert.equal(worksheet.getCell('H6').value, 2)
  assert.equal(worksheet.getCell('F4').value.formula, 'IF(COUNT(B4,D4,E4)=3,B4*D4*E4,"")')
  assert.equal(worksheet.getCell('G4').value.formula, 'IF(AND(ISNUMBER(F4),ISNUMBER(H4)),F4*H4,"")')
  assert.equal(displayedValue(worksheet.getCell('F4')), 20)
  assert.equal(displayedValue(worksheet.getCell('G4')), 100)
  assert.equal(displayedValue(worksheet.getCell('G5')), 72)
  assert.equal(worksheet.getCell('D2').value.formula, 'SUM(G4:G6)')
  assert.equal(displayedValue(worksheet.getCell('D2')), 172)
  assert.equal(displayedValue(worksheet.getCell('C2')), 34.4)
  for (const column of ['F', 'G']) assert.equal(displayedValue(worksheet.getCell(`${column}6`)), '')
  assert.equal(worksheet.getCell('H11').value, 0)
  assert.equal(displayedValue(worksheet.getCell('G11')), 0)
  assert.equal(displayedValue(worksheet.getCell('C9')), '')
  assert.equal(worksheet.getCell('D14').value.formula, 'SUM(0)')
  assert.equal(displayedValue(worksheet.getCell('D14')), 0)
  assert.equal(displayedValue(worksheet.getCell('C14')), '')
  assert.equal(worksheet.getCell('H15').value, null)
})

test('exports active numeric equations and ignores retired override equations', async () => {
  const sheet = { id: 'equations', name: 'Equations', data: { rows: [
    createRow('E', 'Calculated', { cqbi: 14, cr: 1250, rate: 500, override: 0, boqQty: 3,
      expressions: { cqbi: '2(3+4)', cr: '1,200+50', rate: '=1e3/2', override: '2-2', boqQty: '1+2' } }),
    createRow('E', 'Plain'),
  ] } }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS)
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer())
  const worksheet = reopened.getWorksheet('Cost Load')
  for (const [address, formula, result] of [
    ['B4', '2*(3+4)', 14], ['D4', '1200+50', 1250], ['E4', '1e3/2', 500], ['H4', '1+2', 3],
  ]) {
    const cell = worksheet.getCell(address)
    assert.equal(cell.value.formula, formula)
    assert.equal(cell.model.result, result)
  }
  assert.equal(worksheet.getColumn(8).hidden, true)
  assert.equal(displayedValue(worksheet.getCell('F4')), 8750000)
  assert.equal(displayedValue(worksheet.getCell('G4')), 26250000)
  assert.equal(displayedValue(worksheet.getCell('G5')), 60)
  assert.equal(displayedValue(worksheet.getCell('D2')), 26250060)
  assert.equal(worksheet.getCell('B5').value, 1)
  assert.equal(worksheet.getCell('D5').value, 2)
  assert.equal(worksheet.getCell('E5').value, 10)
  assert.equal(worksheet.getCell('H5').value, 3)

  const invalid = { ...sheet, data: { rows: [{ ...sheet.data.rows[0], cqbi: 15 }] } }
  await assert.rejects(createCostLoadWorkbook('Project', invalid, ExcelJS), /cqbi: stored equation does not match/)
  const unsafe = { ...sheet, data: { rows: [{ ...sheet.data.rows[0], expressions: { cqbi: 'SUM(1)' } }] } }
  await assert.rejects(createCostLoadWorkbook('Project', unsafe, ExcelJS), /cqbi: stored equation does not match/)
})

test('long multiline report text stays exact and gains bounded continuation rows before resources', async () => {
  const remark = Array.from({ length: 40 }, (_, index) => `Remark line ${index + 1}`.padEnd(24, '.')).join('\n')
  const sheet = { id: 'long-text', name: 'Text', data: {
    rows: [createRow('TEXT', 'Resource')], reportRemarks: { TEXT: remark },
  } }
  const workbook = await createCostLoadWorkbook('Project', sheet, ExcelJS)
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer())
  const worksheet = reopened.getWorksheet('Cost Load')
  assert.equal(worksheet.getCell('E2').value, remark)
  assert.equal(worksheet.getCell('D3').value, 'Remark continued')
  assert.equal(worksheet.getCell('A3').border.left.style, 'medium')
  assert.equal(worksheet.getCell('E3').border.bottom.style, 'medium')
  assert.ok(worksheet.getCell('E3').value.includes('Remark line 40'))
  assert.equal(worksheet.getCell('A4').value, 'Resource Name')
  assert.equal(worksheet.getCell('A5').value, 'Resource')
  assert.equal(worksheet.getCell('D2').value.formula, 'SUM(G5:G5)')
  assert.equal(worksheet.getCell('G5').value.formula, 'IF(AND(ISNUMBER(F5),ISNUMBER(H5)),F5*H5,"")')
  for (let row = 2; row <= 3; row += 1) assert.ok(worksheet.getRow(row).height <= 409)
})

test('uses a valid worksheet when an empty BOQ Template tab exists', async () => {
  const parsed = await parseCostLoadExcel(workbookFile([
    ['BOQ Template', [['Notes'], ['No BOQ data']]],
    ['Estimate', [['BOQ Code', 'Resource', 'Rate'], ['A-1', 'Concrete', 25]]],
  ]))
  assert.equal(parsed.sourceSheetName, 'Estimate')
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.rows[0].resource, 'Concrete')
})

test('legacy Override columns are ignored, including invalid and override-only values', async () => {
  const parsed = await parseCostLoadExcel(workbookFile([
    ['Estimate', [['BOQ Code', 'Resource', 'CQBI', 'CR', 'Rate', 'BOQ Qty', 'Override'],
      ['A', 'Concrete', 2, 1, 10, 3, 'not a number'],
      ['', '', null, null, null, null, 99]]],
  ]))
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.rows[0].override, null)
  assert.equal(parsed.rows[0].rate, 10)
})

test('prefers a valid BOQ Template and rejects a workbook with no supported sheet', async () => {
  const parsed = await parseCostLoadExcel(workbookFile([
    ['Other', [['BOQ Code', 'Resource'], ['B-1', 'Steel']]],
    ['BOQ Template', [['BOQ Code', 'Resource'], ['A-1', 'Concrete']]],
  ]))
  assert.equal(parsed.sourceSheetName, 'BOQ Template')
  await assert.rejects(parseCostLoadExcel(workbookFile([
    ['BOQ Template', [['Notes'], ['No BOQ data']]],
    ['Other', [['Description', 'Rate'], ['Steel', 25]]],
  ])), /supported BOQ Code header/)
})
