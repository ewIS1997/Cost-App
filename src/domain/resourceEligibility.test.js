import test from 'node:test'
import assert from 'node:assert/strict'
import { hasNamedResource } from './resourceEligibility.js'

test('resource eligibility uses the same trimmed name rule as Resources', () => {
  for (const resource of ['', '   ', '\t\n', null, undefined]) {
    assert.equal(hasNamedResource({ resource }), false)
  }
  assert.equal(hasNamedResource({}), false)
  for (const resource of ['Steel', ' Steel ', '0']) {
    assert.equal(hasNamedResource({ resource }), true)
  }
})
