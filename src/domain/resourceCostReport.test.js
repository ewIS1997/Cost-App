import test from 'node:test'
import assert from 'node:assert/strict'
import { buildResourceCostReport } from './resourceCostReport.js'
import { getProjectResourceKey } from './projectResources.js'

const resource = (name, totalCost, extra = {}) => ({ name, unit: 'm', totalCost, quantity: 5, rateStatus: 'consistent', rate: 2, blankRateLines: 0, incompleteQuantityLines: 0, incompleteCostLines: 0, ...extra })

test('empty report retains all category labels and zero totals', () => {
  const report = buildResourceCostReport([], {})
  assert.equal(report.knownCost, 0)
  assert.equal(report.resourceCount, 0)
  assert.equal(report.needsReviewCount, 0)
  assert.deepEqual(report.rows, [])
  assert.deepEqual(report.categories.map(({ value }) => value), ['uncategorized', 'fabrication', 'installation', 'material', 'others'])
})

test('category totals use known costs while unknown and zero costs stay distinct', () => {
  const resources = [resource('B', null, { incompleteCostLines: 1 }), resource('A', 0), resource('C', 120)]
  const assignments = {
    [getProjectResourceKey('B', 'm')]: 'installation',
    [getProjectResourceKey('C', 'm')]: 'installation',
  }
  const report = buildResourceCostReport(resources, assignments)
  assert.equal(report.knownCost, 120)
  assert.deepEqual(report.categories.find(({ value }) => value === 'installation'), { value: 'installation', label: 'Installation', count: 2, knownCost: 120 })
  assert.equal(report.categories.find(({ value }) => value === 'uncategorized').count, 1)
  assert.deepEqual(report.rows.map(({ name }) => name), ['C', 'A', 'B'])
  assert.equal(report.rows[1].totalCost, 0)
  assert.equal(report.rows[1].costShare, 0)
  assert.equal(report.rows[2].totalCost, null)
  assert.equal(report.rows[2].costShare, null)
  assert.equal(resources[0].category, undefined)
})

test('each flagged resource counts once even with several different issues', () => {
  const issues = buildResourceCostReport([resource('Pipe', null, { rateStatus: 'multiple', blankRateLines: 1, incompleteQuantityLines: 2, incompleteCostLines: 3 })], {})
  assert.equal(issues.needsReviewCount, 1)
  assert.deepEqual(issues.rows[0].issues, ['Missing rate', 'Conflicting rates', 'Incomplete quantity', 'Incomplete cost', 'Uncategorized'])
  assert.deepEqual(buildResourceCostReport([resource('Pipe', 0, { rateStatus: 'missing' })], { [getProjectResourceKey('Pipe', 'm')]: 'material' }).rows[0].issues, ['Missing rate'])
})

test('ordering is deterministic and cost shares are unavailable when total is zero', () => {
  const rows = [resource('Z', 0), resource('B', null), resource('A', 0), resource('A', 0, { unit: 'cm' })]
  const report = buildResourceCostReport(rows, {})
  assert.deepEqual(report.rows.map(({ name, unit }) => `${name}:${unit}`), ['A:cm', 'A:m', 'Z:m', 'B:m'])
  assert.ok(report.rows.every(({ costShare }) => costShare === null))
  assert.deepEqual(rows.map(({ name }) => name), ['Z', 'B', 'A', 'A'])
})

test('custom categories appear in project-wide totals and detail even when unused', () => {
  const definitions = [{ value: 'custom:equipment', label: 'Equipment' }, { value: 'custom:empty', label: 'Unused group' }]
  const report = buildResourceCostReport([resource('Crane', 120), resource('Pump', 30)], { [getProjectResourceKey('Crane', 'm')]: 'custom:equipment' }, definitions)
  assert.equal(report.categories.at(-2).knownCost, 120)
  assert.deepEqual(report.categories.at(-1), { value: 'custom:empty', label: 'Unused group', count: 0, knownCost: 0 })
  assert.equal(report.rows[0].categoryLabel, 'Equipment')
  assert.deepEqual(report.rows[0].issues, [])
  assert.equal(report.knownCost, 150)
})
