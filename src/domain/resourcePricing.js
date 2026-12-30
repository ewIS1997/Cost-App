import Decimal from 'decimal.js'
import { getProjectResourceKey } from './projectResources.js'
import { normalizeBoqCode } from './normalization.js'
import { getTotalCost } from './calculations.js'
import { getResourceCategory, validResourceKeywords } from './resourceCategories.js'
import { NUMERIC_ABSOLUTE_LIMIT } from './constants.js'

const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP })
const zero = new Money(0)
export const factorLabels = {
  wastage: 'Wastage', transportation: 'Transportation', overhead: 'Head Office / Overhead',
  profit: 'Profit Margin', externalProfit: 'External Works Profit Margin',
}

export const adjustmentKey = field => field === 'overhead' ? 'overheads' : field

// Old Cost Sheets used independent markups. Only freight was already shared.
export function projectAdjustments(project = {}) {
  const legacy = pricingSettings(project)
  const stored = project.costSheetAdjustments
  const adjustments = { pricingVersion: 1 }
  for (const field of Object.keys(factorLabels)) {
    const key = adjustmentKey(field)
    const shared = stored?.pricingVersion === 1 || field === 'transportation'
    adjustments[key] = (shared && stored?.[key]) || { mode: 'percentage', value: legacy[field] ?? 0 }
  }
  return adjustments
}

export function pricingSettings(project = {}) {
  // Migrate a previously configured Cost Share to its equivalent margin, once.
  const legacyMargin = !project.resourcePricing && project.pricingFactor
    ? new Money(1).minus(project.pricingFactor).times(100).toNumber() : 0
  return { wastage: 0, overhead: 0, profit: legacyMargin, externalProfit: 0, external: {}, ...project.resourcePricing }
}

export function validFactor(key, value) {
  return Object.hasOwn(factorLabels, key) && Number.isFinite(value) && value >= 0 &&
    (key !== 'transportation' || value <= NUMERIC_ABSOLUTE_LIMIT) &&
    (!(key === 'profit' || key === 'externalProfit') || value < 100)
}

export function validPricing(settings) {
  if (settings === undefined) return true
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false
  return Object.entries(settings).every(([key, value]) => {
    if (key === 'keywords') return validResourceKeywords(value)
    if (key !== 'external') return validFactor(key, value)
    return value && typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([id, flag]) => {
      try {
        const parts = JSON.parse(id)
        return flag === true && Array.isArray(parts) && parts.every(p => typeof p === 'string') && getProjectResourceKey(...parts) === id
      } catch { return false }
    })
  })
}

export function resourceKey(row) {
  return getProjectResourceKey(row?.resource, row?.unit)
}

export function pricingItemId(sheetId, row) {
  return row.sourceItemId ? `import:${row.sourceItemId}` : `${sheetId}:${normalizeBoqCode(row.boqCode) || '__unassigned__'}`
}

// Group linear costs before applying factors. Never round individual allocations.
function collectItemCosts(rows, settings, categories = {}) {
  const groups = { standard: zero, fabrication: zero, installation: zero, external: zero }
  let quantity = null, incomplete = 0, allocated = 0
  for (const row of rows) {
    if (Number.isFinite(row.boqQty)) quantity = quantity === null ? row.boqQty : Math.max(quantity, row.boqQty)
    const key = resourceKey(row)
    if (!key) continue
    allocated++
    if (getTotalCost(row) === null) { incomplete++; continue }
    const category = getResourceCategory(categories, row.resource, row.unit, settings.keywords)
    const group = settings.external[key] ? 'external' : ['fabrication', 'installation'].includes(category) ? category : 'standard'
    groups[group] = groups[group].plus(new Money(row.cqbi).times(row.cr).times(row.rate).times(row.boqQty))
  }
  const { standard, fabrication, installation, external } = groups
  const internal = standard.plus(fabrication).plus(installation)
  const direct = internal.plus(external)
  return { groups, quantity, incomplete, allocated, direct, internal }
}

