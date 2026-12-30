import { getTotalCost } from './calculations.js'
import { getResourceCategory } from './resourceCategories.js'
import { getProjectResourceKey } from './projectResources.js'
import { NUMERIC_ABSOLUTE_LIMIT } from './constants.js'
import { adjustmentKey, factorLabels } from './resourcePricing.js'

export const COST_SHEET_ADJUSTMENT_KEYS = Object.freeze(Object.keys(factorLabels).map(adjustmentKey))
const DEFAULT_ADJUSTMENT = Object.freeze({ mode: 'amount', value: 0 })

export function formatCostSheetAdjustmentValue(value, mode) {
  if (!Number.isFinite(value)) return ''
  if (mode === 'amount') return value.toFixed(2)
  const rounded = Math.round((value + Number.EPSILON) * 1000) / 1000
  return String(rounded)
}

export function normalizeCostSheetAdjustments(value = {}) {
  return Object.fromEntries(COST_SHEET_ADJUSTMENT_KEYS.map((key) => {
    const adjustment = value?.[key]
    return [key, adjustment && ['percentage', 'amount'].includes(adjustment.mode) && Number.isFinite(adjustment.value)
      ? { mode: adjustment.mode, value: adjustment.value }
      : { ...DEFAULT_ADJUSTMENT }]
  }))
}

export function validateCostSheetAdjustments(value) {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Cost Sheet adjustments must be an object.']
  for (const key of COST_SHEET_ADJUSTMENT_KEYS) {
    if (value[key] === undefined) continue
    const adjustment = value[key]
    if (value.pricingVersion === 1 && ['profit', 'externalProfit'].includes(key) && adjustment?.mode === 'percentage' && adjustment.value >= 100) return ['Profit margin must be below 100%.']
    if (!adjustment || typeof adjustment !== 'object' || Array.isArray(adjustment)
      || !['percentage', 'amount'].includes(adjustment.mode)
      || typeof adjustment.value !== 'number' || !Number.isFinite(adjustment.value)
      || adjustment.value < 0 || adjustment.value > NUMERIC_ABSOLUTE_LIMIT) {
      return [`Cost Sheet ${key} adjustment is invalid.`]
    }
  }
  return []
}

export function classifyCostSheetResource(category) {
  if (category === 'fabrication') return 'fabrication'
  if (category === 'installation') return 'installation'
  return 'material'
}

export function summarizeCostSheetResources(sheets = [], unassignedItems = [], resourceCategories = {}, keywords, external = {}) {
  const groups = new Map()
  const fabricationResources = new Map()
  const installationResources = new Map()
  const externalResources = new Map()
  let incompleteCostLines = 0
  let incompleteQuantityLines = 0
  let unnamedKnownCost = 0
  let unnamedCostLineCount = 0
  let unnamedIncompleteCostLines = 0
  const locations = [
    ...[...sheets].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).flatMap((sheet) => sheet.data?.rows ?? []),
    ...unassignedItems.flatMap((item) => item.rows ?? []),
  ]

  for (const row of locations) {
    const key = getProjectResourceKey(row.resource, row.unit)
    if (!key) {
      const hasCostInputs = [row.cqbi, row.cr, row.rate, row.boqQty].some((value) => value !== null && value !== undefined)
      if (!hasCostInputs) continue
      const totalCost = getTotalCost(row)
      if (totalCost === null) unnamedIncompleteCostLines += 1
      else { unnamedKnownCost += totalCost; unnamedCostLineCount += 1 }
      continue
    }
    const category = external[key] ? 'external' : classifyCostSheetResource(getResourceCategory(resourceCategories, row.resource, row.unit, keywords))
    const totalCost = getTotalCost(row)
    const inputs = [row.cqbi, row.cr, row.boqQty]
    const rawQuantity = inputs.every((value) => typeof value === 'number' && Number.isFinite(value)) ? inputs[0] * inputs[1] * inputs[2] : null
    const quantity = Number.isFinite(rawQuantity) ? rawQuantity : null
    if (totalCost === null) incompleteCostLines += 1
    if (quantity === null) incompleteQuantityLines += 1

    if (category !== 'material') {
      const resources = category === 'external' ? externalResources : category === 'fabrication' ? fabricationResources : installationResources
      if (!resources.has(key)) resources.set(key, { key, name: String(row.resource ?? ''), unit: String(row.unit ?? '').trim(), totalCost: 0, totalQuantity: 0, incompleteQuantityLines: 0 })
      const resource = resources.get(key)
      if (totalCost !== null) resource.totalCost += totalCost
      if (quantity !== null) resource.totalQuantity += quantity
      else resource.incompleteQuantityLines += 1
      continue
    }
    if (!groups.has(key)) groups.set(key, { key, name: String(row.resource).trim(), unit: String(row.unit ?? '').trim(), totalQuantity: 0, totalCost: 0 })
    const group = groups.get(key)
    if (quantity !== null) group.totalQuantity += quantity
    if (totalCost !== null) group.totalCost += totalCost
  }

  const materials = [...groups.values()].map((resource) => ({
    ...resource,
    averageCost: resource.totalQuantity !== 0 ? resource.totalCost / resource.totalQuantity : null,
  })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.unit.localeCompare(b.unit, undefined, { sensitivity: 'base' }))
  const materialCost = materials.reduce((sum, resource) => sum + resource.totalCost, 0)
  const withUnitCosts = (resources) => [...resources.values()].map((resource) => ({
    ...resource,
    unitCost: resource.totalQuantity !== 0 && Number.isFinite(resource.totalCost / resource.totalQuantity)
      ? resource.totalCost / resource.totalQuantity
      : null,
  }))
  const fabrications = withUnitCosts(fabricationResources)
  const installations = withUnitCosts(installationResources)
  const fabricationCost = fabrications.reduce((sum, resource) => sum + resource.totalCost, 0)
  const installationCost = installations.reduce((sum, resource) => sum + resource.totalCost, 0)
  const externals = withUnitCosts(externalResources)
  const externalCost = externals.reduce((sum, resource) => sum + resource.totalCost, 0)
  return { materials, fabrications, installations, externals, externalCost, materialCost, fabricationCost, installationCost, incompleteCostLines, incompleteQuantityLines, unnamedKnownCost, unnamedCostLineCount, unnamedIncompleteCostLines }
}

