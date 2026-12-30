import assert from 'node:assert/strict'
import test from 'node:test'
import { BOQ_CODE_LIMIT, DESCRIPTION_LIMIT, ROW_LIMIT, UNIT_LIMIT } from './constants.js'
import { createBlankRow, createProjectRecord, createSheetRecord } from './normalization.js'
import { createBoqEntryRow, editBoqEntryCell, indexProjectBoqCodes, pasteBoqEntryMatrix, planBoqEntryAppend, validateBoqEntryDraft } from './boqEntryDraft.js'
import { assertReportMutationBase, createReportMutationBase } from './reportMutationBase.js'
import { createProjectSummaryRows } from './reportRows.js'

const draft = (code = '0012', qty = '1') => ({ ...createBoqEntryRow(), boqCode: code, description: 'Work\nsecond line', unit: 'm²', boqQty: qty })
const fixture = () => {
  const sheet = createSheetRecord('project', 'Sheet 1', 0)
  return { sheet, project: { ...createProjectRecord('Test', sheet.id), id: 'project' } }
}

test('fixed four-column paste preserves first content row, raw strings, other cells and stable IDs', () => {
  const original = [draft('A'), draft('B')]
  const copy = structuredClone(original)
  const next = pasteBoqEntryMatrix(original, [['long\ntext', 'm', '2'], ['other']], 0, 1)
  assert.deepEqual(original, copy)
  assert.equal(next[0].id, original[0].id)
  assert.equal(next[0].boqCode, 'A')
  assert.equal(next[0].description, 'long\ntext')
  assert.equal(next[1].description, 'other')
  assert.equal(next[1].boqQty, '1')
  assert.equal(next.length, 3)
  const first = pasteBoqEntryMatrix([createBoqEntryRow()], [['0012', 'Item', 'm', '0']], 0, 0)
  assert.equal(first[0].boqCode, '0012')
  assert.equal(validateBoqEntryDraft(first).items[0].boqQty, 0)
})

test('invalid clipboard shape, headers and limits leave draft untouched', () => {
  const rows = [createBoqEntryRow()]
  const before = structuredClone(rows)
  for (const matrix of [[], [[]], [['A', 'B', 'C', 'D', 'E']], [['BOQ Code', 'BOQ Description', 'Unit', 'BOQ QTY']]]) {
    assert.throws(() => pasteBoqEntryMatrix(rows, matrix, 0, 0))
    assert.deepEqual(rows, before)
  }
  assert.throws(() => pasteBoqEntryMatrix(rows, [['a', 'b']], 0, 3), /beyond/)
  assert.throws(() => pasteBoqEntryMatrix(rows, Array.from({ length: ROW_LIMIT + 1 }, () => ['A']), 0, 0), /rows/)
  assert.throws(() => pasteBoqEntryMatrix(rows, Array.from({ length: 12501 }, () => ['', '', '', '']), 0, 0), /cells/)
})

test('10,000 rows fit without a trailing convenience row; typing grows only below the limit', () => {
  const rows = pasteBoqEntryMatrix([createBoqEntryRow()], Array.from({ length: ROW_LIMIT }, (_, i) => [`C${i}`, '', '', '1']), 0, 0)
  assert.equal(rows.length, ROW_LIMIT)
  assert.equal(validateBoqEntryDraft(rows).issues.length, 0)
  assert.equal(editBoqEntryCell(rows, rows[0].id, 'description', 'changed').length, ROW_LIMIT)
  const empty = [createBoqEntryRow()]
  assert.equal(editBoqEntryCell(empty, empty[0].id, 'boqCode', 'new').length, 2)
})

test('blank rows ignored but incomplete items blocked; optional description/unit follow limits', () => {
  assert.deepEqual(validateBoqEntryDraft([createBoqEntryRow()]), { items: [], issues: [] })
  const partial = { ...createBoqEntryRow(), description: 'partial' }
  assert.deepEqual(validateBoqEntryDraft([partial]).issues.map((issue) => issue.field), ['boqCode', 'boqQty'])
  const row = { ...draft('A'.repeat(BOQ_CODE_LIMIT)), description: 'd'.repeat(DESCRIPTION_LIMIT), unit: 'u'.repeat(UNIT_LIMIT) }
  assert.equal(validateBoqEntryDraft([row]).issues.length, 0)
  assert.equal(validateBoqEntryDraft([{ ...row, boqCode: row.boqCode + 'X', description: row.description + 'X', unit: row.unit + 'X' }]).issues.length, 3)
  assert.equal(validateBoqEntryDraft([{ ...draft(), description: '', unit: '' }]).issues.length, 0)
})

