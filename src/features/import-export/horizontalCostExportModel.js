import { calculateProjectPricing, pricingItemId, resourceKey } from '../../domain/resourcePricing.js'
import { getResourceCategory } from '../../domain/resourceCategories.js'
import { isPopulatedProjectRow } from '../../domain/projectSummary.js'
import { normalizeBoqCode } from '../../domain/normalization.js'

export const extraRows = 10
export const categories = ['Standard', 'Fabrication', 'Installation', 'External']

export function horizontalCostModel(project, sheets) {
  const pricing = calculateProjectPricing(project, sheets)
  const { settings } = pricing
  const resources = new Map(), items = new Map()
  for (const sheet of sheets) {
    for (const row of sheet.data.rows) {
      if (!isPopulatedProjectRow(row) && !row.sourceItemId) continue
      const id = pricingItemId(sheet.id, row)
      const code = normalizeBoqCode(row.boqCode)
      const text = row.sourceItemId ? sheet.data.reportItemText?.[row.sourceItemId] : { description: sheet.data.reportDescriptions?.[code], remark: sheet.data.reportRemarks?.[code] }
      if (!items.has(id)) items.set(id, { sheet: sheet.name, sheetId: sheet.id, sourceItemId: row.sourceItemId, code, ...text, rows: [], unallocated: !code && !row.sourceItemId })
      items.get(id).rows.push(row)
    }
  }
  for (const item of project.unassignedItems ?? []) {
    const id = item.sourceItemId ? `import:${item.sourceItemId}` : `unassigned:${item.id}`
    if (!items.has(id)) items.set(id, { sheet: 'Items needing a sheet', sourceItemId: item.sourceItemId, unassignedId: item.id, code: item.boqCode, description: item.description, unit: item.boqUnit, remark: item.remark, rows: item.rows ?? [] })
  }
  if (!items.size) throw new Error('There are no BOQ items to export.')
  let exceptions = 0
  for (const item of items.values()) {
    const quantities = new Set(item.rows.map(row => row.boqQty).filter(Number.isFinite))
    item.qty = quantities.size ? Math.max(...quantities) : null
    item.mixed = quantities.size > 1
    item.exceptionStart = exceptions
    item.parts = new Map()
    const units = new Set(item.rows.map(row => row.unit))
    item.unit ??= units.size === 1 ? [...units][0] : ''
    for (const row of item.rows) {
      const key = resourceKey(row)
      if (!key && ![row.cqbi, row.cr, row.rate].some(Number.isFinite)) continue
      if (item.qty !== null && row.boqQty !== item.qty) exceptions++
      const identity = key ?? `unnamed:${row.unit ?? ''}`
      if (!resources.has(identity)) {
        const type = getResourceCategory(project.resourceCategories ?? {}, row.resource, row.unit, settings.keywords)
        const category = settings.external[key] ? 'External' : categories.find(c => c.toLowerCase() === type) ?? 'Standard'
        resources.set(identity, { name: row.resource?.trim() || '', unit: row.unit, category, rates: new Map() })
      }
      const resource = resources.get(identity)
      const rate = Number.isFinite(row.rate) ? row.rate : null
      if (!resource.rates.has(rate)) resource.rates.set(rate, { rate, count: 0 })
      const group = resource.rates.get(rate)
      if (!item.parts.has(group)) item.parts.set(group, [])
      const lines = item.parts.get(group)
      lines.push(row)
      group.count = Math.max(group.count, lines.length)
    }
    item.exceptionCount = exceptions - item.exceptionStart
  }
  const all = [...resources.values()]
  for (let i = 0; i < 2; i++) all.push({ template: true, name: '', unit: '', category: 'Standard', rates: new Map([[null, { rate: null, count: 1 }]]) })
  let column = 7
  for (const resource of all) {
    resource.start = column
    for (const group of resource.rates.values()) {
      group.column = column
      column += 5 * group.count
    }
    resource.end = column - 1
  }
  if (column + 14 > 16384 || items.size + all.length + extraRows + 19 + exceptions > 1048576) throw new Error('This project exceeds the Excel worksheet size limit.')
  return { pricing, items: [...items.values()], resources: all, commercial: column }
}
