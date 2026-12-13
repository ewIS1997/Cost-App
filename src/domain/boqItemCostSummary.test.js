import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeBoqItemCosts } from './boqItemCostSummary.js'
import { hasNamedResource } from './resourceEligibility.js'

const row = (boqQty, rate, boqCode = 'CW-1') => ({
  id: `${boqCode}-${boqQty}-${rate}`, boqCode, resource: 'Resource', cqbi: 1,
  unit: 'item', cr: 1, rate, override: null, boqQty, remark: '',
})

test('unit cost divides summed row total costs by the largest quantity in the BQ item', () => {
  const summary = summarizeBoqItemCosts([
    row(50, 500), row(50, 500), row(50, 500), row(200, 125),
  ]).get('CW-1')
  assert.equal(summary.totalCost, 100000)
  assert.equal(summary.maxBoqQty, 200)
  assert.equal(summary.unitCost, 500)
})

test('does not divide by zero when the item has no nonzero BQ quantity', () => {
  assert.equal(summarizeBoqItemCosts([row(0, 10)]).get('CW-1').unitCost, null)
})

test('cost policy excludes unnamed costs but preserves quantity and default behavior', () => {
  const rows = [row(2, 100), { ...row(10, 50), resource: '' }]
  assert.equal(summarizeBoqItemCosts(rows).get('CW-1').totalCost, 700)
  const result = summarizeBoqItemCosts(rows, { includeCostRow: hasNamedResource }).get('CW-1')
  assert.equal(result.totalCost, 200)
  assert.equal(result.maxBoqQty, 10)
  assert.equal(result.unitCost, 20)
})

test('unnamed-only BOQ groups retain zero cost and existing denominator behavior', () => {
  for (const quantity of [2, 0, null]) {
    const result = summarizeBoqItemCosts([{ ...row(quantity, 10), resource: '  ' }], { includeCostRow: hasNamedResource }).get('CW-1')
    assert.equal(result.totalCost, 0)
    assert.equal(result.maxBoqQty, quantity)
    assert.equal(result.unitCost, quantity === 2 ? 0 : null)
  }
})
