import test from 'node:test'
import assert from 'node:assert/strict'
import { createProjectSummaryRows } from './reportRows.js'

const row = (id, boqCode, boqQty, rate, extra = {}) => ({
  id, boqCode, resource: 'Resource', cqbi: 1, unit: 'item', cr: 1, rate,
  override: null, boqQty, remark: '', ...extra,
})
const sheet = (id, rows, position = 0) => ({ id, name: id, position, data: { rows } })

test('summary rows calculate item unit cost from its largest quantity and project percentage', () => {
  const rows = createProjectSummaryRows([sheet('A', [
    row('a1', 'CW-1', 50, 500),
    row('a2', 'CW-1', 50, 500),
    row('a3', 'CW-1', 50, 500),
    row('a4', 'CW-1', 200, 125),
  ])])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].unitCost, 500)
  assert.equal(rows[0].boqQty, 200)
  assert.equal(rows[0].totalCost, 100000)
  assert.equal(rows[0].percentage, 100)
  assert.equal('incompleteCount' in rows[0], false)
  assert.equal('resourceLineCount' in rows[0], false)
})

test('summary rows retain original BOQ order within each sheet', () => {
  const rows = createProjectSummaryRows([
    sheet('A', [row('a1', 'a01', 1, 1), row('z1', 'z01', 1, 1), row('b1', 'b01', 1, 1)]),
    sheet('B', [row('b2', 'b01', 1, 1), row('a2', 'a01', 1, 1)]),
  ])

  assert.deepEqual(rows.map(({ sheetId, boqCode }) => [sheetId, boqCode]), [
    ['A', 'A01'], ['A', 'Z01'], ['A', 'B01'], ['B', 'B01'], ['B', 'A01'],
  ])
})

test('summary Unit is shown only when all resource rows for a BQ item agree', () => {
  const rows = createProjectSummaryRows([sheet('A', [
    row('a1', 'CW-1', 50, 500, { unit: 'm2' }),
    row('a2', 'CW-1', 50, 500, { unit: ' M2 ' }),
    row('b1', 'CW-2', 1, 10, { unit: 'm' }),
    row('b2', 'CW-2', 1, 10, { unit: 'item' }),
  ])])
  assert.equal(rows.find((item) => item.boqCode === 'CW-1').unit, 'm2')
  assert.equal(rows.find((item) => item.boqCode === 'CW-2').unit, '')
})

test('repeated BQ codes remain separate per sheet and percentages use full project total', () => {
  const rows = createProjectSummaryRows([
    sheet('A', [row('a', 'CW-1', 2, 10)]),
    sheet('B', [row('b', 'CW-1', 4, 20)], 1),
  ])
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((item) => item.totalCost), [20, 80])
  assert.deepEqual(rows.map((item) => item.unitCost), [10, 20])
  assert.deepEqual(rows.map((item) => item.boqQty), [2, 4])
  assert.deepEqual(rows.map((item) => item.percentage), [20, 80])
})

test('unit cost and percentage are null for zero quantity and zero project total', () => {
  const zeroQuantity = createProjectSummaryRows([sheet('A', [row('a', 'CW-1', 0, 10)])])[0]
  assert.equal(zeroQuantity.unitCost, null)
  assert.equal(zeroQuantity.boqQty, 0)
  const zeroProjectTotal = createProjectSummaryRows([sheet('A', [row('a', 'CW-1', 2, 0)])])[0]
  assert.equal(zeroProjectTotal.totalCost, 0)
  assert.equal(zeroProjectTotal.percentage, null)
  const missingQuantity = createProjectSummaryRows([sheet('A', [row('a', 'CW-1', null, 10)])])[0]
  assert.equal(missingQuantity.boqQty, null)
})

test('summary rows use independent sheet-level BQ remarks, not resource remarks', () => {
  const rows = createProjectSummaryRows([sheet('A', [
    row('a1', 'CW-1', 2, 10, { remark: 'resource note' }),
    row('a2', 'CW-1', 2, 5, { remark: 'another resource note' }),
  ])])
  assert.equal(rows[0].remark, '')
  const withReportNote = createProjectSummaryRows([{
    ...sheet('A', [row('a1', 'CW-1', 2, 10, { remark: 'resource note' })]),
    data: { rows: [row('a1', 'CW-1', 2, 10, { remark: 'resource note' })], reportRemarks: { 'CW-1': 'Independent report note\nSecond line' } },
  }])
  assert.equal(withReportNote[0].remark, 'Independent report note\nSecond line')
})

test('an unassigned summary group can display its sheet-level report remark', () => {
  const rows = createProjectSummaryRows([{
    ...sheet('A', [row('uncoded', '', 2, 10)]),
    data: { rows: [row('uncoded', '', 2, 10)], reportRemarks: { '': 'Unassigned report note' } },
  }])
  assert.equal(rows[0].boqCode, '')
  assert.equal(rows[0].remark, 'Unassigned report note')
})

test('summary descriptions are independent per sheet and support unassigned groups', () => {
  const sheets = [
    { ...sheet('A', [row('a', 'CW-1', 2, 10, { resource: 'Supply' }), row('blank', '', 1, 2)]), data: { rows: [row('a', 'CW-1', 2, 10, { resource: 'Supply' }), row('blank', '', 1, 2)], reportDescriptions: { 'CW-1': 'First sheet', '': 'Unassigned item' } } },
    { ...sheet('B', [row('b', 'CW-1', 1, 5)]), data: { rows: [row('b', 'CW-1', 1, 5)], reportDescriptions: { 'CW-1': 'Second sheet' } } },
  ]
  const rows = createProjectSummaryRows(sheets)
  assert.deepEqual(rows.map((item) => item.description), ['First sheet', 'Unassigned item', 'Second sheet'])
})
