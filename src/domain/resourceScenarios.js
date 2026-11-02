import { getTotalCost } from './calculations.js'
import { getProjectResourceKey } from './projectResources.js'
import { parseNumericEdit } from './numericExpressions.js'

export const RESOURCE_SCENARIO_LIMIT = 20
export const RESOURCE_SCENARIO_NAME_LIMIT = 100
export const RESOURCE_SCENARIO_RATE_LIMIT = 100
export const RESOURCE_SCENARIO_DECISION_LIMIT = 50
export const RESOURCE_SCENARIO_QUOTE_LIMITS = Object.freeze({ supplier: 100, quoteReference: 100, currency: 12, note: 500 })

export function validateScenarioName(name, scenarios = [], editingId = null) {
  const normalized = String(name ?? '').trim()
  if (!normalized) return 'Enter a scenario name.'
  if (normalized.length > RESOURCE_SCENARIO_NAME_LIMIT) return `Scenario names must be ${RESOURCE_SCENARIO_NAME_LIMIT} characters or fewer.`
  if (scenarios.some((scenario) => scenario.id !== editingId && scenario.name.trim().toLocaleLowerCase() === normalized.toLocaleLowerCase())) return 'A scenario with this name already exists.'
  return null
}

function resourceMap(sheets, unassignedItems = []) {
  const map = new Map()
  const rows = [...sheets.flatMap((sheet) => (sheet.data?.rows ?? []).map((row) => ({ row }))), ...unassignedItems.flatMap((item) => (item.rows ?? []).map((row) => ({ row })))]
  for (const { row } of rows) {
    const key = getProjectResourceKey(row.resource, row.unit)
    if (key && !map.has(key)) map.set(key, { name: String(row.resource ?? '').trim(), unit: String(row.unit ?? '').trim() })
  }
  return map
}

const rowSnapshot = (location, row) => ({
  ...(location.sheetId ? { sheetId: location.sheetId } : { itemId: location.itemId }),
  rowId: row.id,
  resource: row.resource,
  unit: row.unit,
  rate: row.rate,
  rateExpression: row.expressions?.rate ?? null,
  cqbi: row.cqbi,
  cr: row.cr,
  boqQty: row.boqQty,
  override: row.override,
})

export function buildResourceScenarioPreview(sheets = [], rates = {}, unassignedItems = []) {
  const resources = resourceMap(sheets, unassignedItems)
  const parsedRates = {}
  const errors = {}
  for (const [key, text] of Object.entries(rates)) {
    if (!String(text ?? '').trim()) { errors[key] = 'Enter a rate or remove this scenario override.'; continue }
    if (!resources.has(key)) { errors[key] = 'This resource no longer exists in the project. Remove the override.'; continue }
    const parsed = parseNumericEdit(text, 'rate')
    if (parsed.error || parsed.value === null) errors[key] = parsed.error || 'Enter a valid rate.'
    else parsedRates[key] = parsed
  }
  const items = Object.entries(parsedRates).map(([key, parsed]) => ({
    key,
    ...resources.get(key),
    expression: parsed.expression,
    rate: parsed.value,
    currentRates: new Set(),
    rowCount: 0,
    sheetIds: new Set(),
    unassignedRowCount: 0,
    impact: 0,
    comparableRows: 0,
    newlyPricedRows: 0,
    newlyPricedCost: 0,
    incompleteRows: 0,
    snapshots: [],
  }))
  const itemByKey = new Map(items.map((item) => [item.key, item]))
  let currentKnownCost = 0
  let projectedKnownCost = 0
  let comparableImpact = 0
  let newlyPricedCost = 0
  let incompleteRows = 0
  let projectRows = 0
  const expectedRows = []
  const locations = [
    ...sheets.flatMap((sheet) => (sheet.data?.rows ?? []).map((row) => ({ sheetId: sheet.id, row }))),
    ...unassignedItems.flatMap((item) => (item.rows ?? []).map((row) => ({ itemId: item.id, row }))),
  ]
  for (const location of locations) {
    const { row } = location
    projectRows++
    expectedRows.push(rowSnapshot(location, row))
    const current = getTotalCost(row)
    if (current !== null) currentKnownCost += current
    const item = itemByKey.get(getProjectResourceKey(row.resource, row.unit))
    const projected = item ? getTotalCost({ ...row, rate: item.rate }) : current
    if (projected !== null) projectedKnownCost += projected
    if (current !== null && projected !== null) {
      const delta = projected - current
      comparableImpact += delta
      if (item) { item.impact += delta; item.comparableRows++ }
    } else if (projected === null) {
      incompleteRows++
      if (item) item.incompleteRows++
    } else if (current === null) {
      newlyPricedCost += projected
      if (item) { item.newlyPricedCost += projected; item.newlyPricedRows++ }
    }
    if (item) {
      item.rowCount++
      if (location.sheetId) item.sheetIds.add(location.sheetId)
      else item.unassignedRowCount++
      if (typeof row.rate === 'number' && Number.isFinite(row.rate)) item.currentRates.add(row.rate)
      item.snapshots.push(rowSnapshot(location, row))
    }
  }
  return {
    items: items.map((item) => ({ ...item, currentRates: [...item.currentRates], sheetIds: [...item.sheetIds] })),
    errors,
    currentKnownCost,
    projectedKnownCost,
    comparableImpact,
    newlyPricedCost,
    incompleteRows,
    projectRows,
    complete: incompleteRows === 0,
    expectedRows,
  }
}

