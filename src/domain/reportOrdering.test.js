import test from 'node:test'
import assert from 'node:assert/strict'
import { createVisibleReportSummaryRows, reportVisibleRowIds } from './reportOrdering.js'

const rows = [
  { id: 'a1', sheetId: 'A', boqCode: 'a01' },
  { id: 'z1', sheetId: 'A', boqCode: 'z01' },
  { id: 'b1', sheetId: 'A', boqCode: 'b01' },
  { id: 'b2', sheetId: 'B', boqCode: 'b01' },
  { id: 'a2', sheetId: 'B', boqCode: 'a01' },
]

test('report rows retain source order within sheet groups by default', () => {
  assert.deepEqual(reportVisibleRowIds(rows), ['a1', 'z1', 'b1', 'b2', 'a2'])
})

test('manual report sorting sorts within each sheet without changing sheet order', () => {
  assert.deepEqual(reportVisibleRowIds(rows, {}, { key: 'boqCode', direction: 'asc' }), ['a1', 'b1', 'z1', 'a2', 'b2'])
})

test('report filtering preserves the order of remaining rows', () => {
  assert.deepEqual(reportVisibleRowIds(rows, { boqCode: {
    search: 'b', condition: '', conditionValue: '', conditionValue2: '', selected: null,
  } }), ['b1', 'b2'])
})

test('visible summary projection returns latest filtered/sorted row objects', () => {
  const updatedRows = rows.map((row) => ({ ...row, description: `Updated ${row.id}` }))
  const visible = createVisibleReportSummaryRows(updatedRows, {}, { key: 'boqCode', direction: 'asc' })
  assert.deepEqual(visible.map((row) => row.id), ['a1', 'b1', 'z1', 'a2', 'b2'])
  assert.equal(visible[0].description, 'Updated a1')
})
