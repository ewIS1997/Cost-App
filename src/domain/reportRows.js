import { summarizeBoqItemCosts } from './boqItemCostSummary.js'
import { summarizeProject } from './projectSummary.js'
import { normalizeBoqCode, normalizeText } from './normalization.js'
import { getRowDerivedValues } from './calculations.js'

export function createProjectSummaryRows(sheets = [], unassignedItems = []) {
  const projectTotal = summarizeProject(sheets, unassignedItems).total
  const assignedRows = sheets.flatMap((sheet) => {
    const sheetSummary = summarizeProject([sheet]).sheets[0]
    const rows = sheet.data?.rows ?? []
    const itemCosts = summarizeBoqItemCosts(rows)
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
      const item = itemCosts.get(group.code)
      const units = unitsByCode.get(group.code)
      const unit = units?.size === 1 ? [...units.values()][0] : ''
      return {
        id: `${sheet.id}:${group.code || '__unassigned__'}`,
        sheetId: sheet.id,
        sheet: sheet.name,
        boqCode: group.code,
        description: sheet.data?.reportDescriptions?.[group.code] ?? '',
        boqQty: item?.maxBoqQty ?? null,
        unit,
        unitCost: item?.unitCost ?? null,
        totalCost: group.total,
        percentage: projectTotal === 0 ? null : group.total / projectTotal * 100,
        remark: sheet.data?.reportRemarks?.[group.code] ?? '',
      }
    })
  })
  const unassignedRows = unassignedItems.map((item) => {
    const costs = summarizeBoqItemCosts(item.rows ?? []).get(normalizeBoqCode(item.boqCode))
    const totalCost = (item.rows ?? []).reduce((sum, row) => sum + (getRowDerivedValues(row).totalCost ?? 0), 0)
    const units = new Map((item.rows ?? []).map((row) => [normalizeText(row.unit).toLocaleLowerCase(), normalizeText(row.unit)]))
    return {
      id: `unassigned:${item.id}`, unassignedId: item.id, sheetId: 'unassigned', attachmentSheetId: item.attachmentSheetId,
      attachmentCode: item.attachmentCode, sheet: 'Items needing a sheet', boqCode: normalizeBoqCode(item.boqCode),
      description: item.description ?? '', boqQty: costs?.maxBoqQty ?? null, unit: units.size === 1 ? [...units.values()][0] : '',
      unitCost: costs?.unitCost ?? null, totalCost, percentage: projectTotal === 0 ? null : totalCost / projectTotal * 100, remark: item.remark ?? '',
    }
  })
  return [...assignedRows, ...unassignedRows]
}
