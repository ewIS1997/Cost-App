import test from 'node:test'
import assert from 'node:assert/strict'
import { planReportTablePaste, REPORT_EDITABLE_KEYS } from './reportTableEdit.js'

const columns = ['sheetNumber', 'description', 'rate', 'remark'].map((key) => ({ key, label: key }))
const rows = [{ id: 'a', description: '', remark: '' }, { id: 'b', description: '', remark: '' }]

test('only Description and Remark are editable in the Report', () => {
  assert.deepEqual([...REPORT_EDITABLE_KEYS], ['description', 'remark'])
})

test('plans multiline Description paste against existing stable row IDs', () => {
  assert.deepEqual(planReportTablePaste({ matrix: [['first'], ['second']], rows, columns, startRow: 0, startColumn: 1 }), [
    { rowId: 'a', columnKey: 'description', value: 'first' },
    { rowId: 'b', columnKey: 'description', value: 'second' },
  ])
})

test('plans Remark paste and preserves newline text inside cells', () => {
  assert.deepEqual(planReportTablePaste({ matrix: [['line 1\nline 2']], rows, columns, startRow: 1, startColumn: 3 }), [
    { rowId: 'b', columnKey: 'remark', value: 'line 1\nline 2' },
  ])
})

test('rejects read-only or mixed-range paste before producing any edits', () => {
  assert.throws(() => planReportTablePaste({ matrix: [['x']], rows, columns, startRow: 0, startColumn: 0 }), /read-only/)
  assert.throws(() => planReportTablePaste({ matrix: [['x', 'y']], rows, columns, startRow: 0, startColumn: 1 }), /read-only/)
})

test('rejects overflow and over-limit text without producing edits', () => {
  assert.throws(() => planReportTablePaste({ matrix: [['x'], ['y'], ['z']], rows, columns, startRow: 0, startColumn: 1 }), /beyond the last existing/)
  assert.throws(() => planReportTablePaste({ matrix: [['x'.repeat(1001)]], rows, columns, startRow: 0, startColumn: 1 }), /1000 characters/)
})