export function commercialCostSheet(pricing) {
  const { commercial, issues, adjustments, settings, amounts } = pricing
  const factors = Object.fromEntries(Object.keys(factorLabels).map(field => [adjustmentKey(field), {
    percentage: pricing.unavailable.includes(field) ? null : settings[field], amount: amounts[field],
  }]))
  const rows = [
    ['Internal direct cost', commercial.internalDirect], ['External Works direct cost', commercial.externalCost],
    ['Total direct cost', commercial.directCost], ['Wastage', amounts.wastage], ['Transportation', amounts.transportation],
    ['Head Office / Overhead', amounts.overhead], ['Total cost before profit', commercial.totalCost],
    ['Internal profit', amounts.profit], ['External Works profit', amounts.externalProfit],
    ['BOQ rounding adjustment', commercial.rounding], ['Total estimated profit', commercial.estimatedProfit],
    ['Effective margin (%)', commercial.margin, 'percent'],
  ]
  return { ...commercial, ...factors, adjustments, issues, rows }
}

export function resolveCostSheetAdjustment(adjustment = DEFAULT_ADJUSTMENT, base = 0) {
  const { mode, value } = { ...DEFAULT_ADJUSTMENT, ...adjustment }
  if (!Number.isFinite(base) || !Number.isFinite(value)) return { amount: null, percentage: null, error: 'Adjustment calculation is not finite.' }
  const amount = mode === 'percentage' ? base * value / 100 : value
  if (!Number.isFinite(amount)) return { amount: null, percentage: null, error: 'Adjustment calculation exceeds the supported range.' }
  const percentage = mode === 'percentage' ? value : base === 0 ? (amount === 0 ? 0 : null) : amount / base * 100
  return Number.isFinite(percentage) || percentage === null
    ? { amount, percentage, error: '' }
    : { amount: null, percentage: null, error: 'Adjustment percentage is not finite.' }
}

export function calculateCostSheet(summary, adjustments = {}, transportBase) {
  const normalized = normalizeCostSheetAdjustments(adjustments)
  const wastage = resolveCostSheetAdjustment(normalized.wastage, summary.materialCost)
  const materialIncludingWastage = summary.materialCost + (wastage.amount ?? 0)
  const directCost = materialIncludingWastage + summary.fabricationCost + summary.installationCost
  const transportation = resolveCostSheetAdjustment(normalized.transportation, transportBase ?? directCost)
  if (transportBase <= 0 && normalized.transportation.mode === 'amount' && normalized.transportation.value > 0) {
    transportation.amount = 0
    transportation.percentage = null
  }
  const overheads = resolveCostSheetAdjustment(normalized.overheads, directCost)
  const profit = resolveCostSheetAdjustment(normalized.profit, directCost)
  const sellingPrice = directCost + (transportation.amount ?? 0) + (overheads.amount ?? 0) + (profit.amount ?? 0)
  const error = [wastage, transportation, overheads, profit].find((item) => item.error)?.error ?? ''
  return { ...summary, adjustments: normalized, wastage, materialIncludingWastage, directCost, transportation, overheads, profit, sellingPrice, error }
}
