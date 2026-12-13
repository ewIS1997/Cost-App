import test from 'node:test'
import assert from 'node:assert/strict'
import { buildResourceRateFill } from './resourceRateFill.js'

const keys = ['a', 'b', 'c', 'd', 'e', 'f']
const resources = new Map(keys.map((key, index) => [key, { rate: index + 10, rateStatus: 'consistent', rateExpression: index === 1 ? '5*2+1' : null }]))
const bounds = (top, bottom, left = 4, right = 4) => ({ top, bottom, left, right })

test('fills down and up from a single source without changing it', () => {
  assert.deepEqual(buildResourceRateFill(keys, resources, bounds(1, 1), 3)?.changes, [
    { key: 'c', rate: 11, expression: '5*2+1' }, { key: 'd', rate: 11, expression: '5*2+1' },
  ])
  assert.deepEqual(buildResourceRateFill(keys, resources, bounds(3, 3), 1)?.changes, [
    { key: 'b', rate: 13, expression: null }, { key: 'c', rate: 13, expression: null },
  ])
  assert.equal(buildResourceRateFill(keys, resources, bounds(1, 1), 1), null)
})

test('repeats the source pattern in both directions and only addresses visible keys', () => {
  assert.deepEqual(buildResourceRateFill(keys, resources, bounds(1, 2), 5)?.changes.map(({ key, rate }) => [key, rate]), [['d', 11], ['e', 12], ['f', 11]])
  assert.deepEqual(buildResourceRateFill(keys, resources, bounds(3, 4), 0)?.changes.map(({ key, rate }) => [key, rate]), [['a', 14], ['b', 13], ['c', 14]])
  assert.deepEqual(buildResourceRateFill(['d', 'b', 'f'], resources, bounds(0, 0), 2)?.changes.map(({ key }) => key), ['b', 'f'])
})

test('rejects ambiguous, incomplete, non-rate and oversized fills', () => {
  for (const rateStatus of ['multiple', 'missing', 'incomplete']) {
    const invalid = new Map(resources)
    invalid.set('b', { ...resources.get('b'), rateStatus })
    assert.throws(() => buildResourceRateFill(keys, invalid, bounds(1, 1), 3), /single, complete rate/)
  }
  const nonFinite = new Map(resources)
  nonFinite.set('b', { ...resources.get('b'), rate: NaN })
  assert.throws(() => buildResourceRateFill(keys, nonFinite, bounds(1, 1), 3), /single, complete rate/)
  assert.throws(() => buildResourceRateFill(keys, resources, bounds(1, 1, 3, 4), 3), /only Rate cells/)
  assert.throws(() => buildResourceRateFill(keys, resources, bounds(1, 1), 4, 2), /cannot exceed/)
  assert.equal(buildResourceRateFill(keys, resources, bounds(1, 1), -1), null)
})
