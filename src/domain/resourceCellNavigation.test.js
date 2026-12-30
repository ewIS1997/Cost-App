import test from 'node:test'
import assert from 'node:assert/strict'
import { moveResourceCell, RESOURCE_CELL_COLUMNS } from './resourceCellNavigation.js'

test('moves through every displayed column in visible row order', () => {
  const visibleKeys = ['sorted-second', 'sorted-first']
  assert.deepEqual(RESOURCE_CELL_COLUMNS, ['resource', 'category', 'unit', 'boqQty', 'rate', 'resourceTotalCost', 'costPercentage', 'remark'])
  assert.deepEqual(moveResourceCell(visibleKeys, { key: 'sorted-second', column: 'category' }, 'ArrowRight'), { key: 'sorted-second', column: 'unit' })
  assert.deepEqual(moveResourceCell(visibleKeys, { key: 'sorted-second', column: 'remark' }, 'Tab'), { key: 'sorted-first', column: 'resource' })
  assert.equal(moveResourceCell(visibleKeys, { key: 'sorted-first', column: 'rate' }, 'ArrowDown'), null)
  assert.deepEqual(moveResourceCell(visibleKeys, { key: 'sorted-first', column: 'resource' }, 'Tab', true), { key: 'sorted-second', column: 'remark' })
  assert.deepEqual(moveResourceCell(visibleKeys, { key: 'sorted-first', column: 'rate' }, 'ArrowUp'), { key: 'sorted-second', column: 'rate' })
})

test('returns no movement at table boundaries or when the focused row is filtered out', () => {
  assert.equal(moveResourceCell(['a'], { key: 'a', column: 'remark' }, 'Tab'), null)
  assert.equal(moveResourceCell(['a'], { key: 'a', column: 'resource' }, 'ArrowLeft'), null)
  assert.equal(moveResourceCell(['a'], { key: 'hidden', column: 'category' }, 'ArrowDown'), null)
})
