import { commercialCostSheet, summarizeCostSheetResources } from './costSheet.js'
import { calculateProjectPricing } from './resourcePricing.js'
import { getProjectResourceKey } from './projectResources.js'
import { reportingUnitKey } from './costSheetReportingUnits.js'

export function costSheetScope(project, sheets, ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : [])
  const selected = sheets.filter(sheet => wanted.has(sheet.id))
  const unassignedItems = project?.unassignedItems ?? []
  if (!selected.length) {
    return { sheets, unassignedItems, ids: null, label: '' }
  }
  return {
    sheets: selected, unassignedItems: [], ids: selected.map(sheet => sheet.id),
    label: `${selected.length} of ${sheets.length}: ${selected.map(sheet => sheet.name).join(', ')}`,
  }
}

// A manual override belongs to the whole resource/group, including members absent
// from the selected sheets. Build denominators once per project snapshot.
export function manualProjectBases(project, sheets, presentation = project?.costSheetPresentation) {
  const bases = new Map()
  const targets = new Map()
  for (const table of ['material', 'fabrication']) {
    const groups = presentation?.[`${table}Groups`] ?? []
    for (const config of presentation?.reporting?.[table] ?? []) {
      if (config.quantitySource !== 'manual') continue
      const id = config.rowId
      const keys = id.startsWith('group:') ? groups.find(group => `group:${group.id}` === id)?.memberKeys : [id.slice('resource:'.length)]
      const basis = { quantity: 0, unit: null, invalid: false }
      bases.set(`${table}:${id}`, basis)
      for (const key of keys ?? []) {
        if (!targets.has(key)) targets.set(key, [])
        targets.get(key).push(basis)
      }
    }
  }
  if (!targets.size) return bases
  function add(row) {
    const matches = targets.get(getProjectResourceKey(row.resource, row.unit))
    if (!matches) return
    const unit = reportingUnitKey(row.unit)
    const quantity = row.cqbi * row.cr * row.boqQty
    for (const basis of matches) {
      basis.unit ??= unit
      if (!unit || unit !== basis.unit || ![row.cqbi, row.cr, row.boqQty, quantity].every(Number.isFinite) || quantity < 0) basis.invalid = true
      basis.quantity += quantity
    }
  }
  for (const sheet of sheets) sheet.data.rows.forEach(add)
  for (const item of project.unassignedItems ?? []) item.rows?.forEach(add)
  return bases
}

export function costSheetData(project, sheets, scope, pricing, manualBases) {
  const summary = summarizeCostSheetResources(scope.sheets, scope.unassignedItems, project?.resourceCategories, project?.resourcePricing?.keywords, project?.resourcePricing?.external)
  if (scope.ids && (scope.sheets.length < sheets.length || project.unassignedItems?.length)) {
    summary.manualBases = manualBases ?? manualProjectBases(project, sheets)
  }
  const calculated = commercialCostSheet(scope.ids ? calculateProjectPricing(project, sheets, scope.sheets, pricing) : pricing ?? calculateProjectPricing(project, sheets))
  return { summary, calculated }
}