export function rankScenarioCostDrivers(preview) {
  return [...preview.items].sort((left, right) => Math.abs(right.impact) - Math.abs(left.impact)
    || left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
    || left.unit.localeCompare(right.unit, undefined, { sensitivity: 'base' }))
}

export function findScenarioPreview(previews, scenarioId) {
  return previews.find((entry) => entry.scenario?.id === scenarioId) ?? null
}

export function buildScenarioPlanningTotals(preview, escalationPercent = 0, contingencyPercent = 0) {
  const escalation = Number(escalationPercent)
  const contingency = Number(contingencyPercent)
  const validPercent = (value) => Number.isFinite(value) && value >= 0 && value <= 100 && Math.abs(Math.round(value * 100) - value * 100) < 1e-8
  if (!validPercent(escalation) || !validPercent(contingency)) return { error: 'Percentages must be between 0 and 100 with at most two decimal places.' }
  const escalationAmount = preview.projectedKnownCost * escalation / 100
  const escalatedSubtotal = preview.projectedKnownCost + escalationAmount
  const contingencyAmount = escalatedSubtotal * contingency / 100
  const planningSubtotal = escalatedSubtotal + contingencyAmount
  if (![escalationAmount, escalatedSubtotal, contingencyAmount, planningSubtotal].every(Number.isFinite)) return { error: 'Planning adjustment produces a non-finite total.' }
  return { escalationPercent: escalation, contingencyPercent: contingency, escalationAmount, escalatedSubtotal, contingencyAmount, planningSubtotal }
}

function validDate(value) {
  if (value === '') return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validateScenarioQuote(quote = {}, { projectCurrency = '', today = new Date().toISOString().slice(0, 10) } = {}) {
  const errors = {}
  for (const [field, limit] of Object.entries(RESOURCE_SCENARIO_QUOTE_LIMITS)) {
    if (typeof (quote[field] ?? '') !== 'string' || (quote[field] ?? '').length > limit) errors[field] = `Must be text of ${limit} characters or fewer.`
  }
  for (const field of ['quoteDate', 'validUntil']) if (!validDate(quote[field] ?? '')) errors[field] = 'Enter a valid calendar date.'
  if (quote.quoteDate && quote.validUntil && quote.validUntil < quote.quoteDate) errors.validUntil = 'Validity date cannot be before the quote date.'
  const expired = Boolean(quote.validUntil && quote.validUntil < today)
  const currencyMismatch = Boolean(quote.currency?.trim() && projectCurrency?.trim() && quote.currency.trim().toLocaleLowerCase() !== projectCurrency.trim().toLocaleLowerCase())
  return { errors, expired, currencyMismatch }
}

export function snapshotScenarioConfirmation({ projectId, scenario, changedItems, preview, planning, quoteChecks, affectedRows, worksheetCount, projectCurrency, confirmedAt = new Date().toISOString() }) {
  return {
    projectId,
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    projectCurrency,
    confirmedAt,
    expectedRows: preview.expectedRows.map((row) => ({ ...row })),
    changedItems: changedItems.map((item) => ({
      key: item.key, name: item.name, unit: item.unit, rate: item.rate, expression: item.expression,
      currentRates: [...item.currentRates], sheetIds: [...item.sheetIds],
      snapshots: item.snapshots.map((row) => ({ ...row })),
      quote: scenario.quotes?.[item.key] ? { ...scenario.quotes[item.key] } : null,
    })),
    affectedRows,
    worksheetCount,
    preview: {
      comparableImpact: preview.comparableImpact,
      newlyPricedCost: preview.newlyPricedCost,
      newlyPricedRows: preview.items.reduce((sum, item) => sum + item.newlyPricedRows, 0),
      incompleteRows: preview.incompleteRows,
      projectedKnownCost: preview.projectedKnownCost,
    },
    planning: planning ? { ...planning } : null,
    quoteChecks: quoteChecks.map(({ item, expired, currencyMismatch }) => ({ key: item.key, expired, currencyMismatch })),
  }
}

export function buildScenarioDecisionRecord(confirmation, reason, quoteAcknowledged, result, appliedAt = new Date().toISOString(), id) {
  return {
    id,
    scenarioId: confirmation.scenarioId,
    scenarioName: confirmation.scenarioName,
    appliedAt,
    reason: reason.trim(),
    quoteAcknowledged: Boolean(quoteAcknowledged),
    resources: confirmation.changedItems.map((item) => ({
      key: item.key, name: item.name, unit: item.unit,
      previousRates: item.snapshots.map((snapshot) => snapshot.rate),
      rate: item.rate, expression: item.expression, quote: item.quote ? { ...item.quote } : null,
    })),
    comparableImpact: confirmation.preview.comparableImpact,
    newlyPricedCost: confirmation.preview.newlyPricedCost,
    newlyPricedRows: confirmation.preview.newlyPricedRows,
    incompleteRows: confirmation.preview.incompleteRows,
    escalationPercent: confirmation.planning?.escalationPercent ?? 0,
    escalationAmount: confirmation.planning?.escalationAmount ?? 0,
    contingencyPercent: confirmation.planning?.contingencyPercent ?? 0,
    contingencyAmount: confirmation.planning?.contingencyAmount ?? 0,
    planningSubtotal: confirmation.planning?.planningSubtotal ?? confirmation.preview.projectedKnownCost,
    resourceCount: result.resourceCount,
    rowCount: result.rowCount,
    sheetCount: result.sheetCount,
  }
}

export function validateScenarioRecord(scenario) {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) return false
  if (typeof scenario.id !== 'string' || !scenario.id || typeof scenario.name !== 'string' || !scenario.name.trim() || scenario.name.length > RESOURCE_SCENARIO_NAME_LIMIT) return false
  if (!scenario.rates || typeof scenario.rates !== 'object' || Array.isArray(scenario.rates) || Object.keys(scenario.rates).length > RESOURCE_SCENARIO_RATE_LIMIT) return false
  if (!Object.entries(scenario.rates).every(([key, value]) => typeof key === 'string' && typeof value === 'string' && value.length <= 256)) return false
  if (scenario.quotes !== undefined && (!scenario.quotes || typeof scenario.quotes !== 'object' || Array.isArray(scenario.quotes))) return false
  if (scenario.quotes && !Object.entries(scenario.quotes).every(([key, quote]) => typeof key === 'string' && quote && typeof quote === 'object' && !Array.isArray(quote)
    && Object.entries(RESOURCE_SCENARIO_QUOTE_LIMITS).every(([field, limit]) => typeof (quote[field] ?? '') === 'string' && (quote[field] ?? '').length <= limit)
    && ['quoteDate', 'validUntil'].every((field) => typeof (quote[field] ?? '') === 'string' && (quote[field] ?? '').length <= 10))) return false
  return ['escalationPercent', 'contingencyPercent'].every((field) => scenario[field] === undefined || (typeof scenario[field] === 'number' && Number.isFinite(scenario[field])))
}

