import { itemKey, unassignedItemKey } from './boqItemIdentity.js'
import { normalizeBoqCode } from './normalization.js'
import { getProjectResourceKey } from './projectResources.js'
import { commonReportingUnit, reportingUnitKey } from './costSheetReportingUnits.js'

function recordItem(index, id, row, metadata) {
  const { unit, description } = metadata ?? {}
  const item = index.itemsById.get(id) ?? {
    id, code: normalizeBoqCode(row.boqCode) || metadata?.boqCode || id,
    description: description ?? '', unit: unit?.trim() ?? '', quantity: row.boqQty, issues: [],
  }
  const flag = (code, message) => {
    if (!item.issues.some((issue) => issue.code === code)) item.issues.push({ code, message: `BOQ ${item.code}: ${message}`, itemIds: [id] })
  }
  if (!Number.isFinite(row.boqQty)) flag('BOQ_QUANTITY_MISSING', 'missing quantity.')
  else if (row.boqQty < 0) flag('REPORTING_QUANTITY_INVALID', 'negative quantity.')
  else if (row.boqQty !== item.quantity) flag('BOQ_QUANTITY_CONFLICT', 'conflicting quantities. Review the source data.')
  if (!unit?.trim()) flag('BOQ_UNIT_MISSING', 'missing BOQ unit.')
  else if (reportingUnitKey(unit) !== reportingUnitKey(item.unit)) flag('BOQ_UNIT_MISMATCH', 'conflicting units.')
  index.itemsById.set(id, item)
}

export function buildCostSheetBoqIndex({ sheets = [], unassignedItems = [] }) {
  const index = {
    itemsById: new Map(), itemIdsByResourceKey: new Map(), issuesByResourceKey: new Map(),
    resourceUnits: new Map(), incompleteKeys: new Set(), linesByResourceKey: new Map(),
  }
  function add(row, id, metadata, worksheet, lineNumber) {
    const key = getProjectResourceKey(row.resource, row.unit)
    if (!key) return
    const lines = index.linesByResourceKey.get(key) ?? []
    lines.push({ row, id, metadata, worksheet, lineNumber })
    index.linesByResourceKey.set(key, lines)
    index.resourceUnits.set(key, row.unit)
    if (![row.cqbi, row.cr, row.boqQty, row.cqbi * row.cr * row.boqQty].every(Number.isFinite)) index.incompleteKeys.add(key)
    if (!id) {
      index.issuesByResourceKey.set(key, { code: 'BOQ_LINK_MISSING', message: `${row.resource} has a line without a BOQ link.` })
      return
    }
    recordItem(index, id, row, metadata)
    const ids = index.itemIdsByResourceKey.get(key) ?? new Set()
    ids.add(id)
    index.itemIdsByResourceKey.set(key, ids)
  }
  for (const sheet of [...sheets].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
    for (const [position, row] of (sheet.data?.rows ?? []).entries()) {
      const code = normalizeBoqCode(row.boqCode)
      const id = row.sourceItemId || (sheet.id && code) ? itemKey(row, sheet.id) : null
      // A resource unit is not a substitute for an absent BOQ measurement.
      const metadata = row.sourceItemId ? sheet.data.reportItemText?.[row.sourceItemId] : { description: sheet.data.reportDescriptions?.[code] }
      add(row, id, metadata, sheet.name || sheet.id, position + 1)
    }
  }
  for (const item of unassignedItems) {
    const id = item.sourceItemId || item.id ? unassignedItemKey(item) : null
    const metadata = { boqCode: item.boqCode, unit: item.boqUnit, description: item.description }
    for (const [position, row] of (item.rows ?? []).entries()) add(row, id, metadata, 'Unassigned', position + 1)
  }
  return index
}

export function linkedBoqSummary(memberKeys, index) {
  const ids = new Set()
  const issues = []
  // Multiple resources can cover the same finished area. Count the BOQ identity once.
  for (const key of memberKeys) {
    const links = index?.itemIdsByResourceKey.get(key)
    const issue = index?.issuesByResourceKey.get(key)
    if (issue) issues.push(issue)
    else if (!links?.size) issues.push({ code: 'BOQ_LINK_MISSING', message: 'A resource has no linked BOQ items.' })
    for (const id of links ?? []) ids.add(id)
  }
  const items = [...ids].map((id) => index.itemsById.get(id))
  for (const item of items) issues.push(...item.issues)
  const unit = commonReportingUnit(items.map((item) => item.unit))
  if (!unit && !issues.length) issues.push({ code: 'BOQ_UNIT_MISMATCH', message: 'Linked BOQ items use different units.' })
  const quantity = issues.length ? null : items.reduce((sum, item) => sum + item.quantity, 0)
  if (quantity !== null && !Number.isFinite(quantity)) issues.push({ code: 'REPORTING_QUANTITY_INVALID', message: 'BOQ quantity exceeds the numeric range.' })
  return { items, unit, quantity: issues.length ? null : quantity, issues }
}
