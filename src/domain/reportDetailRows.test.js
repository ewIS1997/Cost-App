import test from 'node:test'
import assert from 'node:assert/strict'
import { createReportDetailRows } from './reportDetailRows.js'

const row = (id, boqCode, overrides = {}) => ({ id, boqCode, resource: `Resource ${id}`, cqbi: 1, cr: 1, rate: 10, override: null, boqQty: 2, unit: 'm', remark: '', ...overrides })
const sheet = (id, name, rows) => ({ id, name, data: { rows } })

test('projects worksheet and unassigned detail rows in order with unique IDs and derived values', () => {
  const sheets = [sheet('s1', 'First', [row('r1', 'a-1'), row('r2', 'a-2')])]
  const unassigned = [
    { id: 'u1', boqCode: 'u-1', rows: [row('r3', ''), row('r4', 'child')] },
    { id: 'u2', boqCode: 'u-2', rows: [row('r3', '')] },
  ]
  const result = createReportDetailRows(sheets, unassigned)
  assert.deepEqual(result.map(({ sheet: name, boqCode }) => [name, boqCode]), [
    ['First', 'A-1'], ['First', 'A-2'], ['Items needing a sheet', 'U-1'], ['Items needing a sheet', 'CHILD'], ['Items needing a sheet', 'U-2'],
  ])
  assert.equal(new Set(result.map(({ id }) => id)).size, result.length)
  assert.equal(result[0].derived.totalCost, 20)
})

test('honors all, unassigned, and individual worksheet scopes', () => {
  const sheets = [sheet('s1', 'First', [row('a', 'a')]), sheet('s2', 'Second', [row('b', 'b')])]
  const unassigned = [{ id: 'u1', boqCode: 'u', rows: [row('c', 'u')] }]
  assert.deepEqual(createReportDetailRows(sheets, unassigned, 'all').map(({ id }) => id), ['sheet:s1:a', 'sheet:s2:b', 'unassigned:u1:c'])
  assert.deepEqual(createReportDetailRows(sheets, unassigned, 'unassigned').map(({ id }) => id), ['unassigned:u1:c'])
  assert.deepEqual(createReportDetailRows(sheets, unassigned, 's2').map(({ id }) => id), ['sheet:s2:b'])
})

test('excludes unnamed detail in every scope without dropping named incomplete rows or mutating data', () => {
  const sheets = [sheet('s1', 'First', [row('a', 'a'), row('blank', 'a', { resource: '' }), row('incomplete', 'a', { rate: null })])]
  const unassigned = [{ id: 'u1', boqCode: 'u', rows: [row('u', ''), row('spaces', '', { resource: '\t ' })] }]
  const before = structuredClone({ sheets, unassigned })
  assert.deepEqual(createReportDetailRows(sheets, unassigned).map(({ id }) => id), ['sheet:s1:a', 'sheet:s1:incomplete', 'unassigned:u1:u'])
  assert.deepEqual(createReportDetailRows(sheets, unassigned, 's1').map(({ id }) => id), ['sheet:s1:a', 'sheet:s1:incomplete'])
  assert.deepEqual(createReportDetailRows(sheets, unassigned, 'unassigned').map(({ id }) => id), ['unassigned:u1:u'])
  assert.equal(createReportDetailRows(sheets)[1].derived.totalCost, null)
  assert.deepEqual({ sheets, unassigned }, before)
})
