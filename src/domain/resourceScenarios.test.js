import test from 'node:test'
import assert from 'node:assert/strict'
import { areScenarioRowsCurrent, buildScenarioDecisionRecord, buildScenarioPlanningTotals, buildResourceScenarioPreview, findScenarioPreview, rankScenarioCostDrivers, snapshotScenarioConfirmation, validateScenarioName, validateScenarioQuote } from './resourceScenarios.js'
import { getProjectResourceKey } from './projectResources.js'

const makeRow = (id, values = {}) => ({ id, resource: 'Concrete', unit: 'm³', cqbi: 1, cr: 2, boqQty: 3, rate: 10, override: null, ...values })
const makeSheet = (id, rows) => ({ id, data: { rows } })

test('previews multiple resource rates across sheets and evaluates arithmetic expressions', () => {
  const sheets = [makeSheet('one', [makeRow('a'), makeRow('b', { rate: 20 })]), makeSheet('two', [makeRow('c')])]
  const key = getProjectResourceKey(' concrete ', 'm³')
  const preview = buildResourceScenarioPreview(sheets, { [key]: '5(30+12)' })
  assert.equal(preview.items[0].rate, 210)
  assert.equal(preview.items[0].rowCount, 3)
  assert.equal(preview.items[0].sheetIds.length, 2)
  assert.equal(preview.comparableImpact, 3540)
  assert.equal(preview.expectedRows.length, 3)
})

test('ignores legacy cost overrides and separates newly priced and incomplete rows', () => {
  const sheets = [makeSheet('s', [
    makeRow('known', { rate: 10 }),
    makeRow('override', { override: 40 }),
    makeRow('new', { rate: null }),
    makeRow('incomplete', { cqbi: null }),
  ])]
  const key = getProjectResourceKey('Concrete', 'm³')
  const preview = buildResourceScenarioPreview(sheets, { [key]: '20' })
  assert.equal(preview.items[0].impact, 120)
  assert.equal(preview.items[0].newlyPricedRows, 1)
  assert.equal(preview.items[0].newlyPricedCost, 120)
  assert.equal(preview.incompleteRows, 1)
  assert.equal(preview.currentKnownCost, 120)
  assert.equal(preview.projectedKnownCost, 360)
})

test('detects stale snapshots when affected rows or quantities change', () => {
  const sheets = [makeSheet('s', [makeRow('a')])]
  const key = getProjectResourceKey('Concrete', 'm³')
  const preview = buildResourceScenarioPreview(sheets, { [key]: '20' })
  assert.equal(areScenarioRowsCurrent(sheets, preview.expectedRows, [key]), true)
  const changed = [makeSheet('s', [makeRow('a', { boqQty: 4 })])]
  assert.equal(areScenarioRowsCurrent(changed, preview.expectedRows, [key]), false)
  const added = [makeSheet('s', [makeRow('a'), makeRow('b')])]
  assert.equal(areScenarioRowsCurrent(added, preview.expectedRows, [key]), false)
})

test('previews and validates unassigned rows as project costs without counting them as worksheets', () => {
  const items = [{ id: 'u1', rows: [makeRow('unassigned', { rate: 100, cqbi: 1, cr: 1, boqQty: 10 })] }]
  const key = getProjectResourceKey('Concrete', 'm³')
  const preview = buildResourceScenarioPreview([], { [key]: '120' }, items)
  assert.equal(preview.currentKnownCost, 1000)
  assert.equal(preview.projectedKnownCost, 1200)
  assert.equal(preview.items[0].rowCount, 1)
  assert.equal(preview.items[0].unassignedRowCount, 1)
  assert.deepEqual(preview.items[0].sheetIds, [])
  assert.equal(areScenarioRowsCurrent([], preview.expectedRows, [key], items), true)
  assert.equal(areScenarioRowsCurrent([], preview.expectedRows, [key], []), false)
})

test('reports invalid, blank and missing-resource scenario rates', () => {
  const key = getProjectResourceKey('Concrete', 'm³')
  const preview = buildResourceScenarioPreview([makeSheet('s', [makeRow('a')])], { [key]: '2/0', blank: '', missing: '10' })
  assert.match(preview.errors[key], /divide by zero/i)
  assert.match(preview.errors.blank, /Enter a rate/)
  assert.match(preview.errors.missing, /no longer exists/i)
  assert.equal(preview.items.length, 0)
})

