import test from 'node:test'
import assert from 'node:assert/strict'
import { getReportRemark, reconcileReportRemarks, resolveReportRemarkTarget, validateReportRemarks, writeReportRemark } from './reportRemarks.js'
import { createBlankWorksheet } from './normalization.js'
import { validateWorksheet } from './validation.js'

const row = (id, boqCode, values = {}) => ({ id, boqCode, resource: 'Resource', unit: 'item', ...values })
const blankRow = (id) => ({ id, boqCode: '', resource: '', unit: '', remark: '', cqbi: null, cr: null, rate: null, override: null, boqQty: null })

test('report remarks are removed with deleted items and follow an unambiguous full-item rename', () => {
  const remarks = { 'A.01': 'Independent note' }
  assert.deepEqual(reconcileReportRemarks(remarks, [row('a', 'A.01')], []), {})
  assert.deepEqual(reconcileReportRemarks(remarks, [row('a', 'A.01'), row('b', 'A.01')], [row('a', 'B.01'), row('b', 'B.01')]), { 'B.01': 'Independent note' })
})

test('report remark merges preserve both notes when the combined text fits', () => {
  assert.deepEqual(
    reconcileReportRemarks({ 'A.01': 'Original', 'B.01': 'Destination' }, [row('a', 'A.01')], [row('a', 'B.01')]),
    { 'B.01': 'Destination\nOriginal' },
  )
})

test('report remark merge rejects an over-limit conflict so both source items remain editable', () => {
  const original = 'x'.repeat(1000)
  const destination = 'y'.repeat(1000)
  assert.throws(
    () => reconcileReportRemarks({ 'A.01': original, 'B.01': destination }, [row('a', 'A.01')], [row('a', 'B.01')]),
    /two Reports Remarks exceed 1000 characters together/,
  )
})

test('report remarks validate normalized BQ keys and bounded text', () => {
  assert.deepEqual(validateReportRemarks({ 'A.01': 'Note\nline' }), [])
  assert.equal(validateReportRemarks({ 'a.01': 'Note' }).length, 1)
  assert.equal(validateReportRemarks({ 'A.01': 'x'.repeat(1001) }).length, 1)
})

test('worksheet report remarks remain optional for older data and start empty for new sheets', () => {
  const worksheet = createBlankWorksheet()
  assert.deepEqual(worksheet.reportRemarks, {})
  delete worksheet.reportRemarks
  assert.deepEqual(validateWorksheet(worksheet), [])
  worksheet.reportRemarks = { 'A.01': 'Separate report note' }
  assert.deepEqual(validateWorksheet(worksheet), [])
  worksheet.reportRemarks = { '': 'Unassigned BQ group note' }
  assert.deepEqual(validateWorksheet(worksheet), [])
})

test('unassigned item report remarks move when every row in that group receives the same BQ code', () => {
  assert.deepEqual(reconcileReportRemarks({ '': 'Unassigned note' }, [row('a', ''), row('b', '')], [row('a', 'A.01'), row('b', 'A.01')]), { 'A.01': 'Unassigned note' })
})

test('an empty placeholder does not keep the last populated unassigned remark alive', () => {
  assert.deepEqual(
    reconcileReportRemarks({ '': 'Unassigned note' }, [row('a', '')], [blankRow('a'), blankRow('placeholder')]),
    {},
  )
})

test('an unassigned remark remains while any populated unassigned row remains', () => {
  assert.deepEqual(
    reconcileReportRemarks({ '': 'Unassigned note' }, [row('a', ''), row('b', '')], [row('a', ''), blankRow('b')]),
    { '': 'Unassigned note' },
  )
})

test('stable row identity resolves to its current sheet-level remark group', () => {
  const sheets = [{ id: 'sheet-1', data: { rows: [row('stable-row', 'B.02')], reportRemarks: { 'B.02': 'Correct sheet note' } } }, { id: 'sheet-2', data: { rows: [row('other-row', 'B.02')], reportRemarks: { 'B.02': 'Other sheet note' } } }]
  const target = resolveReportRemarkTarget(sheets, { sheetId: 'sheet-1', rowId: 'stable-row' })
  assert.deepEqual(target, { sheetId: 'sheet-1', rowId: 'stable-row', boqCode: 'B.02' })
  assert.equal(getReportRemark(sheets, target), 'Correct sheet note')
  assert.equal(resolveReportRemarkTarget(sheets, { sheetId: 'sheet-2', rowId: 'stable-row' }), null)
})

test('report remark writes preserve row-level Cost Load remarks and delete empty report notes', () => {
  const draft = { rows: [row('a', 'A.01', { remark: 'Internal cost note' })], reportRemarks: { 'A.01': 'Old report note' } }
  assert.equal(writeReportRemark(draft, 'A.01', 'New report note\nSecond line'), 'New report note\nSecond line')
  assert.equal(draft.reportRemarks['A.01'], 'New report note\nSecond line')
  assert.equal(draft.rows[0].remark, 'Internal cost note')
  writeReportRemark(draft, 'A.01', '')
  assert.equal(Object.hasOwn(draft.reportRemarks, 'A.01'), false)
})

test('splitting a noted BQ item is rejected before changing either item', () => {
  const remarks = { 'A.01': 'Keep this note' }
  const beforeRows = [row('a', 'A.01'), row('b', 'A.01')]
  const afterRows = [row('a', 'B.01'), row('b', 'C.01')]
  assert.throws(() => reconcileReportRemarks(remarks, beforeRows, afterRows), /cannot be split while it has a Reports Remark/)
  assert.deepEqual(remarks, { 'A.01': 'Keep this note' })
  assert.deepEqual(beforeRows.map((item) => item.boqCode), ['A.01', 'A.01'])
})
