import { getCost } from '../../domain/calculations.js'
import { calculateProjectPricing, resourceKey } from '../../domain/resourcePricing.js'
import Decimal from 'decimal.js'

export function effectivePricingFactor(project) {
  return project?.pricingFactor ?? 1
}

export function displayPricingFactor(value) {
  return String(value)
}

export function validatePricingFactor(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Error('Pricing Factor must be a number greater than 0 and at most 1.')
  }
  return value
}

// Decimal-safe half-away-from-zero rounding, using the decimal text representation.
export function roundCurrency(value) {
  if (!Number.isFinite(value)) throw new Error('The calculated price is outside the supported numeric range.')
  const sign = Math.sign(value)
  const absolute = Math.abs(value)
  const [coefficient, exponentText] = absolute.toString().toLowerCase().split('e')
  const exponent = Number(exponentText ?? 0)
  const [whole, fraction = ''] = coefficient.split('.')
  const digits = `${whole}${fraction}`
  const decimalPlaces = fraction.length - exponent
  const shift = 2 - decimalPlaces
  let cents
  if (shift >= 0) cents = BigInt(digits) * (10n ** BigInt(shift))
  else {
    const divisor = 10n ** BigInt(-shift)
    const integer = BigInt(digits)
    cents = integer / divisor + (integer % divisor * 2n >= divisor ? 1n : 0n)
  }
  const result = sign * Number(cents) / 100
  if (!Number.isFinite(result)) throw new Error('The rounded price is outside the supported numeric range.')
  return result
}

