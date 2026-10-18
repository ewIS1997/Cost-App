import { validateScenarioCollection } from './resourceScenarios.js'

const storageKey = (projectId) => `resource-scenarios-v2:${projectId}`
const legacyStorageKey = (projectId) => `resource-scenarios-v1:${projectId}`

export function loadResourceScenarios(projectId, storage) {
  let target
  let raw
  try {
    target = storage ?? globalThis.localStorage
    raw = target?.getItem(storageKey(projectId))
  } catch {
    return { scenarios: [], saved: false, invalid: false, unavailable: true, migrated: false, canSave: false }
  }
  try {
    if (!raw) {
      const legacyRaw = target?.getItem(legacyStorageKey(projectId))
      if (!legacyRaw) return { scenarios: [], saved: true, invalid: false, migrated: false, canSave: true }
      const legacy = JSON.parse(legacyRaw)
      if (legacy?.version !== 1 || !validateScenarioCollection(legacy.scenarios)) return { scenarios: [], saved: false, invalid: true, migrated: false, canSave: false }
      return { scenarios: legacy.scenarios.map((scenario) => ({ ...scenario, quotes: {}, escalationPercent: 0, contingencyPercent: 0 })), saved: true, invalid: false, migrated: true, canSave: true }
    }
    const parsed = JSON.parse(raw)
    if (parsed?.version !== 2 || !validateScenarioCollection(parsed.scenarios)) return { scenarios: [], saved: false, invalid: true, migrated: false, canSave: false }
    return { scenarios: parsed.scenarios, saved: true, invalid: false, migrated: false, canSave: true }
  } catch {
    return { scenarios: [], saved: false, invalid: true, unavailable: false, migrated: false, canSave: false }
  }
}

export function saveResourceScenarios(projectId, scenarios, storage) {
  try {
    if (!validateScenarioCollection(scenarios)) return false
    const target = storage ?? globalThis.localStorage
    target?.setItem(storageKey(projectId), JSON.stringify({ version: 2, scenarios }))
    return Boolean(target)
  } catch {
    return false
  }
}

const decisionStorageKey = (projectId) => `resource-scenario-decisions-v1:${projectId}`

export function loadScenarioDecisions(projectId, storage) {
  let target
  let raw
  try {
    target = storage ?? globalThis.localStorage
    raw = target?.getItem(decisionStorageKey(projectId))
  } catch { return { records: [], saved: false, invalid: false, unavailable: true } }
  try {
    if (!raw) return { records: [], saved: true, invalid: false }
    const parsed = JSON.parse(raw)
    if (parsed?.version !== 1 || !Array.isArray(parsed.records) || parsed.records.length > 50 || parsed.records.some((record) => !record || typeof record.id !== 'string' || typeof record.scenarioName !== 'string' || typeof record.reason !== 'string')) return { records: [], saved: false, invalid: true }
    return { records: parsed.records, saved: true, invalid: false }
  } catch { return { records: [], saved: false, invalid: true, unavailable: false } }
}

export function saveScenarioDecisions(projectId, records, storage) {
  try {
    if (!Array.isArray(records) || records.length > 50) return false
    const target = storage ?? globalThis.localStorage
    target?.setItem(decisionStorageKey(projectId), JSON.stringify({ version: 1, records }))
    return Boolean(target)
  } catch { return false }
}
