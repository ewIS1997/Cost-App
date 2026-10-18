import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileReportDescriptions, validateReportDescriptions, writeReportDescription } from './reportDescriptions.js'
import { createBlankWorksheet } from './normalization.js'
import { validateWorksheet } from './validation.js'

const row = (id, boqCode, resource = 'Resource') => ({ id, boqCode, resource, unit: 'item' })

test('description maps are optional on old sheets and validated on new ones', () => {
  const worksheet = createBlankWorksheet()
  assert.deepEqual(worksheet.reportDescriptions, {})
  delete worksheet.reportDescriptions
  assert.deepEqual(validateWorksheet(worksheet), [])
  assert.deepEqual(validateReportDescriptions({ 'A.01': 'Description\nline', '': 'Unassigned' }), [])
  assert.equal(validateReportDescriptions({ 'a.01': 'Text' }).length, 1)
  assert.equal(validateReportDescriptions({ A: 'x'.repeat(1001) }).length, 1)
  assert.equal(validateReportDescriptions([]).length, 1)
})

test('writing and clearing a description leaves resource and report remark unchanged', () => {
  const draft = { rows: [row('a', 'A')], reportRemarks: { A: 'Remark' } }
  writeReportDescription(draft, ' a ', 'First\r\nsecond')
  assert.equal(draft.reportDescriptions.A, 'First\nsecond')
  assert.equal(draft.rows[0].resource, 'Resource')
  assert.equal(draft.reportRemarks.A, 'Remark')
  writeReportDescription(draft, 'A', '')
  assert.deepEqual(draft.reportDescriptions, {})
  assert.throws(() => writeReportDescription(draft, 'A', 'x'.repeat(1001)), /1000/)
})

test('descriptions follow full renames and disappear only when a group is deleted', () => {
  assert.deepEqual(reconcileReportDescriptions({ A: 'Text' }, [row('one', 'A')], [row('one', 'B')]), { B: 'Text' })
  assert.deepEqual(reconcileReportDescriptions({ A: 'Text' }, [row('one', 'A')], []), {})
  assert.deepEqual(reconcileReportDescriptions({ '': 'Unassigned' }, [row('one', '')], [row('one', 'A')]), { A: 'Unassigned' })
  assert.deepEqual(reconcileReportDescriptions({ '': 'Unassigned' }, [row('one', '')], [{ id: 'one', boqCode: '', resource: '', unit: '', remark: '', cqbi: null, cr: null, rate: null, override: null, boqQty: null }]), {})
  assert.deepEqual(reconcileReportDescriptions({ A: 'Text' }, [row('one', 'A'), row('two', 'A')], [row('one', 'A')]), { A: 'Text' })
})

test('conflicting merges and splits reject the edit without mutating the descriptions', () => {
  const descriptions = { A: 'Source', B: 'Destination' }
  assert.throws(() => reconcileReportDescriptions(descriptions, [row('one', 'A'), row('two', 'B')], [row('one', 'B'), row('two', 'B')]), /different Descriptions/)
  assert.throws(() => reconcileReportDescriptions({ A: 'Source' }, [row('one', 'A'), row('two', 'A')], [row('one', 'B'), row('two', 'C')]), /cannot be split/)
  assert.deepEqual(descriptions, { A: 'Source', B: 'Destination' })
  assert.deepEqual(reconcileReportDescriptions({ A: 'Same', B: 'Same' }, [row('one', 'A'), row('two', 'B')], [row('one', 'B'), row('two', 'B')]), { B: 'Same' })
})
