import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlankWorksheet, createBlankRow } from './normalization.js'
import { planReportTablePaste } from './reportTableEdit.js'
import { createProjectRecord, createSheetRecord } from './normalization.js'
import { validateProject } from './validation.js'

const makeSheet = (id, name, rows = []) => ({ id, name, position: 0, data: { ...createBlankWorksheet(), rows } })
const columns = ['sheetNumber', 'boqCode', 'description', 'boqQty', 'unit', 'rate', 'override', 'cr', 'remark'].map((key) => ({ key, label: key }))
const summaryRow = (sheetId, sheet, boqCode, description = '') => ({ id: `${sheetId}:${boqCode}`, sheetId, sheet, boqCode, description })

test('creates unassigned overflow rows and retains the pasted row/column structure', () => {
  const result = planReportTablePaste({
    matrix: [['NEW-1', 'First'], ['NEW-2', 'Second']], rows: [], columns, startRow: 0, startColumn: 1,
    sheets: [makeSheet('a', 'Sheet A')],
  })
  assert.equal(result.unassignedItems.length, 2)
  assert.deepEqual(result.unassignedItems.map(({ boqCode, description }) => [boqCode, description]), [['NEW-1', 'First'], ['NEW-2', 'Second']])
  assert.equal(result.sheets[0].data.rows.length, 0)
})

test('moves the full resource group into and out of unassigned state', () => {
  const first = createBlankRow(); first.boqCode = 'CW-1'; first.rate = 8; first.boqQty = 2; first.resource = 'Concrete'
  const second = createBlankRow(); second.boqCode = 'CW-1'; second.rate = 3; second.boqQty = 2; second.resource = 'Labour'
  const source = makeSheet('a', 'Sheet A', [first, second])
  source.data.reportDescriptions = { 'CW-1': 'Concrete works' }
  const unassign = planReportTablePaste({ matrix: [['']], rows: [summaryRow('a', 'Sheet A', 'CW-1')], columns, startRow: 0, startColumn: 0, sheets: [source] })
  assert.equal(unassign.sheets[0].data.rows.length, 0)
  assert.equal(unassign.unassignedItems[0].rows.length, 2)
  assert.equal(unassign.unassignedItems[0].description, 'Concrete works')

  const assign = planReportTablePaste({ matrix: [['Sheet B']], rows: [{ ...summaryRow('unassigned', 'Unassigned', 'CW-1'), unassignedId: unassign.unassignedItems[0].id }], columns, startRow: 0, startColumn: 0, sheets: [unassign.sheets[0], makeSheet('b', 'Sheet B')], unassignedItems: unassign.unassignedItems })
  assert.equal(assign.unassignedItems.length, 0)
  assert.equal(assign.sheets.find((sheet) => sheet.id === 'b').data.rows.length, 2)
  assert.equal(assign.sheets.find((sheet) => sheet.id === 'b').data.reportDescriptions['CW-1'], 'Concrete works')
})

test('keeps resource-row positions unchanged when an item is edited in its current sheet', () => {
  const first = { ...createBlankRow(), boqCode: 'CW-1', resource: 'First CW line', boqQty: 1 }
  const middle = { ...createBlankRow(), boqCode: 'CW-2', resource: 'Keep between' }
  const second = { ...createBlankRow(), boqCode: 'CW-1', resource: 'Second CW line', boqQty: 1 }
  const last = { ...createBlankRow(), boqCode: 'CW-3', resource: 'Keep last' }
  const source = makeSheet('a', 'Sheet A', [first, middle, second, last])
  const result = planReportTablePaste({ matrix: [['m³']], rows: [summaryRow('a', 'Sheet A', 'CW-1')], columns, startRow: 0, startColumn: 4, sheets: [source] })
  assert.deepEqual(result.sheets[0].data.rows.map((row) => row.id), [first.id, middle.id, second.id, last.id])
  assert.equal(result.sheets[0].data.rows[0].unit, 'm³')
  assert.equal(result.sheets[0].data.rows[2].unit, 'm³')
})

test('resolves simultaneous cross-sheet moves without depending on paste row order', () => {
  const rowA = { ...createBlankRow(), boqCode: 'CW-1', resource: 'From A' }
  const rowB = { ...createBlankRow(), boqCode: 'CW-1', resource: 'From B' }
  const sheetA = makeSheet('a', 'Sheet A', [rowA]), sheetB = makeSheet('b', 'Sheet B', [rowB])
  const result = planReportTablePaste({
    matrix: [['Sheet B'], ['Sheet A']],
    rows: [summaryRow('a', 'Sheet A', 'CW-1'), summaryRow('b', 'Sheet B', 'CW-1')],
    columns, startRow: 0, startColumn: 0, sheets: [sheetA, sheetB],
  })
  assert.equal(result.sheets.find((sheet) => sheet.id === 'a').data.rows[0].resource, 'From B')
  assert.equal(result.sheets.find((sheet) => sheet.id === 'b').data.rows[0].resource, 'From A')
})

test('allows assignment to a real worksheet named Unassigned', () => {
  const row = { ...createBlankRow(), boqCode: 'CW-1' }
  const targetSheet = makeSheet('real-unassigned', 'Unassigned')
  const item = { id: 'item', boqCode: 'CW-1', description: '', remark: '', rows: [row], attachmentSheetId: null, attachmentCode: '' }
  const result = planReportTablePaste({
    matrix: [['Unassigned']], rows: [{ ...summaryRow('unassigned', 'Unassigned', 'CW-1'), unassignedId: item.id }],
    columns, startRow: 0, startColumn: 0, sheets: [targetSheet], unassignedItems: [item],
  })
  assert.equal(result.unassignedItems.length, 0)
  assert.equal(result.sheets[0].data.rows.length, 1)
})

