import { getUsedCost } from '../../domain/calculations.js'

export function effectivePricingFactor(project) {
  return project?.pricingFactor ?? 1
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

export function planBoqPricing({ project, sheets, metadata }) {
  const pricingFactor = validatePricingFactor(effectivePricingFactor(project))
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
    if (!rows.length || rows.some((row) => typeof row.boqQty !== 'number' || !Number.isFinite(row.boqQty) || row.boqQty !== reference.importBoqQty)) return { ...base, reason: 'Resource quantities must be numeric and match the imported BOQ quantity.' }
    const costs = rows.map(getUsedCost)
    if (costs.some((cost) => typeof cost !== 'number' || !Number.isFinite(cost))) return { ...base, status: 'unpriced', reason: 'One or more resource rows have no finite used cost.' }
    const finalUnitCost = costs.reduce((sum, cost) => sum + cost, 0)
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
