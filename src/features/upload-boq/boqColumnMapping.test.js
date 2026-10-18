import test from 'node:test'
import assert from 'node:assert/strict'
import { assignBoqColumn, DEFAULT_BOQ_MAPPING, getBoqPreviewColumnCount, updateBoqMappingValue, validateBoqColumnSelection } from './boqColumnMapping.js'

test('default mapping is an explicit starting suggestion and confirmation normalizes columns', () => {
  assert.deepEqual(validateBoqColumnSelection({ ...DEFAULT_BOQ_MAPPING, boqCode: 'aa', boqQty: 'XFD' }), {
    boqCode: 'AA', description: 'B', boqQty: 'XFD', unit: 'D', rate: 'E', totalAmount: 'F', remark: 'G',
  })
})

test('preview header assignment maps only the selected field and rejects collisions without changing mappings', () => {
  const mapping = { ...DEFAULT_BOQ_MAPPING }
  const assigned = assignBoqColumn(mapping, 'boqCode', 'AA')
  assert.equal(assigned.mapping.boqCode, 'AA')
  assert.equal(assigned.mapping.description, 'B')
  const collision = assignBoqColumn(assigned.mapping, 'boqQty', 'AA')
  assert.equal(collision.conflictField, 'BOQ Code')
  assert.equal(collision.mapping, assigned.mapping)
})

test('manual mapping supports clearing optional columns, retains invalid text for validation, and rejects collisions', () => {
  let mapping = { ...DEFAULT_BOQ_MAPPING }
  mapping = updateBoqMappingValue(mapping, 'description', '').mapping
  assert.equal(mapping.description, null)
  const collision = updateBoqMappingValue(mapping, 'unit', 'a')
  assert.equal(collision.conflictField, 'BOQ Code')
  assert.equal(collision.mapping, mapping)
  mapping = updateBoqMappingValue(mapping, 'boqCode', 'not-a-column').mapping
  assert.equal(mapping.boqCode, 'not-a-column')
  assert.throws(() => validateBoqColumnSelection(mapping), /valid Excel column/)
  mapping = updateBoqMappingValue(mapping, 'boqCode', '').mapping
  assert.throws(() => validateBoqColumnSelection(mapping), /BOQ Code column is required/)
})

test('preview includes mapped columns beyond the used range through XFD', () => {
  assert.equal(getBoqPreviewColumnCount({ lastColumn: 4 }, { boqCode: 'AA', boqQty: 'C' }), 27)
  assert.equal(getBoqPreviewColumnCount({ lastColumn: 6 }, { boqCode: 'XFD' }), 16384)
  assert.equal(getBoqPreviewColumnCount(null, {}), 7)
})
