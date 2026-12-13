import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createFilterDomHarness } from './test-support/filterDomHarness.js'

test('advanced popup integration, shared and BOQ filters', async (t) => {
  const harness = await createFilterDomHarness()
  t.after(() => harness.close())
  const { React } = harness
  const { FilterMenu } = await harness.load('/src/features/filtering/FilterMenu.jsx')
  const { ColumnValueFilter } = await harness.load('/src/features/upload-boq/ColumnValueFilter.jsx')
  const triggerElement = document.getElementById('trigger')
  const popup = () => document.querySelector('.filter-advanced-popover')
  const advancedTrigger = () => document.querySelector('.filter-advanced-toggle')
  const button = (text, container = document) => [...container.querySelectorAll('button')].find((element) => element.textContent.trim() === text)
  let applied
  let closeCount
  const sharedProps = {
    column: { key: 'rate', label: 'Rate' }, rows: [{ rate: 10 }, { rate: 20 }], numeric: true,
    getValue: (row, key) => row[key], getAvailableRows: (rows) => rows,
    triggerElement, onApply: (value) => { applied = value }, onClear: () => {}, onSort: () => {}, onClose: () => { closeCount++ },
  }
  const boqProps = { label: 'Amount', values: ['10', '20', ''], triggerElement, onApply: sharedProps.onApply, onClear: sharedProps.onClear, onClose: sharedProps.onClose }
  try {
    for (const [name, Component, props] of [['shared', FilterMenu, sharedProps], ['BOQ', ColumnValueFilter, boqProps]]) {
      await t.test(`${name}: closed initially, draft retained, Done does not apply`, async () => {
        applied = null
        closeCount = 0
        const current = { condition: 'between', conditionValue: '10', conditionValue2: '20', selected: null }
        await harness.render(React.createElement(Component, { ...props, key: `${name}-draft`, currentFilter: current, current }))
        assert.equal(popup(), null)
        assert.match(advancedTrigger().textContent, /Active/)
        await harness.click(advancedTrigger())
        assert.equal(document.activeElement.tagName, 'SELECT')
        assert.equal(popup().getAttribute('role'), 'dialog')
        assert.equal(document.getElementById(popup().getAttribute('aria-labelledby')).textContent, 'Advanced Filter')
        assert.equal(popup().getAttribute('aria-modal'), null)
        await harness.input(popup().querySelector('[aria-label="Filter condition value"]'), '15')
        await harness.click(button('Done', popup()))
        assert.equal(popup(), null)
        assert.equal(applied, null)
        assert.equal(document.activeElement, advancedTrigger())
        await harness.click(advancedTrigger())
        assert.equal(popup().querySelector('[aria-label="Filter condition value"]').value, '15')
        await harness.key(document.activeElement, 'Escape')
        assert.equal(popup(), null)
        assert.equal(closeCount, 0)
        await harness.click(button('Apply'))
        assert.equal(applied.conditionValue, '15')
        assert.equal(applied.selected, null)
      })

      await t.test(`${name}: native keys, focus cycle, portals and dismissal`, async () => {
        applied = null
        closeCount = 0
        await harness.render(React.createElement(Component, { ...props, key: `${name}-keys` }))
        await harness.click(advancedTrigger())
        const select = popup().querySelector('select')
        assert.equal((await harness.key(select, 'Enter')).defaultPrevented, false)
        const input = popup().querySelector('input[type="search"]')
        await harness.key(input, 'Enter', { isComposing: true })
        assert.ok(popup())
        await harness.key(input, 'Enter', { keyCode: 229 })
        assert.ok(popup())
        const first = popup().querySelector('button')
        const last = button('Done', popup())
        first.focus()
        await harness.key(first, 'Tab', { shiftKey: true })
        assert.equal(document.activeElement, last)
        await harness.key(last, 'Tab')
        assert.equal(document.activeElement, first)
        await harness.click(select)
        assert.ok(popup())
        assert.equal(closeCount, 0)
        await harness.key(input, 'Enter')
        assert.equal(popup(), null)
        assert.equal(applied, null)
        await harness.click(advancedTrigger())
        await harness.click(advancedTrigger())
        assert.equal(popup(), null)
        await harness.click(advancedTrigger())
        await harness.click(document.querySelector('.filter-menu-content input[type="search"]'))
        assert.equal(popup(), null)
        assert.equal(closeCount, 0)
        await harness.click(advancedTrigger())
        await harness.click(popup().querySelector('[aria-label="Close advanced filter"]'))
        assert.equal(popup(), null)
        await harness.click(advancedTrigger())
        await harness.click(document.body)
        assert.equal(closeCount, 1)
      })

      await t.test(`${name}: invalid Apply opens advanced and repeated attempts refocus`, async () => {
        applied = null
        const current = { condition: 'between', conditionValue: '', conditionValue2: '', selected: null }
        await harness.render(React.createElement(Component, { ...props, key: `${name}-error`, current, currentFilter: current }))
        await harness.click(button('Apply'))
        assert.ok(popup())
        assert.equal(document.activeElement.getAttribute('aria-invalid'), 'true')
        await harness.click(button('Done', popup()))
        await harness.click(button('Apply'))
        assert.equal(document.activeElement.getAttribute('aria-invalid'), 'true')
        assert.equal(applied, null)
        await harness.input(popup().querySelector('[aria-label="Filter condition value"]'), '10')
        assert.equal(popup().querySelector('[role="alert"]'), null)
      })
    }

    await t.test('Cost Sheet validation opens bounds and preserves normalized payload', async () => {
      applied = null
      await harness.render(React.createElement(FilterMenu, { ...sharedProps, key: 'bounds', rangeBounds: true,
        currentFilter: { min: '20', max: '10', selected: null },
        validateDraft: (draft) => Number(draft.min) > Number(draft.max) ? { valid: false, error: 'Minimum must not exceed maximum.' } : { valid: true, value: { ...draft, min: Number(draft.min) } },
      }))
      await harness.click(button('Apply'))
      assert.equal(document.activeElement.getAttribute('aria-label'), 'Minimum inclusive value')
      await harness.input(document.activeElement, '5')
      await harness.click(button('Done', popup()))
      await harness.click(button('Apply'))
      assert.equal(applied.min, 5)
    })

    await t.test('shared search-mode Apply retains existing condition-clearing behavior', async () => {
      await harness.render(React.createElement(FilterMenu, { ...sharedProps, key: 'search', currentFilter: { condition: 'gt', conditionValue: '5', selected: null } }))
      await harness.input(document.querySelector('.filter-value-search input'), '10')
      await harness.click(button('Apply'))
      assert.equal(applied.condition, '')
      assert.deepEqual(applied.selected, ['10'])
    })

    await t.test('BOQ none selection is preserved, comma numbers remain valid', async () => {
      await harness.render(React.createElement(ColumnValueFilter, { ...boqProps, key: 'none', current: { selected: [], condition: 'equals', conditionValue: '1,000' } }))
      await harness.click(button('Apply'))
      assert.deepEqual(applied.selected, [])
      assert.equal(applied.conditionValue, '1,000')
    })

    await t.test('disconnected anchor closes advanced and unmount cleans observers and frames', async () => {
      await harness.click(advancedTrigger())
      advancedTrigger().remove()
      await harness.flush()
      assert.equal(popup(), null)
      await harness.render(null)
      assert.equal(harness.observers.size, 0)
      assert.equal(harness.frames.size, 0)
      const before = closeCount
      await harness.key(document.body, 'Escape')
      assert.equal(closeCount, before)
    })
  } finally { await harness.render(null) }
})

test('advanced animation respects reduced motion and uses only transform/opacity', async () => {
  const css = await readFile(new URL('../../styles/index.css', import.meta.url), 'utf8')
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.filter-advanced-popover-panel \{ animation: none;/)
  const animation = css.match(/@keyframes filter-advanced-pop \{([\s\S]*?)\n\}/)[1]
  const properties = [...animation.matchAll(/([\w-]+):/g)].map((match) => match[1])
  assert.ok(properties.every((property) => ['opacity', 'transform'].includes(property)))
})