test('validates names case-insensitively and rejects duplicates', () => {
  const scenarios = [{ id: 'one', name: 'Current prices' }]
  assert.equal(validateScenarioName('  current PRICES ', scenarios), 'A scenario with this name already exists.')
  assert.equal(validateScenarioName('Renamed', scenarios, 'one'), null)
  assert.match(validateScenarioName('  ', scenarios), /Enter a scenario name/)
})

test('ranks cost drivers by absolute impact and breaks ties consistently', () => {
  const sheets = [makeSheet('s', [
    makeRow('small', { resource: 'Small', rate: 10 }),
    makeRow('saving', { resource: 'Saving', rate: 100 }),
    makeRow('alpha', { resource: 'Alpha', rate: 100 }),
  ])]
  const rates = Object.fromEntries(sheets[0].data.rows.map((row) => [getProjectResourceKey(row.resource, row.unit), row.resource === 'Small' ? '20' : '50']))
  const ranked = rankScenarioCostDrivers(buildResourceScenarioPreview(sheets, rates))
  assert.deepEqual(ranked.map((item) => item.name), ['Alpha', 'Saving', 'Small'])
  assert.ok(ranked[0].impact < 0)
})

test('calculates scenario-only escalation before contingency and validates percentage bounds', () => {
  const preview = { projectedKnownCost: 1000 }
  const result = buildScenarioPlanningTotals(preview, 10, 5)
  assert.equal(result.escalationAmount, 100)
  assert.equal(result.escalatedSubtotal, 1100)
  assert.equal(result.contingencyAmount, 55)
  assert.equal(result.planningSubtotal, 1155)
  assert.ok(buildScenarioPlanningTotals(preview, 100.01, 0).error)
  assert.ok(buildScenarioPlanningTotals(preview, 1.234, 0).error)
})

test('validates quote dates, expiry, currency, and reversed validity periods', () => {
  const valid = validateScenarioQuote({ quoteDate: '2026-01-01', validUntil: '2026-02-01', currency: 'EUR' }, { projectCurrency: 'USD', today: '2026-03-01' })
  assert.equal(valid.expired, true)
  assert.equal(valid.currencyMismatch, true)
  const invalid = validateScenarioQuote({ quoteDate: '2026-02-30', validUntil: '2026-01-01' }, { today: '2026-01-01' })
  assert.ok(invalid.errors.quoteDate)
  assert.ok(invalid.errors.validUntil)
})

test('scenario preview lookup safely skips the Live entry', () => {
  const live = { live: { comparableImpact: 0 } }
  const scenario = { scenario: { id: 'scenario-1' }, preview: { comparableImpact: 42 } }
  assert.equal(findScenarioPreview([live], 'scenario-1'), null)
  assert.equal(findScenarioPreview([live, scenario], 'scenario-1'), scenario)
  assert.equal(findScenarioPreview([live, scenario], 'missing'), null)
})

test('decision record uses an immutable confirmation snapshot and actual apply counts', () => {
  const sheets = [makeSheet('s', [makeRow('row')])]
  const key = getProjectResourceKey('Concrete', 'm³')
  const scenario = { id: 'scenario-1', name: 'Quoted', rates: { [key]: '20' }, quotes: { [key]: { supplier: 'Supplier A', validUntil: '2027-01-01' } }, escalationPercent: 5, contingencyPercent: 10 }
  const preview = buildResourceScenarioPreview(sheets, scenario.rates)
  const planning = buildScenarioPlanningTotals(preview, scenario.escalationPercent, scenario.contingencyPercent)
  const item = preview.items[0]
  const quoteChecks = [{ item, expired: false, currencyMismatch: false }]
  const confirmation = snapshotScenarioConfirmation({ projectId: 'p', scenario, changedItems: [item], preview, planning, quoteChecks, affectedRows: 1, worksheetCount: 1, projectCurrency: 'USD', confirmedAt: '2026-01-01T00:00:00.000Z' })
  scenario.name = 'Renamed later'
  scenario.quotes[key].supplier = 'Changed later'
  scenario.escalationPercent = 90
  const record = buildScenarioDecisionRecord(confirmation, 'Accepted', false, { resourceCount: 1, rowCount: 2, sheetCount: 1 }, '2026-01-02T00:00:00.000Z', 'record-1')
  assert.equal(record.scenarioName, 'Quoted')
  assert.equal(record.resources[0].quote.supplier, 'Supplier A')
  assert.equal(record.escalationPercent, 5)
  assert.equal(record.rowCount, 2)
  assert.equal(record.sheetCount, 1)
})
