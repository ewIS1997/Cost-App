import { summarizeBoqItemCosts } from './boqItemCostSummary.js'
import { summarizeProject } from './projectSummary.js'
import { hasNamedResource } from './resourceEligibility.js'
import { normalizeBoqCode, normalizeText } from './normalization.js'
import { getRowDerivedValues } from './calculations.js'

// Reports exclude unnamed costs; worksheet exports can explicitly retain all costs.
export function createProjectSummaryRows(sheets = [], unassignedItems = [], { includeCostRow = hasNamedResource } = {}) {
  const projectTotal = summarizeProject(sheets, unassignedItems, { includeCostRow }).total
  const assignedRows = sheets.flatMap((sheet) => {
    const sheetSummary = summarizeProject([sheet], [], { includeCostRow }).sheets[0]
    const rows = sheet.data?.rows ?? []
    const itemCosts = summarizeBoqItemCosts(rows, { includeCostRow })
    const unitsByCode = new Map()
    for (const row of rows) {
      const code = normalizeBoqCode(row.boqCode)
      if (!code) continue
      const unit = normalizeText(row.unit).toLocaleLowerCase()
      const units = unitsByCode.get(code) ?? new Map()
      if (!units.has(unit)) units.set(unit, normalizeText(row.unit))
      unitsByCode.set(code, units)
    }
    return sheetSummary.boqGroups.map((group) => {
      const groupedRows = group.sourceItemId ? rows.filter((row) => row.sourceItemId === group.sourceItemId) : rows.filter((row) => !row.sourceItemId && normalizeBoqCode(row.boqCode) === group.code)
      const item = group.sourceItemId ? summarizeBoqItemCosts(groupedRows, { includeCostRow }).get(group.code) : itemCosts.get(group.code)
      const units = group.sourceItemId ? new Map(groupedRows.map((row) => [normalizeText(row.unit).toLocaleLowerCase(), normalizeText(row.unit)])) : unitsByCode.get(group.code)
      const itemText = group.sourceItemId ? sheet.data?.reportItemText?.[group.sourceItemId] : null
      const unit = group.sourceItemId && Object.hasOwn(itemText ?? {}, 'unit')
        ? itemText.unit
        : units?.size === 1 ? [...units.values()][0] : ''
      return {
        id: group.sourceItemId ? `import:${group.sourceItemId}` : `${sheet.id}:${group.code || '__unassigned__'}`,
        sheetId: sheet.id,
        sheet: sheet.name,
        boqCode: group.code,
        sourceItemId: group.sourceItemId ?? undefined,
        description: itemText?.description ?? (group.sourceItemId ? '' : sheet.data?.reportDescriptions?.[group.code] ?? ''),
        boqQty: item?.maxBoqQty ?? null,
        unit,
        unitCost: item?.unitCost ?? null,
        totalCost: group.total,
        percentage: projectTotal === 0 ? null : group.total / projectTotal * 100,
        remark: itemText?.remark ?? (group.sourceItemId ? '' : sheet.data?.reportRemarks?.[group.code] ?? ''),
      }
    })
  })
  const unassignedRows = unassignedItems.map((item) => {
    const rows = item.rows ?? []
    const costs = summarizeBoqItemCosts(rows, { includeCostRow }).get(normalizeBoqCode(item.boqCode))
    const totalCost = rows.reduce((sum, row) => sum + (includeCostRow(row) ? getRowDerivedValues(row).totalCost ?? 0 : 0), 0)
    const units = new Map(rows.map((row) => [normalizeText(row.unit).toLocaleLowerCase(), normalizeText(row.unit)]))
    return {
      id: item.sourceItemId ? `import:${item.sourceItemId}` : `unassigned:${item.id}`, sourceItemId: item.sourceItemId, unassignedId: item.id, sheetId: 'unassigned', attachmentSheetId: item.attachmentSheetId,
      attachmentCode: item.attachmentCode, sheet: 'Items needing a sheet', boqCode: normalizeBoqCode(item.boqCode),
      description: item.description ?? '', boqQty: costs?.maxBoqQty ?? null, unit: item.sourceItemId && Object.hasOwn(item, 'boqUnit') ? item.boqUnit : units.size === 1 ? [...units.values()][0] : '',
      unitCost: costs?.unitCost ?? null, totalCost, percentage: projectTotal === 0 ? null : totalCost / projectTotal * 100, remark: item.remark ?? '',
    }
  })
  return [...assignedRows, ...unassignedRows]
}
