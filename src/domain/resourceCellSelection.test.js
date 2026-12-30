import test from 'node:test'
import assert from 'node:assert/strict'
import { buildResourceTableClipboardText, resourceCellIsSelected, resourceCellValue, resourceSelectionBounds, summarizeResourceSelection } from './resourceCellSelection.js'

const resources = [
  { key: 'b', name: 'Bolt\t"large"', unit: '', quantity: 0, rate: 4.5, rateStatus: 'consistent', totalCost: 9, costPercentage: 25, blankRateLines: 0, incompleteQuantityLines: 0 },
  { key: 'a', name: 'Steel\nbar', unit: 'kg', quantity: 2, rate: null, rateStatus: 'multiple', totalCost: null, costPercentage: null, blankRateLines: 2, incompleteQuantityLines: 1 },
]
const categories = { b: 'fabrication' }
const definitions = []
const columns = [
  { key: 'resource', label: 'Resource' }, { key: 'category', label: 'Category' },
  { key: 'unit', label: 'Unit' }, { key: 'boqQty', label: 'Total Quantity' },
  { key: 'rate', label: 'Rate' }, { key: 'resourceTotalCost', label: 'Total Cost' },
  { key: 'costPercentage', label: 'Cost %' }, { key: 'remark', label: 'Status' },
]
const selection = (anchorKey, anchorColumn, extentKey, extentColumn) => ({
  anchor: { key: anchorKey, column: anchorColumn }, extent: { key: extentKey, column: extentColumn },
})

test('bounds use visible row and column order in either direction', () => {
  const visible = ['b', 'a']
  const bounds = resourceSelectionBounds(selection('a', 'remark', 'b', 'category'), visible)
  assert.deepEqual(bounds, { top: 0, bottom: 1, left: 1, right: 7 })
  assert.equal(resourceCellIsSelected(bounds, 1, 4), true)
  assert.equal(resourceCellIsSelected(bounds, 0, 0), false)
  assert.deepEqual(resourceSelectionBounds(selection('b', 'rate', 'b', 'rate'), visible), { top: 0, bottom: 0, left: 4, right: 4 })
  assert.equal(resourceSelectionBounds(selection('a', 'rate', 'b', 'rate'), ['b']), null)
  assert.equal(resourceSelectionBounds(selection('b', 'invalid', 'b', 'rate'), visible), null)
})

test('copies rectangle in visible order with spreadsheet escaping and sums only finite numeric values', () => {
  const bounds = resourceSelectionBounds(selection('a', 'remark', 'b', 'resource'), ['b', 'a'])
  const result = summarizeResourceSelection(bounds, resources, categories, definitions)
  assert.equal(result.count, 16)
  assert.equal(result.numericCount, 5)
  assert.equal(result.sum, 40.5)
  assert.equal(result.text, '"Bolt\t""large"""\tUncategorized\t\t0\t4.5\t9\t25%\tReady\r\n"Steel\nbar"\tUncategorized\tkg\t2\tMultiple rates\t\t\tMultiple rates; 2 missing; Qty partial')
  assert.equal(result.text.includes('!'), false)
})

test('text-only and missing values have no numeric sum; zero remains numeric', () => {
  const textBounds = resourceSelectionBounds(selection('b', 'resource', 'a', 'unit'), ['b', 'a'])
  const textOnly = summarizeResourceSelection(textBounds, resources, categories, definitions)
  assert.deepEqual({ count: textOnly.count, numericCount: textOnly.numericCount, sum: textOnly.sum }, { count: 6, numericCount: 0, sum: 0 })
  const zero = summarizeResourceSelection(resourceSelectionBounds(selection('b', 'boqQty', 'b', 'boqQty'), ['b', 'a']), resources, categories, definitions)
  assert.deepEqual({ count: zero.count, numericCount: zero.numericCount, sum: zero.sum, text: zero.text }, { count: 1, numericCount: 1, sum: 0, text: '0' })
  assert.deepEqual(summarizeResourceSelection(null, resources, categories, definitions), { count: 0, numericCount: 0, sum: 0, text: '' })
})

test('category uses project labels and incomplete or non-finite rates stay out of sum', () => {
  const item = { ...resources[0], name: 'Custom', unit: 'm', rateStatus: 'incomplete', rate: 3, totalCost: Infinity }
  const key = JSON.stringify(['custom', 'm'])
  const custom = [{ value: 'custom:abc', label: 'Custom supplies' }]
  assert.deepEqual(resourceCellValue(item, 'category', { [key]: 'custom:abc' }, custom), { text: 'Custom supplies', numeric: null })
  assert.deepEqual(resourceCellValue(item, 'rate', {}, []), { text: '', numeric: null })
  assert.deepEqual(resourceCellValue(item, 'resourceTotalCost', {}, []), { text: '', numeric: null })
  assert.deepEqual(resourceCellValue({ ...item, rateStatus: 'missing' }, 'rate', {}, []), { text: '', numeric: null })
})

test('full-table copy includes headings and only supplied visible rows in their sorted order', () => {
  const text = buildResourceTableClipboardText([resources[1], resources[0]], columns, categories, definitions)
  assert.equal(text, 'Resource\tCategory\tUnit\tTotal Quantity\tRate\tTotal Cost\tCost %\tStatus\r\n"Steel\nbar"\tUncategorized\tkg\t2\tMultiple rates\t\t\tMultiple rates; 2 missing; Qty partial\r\n"Bolt\t""large"""\tUncategorized\t\t0\t4.5\t9\t25%\tReady')
  assert.equal(text.includes('!'), false)
  assert.equal(buildResourceTableClipboardText([], columns, categories, definitions), 'Resource\tCategory\tUnit\tTotal Quantity\tRate\tTotal Cost\tCost %\tStatus')
})

test('filtered table copy uses project category labels and preserves ungrouped numeric values', () => {
  const key = JSON.stringify([resources[0].name.toLocaleLowerCase(), ''])
  const text = buildResourceTableClipboardText([{ ...resources[0], quantity: 12345.5 }], columns,
    { [key]: 'custom:abc' }, [{ value: 'custom:abc', label: 'Special materials' }])
  assert.equal(text.split('\r\n')[1], '"Bolt\t""large"""\tSpecial materials\t\t12345.5\t4.5\t9\t25%\tReady')
  assert.equal(text.includes('12,345'), false)
})
