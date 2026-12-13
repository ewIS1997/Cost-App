import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlankWorksheet } from './normalization.js'
import { validateWorksheet } from './validation.js'
import { isSheetTabColor, SHEET_TAB_COLORS, sheetTabColorStyle } from './sheetTabColor.js'

test('tab colors are optional and accept only full hex colors', () => {
  for (const color of [undefined, null, '#123456', '#ABCDEF']) {
    assert.deepEqual(validateWorksheet({ ...createBlankWorksheet(), tabColor: color }), [])
  }
  for (const color of ['', '#fff', 'red', 'url(example)', 123]) {
    assert.equal(isSheetTabColor(color), false)
    assert.ok(validateWorksheet({ ...createBlankWorksheet(), tabColor: color }).some((error) => error.includes('tab color')))
    assert.equal(sheetTabColorStyle(color), undefined)
  }
})

test('tab foreground chooses readable black or white for presets and custom colors', () => {
  assert.equal(sheetTabColorStyle('#000000')['--sheet-tab-ink'], '#ffffff')
  assert.equal(sheetTabColorStyle('#ffffff')['--sheet-tab-ink'], '#000000')
  for (const { value } of SHEET_TAB_COLORS) {
    assert.equal(isSheetTabColor(value), true)
    const style = sheetTabColorStyle(value)
    assert.equal(style['--sheet-tab-color'], value)
    assert.ok(['#000000', '#ffffff'].includes(style['--sheet-tab-ink']))
  }
})
