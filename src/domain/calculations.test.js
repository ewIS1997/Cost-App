import test from 'node:test'
import assert from 'node:assert/strict'
import { getCost, getRowDerivedValues, getTotalCost } from './calculations.js'
import { COLUMN_DEFINITIONS, COLUMN_KEYS, EDITABLE_COLUMN_KEYS, RETIRED_COLUMN_KEYS } from './columns.js'

test('cost and total use calculated inputs regardless of legacy override values', () => {
  for (const override of [null, 0, 999, -10]) {
    const row = { cqbi: 2, cr: 1, rate: 10, boqQty: 3, override }
    assert.equal(getCost(row), 20)
    assert.equal(getTotalCost(row), 60)
    assert.deepEqual(getRowDerivedValues(row), { cost: 20, boqQty: 3, totalCost: 60 })
    assert.equal(getTotalCost({ ...row, rate: null }), null)
    assert.equal(getTotalCost({ ...row, rate: 0 }), 0)
    assert.equal(getTotalCost({ ...row, boqQty: null }), null)
  }
})

test('retiring columns preserves persisted indices, editable keys and visible column order', () => {
  assert.equal(COLUMN_KEYS.length, 12)
  assert.equal(EDITABLE_COLUMN_KEYS.length, 9)
  assert.deepEqual(RETIRED_COLUMN_KEYS, ['override', 'usedCost'])
  assert.equal(COLUMN_DEFINITIONS[7].key, 'override')
  assert.equal(COLUMN_DEFINITIONS[8].key, 'usedCost')
  assert.equal(COLUMN_DEFINITIONS[10].key, 'totalCost')
  assert.deepEqual(COLUMN_DEFINITIONS.filter((column) => !column.retired).map(({ key }) => key), [
    'boqCode', 'resource', 'cqbi', 'unit', 'cr', 'rate', 'cost', 'boqQty', 'totalCost', 'remark',
  ])
})
