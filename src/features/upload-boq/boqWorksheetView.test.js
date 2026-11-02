import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveFilteredRows, rowMatchesColumnFilters } from './boqWorksheetView.js'

function worksheetWithValues(values) {
  return {
    rowCount: values.length,
    rows: new Map(values.map((value, index) => [index + 1, {
      cells: new Map([[1, { value }]]),
    }])),
  }
}

function betweenFilter(first, second) {
  return { 1: { selected: null, condition: 'between', conditionValue: first, conditionValue2: second, search: '' } }
}

test('Original BOQ between condition accepts reversed bounds and both endpoints', () => {
  const worksheet = worksheetWithValues([null, 1, 5, 10, 11])
  const normal = betweenFilter('1', '10')
  const reversed = betweenFilter('10', '1')

  assert.deepEqual(deriveFilteredRows({ worksheet, rowCount: 5, headerRow: 1, filters: normal }), [2, 3, 4])
  assert.deepEqual(deriveFilteredRows({ worksheet, rowCount: 5, headerRow: 1, filters: reversed }), [2, 3, 4])
  assert.equal(rowMatchesColumnFilters(worksheet, null, 3, reversed), true)
})

test('Original BOQ between condition rejects blank values and invalid bounds', () => {
  const worksheet = worksheetWithValues([null, 5])
  assert.equal(rowMatchesColumnFilters(worksheet, null, 1, betweenFilter('1', '10')), false)
  assert.deepEqual(deriveFilteredRows({ worksheet, rowCount: 2, headerRow: 2, filters: betweenFilter('invalid', '10') }), [])
})