export function priceBoqItem(rows, settings, categories = {}) {
  return priceItem(collectItemCosts(rows, settings, categories), settings)
}

function priceItem({ groups, quantity, incomplete, allocated, direct, internal }, settings, fixedProfit = {}) {
  const { external } = groups
  const wastage = groups.standard.times(settings.wastage).div(100)
  const adjusted = internal.plus(wastage)
  const transportation = adjusted.times(settings.transportation ?? 0).div(100)
  const overhead = adjusted.times(settings.overhead).div(100)
  const cost = adjusted.plus(transportation).plus(overhead)
  const gross = fixedProfit.profit ? cost.plus(cost.times(fixedProfit.profit)) : cost.times(100).div(new Money(100).minus(settings.profit))
  const externalGross = fixedProfit.externalProfit ? external.plus(external.times(fixedProfit.externalProfit)) : external.times(100).div(new Money(100).minus(settings.externalProfit))
  const calculated = gross.plus(externalGross)
  const rate = quantity > 0 && allocated > incomplete ? calculated.div(quantity).toDecimalPlaces(2) : null
  const total = rate?.times(quantity).toDecimalPlaces(2)
  const profit = total?.minus(cost).minus(external)
  const amounts = { wastage, transportation, overhead, profit: gross.minus(cost), externalProfit: externalGross.minus(external) }
  const values = { ...groups, direct, ...amounts, rate, total, adjustment: total?.minus(calculated),
    estimatedProfit: profit, margin: total && !total.isZero() ? profit.times(100).div(total) : null }
  const item = { quantity, incomplete, allocated }
  for (const [key, value] of Object.entries(values)) {
    item[key] = value?.toNumber() ?? null
    if (item[key] !== null && !Number.isFinite(item[key])) throw new RangeError('Price exceeds the supported numeric range.')
  }
  return { item, amounts, total }
}

// Keep precise Decimal factors private and tied to the lifetime of the pricing result.
const resolvedFactors = new WeakMap()

export function calculateProjectPricing(project, sheets = [], previewSheets = null, pricing = null) {
  const cached = resolvedFactors.get(pricing)
  if (previewSheets && cached?.project === project && cached?.sheets === sheets) {
    return priceSheets({ ...project, unassignedItems: [] }, previewSheets, null, cached)
  }
  return priceSheets(project, sheets, previewSheets)
}