export function validateScenarioCollection(scenarios) {
  return Array.isArray(scenarios) && scenarios.length <= RESOURCE_SCENARIO_LIMIT && scenarios.every(validateScenarioRecord)
    && new Set(scenarios.map((scenario) => scenario.name.trim().toLocaleLowerCase())).size === scenarios.length
}

export function validateScenarioDecisions(records) {
  if (!Array.isArray(records) || records.length > RESOURCE_SCENARIO_DECISION_LIMIT) return false
  const ids = new Set()
  return records.every((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.id !== 'string' || !record.id || ids.has(record.id)
      || typeof record.scenarioId !== 'string' || !record.scenarioId || typeof record.scenarioName !== 'string'
      || typeof record.reason !== 'string' || !Number.isFinite(Date.parse(record.appliedAt)) || !Array.isArray(record.resources)) return false
    ids.add(record.id)
    return record.resources.every((resource) => resource && typeof resource === 'object' && typeof resource.key === 'string'
      && typeof resource.name === 'string' && Array.isArray(resource.previousRates)
      && resource.previousRates.every((rate) => rate === null || (typeof rate === 'number' && Number.isFinite(rate)))
      && typeof resource.rate === 'number' && Number.isFinite(resource.rate)
      && (resource.expression == null || typeof resource.expression === 'string'))
  })
}

export function areScenarioRowsCurrent(sheets, expectedRows, resourceKeys = [], unassignedItems = []) {
  const actual = new Map()
  const actualCounts = new Map(resourceKeys.map((key) => [key, 0]))
  const locations = [
    ...sheets.flatMap((sheet) => (sheet.data?.rows ?? []).map((row) => ({ sheetId: sheet.id, row }))),
    ...unassignedItems.flatMap((item) => (item.rows ?? []).map((row) => ({ itemId: item.id, row }))),
  ]
  for (const { sheetId, itemId, row } of locations) {
    const key = getProjectResourceKey(row.resource, row.unit)
    if (actualCounts.has(key)) actualCounts.set(key, actualCounts.get(key) + 1)
    actual.set(`${sheetId ? `sheet:${sheetId}` : `item:${itemId}`}:${row.id}`, rowSnapshot({ sheetId, itemId }, row))
  }
  const expectedCounts = new Map(resourceKeys.map((key) => [key, 0]))
  for (const snapshot of expectedRows) {
    const key = getProjectResourceKey(snapshot.resource, snapshot.unit)
    if (expectedCounts.has(key)) expectedCounts.set(key, expectedCounts.get(key) + 1)
    const locationKey = `${snapshot.sheetId ? `sheet:${snapshot.sheetId}` : `item:${snapshot.itemId}`}:${snapshot.rowId}`
    if (JSON.stringify(actual.get(locationKey)) !== JSON.stringify(snapshot)) return false
  }
  return resourceKeys.every((key) => actualCounts.get(key) === expectedCounts.get(key))
}
