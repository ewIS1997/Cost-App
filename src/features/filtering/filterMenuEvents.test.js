import test from 'node:test'
import assert from 'node:assert/strict'
import { focusFilterError, isFilterApplyKey } from './filterMenuEvents.js'

test('Enter applies only from popup-owned input and never interrupts native controls or composition', () => {
  const target = { closest: () => null }
  const root = { contains: (node) => node === target }
  assert.equal(isFilterApplyKey({ key: 'Enter', target }, root), true)
  for (const event of [
    { key: 'Enter', target, isComposing: true },
    { key: 'Enter', target, nativeEvent: { isComposing: true } },
    { key: 'Enter', target, keyCode: 229 },
    { key: 'ArrowLeft', target },
    { key: 'Enter', target: { closest: () => null } },
  ]) assert.equal(isFilterApplyKey(event, root), false)
  for (const tag of ['button', 'select', 'summary']) {
    const control = { closest: (selector) => selector.includes(tag) ? {} : null }
    assert.equal(isFilterApplyKey({ key: 'Enter', target: control }, { contains: () => true }), false)
  }
})

test('error focus opens Advanced and scrolls only the popup content', () => {
  const details = { open: false }
  const content = { scrollTop: 0, getBoundingClientRect: () => ({ top: 50, bottom: 150 }) }
  let focusOptions
  const field = {
    closest: () => details,
    focus: (options) => { focusOptions = options },
    getBoundingClientRect: () => ({ top: 200, bottom: 228 }),
  }
  focusFilterError({ querySelector: (selector) => selector === '.filter-menu-content' ? content : field })
  assert.equal(details.open, true)
  assert.deepEqual(focusOptions, { preventScroll: true })
  assert.equal(content.scrollTop, 86)
})
