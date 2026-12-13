import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCostSheetFilters, COST_SHEET_FILTER_COLUMNS, costSheetAvailableRows, costSheetFilterIsActive, getCostSheetFilterValue, normalizeCostSheetFilters, validateCostSheetFilter } from './costSheetFilters.js'

const rows = [
  { name: 'Fabrication Curtain Wall', unitCost: 12.5, totalCost: 125, totalQuantity: 10 },
  { name: 'Installation Curtain Wall', unitCost: null, totalCost: 50, totalQuantity: 0 },
  { name: 'Fabrication Doors', unitCost: 8, totalCost: 40, totalQuantity: 5 },
]

test('Fabrication columns include a numeric Total Quantity filter after resource name', () => {
  assert.deepEqual(COST_SHEET_FILTER_COLUMNS.fabrication.map(({ key }) => key), ['name', 'totalQuantity', 'unitCost', 'totalCost'])
  assert.deepEqual(COST_SHEET_FILTER_COLUMNS.fabrication[1], { key: 'totalQuantity', label: 'Total Quantity', numeric: true })
})

test('quantity bounds are inclusive, include zero, and combine with resource name', () => {
  assert.deepEqual(applyCostSheetFilters(rows, { totalQuantity: { min: 5, max: 10 } }).map(({ name }) => name), ['Fabrication Curtain Wall', 'Fabrication Doors'])
  assert.deepEqual(applyCostSheetFilters(rows, { totalQuantity: { min: 0, max: 0 } }).map(({ name }) => name), ['Installation Curtain Wall'])
  assert.deepEqual(applyCostSheetFilters(rows, { name: { search: 'doors' }, totalQuantity: { min: 5, max: 10 } }).map(({ name }) => name), ['Fabrication Doors'])
  assert.equal(applyCostSheetFilters([{ totalQuantity: 12.3456789 }, { totalQuantity: 12.345679 }], { totalQuantity: { min: 12.3456789, max: 12.3456789 } }).length, 1)
})

test('Cost Sheet filters combine case-insensitive name and inclusive numeric bounds', () => {
  const filters = { name: { search: 'FABRICATION' }, totalCost: { min: 40, max: 100 } }
  assert.deepEqual(applyCostSheetFilters(rows, filters).map((row) => row.name), ['Fabrication Doors'])
  assert.deepEqual(applyCostSheetFilters(rows, { unitCost: { min: 8, max: 12.5 } }).map((row) => row.name), ['Fabrication Curtain Wall', 'Fabrication Doors'])
})

test('numeric filters exclude missing values only when a numeric bound is active', () => {
  assert.deepEqual(applyCostSheetFilters(rows, { unitCost: { min: 1 } }).map((row) => row.name), ['Fabrication Curtain Wall', 'Fabrication Doors'])
  assert.deepEqual(applyCostSheetFilters(rows, { unitCost: {} }).map((row) => row.name), rows.map((row) => row.name))
})

test('filter validation rejects invalid bounds and reversed ranges', () => {
  assert.equal(validateCostSheetFilter({ min: 'x' }, true).valid, false)
  assert.equal(validateCostSheetFilter({ min: 12, max: 10 }, true).valid, false)
  assert.deepEqual(validateCostSheetFilter({ min: '2', max: '' }, true), {
    valid: true,
    value: { search: '', condition: '', conditionValue: '', conditionValue2: '', selected: null, min: 2, max: '' },
  })
})

test('selected values and advanced text/number conditions compose with inclusive ranges', () => {
  const byName = { name: { ...normalizeCostSheetFilters({ name: {} }).name, selected: ['Fabrication Doors'] } }
  assert.deepEqual(applyCostSheetFilters(rows, byName).map((row) => row.name), ['Fabrication Doors'])
  const numericConditions = { totalCost: { condition: 'between', conditionValue: '40', conditionValue2: '125', min: '40', max: '125', selected: null } }
  assert.deepEqual(applyCostSheetFilters(rows, numericConditions).map((row) => row.name), ['Fabrication Curtain Wall', 'Installation Curtain Wall', 'Fabrication Doors'])
  assert.deepEqual(applyCostSheetFilters(rows, { name: { condition: 'contains', conditionValue: 'doors' } }).map((row) => row.name), ['Fabrication Doors'])
})

test('empty value selection matches no rows and null numeric rows match only blank conditions', () => {
  assert.deepEqual(applyCostSheetFilters(rows, { name: { selected: [] } }), [])
  assert.deepEqual(applyCostSheetFilters(rows, { unitCost: { condition: 'isBlank' } }).map((row) => row.name), ['Installation Curtain Wall'])
  assert.deepEqual(applyCostSheetFilters(rows, { unitCost: { min: 0 } }).map((row) => row.name), ['Fabrication Curtain Wall', 'Fabrication Doors'])
})

test('filter value lists honor all other active columns and use raw numeric values', () => {
  const filters = { name: { search: 'fabrication' } }
  const available = costSheetAvailableRows(rows, filters, 'totalCost')
  assert.deepEqual(available.map((row) => row.name), ['Fabrication Curtain Wall', 'Fabrication Doors'])
  assert.equal(getCostSheetFilterValue({ totalCost: 12.3456789 }, 'totalCost'), 12.3456789)
  assert.deepEqual(applyCostSheetFilters([{ totalCost: 12.3456789 }, { totalCost: 12.345679 }], { totalCost: { min: 12.3456789, max: 12.3456789 } }).length, 1)
})

test('filter normalization ignores unknown columns and detects active filters', () => {
  assert.deepEqual(normalizeCostSheetFilters({ unsupported: { search: 'x' } }), {})
  assert.equal(costSheetFilterIsActive({ name: { search: 'door' } }), true)
  assert.equal(costSheetFilterIsActive({ name: { search: '  ' } }), false)
  assert.equal(costSheetFilterIsActive({ name: { selected: [] } }), true)
})
