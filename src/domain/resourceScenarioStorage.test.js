import test from 'node:test'
import assert from 'node:assert/strict'
import { loadResourceScenarios, loadScenarioDecisions, saveResourceScenarios, saveScenarioDecisions } from './resourceScenarioStorage.js'

function storage() {
  const values = new Map()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values }
}

test('saves and loads project-isolated scenario collections', () => {
  const store = storage()
  const scenarios = [{ id: 'one', name: 'Prices', rates: { concrete: '5(30+12)' } }]
  assert.equal(saveResourceScenarios('project-a', scenarios, store), true)
  assert.deepEqual(loadResourceScenarios('project-a', store).scenarios, scenarios)
  assert.deepEqual(loadResourceScenarios('project-b', store).scenarios, [])
})

test('rejects malformed stored drafts and reports storage failures', () => {
  const store = storage()
  store.values.set('resource-scenarios-v2:project-a', '{bad json')
  assert.equal(loadResourceScenarios('project-a', store).saved, false)
  store.values.set('resource-scenarios-v2:project-a', JSON.stringify({ version: 3, scenarios: [] }))
  assert.equal(loadResourceScenarios('project-a', store).invalid, true)
  const unavailable = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  const unavailableScenarios = loadResourceScenarios('project-a', unavailable)
  assert.equal(unavailableScenarios.saved, false)
  assert.equal(unavailableScenarios.invalid, false)
  assert.equal(unavailableScenarios.unavailable, true)
  assert.equal(loadScenarioDecisions('project-a', unavailable).unavailable, true)
  assert.equal(saveResourceScenarios('project-a', [], unavailable), false)
})

test('migrates v1 scenario drafts to v2 without discarding rates', () => {
  const store = storage()
  const legacy = [{ id: 'old', name: 'Old prices', rates: { concrete: '5(30+12)' } }]
  store.values.set('resource-scenarios-v1:p', JSON.stringify({ version: 1, scenarios: legacy }))
  const loaded = loadResourceScenarios('p', store)
  assert.equal(loaded.migrated, true)
  assert.equal(loaded.scenarios[0].rates.concrete, '5(30+12)')
  assert.equal(loaded.scenarios[0].escalationPercent, 0)
  assert.deepEqual(loaded.scenarios[0].quotes, {})
  assert.equal(saveResourceScenarios('p', loaded.scenarios, store), true)
  assert.equal(JSON.parse(store.values.get('resource-scenarios-v2:p')).version, 2)
})

test('stores decision history separately with a bounded record count', () => {
  const store = storage()
  const records = Array.from({ length: 50 }, (_, index) => ({ id: String(index), scenarioName: 'Prices', reason: 'Accepted' }))
  assert.equal(saveScenarioDecisions('p', records, store), true)
  assert.equal(loadScenarioDecisions('p', store).records.length, 50)
  assert.equal(loadScenarioDecisions('other', store).records.length, 0)
  assert.equal(saveScenarioDecisions('p', [...records, { id: '51', scenarioName: 'Prices', reason: 'Too many' }], store), false)
})
