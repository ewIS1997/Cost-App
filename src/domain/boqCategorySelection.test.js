import test from 'node:test'
import assert from 'node:assert/strict'
import { costCategoryKeys, reportCategoryKeys } from './boqCategorySelection.js'

test('Cost Load targets only explicitly selected visible unique BOQ items', () => {
  const rows = [
    { id: 'a', boqCode: 'A' }, { id: 'b', boqCode: 'A' },
    { id: 'c', boqCode: 'B', sourceItemId: 'imported' }, { id: 'd', boqCode: 'D' },
  ]
  const options = { selectedIds: ['a', 'b', 'c', 'd'], visibleIds: ['a', 'b', 'c'], rows, sheetId: 's' }
  assert.deepEqual(costCategoryKeys(options), ['legacy:s:A', 'import:imported'])
  assert.deepEqual(costCategoryKeys({ ...options, clickedId: 'b' }), ['legacy:s:A', 'import:imported'])
  assert.deepEqual(costCategoryKeys({ ...options, clickedId: 'd' }), [])
  assert.deepEqual(costCategoryKeys({ ...options, selectedIds: ['a'], clickedId: 'c' }), ['import:imported'])
})

test('Reports targets only visible range rows, or just clicked row outside it', () => {
  const rows = [{ id: 'a', sheetId: 's', boqCode: 'A' }, { id: 'b', sheetId: 's', boqCode: 'B' }, { id: 'c', sheetId: 't', boqCode: 'C' }]
  const bounds = { top: 0, bottom: 1 }
  assert.deepEqual(reportCategoryKeys(rows, bounds), ['legacy:s:A', 'legacy:s:B'])
  assert.deepEqual(reportCategoryKeys(rows, bounds, 'b'), ['legacy:s:A', 'legacy:s:B'])
  assert.deepEqual(reportCategoryKeys(rows, bounds, 'c'), ['legacy:t:C'])
  assert.deepEqual(reportCategoryKeys(rows, bounds, 'missing'), [])
})
