import { formatNumber } from './calculations.js'
import { summarizeProject } from './projectSummary.js'
import { effectivePricingFactor, roundCurrency, validatePricingFactor } from '../features/upload-boq/boqPricing.js'

/** Calculate live-card metrics from one project's own sheets and pricing settings. totalPrice is indicative: it rounds the project estimate once, not each imported BOQ item. */
export function summarizeProjectRevision(project, sheets = []) {
  const summary = summarizeProject(sheets, project?.unassignedItems ?? [])
  const pricingFactor = validatePricingFactor(effectivePricingFactor(project))
  const unroundedPrice = summary.total / pricingFactor
  if (!Number.isFinite(unroundedPrice)) throw new Error('The estimated total price exceeds the supported numeric range.')

  return {
    totalCost: summary.total,
    totalPrice: roundCurrency(unroundedPrice),
    boqItemCount: summary.boqItemCount,
  }
}

export function formatRevisionMoney(value, preferences) {
  const formatted = formatNumber(value, {
    decimals: preferences?.costDecimals,
    useGrouping: preferences?.useGrouping,
  }) || '0'
  return preferences?.currencyLabel ? `${formatted} ${preferences.currencyLabel}` : formatted
}
