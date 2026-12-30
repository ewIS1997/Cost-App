import test from 'node:test'
import assert from 'node:assert/strict'
import { addCostSheetGroupMember, reorderVisibleCostSheetRows } from '../../domain/costSheetPresentation.js'
import { costSheetGroupDropTarget, costSheetRowAtPoint } from './costSheetDropTarget.js'

const rows = [
  { rowId: 'group:g', rect: { left: 0, right: 400, top: 10, bottom: 60 } },
  { rowId: 'resource:a', rect: { left: 0, right: 400, top: 60, bottom: 110 } },
]
const zones = [{ rowId: 'group:g', rect: { left: 320, right: 390, top: 15, bottom: 55 } }]

test('dragging upward over a group row reorders unless dropped on its explicit merge zone', () => {
  assert.equal(costSheetGroupDropTarget({ x: 100, y: 35 }, zones), null)
  assert.equal(costSheetRowAtPoint({ x: 100, y: 35 }, rows, 'resource:a'), 'group:g')
  assert.equal(costSheetGroupDropTarget({ x: 350, y: 35 }, zones), 'group:g')
  assert.equal(costSheetGroupDropTarget({ x: 350, y: 58 }, zones), null)
})

test('drop detection does not use a stale or self-targeted pointer', () => {
  assert.equal(costSheetGroupDropTarget(null, zones), null)
  assert.equal(costSheetRowAtPoint(null, rows, 'resource:a'), null)
  assert.equal(costSheetRowAtPoint({ x: 100, y: 80 }, rows, 'resource:a'), null)
})

for (const table of ['material', 'fabrication']) {
  test(`${table} upward drop next to a group keeps membership and reorders the resource`, () => {
    const groupKey = table === 'material' ? 'materialGroups' : 'fabricationGroups'
    const orderKey = table === 'material' ? 'materialRowOrder' : 'fabricationRowOrder'
    const initial = { [groupKey]: [{ id: 'g', name: 'Group', memberKeys: ['a', 'b'] }], [orderKey]: ['group:g', 'resource:c'] }
    const point = { x: 100, y: 35 }
    const target = costSheetRowAtPoint(point, rows, 'resource:c')
    assert.equal(costSheetGroupDropTarget(point, zones), null)
    assert.deepEqual(reorderVisibleCostSheetRows(initial[orderKey], initial[orderKey], 'resource:c', target), ['resource:c', 'group:g'])
    assert.deepEqual(initial[groupKey][0].memberKeys, ['a', 'b'])
    const explicitGroupDrop = costSheetGroupDropTarget({ x: 350, y: 35 }, zones)
    const merged = addCostSheetGroupMember(initial, table, explicitGroupDrop.slice(6), 'c', ['a', 'b', 'c'], initial[orderKey])
    assert.deepEqual(merged[groupKey][0].memberKeys, ['a', 'b', 'c'])
  })
}
