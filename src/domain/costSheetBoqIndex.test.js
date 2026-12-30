import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCostSheetBoqIndex, linkedBoqSummary } from './costSheetBoqIndex.js'
import { getProjectResourceKey } from './projectResources.js'
import { buildResourceBreakdown, copyResourceBreakdownText } from './costSheetResourceBreakdown.js'

const aluminium = { resource: 'Louver', unit: 'kg', sourceItemId: 'a', boqCode: 'LVR', boqQty: 500, cqbi: 1, cr: 12 }
const bracket = { ...aluminium, resource: 'Bracket', unit: 'No.' }
const key = (row) => getProjectResourceKey(row.resource, row.unit)
const sheet = (rows, id = 's', unit = 'm²') => ({ id, data: { rows, reportItemText: { a: { unit }, b: { unit: 'M2' } } } })

test('resource lines retain each consumption and worksheet while linked area is counted once', () => {
  const anchor = { ...bracket, cqbi: 2, cr: 0.75, rate: 25, remark: '=example' }
  const index = buildCostSheetBoqIndex({
    sheets: [sheet([aluminium, anchor]), sheet([{ ...anchor, cr: 1 }], 'other')],
    unassignedItems: [{ id: 'u', boqUnit: 'm', rows: [{ ...anchor, boqQty: 20 }] }],
  })
  const members = [key(anchor), key(aluminium)]
  const linked = linkedBoqSummary(members, index)
  const { rows, subtotals } = buildResourceBreakdown(members, index, linked)
  assert.deepEqual(subtotals, [{ unit: 'm²', quantity: 500 }, { unit: 'm', quantity: 20 }])
  assert.deepEqual(rows.map((r) => [r.worksheet, r.lineNumber, r.cqbi, r.cr, r.totalCost]), [
    ['s', 2, 2, 0.75, 18750], ['other', 1, 2, 1, 25000], ['s', 1, 1, 12, null], ['Unassigned', 1, 2, 0.75, 750],
  ])
  const text = copyResourceBreakdownText(rows)
  assert.ok(text.includes("\t'=example"))
  assert.equal(text.split('\r\n').length, 5)
})

test('missing metadata does not hide the original quantity or substitute resource units', () => {
  const line = { ...aluminium, sourceItemId: null }
  const index = buildCostSheetBoqIndex({ sheets: [sheet([line, bracket, { ...line, boqCode: '' }])] })
  const keys = [key(line)]
  const { rows, subtotals } = buildResourceBreakdown(keys, index, linkedBoqSummary(keys, index))
  assert.equal(rows.length, 2)
  assert.equal(rows[0].boqQty, 500)
  assert.equal(rows[0].boqUnit, undefined)
  assert.deepEqual(subtotals, [])
})

test('linked quantities count distinct identities, even with equal codes and quantities, across assigned and unassigned resources', () => {
  const index = buildCostSheetBoqIndex({
    sheets: [sheet([aluminium, aluminium, bracket]), sheet([bracket, { ...bracket, sourceItemId: 'b' }], 'other')],
    unassignedItems: [{ id: 'u', boqUnit: 'm²', rows: [{ ...aluminium, sourceItemId: null, boqQty: 250 }] }],
  })
  assert.equal(linkedBoqSummary([key(aluminium)], index).quantity, 750)
  assert.equal(linkedBoqSummary([key(bracket)], index).quantity, 1000)
  assert.equal(linkedBoqSummary([key(aluminium), key(bracket)], index).quantity, 1250)
})

test('legacy codes on separate sheets are distinct and resource units cannot substitute for BOQ units', () => {
  const legacy = { ...aluminium, sourceItemId: null }
  const index = buildCostSheetBoqIndex({ sheets: [sheet([legacy]), sheet([legacy], 'other')] })
  const scope = linkedBoqSummary([key(legacy)], index)
  assert.equal(scope.items.length, 2)
  assert.equal(scope.quantity, null)
  assert.equal(scope.issues[0].code, 'BOQ_UNIT_MISSING')
})

for (const [code, rows] of [
  ['BOQ_QUANTITY_CONFLICT', [aluminium, { ...bracket, boqQty: 600 }]],
  ['BOQ_QUANTITY_MISSING', [aluminium, { ...bracket, boqQty: null }]],
  ['BOQ_LINK_MISSING', [aluminium, { ...bracket, sourceItemId: null, boqCode: '' }]],
]) {
  test(`incomplete group scope never yields a partial quantity: ${code}`, () => {
    const index = buildCostSheetBoqIndex({ sheets: [sheet(rows)] })
    const result = linkedBoqSummary([key(aluminium), key(bracket)], index)
    assert.equal(result.quantity, null)
    assert.equal(result.issues[0].code, code)
  })
}

test('separate linked items with incompatible BOQ units cannot be summed', () => {
  const index = buildCostSheetBoqIndex({ sheets: [sheet([aluminium, { ...bracket, sourceItemId: 'b' }], 's', 'kg')] })
  const result = linkedBoqSummary([key(aluminium), key(bracket)], index)
  assert.equal(result.quantity, null)
  assert.equal(result.issues[0].code, 'BOQ_UNIT_MISMATCH')
})
