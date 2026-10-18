import test from 'node:test'
import assert from 'node:assert/strict'
import { reportClipboardMatrix, reportSelectionBounds } from './reportGrid.js'

test('report selection bounds resolve stable row and visible column keys', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const columns = [{ key: 'code' }, { key: 'description' }, { key: 'remark' }]
  const bounds = reportSelectionBounds({
    anchor: { rowId: 'c', columnKey: 'description' },
    extent: { rowId: 'a', columnKey: 'remark' },
  }, rows, columns)
  assert.deepEqual(bounds, { top: 0, bottom: 2, left: 1, right: 2 })
  assert.equal(reportSelectionBounds({ anchor: { rowId: 'removed', columnKey: 'code' }, extent: { rowId: 'b', columnKey: 'code' } }, rows, columns), null)
})

test('report clipboard matrix copies only the selected rectangle', () => {
  const rows = [{ code: 'A', note: 'a' }, { code: 'B', note: 'b' }]
  const columns = [{ key: 'code' }, { key: 'note' }]
  assert.deepEqual(reportClipboardMatrix(rows, columns, { top: 0, bottom: 1, left: 1, right: 1 }, (row, column) => row[column.key]), [['a'], ['b']])
})
