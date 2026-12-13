import test from 'node:test'
import assert from 'node:assert/strict'
import { reportAllVisibleSelection, reportClipboardMatrix, reportJumpCell, reportJumpIndex, reportSelectAll, reportSelectionBounds, resolveReportCell } from './reportGrid.js'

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

test('Ctrl+A selects only shown rows and visible columns, with stable row identities', () => {
  const rows = [{ id: 'filtered-a' }, { id: 'filtered-c' }]
  const columns = [{ key: 'boqCode' }, { key: 'category' }]
  const selection = reportAllVisibleSelection(rows, columns)
  assert.deepEqual(selection, { anchor: { rowId: 'filtered-a', columnKey: 'boqCode' }, extent: { rowId: 'filtered-c', columnKey: 'category' } })
  assert.deepEqual(reportSelectionBounds(selection, rows, columns), { top: 0, bottom: 1, left: 0, right: 1 })
  assert.equal(reportAllVisibleSelection([], columns), null)
  assert.equal(reportAllVisibleSelection(rows, []), null)
  assert.deepEqual(resolveReportCell({ rowId: 'hidden', columnKey: 'boqCode' }, rows, columns), selection.anchor)
  assert.deepEqual(resolveReportCell(selection.extent, rows, columns), selection.extent)
})

test('Ctrl+A preserves the focused source cell as active while selecting every shown cell', () => {
  const rows = [{ id: 'filtered-a' }, { id: 'filtered-c' }]
  const columns = [{ key: 'boqCode' }, { key: 'category' }]
  const result = reportSelectAll(rows, columns, { rowId: 'filtered-c', columnKey: 'category' })
  assert.deepEqual(result, {
    selection: { anchor: { rowId: 'filtered-a', columnKey: 'boqCode' }, extent: { rowId: 'filtered-c', columnKey: 'category' } },
    activeCell: { rowId: 'filtered-c', columnKey: 'category' },
  })
  assert.deepEqual(reportSelectAll(rows, columns, { rowId: 'hidden-row', columnKey: 'category' }).activeCell, { rowId: 'filtered-a', columnKey: 'boqCode' })
})

test('Ctrl+Arrow finds the end of a populated run or the next value across blanks', () => {
  const values = ['A', 'B', '', '', 'C', 'D', '']
  assert.equal(reportJumpIndex(values, 0, 1), 1)
  assert.equal(reportJumpIndex(values, 1, 1), 4)
  assert.equal(reportJumpIndex(values, 4, 1), 5)
  assert.equal(reportJumpIndex(values, 4, -1), 1)
  assert.equal(reportJumpIndex(values, 6, -1), 5)
  assert.equal(reportJumpIndex(values, 6, 1), 6)
  const rows = values.map((value, index) => ({ id: `row-${index}`, first: value, second: index === 1 ? 'X' : '' }))
  const columns = [{ key: 'first' }, { key: 'second' }]
  assert.deepEqual(reportJumpCell(rows, columns, 0, 0, 'ArrowDown', (row, column) => row[column.key]), { rowIndex: 1, columnIndex: 0 })
  assert.deepEqual(reportJumpCell(rows, columns, 1, 0, 'ArrowRight', (row, column) => row[column.key]), { rowIndex: 1, columnIndex: 1 })
})