test('bulk assignment moves one hundred unassigned BOQ items in a single plan', () => {
  const destination = makeSheet('target', 'Building Works')
  const items = Array.from({ length: 100 }, (_, index) => {
    const code = `BULK-${String(index + 1).padStart(3, '0')}`
    const row = { ...createBlankRow(), boqCode: code, resource: `Resource ${index + 1}`, rate: index + 1 }
    return { id: `item-${index + 1}`, boqCode: code, description: `Description ${index + 1}`, remark: `Remark ${index + 1}`, rows: [row], attachmentSheetId: null, attachmentCode: '' }
  })
  const rows = items.map((item) => ({ ...summaryRow('unassigned', 'Items needing a sheet', item.boqCode, item.description), id: `unassigned:${item.id}`, unassignedId: item.id }))
  const result = planReportTablePaste({
    matrix: items.map(() => [destination.name]), rows, columns: [{ key: 'sheetNumber', label: 'Sheet Number' }],
    startRow: 0, startColumn: 0, sheets: [destination], unassignedItems: items,
  })

  assert.equal(result.editedItemCount, 100)
  assert.equal(result.unassignedItems.length, 0)
  assert.equal(result.sheets[0].data.rows.length, 100)
  assert.deepEqual(result.sheets[0].data.rows.map((row) => row.boqCode), items.map((item) => item.boqCode))
  assert.equal(result.sheets[0].data.reportDescriptions['BULK-001'], 'Description 1')
  assert.equal(result.sheets[0].data.reportRemarks['BULK-001'], 'Remark 1')
})

test('bulk assignment rejects the complete selection when a destination code conflicts', () => {
  const existing = { ...createBlankRow(), boqCode: 'DUP-1', resource: 'Existing' }
  const destination = makeSheet('target', 'Building Works', [existing])
  const first = { id: 'first', boqCode: 'NEW-1', description: '', remark: '', rows: [{ ...createBlankRow(), boqCode: 'NEW-1' }], attachmentSheetId: null, attachmentCode: '' }
  const conflicting = { id: 'conflicting', boqCode: 'DUP-1', description: '', remark: '', rows: [{ ...createBlankRow(), boqCode: 'DUP-1' }], attachmentSheetId: null, attachmentCode: '' }
  const items = [first, conflicting]
  const rows = items.map((item) => ({ ...summaryRow('unassigned', 'Items needing a sheet', item.boqCode), id: `unassigned:${item.id}`, unassignedId: item.id }))

  assert.throws(() => planReportTablePaste({
    matrix: items.map(() => [destination.name]), rows, columns: [{ key: 'sheetNumber', label: 'Sheet Number' }],
    startRow: 0, startColumn: 0, sheets: [destination], unassignedItems: items,
  }), /already exists/)
  assert.equal(destination.data.rows.length, 1)
  assert.deepEqual(items.map((item) => item.id), ['first', 'conflicting'])
})

test('bulk assignment rejects a selected item without a BQ code before returning a plan', () => {
  const destination = makeSheet('target', 'Building Works')
  const valid = { id: 'valid', boqCode: 'NEW-1', description: '', remark: '', rows: [{ ...createBlankRow(), boqCode: 'NEW-1' }], attachmentSheetId: null, attachmentCode: '' }
  const blank = { id: 'blank', boqCode: '', description: '', remark: '', rows: [{ ...createBlankRow(), boqCode: '' }], attachmentSheetId: null, attachmentCode: '' }
  const items = [valid, blank]
  const rows = items.map((item) => ({ ...summaryRow('unassigned', 'Items needing a sheet', item.boqCode), id: `unassigned:${item.id}`, unassignedId: item.id }))

  assert.throws(() => planReportTablePaste({
    matrix: items.map(() => [destination.name]), rows, columns: [{ key: 'sheetNumber', label: 'Sheet Number' }],
    startRow: 0, startColumn: 0, sheets: [destination], unassignedItems: items,
  }), /Enter a BQ Code/)
  assert.equal(destination.data.rows.length, 0)
  assert.equal(items.length, 2)
})

test('rejects read-only columns and duplicate BQ codes without returning a partial operation', () => {
  const source = makeSheet('a', 'Sheet A', [{ ...createBlankRow(), boqCode: 'CW-1' }])
  assert.throws(() => planReportTablePaste({ matrix: [['999']], rows: [summaryRow('a', 'Sheet A', 'CW-1')], columns, startRow: 0, startColumn: 5, sheets: [source] }), /calculated or read-only/)
  const rows = [summaryRow('a', 'Sheet A', 'CW-1'), summaryRow('a', 'Sheet A', 'CW-2')]
  const sheet = makeSheet('a', 'Sheet A', [{ ...createBlankRow(), boqCode: 'CW-1' }, { ...createBlankRow(), boqCode: 'CW-2' }])
  assert.throws(() => planReportTablePaste({ matrix: [['CW-1']], rows, columns, startRow: 1, startColumn: 1, sheets: [sheet] }), /already exists/)
})

test('project validation accepts well-formed unassigned resource groups and rejects invalid fields', () => {
  const sheet = createSheetRecord('project', 'Sheet A', 0)
  const project = { ...createProjectRecord('Project', sheet.id), id: 'project', unassignedItems: [{
    id: 'item-1', boqCode: 'CW-1', description: 'Work', remark: '', rows: [{ ...createBlankRow(), boqCode: 'CW-1' }], attachmentSheetId: null, attachmentCode: '',
  }] }
  assert.deepEqual(validateProject(project, [sheet]), [])
  const invalid = structuredClone(project)
  invalid.unassignedItems[0].rows[0].unit = 'x'.repeat(101)
  assert.ok(validateProject(invalid, [sheet]).some((error) => /unit/i.test(error)))
})
