import test from 'node:test'
import assert from 'node:assert/strict'
import { positionAdvancedFilter } from './advancedFilterPosition.js'

test('advanced popup prefers right, then left, then overlap', () => {
  assert.equal(positionAdvancedFilter({ left: 20, right: 300 }, { left: 20, top: 150 }, 1200, 800, 250).placement, 'right')
  assert.equal(positionAdvancedFilter({ left: 700, right: 980 }, { left: 700, top: 150 }, 1000, 800, 250).placement, 'left')
  const mobile = positionAdvancedFilter({ left: 80, right: 360 }, { left: 90, top: 150 }, 375, 667, 250)
  assert.equal(mobile.placement, 'overlap')
  assert.equal(mobile.left, 87)
})

test('advanced popup clamps all edges even with offscreen anchors and tiny viewports', () => {
  for (const [width, height] of [[1440, 900], [375, 667], [800, 180], [12, 12], [0, 0]]) {
    for (const coordinate of [-1000, 0, 100, 2000]) {
      const position = positionAdvancedFilter({ left: coordinate, right: coordinate + 280 }, { left: coordinate, top: coordinate }, width, height, 1000)
      for (const key of ['left', 'top', 'width', 'maxHeight']) assert.ok(Number.isFinite(position[key]) && position[key] >= 0)
      assert.ok(position.left + position.width <= width)
      assert.ok(position.top + position.maxHeight <= height)
    }
  }
})

test('content expansion moves the popup upward without changing its anchor side', () => {
  const parent = { left: 20, right: 300 }
  const anchor = { left: 20, top: 650 }
  const short = positionAdvancedFilter(parent, anchor, 1200, 800, 100)
  const expanded = positionAdvancedFilter(parent, anchor, 1200, 800, 700)
  assert.equal(short.top, 650)
  assert.equal(expanded.top, 372)
  assert.equal(expanded.maxHeight, 420)
  assert.equal(expanded.placement, short.placement)
})
