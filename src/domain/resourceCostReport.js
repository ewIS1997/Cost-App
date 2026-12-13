import { listResourceCategories, getResourceCategory, resourceCategoryLabel } from './resourceCategories.js'

export function buildResourceCostReport(resources, assignments, definitions = []) {
  const categories = listResourceCategories(definitions).map(({ value, label }) => ({ value, label, count: 0, knownCost: 0 }))
  const byCategory = new Map(categories.map((category) => [category.value, category]))
  const rows = resources.map((resource) => {
    const category = getResourceCategory(assignments, resource.name, resource.unit)
    const group = byCategory.get(category) ?? byCategory.get('uncategorized')
    const issues = []
    if (resource.blankRateLines > 0 || resource.rateStatus === 'missing') issues.push('Missing rate')
    if (resource.rateStatus === 'multiple') issues.push('Conflicting rates')
    if (resource.incompleteQuantityLines > 0) issues.push('Incomplete quantity')
    if (resource.incompleteCostLines > 0) issues.push('Incomplete cost')
    if (group.value === 'uncategorized') issues.push('Uncategorized')

    group.count++
    group.knownCost += resource.totalCost ?? 0
    return { ...resource, category: group.value, categoryLabel: resourceCategoryLabel(group.value, definitions), issues }
  })
  const knownCost = categories.reduce((total, category) => total + category.knownCost, 0)
  rows.sort((a, b) => {
    if (a.totalCost === null && b.totalCost !== null) return 1
    if (b.totalCost === null && a.totalCost !== null) return -1
    return (b.totalCost ?? 0) - (a.totalCost ?? 0)
      || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      || a.unit.localeCompare(b.unit, undefined, { sensitivity: 'base' })
  })
  return {
    knownCost,
    resourceCount: rows.length,
    needsReviewCount: rows.filter((row) => row.issues.length > 0).length,
    categories,
    rows: rows.map((row) => ({ ...row, costShare: knownCost !== 0 && row.totalCost !== null ? row.totalCost / knownCost * 100 : null })),
  }
}
