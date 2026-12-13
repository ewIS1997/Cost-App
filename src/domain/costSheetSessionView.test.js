import test from 'node:test'
import assert from 'node:assert/strict'
import { costSheetDisplayRows, emptyCostSheetSessionView, normalizeCostSheetSessionView, readCostSheetSessionView, reconcileCostSheetSelection, selectableCostSheetResourceKeys, writeCostSheetSessionView } from './costSheetSessionView.js'

function storageMock() {
  const values = new Map()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
}

const rows = [
  { key: 'a', rowId: 'resource:a', name: 'ACP Panel', totalCost: 0 },
  { key: 'b', rowId: 'resource:b', name: 'ACP Fastener', totalCost: 0.00001 },
  { key: 'c', rowId: 'resource:c', name: 'Other', totalCost: 50 },
  { key: 'group:g', rowId: 'group:g', name: 'ACP Group', totalCost: 4 },
]

test('hide-zero uses exact aggregate cost and screen filters never constrain print rows', () => {
  const filters = { name: { search: 'ACP' } }
  assert.deepEqual(costSheetDisplayRows(rows, filters, true).map((row) => row.key), ['b', 'group:g'])
  assert.deepEqual(costSheetDisplayRows(rows, {}, true).map((row) => row.key), ['b', 'c', 'group:g'])
  assert.equal(rows.reduce((sum, row) => sum + row.totalCost, 0), 54.00001)
  assert.equal(costSheetDisplayRows(rows, {}, false).length, 4)
})

test('select all filtered picks only visible ungrouped resource keys, not merged groups', () => {
  const presentation = { materialGroups: [{ id: 'x', memberKeys: ['b', 'c'] }] }
  assert.deepEqual(selectableCostSheetResourceKeys(rows, presentation.materialGroups), ['a'])
  assert.deepEqual(selectableCostSheetResourceKeys(costSheetDisplayRows(rows, { name: { search: 'ACP' } }, true), presentation.materialGroups), [])
  assert.deepEqual(reconcileCostSheetSelection(['a', 'b', 'c'], ['b']), ['b'])
})

test('session view round-trips per project and normalizes unknown columns and invalid ranges', () => {
  const storage = storageMock()
  const view = { hideZeroCost: true, filters: { material: { name: { search: 'ACP' }, totalCost: { min: '2', max: '4' }, unitCost: { min: 9 }, averageCost: { min: 9, max: 3 } }, fabrication: { name: { selected: ['Door'] } } } }
  writeCostSheetSessionView(storage, 'one', view)
  const restored = readCostSheetSessionView(storage, 'one')
  assert.equal(restored.hideZeroCost, true)
  assert.equal(restored.filters.material.name.search, 'ACP')
  assert.equal(restored.filters.material.totalCost.min, 2)
  assert.equal(restored.filters.material.unitCost, undefined)
  assert.equal(restored.filters.material.averageCost, undefined)
  assert.deepEqual(restored.filters.fabrication.name.selected, ['Door'])
  assert.deepEqual(readCostSheetSessionView(storage, 'two'), emptyCostSheetSessionView())
  const invalid = normalizeCostSheetSessionView({ filters: { material: { name: { condition: 'unsupported', selected: [42], extra: true } } } })
  assert.equal(invalid.filters.material.name.condition, '')
  assert.equal(invalid.filters.material.name.selected, null)
  assert.equal(invalid.filters.material.name.extra, undefined)
})

test('malformed and blocked session storage never prevent report use', () => {
  assert.deepEqual(normalizeCostSheetSessionView(null), emptyCostSheetSessionView())
  assert.deepEqual(readCostSheetSessionView({ getItem: () => '{' }, 'p'), emptyCostSheetSessionView())
  assert.doesNotThrow(() => writeCostSheetSessionView({ setItem: () => { throw Error('blocked') } }, 'p', emptyCostSheetSessionView()))
})
