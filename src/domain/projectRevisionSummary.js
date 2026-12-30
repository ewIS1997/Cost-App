import { formatNumber } from './calculations.js'
import { summarizeProject } from './projectSummary.js'
import { calculateProjectPricing, resourceKey } from './resourcePricing.js'
import { effectivePricingFactor, roundCurrency, validatePricingFactor } from '../features/upload-boq/boqPricing.js'

/** Retain the old estimate for legacy revisions without resource pricing. */
export function summarizeProjectRevision(project, sheets = []) {
  const summary = summarizeProject(sheets, project?.unassignedItems ?? [])
  const hasResources = project.resourcePricing || sheets.some(sheet => sheet.data.rows.some(resourceKey)) || project.unassignedItems?.some(item => item.rows?.some(resourceKey))
  const pricingFactor = validatePricingFactor(effectivePricingFactor(project))
  const unroundedPrice = summary.total / pricingFactor
  if (!Number.isFinite(unroundedPrice)) throw new Error('The estimated total price exceeds the supported numeric range.')

  return {
    totalCost: summary.total,
    totalPrice: hasResources ? calculateProjectPricing(project, sheets).total : roundCurrency(unroundedPrice),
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
