import assert from 'node:assert/strict'
import test from 'node:test'
import ExcelJS from 'exceljs'
import { resourceKey } from '../../domain/resourcePricing.js'
import { readSourceCategories } from './compactCategories.js'
import { createCompactWorkbook } from './compactEstimate.js'

const line = { boqCode: '01', resource: 'Glass', unit: 'm²', rate: 20, cqbi: 1, cr: 1, boqQty: 10 }
const sheet = rows => ({ id: 'main', name: 'Main', data: { rows } })

test('merged client headings, original order, manual category overrides and unclassified items survive export', async () => {
  const client = new ExcelJS.Workbook().addWorksheet('Client')
  client.mergeCells('A1:F1')
  client.getCell('A1').value = 'Doors'
  client.addRows([['01', 'First door', 10], ['02', 'Second door', 10], ['', 'Subtotal'], ['', 'Curtain Walls'], ['01', 'Wall', 10], ['03', 'Move this', 10]])
  const sources = readSourceCategories(client, {
    columns: { boqCode: 'A', description: 'B', boqQty: 'C', unit: 'D', rate: 'E', totalAmount: 'F' },
    references: [2, 3, 6, 7].map(excelRow => ({ excelRow, sourceItemId: String(excelRow) })),
  })
  const project = { name: 'Demo', boqCategoryDefinitions: [{ id: 'd', name: 'Doors' }], boqCategoryAssignments: { 'import:7': 'd' } }
  const rows = ['7', '6', '3', '2'].map(sourceItemId => ({ ...line, sourceItemId, boqCode: client.getCell(`A${sourceItemId}`).text }))
  const book = await createCompactWorkbook(project, [sheet([...rows, { ...line, boqCode: 'Z' }])], sources)
  const ws = book.worksheets[0]
  assert.deepEqual([13, 14, 15, 16, 18, 19, 21, 22].map(r => ws.getCell(`A${r}`).text),
    ['Doors', '01', '02', '03', 'Curtain Walls', '01', 'Uncategorized', 'Z'])
  for (const r of [17, 20, 23]) assert.match(ws.getCell(`A${r}`).formula, /total extended cost/)
  assert.equal(ws.getRow(14).outlineLevel, 1)
  assert.equal(ws.getRow(17).outlineLevel, 0)
})

test('nested numbered headings survive specification notes; duplicate codes can be moved independently in the preview', async () => {
  const client = new ExcelJS.Workbook().addWorksheet('BOQ')
  client.addRows([['1', 'Entrance'], ['1.1', 'Doors'], ['A', 'First', 10], ['', 'Including handles and locks'], ['A', 'Second', 10], ['1.2', 'Screens'], ['B', 'Screen', 10]])
  const sources = readSourceCategories(client, {
    columns: { boqCode: 'A', description: 'B', boqQty: 'C' },
    references: [3, 5, 7].map(excelRow => ({ excelRow, sourceItemId: String(excelRow) })),
  })
  assert.deepEqual([...sources.values()].map(s => s.category), ['Entrance / Doors', 'Entrance / Doors', 'Entrance / Screens'])
  const rows = ['3', '5', '7'].map(sourceItemId => ({ ...line, sourceItemId }))
  const book = await createCompactWorkbook({ name: 'Demo' }, [sheet(rows)], sources, { overrides: new Map([['import:5', 'Entrance / Screens']]) })
  const ws = book.worksheets[0]
  assert.equal(ws.getCell('A16').value, 'Entrance / Screens')
  assert.equal(ws.getCell('A17').value, '01')
  assert.equal(ws.getCell('A18').value, '01')
  assert.equal(sources.get('5').category, 'Entrance / Doors')
})

test('unavailable external profit preserves the original tender snapshot and protected input access', async () => {
  const project = { name: 'No external', costSheetAdjustments: { pricingVersion: 1, externalProfit: { mode: 'amount', value: 100 } } }
  const book = await createCompactWorkbook(project, [sheet([line])], new Map(), { protect: true })
  const loaded = await new ExcelJS.Workbook().xlsx.load(await book.xlsx.writeBuffer())
  const ws = loaded.worksheets[0]
  assert.equal(ws.getCell('C8').value, 100)
  assert.doesNotMatch(ws.getCell('D8').formula, /IF\(C8=0,0,"Check"\)/)
  assert.equal(ws.getCell(`B${ws.rowCount - 1}`).value, 200)
  assert.equal(ws.getCell('G11').value, 20)
  assert.equal(ws.getCell('G11').protection.locked, false)
  assert.equal(ws.sheetProtection.sheet, true)
  assert.equal(ws.pageSetup.orientation, 'landscape')
  assert.equal(ws.columns.filter(c => c.hidden && ws.getCell(12, c.number).formula?.includes('Additional ')).length, 5)
})

test('compact layout combines rate groups, labor and external costs, retaining editable details in the saved file', async () => {
  const external = { ...line, resource: 'Outsourced' }
  const rows = [line, { ...line, rate: 30 }, external, { ...line, resource: 'Fabrication' }, { ...line, resource: 'Fabrication labor' }, { ...line, resource: 'Installation' }]
  const project = { name: 'Demo', resourcePricing: { external: { [resourceKey(external)]: true } } }
  const book = await createCompactWorkbook(project, [sheet(rows)])
  const loaded = await new ExcelJS.Workbook().xlsx.load(await book.xlsx.writeBuffer())
  const ws = loaded.worksheets[0]
  const visible = ws.columns.filter(column => !column.hidden)
  assert.deepEqual(visible.map(column => ws.getCell(12, column.number).text), ['BOQ Code', 'Description', 'Unit', 'BOQ Quantity', 'Fabrication', 'Installation', 'Glass', 'Wastage', 'Transportation', 'Overhead', 'External Work', 'Internal Profit', 'External Profit', 'Total Unit Price', 'Total Price'])
  assert.equal(ws.getColumn('F').outlineLevel, 1)
  assert.equal(ws.getCell('G14').value, 1)
  assert.match(ws.getCell('E15').formula, /SUMPRODUCT/)
})
