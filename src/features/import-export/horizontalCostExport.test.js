import assert from 'node:assert/strict'
import test from 'node:test'
import ExcelJS from 'exceljs'
import { summarizeProject } from '../../domain/projectSummary.js'
import { createHorizontalWorkbook } from './horizontalCostExport.js'
import { horizontalCostModel } from './horizontalCostExportModel.js'

const row = { boqCode: 'A', resource: 'Aluminum', unit: 'kg', cqbi: 2, cr: 1.5, boqQty: 10, rate: 15 }
const sheet = (id, rows) => ({ id, name: id, data: { rows } })

test('preserves direct costs across repeated codes, imported identities, mixed quantities and rate groups', () => {
  const sheets = [sheet('North', [row, { ...row, resource: ' aluminum ', boqQty: 5 }, { ...row, rate: 18 }]),
    sheet('South', [row, { ...row, sourceItemId: 'one' }, { ...row, sourceItemId: 'two', unit: 'm' }])]
  const unassigned = [{ id: 'other', boqCode: 'A', rows: [row] }]
  const original = structuredClone(sheets)
  const { items, resources } = horizontalCostModel({ unassignedItems: unassigned }, sheets)
  assert.equal(items.length, 5)
  assert.equal(resources.filter(resource => resource.name).length, 2)
  assert.equal(resources[0].rates.size, 2)
  assert.deepEqual(items[0].parts.get(resources[0].rates.get(15)).map(line => line.boqQty), [10, 5])
  let cost = 0
  for (const item of items) for (const [group, lines] of item.parts) {
    for (const line of lines) cost += group.rate * line.cqbi * line.cr * line.boqQty
  }
  assert.equal(cost, summarizeProject(sheets, unassigned).total)
  assert.deepEqual(sheets, original)
})

test('Excel round trip keeps shared rate references, incomplete inputs and resource totals', async () => {
  const book = await createHorizontalWorkbook({ name: 'Demo' }, [sheet('A', [row, { ...row, rate: null }]), sheet('B', [row, { ...row, cr: null }])])
  const loaded = await new ExcelJS.Workbook().xlsx.load(await book.xlsx.writeBuffer())
  assert.equal(loaded.worksheets.length, 1)
  const ws = loaded.worksheets[0]
  assert.equal(ws.getCell('I11').value, 15)
  for (const address of ['K13', 'K14', 'P14']) assert.match(ws.getCell(address).formula, /\$I\$11/)
  assert.equal(ws.getCell('S11').value, null)
  assert.match(ws.getCell('U13').formula, /\$S\$11/)
  assert.equal(ws.getCell('M14').value, 2)
  assert.equal(ws.getCell('N14').value, null)
  assert.equal(ws.getCell('J25').formula, 'SUM(J13:J24)')
  assert.match(ws.getCell('C29').formula, /G25:U25/)
  assert.equal(ws.getCell('B2').value, 'Detailed')
  assert.equal(ws.getCell('B2').dataValidation.type, 'list')
  assert.equal(ws.getColumn('H').outlineLevel, 1)
  assert.match(ws.getCell('Z24').formula, /\$X\$11/)
})

test('exposes different BOQ quantities for review and preserves fixed and percentage settings', async () => {
  const project = { name: 'Tender', costSheetAdjustments: { pricingVersion: 1, overheads: { mode: 'amount', value: 25 }, profit: { mode: 'percentage', value: 15 } } }
  const input = [sheet('A', [row, { ...row, boqQty: 5 }, { ...row, boqQty: null }])]
  const before = structuredClone({ project, input })
  const ws = (await createHorizontalWorkbook(project, input)).worksheets[0]
  assert.equal(ws.getCell('C6').value, 25)
  assert.equal(ws.getCell('B7').value, 0.15)
  assert.equal(ws.getCell('E34').value, 5)
  assert.equal(ws.getCell('E35').value, null)
  assert.match(ws.getCell('O13').formula, /\$E\$34/)
  assert.match(ws.getCell('T13').formula, /\$E\$35/)
  assert.deepEqual({ project, input }, before)
})

test('rejects empty and excessively wide worksheets before Excel allocation', () => {
  assert.throws(() => horizontalCostModel({}, [sheet('Empty', [{}])]), /no BOQ/)
  assert.throws(() => horizontalCostModel({}, [sheet('Wide', Array.from({ length: 3277 }, (_, rate) => ({ ...row, rate })))]), /size limit/)
})
