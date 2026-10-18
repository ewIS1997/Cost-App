import test from 'node:test'
import assert from 'node:assert/strict'
import { countAssignedBoqItems, groupAssignedItems, itemKey, unassignedItemKey } from './boqItemIdentity.js'
import { createBlankRow } from './normalization.js'
import { summarizeProject } from './projectSummary.js'
import { createProjectSummaryRows as reportRows } from './reportRows.js'
import { validateRow, validateWorksheet } from './validation.js'
import { createSheetRecord } from './normalization.js'

test('item identity isolates imported duplicates and preserves legacy sheet/code grouping', () => {
  const first = { ...createBlankRow(), boqCode: 'dup', sourceItemId: 'source-a' }
  const second = { ...createBlankRow(), boqCode: 'DUP', sourceItemId: 'source-b' }
  const legacy = { ...createBlankRow(), boqCode: 'dup' }
  assert.notEqual(itemKey(first, 'sheet-1'), itemKey(second, 'sheet-1'))
  assert.deepEqual(groupAssignedItems([first, second, legacy], 'sheet-1').map((group) => group.rows.length), [1, 1, 1])
  assert.equal(unassignedItemKey({ id: 'unassigned-1' }), 'unassigned:unassigned-1')
  assert.throws(() => itemKey(legacy), /sheet ID is required/)
})

test('visible BOQ count separates imported duplicates and counts legacy groups once', () => {
  const importedA = { ...createBlankRow(), boqCode: 'DUP', sourceItemId: 'source-a' }
  const importedALine = { ...createBlankRow(), boqCode: 'DUP', sourceItemId: 'source-a' }
  const importedB = { ...createBlankRow(), boqCode: 'DUP', sourceItemId: 'source-b' }
  const legacy = { ...createBlankRow(), boqCode: 'dup' }
  const legacyLine = { ...createBlankRow(), boqCode: 'DUP' }
  const blank = createBlankRow()
  assert.equal(countAssignedBoqItems([importedA, importedALine, importedB, legacy, legacyLine, blank], 'sheet-1'), 3)
  assert.equal(countAssignedBoqItems([importedB, blank], 'sheet-1'), 1, 'filtered visible rows are counted independently')
})

test('duplicate imported codes produce separate report rows and retain independent text and cost', () => {
  const sheet = createSheetRecord('project-1', 'Sheet 1', 0)
  const a = { ...createBlankRow(), boqCode: 'DUP', sourceItemId: 'source-a', resource: 'A', cqbi: 1, cr: 1, rate: 10, boqQty: 2 }
  const b = { ...createBlankRow(), boqCode: 'DUP', sourceItemId: 'source-b', resource: 'B', cqbi: 1, cr: 1, rate: 20, boqQty: 3 }
  sheet.data.rows = [a, b]
  sheet.data.reportItemText = { 'source-a': { description: 'First', remark: 'Note A' }, 'source-b': { description: 'Second', remark: 'Note B' } }
  const rows = reportRows([sheet])
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((row) => [row.id, row.description, row.remark, row.unitCost, row.totalCost]), [
    ['import:source-a', 'First', 'Note A', 10, 20],
    ['import:source-b', 'Second', 'Note B', 20, 60],
  ])
  assert.equal(summarizeProject([sheet]).total, 80)
  assert.equal(summarizeProject([sheet]).boqItemCount, 2)
})

test('identity fields are narrowly validated and imported text rejects unknown fields', () => {
  const row = { ...createBlankRow(), sourceItemId: 'source-a' }
  assert.deepEqual(validateRow(row), [])
  assert.ok(validateRow({ ...row, sourceItemId: '' }).some((error) => error.includes('sourceItemId')))
  const sheet = createSheetRecord('project-1', 'Sheet 1', 0)
  sheet.data.reportItemText = { 'source-a': { description: 'ok', remark: '', unexpected: true } }
  assert.ok(validateWorksheet(sheet.data).some((error) => error.includes('invalid shape')))
})
