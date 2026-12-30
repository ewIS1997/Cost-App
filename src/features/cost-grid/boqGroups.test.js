import assert from 'node:assert/strict'
import test from 'node:test'
import { changeGroups, projectGroups, selectHeaders, summarizeGroups } from './boqGroups.js'

const priced = { boqCode: 'A', resource: 'Concrete', unit: 'm³', cqbi: 1, cr: 2, rate: 5, boqQty: 10 }
const rows = [
  { ...priced, id: 'a' },
  { ...priced, id: 'b', sourceItemId: 'one', rate: null },
  { ...priced, id: 'c', sourceItemId: 'two', rate: 0 },
  { ...priced, id: 'd', rate: 3 },
  { id: 'blank', boqCode: '' },
]
const { groups, byRow } = summarizeGroups(rows, 'sheet')
const legacy = 'legacy:sheet:A'

test('split runs share a cost summary while same-code imported items stay independent', () => {
  assert.equal(groups.get(legacy).total, 160)
  assert.equal(groups.get(legacy).unitCost, 16)
  assert.equal(groups.get('import:one').incomplete, true)
  assert.equal(groups.get('import:two').incomplete, false)
  assert.deepEqual([...changeGroups('incomplete', new Set(), groups, [])], [legacy, 'import:two'])
})

test('collapsed items contribute one header and no editable rows; search reveals the whole matching item temporarily', () => {
  const saved = changeGroups('none', new Set(), groups, [])
  const view = projectGroups(rows, byRow, saved)
  assert.deepEqual(view.editable.map(row => row.id), ['blank'])
  assert.deepEqual(view.positions, [3])
  const found = projectGroups(rows, byRow, saved, [{ rowId: 'd' }])
  assert.deepEqual(found.editable.map(row => row.id), ['a', 'd', 'blank'])
  assert.deepEqual(found.positions, [0, 3, 4])
  assert.deepEqual(projectGroups(rows, byRow, saved), view)
})

test('range and toggle selection follow displayed order; focus keeps exactly one group expanded', () => {
  const { order } = projectGroups(rows, byRow, new Set())
  const range = selectHeaders(order, [], 'import:two', legacy, true, false)
  const selected = selectHeaders(order, range, legacy, 'import:one', false, true)
  assert.deepEqual(selected, [legacy, 'import:two'])
  const folded = changeGroups('collapse', new Set(), groups, selected)
  assert.deepEqual(projectGroups(rows, byRow, folded).editable.map(row => row.id), ['b', 'blank'])
  const focused = changeGroups('focus', folded, groups, [legacy])
  assert.deepEqual(projectGroups(rows, byRow, focused).editable.map(row => row.id), ['a', 'd', 'blank'])
})

test('missing quantities, consumption, resources or rates flag an item for review', () => {
  for (const change of [{ boqQty: null }, { resource: '' }, { cr: null }, { rate: null }, { cqbi: 0 }]) {
    assert.equal(summarizeGroups([{ ...priced, ...change }], 'sheet').groups.get(legacy).incomplete, true)
  }
})