test('quantity parsing accepts existing numeric rules without evaluating formulas or rounding', () => {
  for (const qty of ['0', '-2.5', '1,234.567', '1e3', '1000000000000']) assert.equal(validateBoqEntryDraft([draft('A', qty)]).issues.length, 0, qty)
  for (const qty of ['', 'NaN', 'Infinity', '12x', '1,23', '=1+2', '1000000000001']) assert.ok(validateBoqEntryDraft([draft('A', qty)]).issues.some((issue) => issue.field === 'boqQty'), qty)
})

test('all duplicate draft rows and all project occupancy locations block, including imported/unassigned', () => {
  const { sheet } = fixture()
  sheet.data.rows = [{ ...createBlankRow(), boqCode: 'A', sourceItemId: 'imported' }, { ...createBlankRow(), boqCode: 'A' }]
  const occupied = indexProjectBoqCodes([sheet], [{ boqCode: 'B', rows: [{ boqCode: 'C' }] }])
  assert.equal(occupied.get('A').size, 1)
  const rows = [draft(' a '), draft('a'), draft('b'), draft('c'), draft('unique')]
  const validation = validateBoqEntryDraft(rows, occupied)
  for (const row of rows.slice(0, 4)) assert.ok(validation.issues.some((issue) => issue.rowId === row.id && issue.code === 'duplicate'))
  assert.ok(!validation.issues.some((issue) => issue.rowId === rows[4].id))
  assert.equal(rows[0].boqCode, ' a ')
})

test('append preserves all old data, writes ordinary descriptions and projects blank-resource BOQ items', () => {
  const { sheet, project } = fixture()
  sheet.data.rows.push(createBlankRow())
  sheet.data.reportDescriptions = { OLD: 'Existing description' }
  const before = structuredClone(sheet)
  const other = createSheetRecord(project.id, 'Other', 1)
  const result = planBoqEntryAppend({ project, sheets: [sheet, other], rows: [draft(' 0012 ', '2.125')], destinationSheetId: sheet.id })
  assert.deepEqual(sheet, before)
  assert.deepEqual(result.sheet.data.rows[0], before.data.rows[0])
  assert.equal(result.count, 1)
  const newRow = result.sheet.data.rows[1]
  assert.equal(newRow.boqCode, '0012')
  assert.equal(newRow.boqQty, 2.125)
  assert.equal(newRow.resource, '')
  assert.equal(newRow.rate, null)
  assert.equal(newRow.override, null)
  assert.equal(newRow.sourceItemId, undefined)
  assert.deepEqual(result.sheet.data.reportDescriptions, { OLD: 'Existing description', '0012': 'Work\nsecond line' })
  const report = createProjectSummaryRows([result.sheet]).find((row) => row.boqCode === '0012')
  assert.equal(report.boqQty, 2.125)
  assert.equal(report.unit, 'm²')
  assert.equal(report.description, 'Work\nsecond line')
})

test('append checks capacity, release, destination, duplicates and empty batch', () => {
  const { sheet, project } = fixture()
  const plan = (rows, overrides = {}) => planBoqEntryAppend({ project, sheets: [sheet], rows, destinationSheetId: sheet.id, ...overrides })
  assert.throws(() => plan([]), /at least one/)
  assert.throws(() => plan([draft()], { destinationSheetId: 'missing' }), /no longer exists/)
  assert.throws(() => plan([draft()], { project: { ...project, costRevisionState: 'released' } }), /read-only/)
  assert.throws(() => plan([draft('A'), draft('a')]), /repeated/)
  sheet.data.rows = Array.from({ length: ROW_LIMIT - 1 }, createBlankRow)
  assert.equal(plan([draft()]).sheet.data.rows.length, ROW_LIMIT)
  assert.throws(() => plan([draft('A'), draft('B')]), /exceed/)
})

test('report base accepts timestamps/order changes but rejects content, sheet-set and Unassigned changes', () => {
  const { sheet, project } = fixture()
  const other = createSheetRecord(project.id, 'Other', 1)
  const base = createReportMutationBase(project, [sheet, other])
  assert.doesNotThrow(() => assertReportMutationBase({ ...project, updatedAt: 'new' }, [other, { ...sheet, updatedAt: 'new' }], base))
  for (const sheets of [[sheet], [sheet, other, createSheetRecord(project.id, 'New', 2)], [{ ...sheet, data: { ...sheet.data, rows: [createBlankRow()] } }, other]]) {
    assert.throws(() => assertReportMutationBase(project, sheets, base), { code: 'REPORT_BASE_CHANGED' })
  }
  assert.throws(() => assertReportMutationBase({ ...project, unassignedItems: [{ id: 'new' }] }, [sheet, other], base), /Report data changed/)
})
