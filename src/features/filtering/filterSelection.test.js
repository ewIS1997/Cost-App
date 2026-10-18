import assert from 'node:assert/strict'
import test from 'node:test'
import { buildAppliedSelection, filterValuesForColumn, selectionForSearch } from './filterSelection.js'

test('search selection starts with all matches and can represent blanks', () => {
  assert.deepEqual([...selectionForSearch(['Curtain Wall 18', 'Curtain Wall 19', 'Door', ''], 'curtain wall')], ['Curtain Wall 18', 'Curtain Wall 19'])
  assert.deepEqual([...selectionForSearch(['', 'Door'], 'blanks')], [''])
  assert.deepEqual([...selectionForSearch(Array.from({ length: 250 }, (_, index) => `Value ${index}`), 'value')], Array.from({ length: 250 }, (_, index) => `Value ${index}`))
})

test('searched values replace by default and add unions with existing values without duplicates', () => {
  const searched = new Set(['Curtain Wall 18'])
  assert.deepEqual(buildAppliedSelection(searched, ['Curtain Wall 19'], false), ['Curtain Wall 18'])
  assert.deepEqual(buildAppliedSelection(new Set(['Curtain Wall 18', 'Curtain Wall 19']), ['Curtain Wall 19'], true), ['Curtain Wall 18', 'Curtain Wall 19'])
  assert.deepEqual(buildAppliedSelection(searched, ['Hidden applied value'], true), ['Curtain Wall 18', 'Hidden applied value'])
})

test('available values honor other active columns, but ignore this column filter', () => {
  const rows = [
    { id: 'a', resource: 'Curtain Wall 18', unit: 'm²' },
    { id: 'b', resource: 'Curtain Wall 19', unit: 'm' },
    { id: 'c', resource: 'Door', unit: 'm²' },
  ]
  const filtered = filterValuesForColumn(rows, { resource: { selected: ['Door'] }, unit: { selected: ['m²'] } }, 'resource', (input, filters) => input.filter((row) => Object.entries(filters).every(([key, filter]) => filter.selected.includes(row[key]))).map((row) => row.id))
  assert.deepEqual(filtered.map((row) => row.resource), ['Curtain Wall 18', 'Door'])
  assert.equal(filterValuesForColumn(rows, { resource: { selected: ['Door'] } }, 'resource', () => []).length, 3)
})
