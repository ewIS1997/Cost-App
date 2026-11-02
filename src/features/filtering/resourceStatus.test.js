import assert from 'node:assert/strict'
import test from 'node:test'
import { resourceRateStatusLabel } from './resourceStatus.js'

test('resource filter status labels match the primary table labels', () => {
  assert.equal(resourceRateStatusLabel('multiple'), 'Multiple rates')
  assert.equal(resourceRateStatusLabel('missing'), 'No rate')
  assert.equal(resourceRateStatusLabel('incomplete'), 'Partial rate')
  assert.equal(resourceRateStatusLabel('consistent'), 'Ready')
})
