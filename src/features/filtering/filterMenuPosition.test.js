import test from 'node:test'
import assert from 'node:assert/strict'
import { FILTER_MENU_WIDTH, positionFilterMenu } from './filterMenuPosition.js'

test('off-screen filter triggers cannot position the popup outside the viewport', () => {
  const position = positionFilterMenu({ left: 460, top: -415, bottom: -391 }, 1707, 748)
  assert.equal(position.top, 8)
  assert.ok(position.maxHeight > 0)
})

test('filter popup stays above a low trigger and below a high trigger', () => {
  const high = positionFilterMenu({ left: 100, top: 100, bottom: 125 }, 1000, 800)
  const low = positionFilterMenu({ left: 100, top: 700, bottom: 725 }, 1000, 800)
  assert.ok(high.top >= 125)
  assert.ok(low.top + low.maxHeight < 700)
})

test('popup has the specified border-box width and clears viewport edges', () => {
  for (const rect of [
    { left: 0, top: 0, bottom: 24 },
    { left: 990, top: 0, bottom: 24 },
    { left: 990, top: 770, bottom: 794 },
    { left: -500, top: 100, bottom: 124 },
    { left: 1500, top: 100, bottom: 124 },
    { left: 100, top: -100, bottom: -76 },
    { left: 100, top: 1000, bottom: 1024 },
  ]) {
    const position = positionFilterMenu(rect, 1000, 800)
    assert.equal(position.width, FILTER_MENU_WIDTH)
    assert.ok(position.left >= 8)
    assert.ok(position.left + position.width <= 992)
    assert.ok(position.top >= 8)
    assert.ok(position.top + position.maxHeight <= 792)
    assert.ok(Object.values(position).every(Number.isFinite))
  }
})

test('narrow and short viewports never receive negative sizes or a forced minimum height', () => {
  for (const [width, height] of [[240, 320], [375, 180], [100, 60], [12, 12]]) {
    const position = positionFilterMenu({ left: 200, top: 90, bottom: 114 }, width, height)
    assert.ok(Object.values(position).every(Number.isFinite))
    assert.ok(position.width >= 0 && position.maxHeight >= 0)
    assert.ok(position.left >= 0 && position.top >= 0)
    assert.ok(position.left + position.width <= width)
    assert.ok(position.top + position.maxHeight <= height)
  }
})

test('measured menus sit directly above the trigger and expand within available space', () => {
  const rect = { left: 100, top: 700, bottom: 724 }
  const short = positionFilterMenu(rect, 1000, 800, { measuredHeight: 240 })
  const expanded = positionFilterMenu(rect, 1000, 800, { measuredHeight: 700 })
  assert.equal(short.top + 240, rect.top - 4)
  assert.equal(expanded.top + expanded.maxHeight, rect.top - 4)
  assert.equal(expanded.maxHeight, 480)
  assert.ok(expanded.top < short.top)
})
