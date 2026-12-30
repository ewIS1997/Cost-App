import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeProject } from './projectSummary.js'
import { hasNamedResource } from './resourceEligibility.js'

const row = (id, values = {}) => ({ id, boqCode: '', resource: '', cqbi: null, unit: '', cr: null, rate: null, override: null, boqQty: null, remark: '', ...values })
const sheet = (id, rows, name = id) => ({ id, name, data: { rows } })

test('summarizes sheets independently and retains per-resource BOQ quantities', () => {
  const summary = summarizeProject([
    sheet('A', [
      row('a1', { boqCode: ' b.01 ', resource: 'Concrete', cqbi: 1, cr: 1, rate: 10, boqQty: 2 }),
      row('a2', { boqCode: 'B.01', resource: 'Labour', cqbi: 1, cr: 1, rate: 5, boqQty: 3 }),
    ]),
    sheet('B', [row('b1', { boqCode: 'B.01', resource: 'Other', cqbi: 1, cr: 1, rate: 4, boqQty: 1 })]),
  ])
  assert.equal(summary.total, 39)
  assert.equal(summary.boqItemCount, 2)
  assert.deepEqual(summary.sheets.map((item) => item.total), [35, 4])
  assert.equal(summary.sheets[0].boqGroups[0].total, 35)
})

test('counts each coded BOQ group per sheet and excludes uncoded resource groups', () => {
  const summary = summarizeProject([
    sheet('A', [
      row('a1', { boqCode: 'A.01', resource: 'Concrete' }),
      row('a2', { boqCode: 'A.01', resource: 'Labour' }),
      row('a3', { boqCode: 'A.02', resource: 'Steel' }),
      row('a4', { resource: 'Unassigned' }),
    ]),
    sheet('B', [row('b1', { boqCode: 'A.01', resource: 'Other' })]),
  ])

  assert.equal(summary.boqItemCount, 3)
  assert.deepEqual(summary.sheets.map((item) => item.boqGroups.length), [3, 1])
})

test('counts missing inputs once per incomplete line and treats zero as a valid input', () => {
  const summary = summarizeProject([sheet('A', [
    row('missing', { boqCode: 'A', resource: 'Unpriced', boqQty: 2 }),
    row('qty', { boqCode: 'B', resource: 'No quantity', cqbi: 1, cr: 1, rate: 2 }),
    row('zero', { boqCode: 'C', resource: 'Free item', cqbi: 1, cr: 1, rate: 0, override: 0, boqQty: 0 }),
    row('override', { boqCode: 'D', resource: 'Adjusted', override: 12, boqQty: 2 }),
  ])])
  assert.equal(summary.missingCostCount, 2)
  assert.equal(summary.missingQuantityCount, 1)
  assert.equal(summary.incompleteCount, 3)
  assert.equal(summary.total, 0)
})

test('ignores completely blank rows and includes unfiltered underlying rows', () => {
  const summary = summarizeProject([sheet('A', [
    row('blank'),
    row('hidden-by-grid-filter', { boqCode: 'X', resource: 'Included row', cqbi: 1, cr: 1, rate: 7, boqQty: 2 }),
    row('uncoded', { resource: 'Uncoded line', override: 3, boqQty: 1 }),
  ])])
  assert.equal(summary.rowCount, 2)
  assert.equal(summary.total, 14)
  assert.equal(summary.boqItemCount, 1)
  assert.equal(summary.sheets[0].boqGroups.at(-1).code, '')
})

test('returns a zero total for projects without populated estimate rows', () => {
  assert.deepEqual(summarizeProject([sheet('A', [row('blank')])]), {
    total: 0,
    sheetCount: 1,
    rowCount: 0,
    boqItemCount: 0,
    missingCostCount: 0,
    missingQuantityCount: 0,
    incompleteCount: 0,
    sheets: [{ id: 'A', name: 'A', total: 0, rowCount: 0, missingCostCount: 0, missingQuantityCount: 0, incompleteCount: 0, boqGroups: [] }],
  })
})

test('includes unassigned resource rows in project metrics without counting a synthetic sheet', () => {
  const unassigned = [{ id: 'u1', boqCode: 'U-1', rows: [
    { id: 'u-row', boqCode: 'U-1', resource: 'Stored resource', cqbi: 1, unit: 'item', cr: 1, rate: 10, override: null, boqQty: 3, remark: '' },
  ] }]
  const result = summarizeProject([sheet('A', [])], unassigned)
  assert.equal(result.total, 30)
  assert.equal(result.sheetCount, 1)
  assert.equal(result.rowCount, 1)
  assert.equal(result.boqItemCount, 1)
  assert.equal(result.unassigned.total, 30)
  assert.equal(result.unassigned.rowCount, 1)
})

test('cost-only policy preserves unnamed BOQ groups, counts and diagnostics in both locations', () => {
  const sheets = [sheet('A', [
    row('blank-cost', { boqCode: 'A', resource: '', cqbi: 1, cr: 1, rate: 10, override: 99, boqQty: 2 }),
    row('blank-incomplete', { boqCode: 'B', remark: 'Retain this item' }),
  ])]
  const unassigned = [{ id: 'u1', boqCode: 'U', rows: [
    row('blank-u', { boqCode: 'U', resource: '   ', cqbi: 1, cr: 1, rate: 5, override: 99, boqQty: 2 }),
  ] }]
  const original = summarizeProject(sheets, unassigned)
  const result = summarizeProject(sheets, unassigned, { includeCostRow: hasNamedResource })
  assert.equal(original.total, 30)
  assert.equal(result.total, 0)
  assert.equal(result.sheets[0].total, 0)
  assert.equal(result.unassigned.total, 0)
  for (const key of ['rowCount', 'boqItemCount', 'missingCostCount', 'missingQuantityCount', 'incompleteCount']) {
    assert.equal(result[key], original[key], key)
  }
  assert.deepEqual(result.sheets[0].boqGroups.map(({ code, total }) => [code, total]), [['A', 0], ['B', 0]])
  assert.deepEqual(result.unassigned.boqGroups.map(({ code, total }) => [code, total]), [['U', 0]])
})
