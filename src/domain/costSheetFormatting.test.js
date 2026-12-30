import test from 'node:test'
import assert from 'node:assert/strict'
import { formatNumber } from './calculations.js'
import { formatCostSheetHalfNumber, roundCostSheetValueToHalf } from './costSheetFormatting.js'

test('Cost Sheet values round independently to the nearest half with ties toward positive infinity', () => {
  const cases = [
    [12.1, 12], [12.24, 12], [12.25, 12.5], [12.74, 12.5], [12.75, 13],
    [0.24, 0], [0.25, 0.5], [0, 0], [0.5, 0.5], [1, 1], [1.5, 1.5],
    [1.249999, 1], [1.250001, 1.5], [1.749999, 1.5], [1.750001, 2],
    [-1.25, -1], [-1.75, -1.5], [-1.26, -1.5], [-1.24, -1],
  ]
  for (const [input, expected] of cases) assert.equal(roundCostSheetValueToHalf(input), expected, String(input))
})

test('Cost Sheet rounding normalizes negative zero and preserves very large finite numbers', () => {
  for (const value of [-0, -0.1, -0.25]) assert.equal(Object.is(roundCostSheetValueToHalf(value), -0), false)
  for (const value of [Number.MAX_VALUE, -Number.MAX_VALUE]) assert.equal(roundCostSheetValueToHalf(value), value)
})

test('Cost Sheet formatting rejects missing, non-finite, and non-numeric inputs without coercion', () => {
  for (const value of [null, undefined, NaN, Infinity, -Infinity, '12.25', '', true, {}]) {
    assert.equal(roundCostSheetValueToHalf(value), null)
    assert.equal(formatCostSheetHalfNumber(value), '—')
  }
})

test('Cost Sheet formatting preserves grouping and half increments without trailing zeroes', () => {
  for (const useGrouping of [true, false, undefined]) {
    for (const [input, rounded] of [[1234.25, 1234.5], [1234.1, 1234], [0, 0]]) {
      assert.equal(formatCostSheetHalfNumber(input, { useGrouping }), formatNumber(rounded, { decimals: 1, useGrouping }))
    }
  }
  assert.equal(formatCostSheetHalfNumber(12.25, { decimals: 0 }), formatNumber(12.5, { decimals: 1 }))
})