function calculateImportedItemUnitCost(rows, importedBoqQty) {
  if (!rows.length || typeof importedBoqQty !== 'number' || !Number.isFinite(importedBoqQty)
    || rows.some((row) => typeof row.boqQty !== 'number' || !Number.isFinite(row.boqQty))) {
    return { reason: 'Resource quantities and the imported BOQ quantity must be finite numbers.' }
  }

  const resourceQuantities = rows.map((row) => row.boqQty)
  const quantitiesAreEqual = resourceQuantities.every((quantity) => quantity === resourceQuantities[0])
  if (quantitiesAreEqual && resourceQuantities[0] !== importedBoqQty) {
    return { reason: 'Resource quantities must match the imported BOQ quantity when all resource quantities are equal.' }
  }

  const costs = rows.map(getCost)
  if (costs.some((cost) => typeof cost !== 'number' || !Number.isFinite(cost))) {
    return { unpriced: true, reason: 'One or more resource rows have no finite cost.' }
  }

  const rowTotalCosts = rows.map((row, index) => costs[index] * row.boqQty)
  if (rowTotalCosts.some((totalCost) => !Number.isFinite(totalCost))) {
    return { reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
  }

  const totalResourceCost = rowTotalCosts.reduce((sum, totalCost) => sum + totalCost, 0)
  const maxBoqQty = resourceQuantities.reduce((maximum, quantity) => Math.max(maximum, quantity), -Infinity)
  if (!Number.isFinite(totalResourceCost)) {
    return { reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
  }

  if (quantitiesAreEqual) {
    // Equal zero quantities retain the existing behavior: sum unit costs directly.
    const finalUnitCost = costs.reduce((sum, cost) => sum + cost, 0)
    return Number.isFinite(finalUnitCost)
      ? { finalUnitCost }
      : { reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
  }

  if (maxBoqQty === 0) return { reason: 'The largest resource BOQ quantity must be nonzero when resource quantities differ.' }
  const finalUnitCost = totalResourceCost / maxBoqQty
  return Number.isFinite(finalUnitCost)
    ? { finalUnitCost }
    : { reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
}

export function planBoqPricing({ project, sheets, metadata }) {
  const pricingFactor = validatePricingFactor(effectivePricingFactor(project))
  const prices = calculateProjectPricing(project ?? {}, sheets ?? []).items
  const locations = new Map()
  for (const sheet of sheets ?? []) for (const row of sheet.data.rows) if (row.sourceItemId) {
    const entries = locations.get(row.sourceItemId) ?? []
    let location = entries.find((entry) => entry.kind === 'assigned' && entry.sheet.id === sheet.id)
    if (!location) { location = { kind: 'assigned', sheet, rows: [] }; entries.push(location) }
    location.rows.push(row)
    locations.set(row.sourceItemId, entries)
  }
  for (const item of project?.unassignedItems ?? []) if (item.sourceItemId) {
    const entries = locations.get(item.sourceItemId) ?? []
    entries.push({ kind: 'unassigned', item, rows: item.rows ?? [] })
    locations.set(item.sourceItemId, entries)
  }
  const references = metadata?.references ?? []
  const items = references.map((reference) => {
    const entries = locations.get(reference.sourceItemId) ?? []
    const base = { ...reference, pricingFactor, currentBoqCode: '', status: 'conflict', reason: '', sellingUnitPrice: null, sellingTotalAmount: null, remark: '' }
    if (reference.workbookId !== metadata?.workbookId) return { ...base, reason: 'Source reference belongs to a different workbook.' }
    if (entries.length !== 1) return { ...base, status: entries.length ? 'conflict' : 'missing-reference', reason: entries.length ? 'Item identity appears in multiple locations.' : 'Imported item was deleted or is unavailable.' }
    const entry = entries[0]
    const rows = entry.rows
    const text = entry.kind === 'assigned' ? entry.sheet.data.reportItemText?.[reference.sourceItemId] : entry.item
    base.currentBoqCode = entry.kind === 'assigned' ? rows[0]?.boqCode ?? '' : entry.item.boqCode
    base.remark = text?.remark ?? ''
    const allocations = rows.filter(resourceKey)
    // Legacy workbooks can contain costs without resource names. Use their
    // old pricing only until resource-based pricing has been configured.
    const pricedRows = allocations.length || project.resourcePricing || project.costSheetAdjustments?.pricingVersion === 1 ? allocations : rows
    if (!pricedRows.length) return { ...base, status: 'unpriced', reason: 'No allocated resources.' }
    const itemCost = calculateImportedItemUnitCost(pricedRows, reference.importBoqQty)
    if (itemCost.reason) return { ...base, status: itemCost.unpriced ? 'unpriced' : 'conflict', reason: itemCost.reason }
    const { finalUnitCost } = itemCost
    if (allocations.length) {
      try {
        const item = prices.get(`import:${reference.sourceItemId}`)
        if (!item) throw new RangeError()
        if (item.rate === null) return { ...base, status: 'unpriced', reason: 'BOQ quantity must be positive.' }
        const sellingTotalAmount = new Decimal(item.rate).times(reference.importBoqQty).toDecimalPlaces(2).toNumber()
        if (!Number.isFinite(sellingTotalAmount)) throw new RangeError()
        return { ...base, status: 'priced', finalUnitCost, sellingUnitPrice: item.rate, sellingTotalAmount }
      } catch {
        return { ...base, reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
      }
    }
    const unroundedUnitPrice = finalUnitCost / pricingFactor
    const unroundedTotalAmount = unroundedUnitPrice * reference.importBoqQty
    if (!Number.isFinite(finalUnitCost) || !Number.isFinite(unroundedUnitPrice) || !Number.isFinite(unroundedTotalAmount)) return { ...base, reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
    let sellingUnitPrice, sellingTotalAmount
    try {
      sellingUnitPrice = roundCurrency(unroundedUnitPrice)
      const roundedTotalInput = sellingUnitPrice * reference.importBoqQty
      if (!Number.isFinite(roundedTotalInput)) return { ...base, reason: 'Item selling total exceeds the supported numeric range.' }
      sellingTotalAmount = roundCurrency(roundedTotalInput)
    } catch {
      return { ...base, reason: 'Item pricing arithmetic exceeds the supported numeric range.' }
    }
    return { ...base, status: 'priced', reason: '', finalUnitCost, sellingUnitPrice, sellingTotalAmount }
  })
  return { pricingFactor, roundingPolicy: 'Unit and total rounded to 2 decimals; total uses rounded unit price × imported quantity.', items }
}
