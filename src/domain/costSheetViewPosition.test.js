import test from 'node:test'
import assert from 'node:assert/strict'
import { readCostSheetViewPosition, writeCostSheetViewPosition } from './costSheetViewPosition.js'

function storageMock() {
  const values = new Map()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
}

test('scroll position is stored per project and normalizes invalid fields', () => {
  const storage = storageMock()
  writeCostSheetViewPosition(storage, 'p1', { pageScrollY: 30, materialScrollTop: 10, materialScrollLeft: 50 })
  assert.deepEqual(readCostSheetViewPosition(storage, 'p1'), {
    pageScrollY: 30, materialScrollTop: 10, materialScrollLeft: 50,
    fabricationScrollTop: 0, fabricationScrollLeft: 0,
  })
  assert.deepEqual(readCostSheetViewPosition(storage, 'p2'), null)
})

test('malformed or unavailable session storage does not throw', () => {
  const storage = { getItem: () => '{', setItem: () => { throw new Error('blocked') } }
  assert.equal(readCostSheetViewPosition(storage, 'p1'), null)
  assert.doesNotThrow(() => writeCostSheetViewPosition(storage, 'p1', { pageScrollY: 2 }))
})
