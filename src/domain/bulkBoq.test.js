import test from 'node:test'
import assert from 'node:assert/strict'
import { appendBulkRemark, insertBoqRows } from './bulkBoq.js'
import { costCategoryKeys } from './boqCategorySelection.js'

function fixture() {
  const rows = [
    { id: '1', boqCode: 'A', remark: 'Row note' },
    { id: '2', boqCode: 'A', sourceItemId: 'import1', boqQty: 3 },
    { id: '3', boqCode: 'A', sourceItemId: 'import2' },
    { id: '4', boqCode: 'A', boqQty: 5, resource: 'Labour', rate: 50 },
    { id: '5', boqCode: 'A', boqQty: 5, resource: 'Steel', rate: 40 },
  ]
  const keys = costCategoryKeys({ rows, sheetId: 's', selectedIds: ['1','2','4'], visibleIds: rows.map(row => row.id) })
  return { keys, draft: { rows, reportRemarks: { A: 'Existing' }, reportItemText: { import1: { description: 'First', remark: 'Other' } } } }
}

test('append once per item without mixing row remarks or imported items with identical codes', () => {
  const { draft, keys } = fixture()
  appendBulkRemark(draft, 's', keys, 'New')
  assert.deepEqual(draft.reportRemarks, { A: 'Existing\nNew' })
  assert.deepEqual(draft.reportItemText, { import1: { description: 'First', remark: 'Other\nNew' } })
  assert.equal(draft.rows[0].remark, 'Row note')
})

test('blank rows follow the final row of each distinct selected item, even when unselected', () => {
  const { draft, keys } = fixture()
  const added = insertBoqRows(draft, 's', keys)
  assert.deepEqual(draft.rows.map(row => added.includes(row.id) ? 'new' : row.id), ['1','2','new','3','4','5','new'])
  assert.equal(draft.rows[2].sourceItemId, 'import1')
  assert.equal(draft.rows[2].boqQty, 3)
  assert.equal(draft.rows[6].boqQty, 5)
  assert.equal(draft.rows[6].resource, '')
  assert.equal(draft.rows[6].rate, null)
})