function priceSheets(project, sheets, previewSheets, projectFactors = null) {
  const settings = pricingSettings(project)
  const adjustments = projectAdjustments(project)
  const groups = new Map(), items = new Map()
  const amounts = { wastage: zero, transportation: zero, overhead: zero, profit: zero, externalProfit: zero }
  let total = zero, unallocated = 0, invalidQuantity = 0, incomplete = 0, overflow = 0
  for (const sheet of sheets) {
    for (const row of sheet.data.rows) {
      if (!row.sourceItemId && !normalizeBoqCode(row.boqCode)) {
        if (resourceKey(row) || getTotalCost(row)) unallocated++
        continue
      }
      const id = pricingItemId(sheet.id, row)
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(row)
    }
  }
  for (const item of project.unassignedItems ?? []) {
    const id = item.sourceItemId ? `import:${item.sourceItemId}` : `unassigned:${item.id}`
    if (!groups.has(id)) groups.set(id, item.rows ?? [])
  }
  let standard = zero, internal = zero, external = zero
  const costs = new Map()
  for (const [id, rows] of groups) {
    unallocated += rows.filter(row => !resourceKey(row) && getTotalCost(row)).length
    const entry = collectItemCosts(rows, settings, project.resourceCategories)
    costs.set(id, entry)
    if (entry.quantity > 0 && entry.allocated > entry.incomplete) {
      standard = standard.plus(entry.groups.standard)
      internal = internal.plus(entry.internal)
      external = external.plus(entry.groups.external)
    }
  }
  const rates = {}, fixedProfit = {}, unavailable = []
  function resolve(field, base, margin = false) {
    if (projectFactors) {
      rates[field] = projectFactors.rates[field]
      settings[field] = rates[field].toNumber()
      if (projectFactors.fixedProfit[field]) fixedProfit[field] = projectFactors.fixedProfit[field]
      if (projectFactors.unavailable.includes(field)) unavailable.push(field)
      return base.times(rates[field]).div(100)
    }
    const { mode, value } = adjustments[adjustmentKey(field)]
    const fixed = mode === 'amount'
    if (fixed && value && !base.gt(0)) unavailable.push(field)
    const amount = fixed && base.gt(0) ? new Money(value) : zero
    if (fixed && margin) fixedProfit[field] = base.gt(0) ? amount.div(base) : zero
    rates[field] = !fixed ? new Money(value) : amount.isZero() ? zero : amount.times(100).div(margin ? base.plus(amount) : base)
    settings[field] = rates[field].toNumber()
    return fixed ? amount : base.times(value).div(100)
  }
  const transportBase = internal.plus(resolve('wastage', standard))
  const costBase = transportBase.plus(resolve('transportation', transportBase)).plus(resolve('overhead', transportBase))
  resolve('profit', costBase, true)
  resolve('externalProfit', external, true)
  // Apply the original Decimal rates before rounding each selected BOQ unit price.
  if (previewSheets) return priceSheets({ ...project, unassignedItems: [] }, previewSheets, null, { rates, fixedProfit, unavailable })
  let pricedInternal = zero, pricedExternal = zero, pricedStandard = zero
  for (const [id, entry] of costs) {
    let result
    try { result = priceItem(entry, rates, fixedProfit) }
    catch (error) { if (!(error instanceof RangeError)) throw error; overflow++; continue }
    const { item } = result
    items.set(id, item)
    incomplete += item.incomplete
    if (!result.total) { if (item.allocated && !(item.quantity > 0)) invalidQuantity++; continue }
    total = total.plus(result.total)
    pricedInternal = pricedInternal.plus(entry.internal)
    pricedExternal = pricedExternal.plus(entry.groups.external)
    pricedStandard = pricedStandard.plus(entry.groups.standard)
    for (const key of Object.keys(amounts)) amounts[key] = amounts[key].plus(result.amounts[key])
  }
  const issues = [unallocated && `${unallocated} unallocated lines`, invalidQuantity && `${invalidQuantity} items with missing or nonpositive quantities`,
    incomplete && `${incomplete} incomplete allocations`, overflow && `${overflow} out-of-range prices`].filter(Boolean)
  for (const field of unavailable) issues.push(`${factorLabels[field]} requires a positive eligible cost for a fixed amount`)
  const adjusted = pricedInternal.plus(amounts.wastage)
  const internalCost = adjusted.plus(amounts.transportation).plus(amounts.overhead)
  const totalCost = internalCost.plus(pricedExternal)
  const estimatedProfit = total.minus(totalCost)
  const numbers = values => Object.fromEntries(Object.entries(values).map(([key, amount]) => [key, amount.toNumber()]))
  const commercial = numbers({ internalDirect: pricedInternal, externalCost: pricedExternal, directCost: pricedInternal.plus(pricedExternal),
    materialIncludingWastage: pricedStandard.plus(amounts.wastage), adjusted, internalCost, totalCost,
    internalSelling: internalCost.plus(amounts.profit), externalSelling: pricedExternal.plus(amounts.externalProfit),
    rounding: estimatedProfit.minus(amounts.profit).minus(amounts.externalProfit).toDecimalPlaces(12), estimatedProfit, sellingPrice: total })
  commercial.margin = total.isZero() ? null : estimatedProfit.times(100).div(total).toNumber()
  const result = { settings, adjustments, commercial, unavailable, items, transportBase: transportBase.toNumber(), total: total.toNumber(), issues, amounts: numbers(amounts) }
  if (!projectFactors) resolvedFactors.set(result, { project, sheets, rates, fixedProfit, unavailable })
  return result
}
