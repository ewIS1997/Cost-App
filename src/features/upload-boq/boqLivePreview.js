import { columnLetterToNumber } from './boqWorkbookParse.js'

function findLiveItemRemark(project, sheets, sourceItemId) {
  const locations = []
  for (const sheet of sheets ?? []) {
    const rows = (sheet.data?.rows ?? []).filter((row) => row.sourceItemId === sourceItemId)
    if (rows.length) locations.push(sheet.data?.reportItemText?.[sourceItemId]?.remark ?? '')
  }
  for (const item of project?.unassignedItems ?? []) {
    if (item.sourceItemId === sourceItemId) locations.push(item.remark ?? '')
  }
  return locations.length === 1 ? { available: true, value: locations[0] } : { available: false, value: '' }
}

/** Project current app values onto their original Excel row/column coordinates without editing the workbook model. */
export function buildBoqLivePreview({ project, sheets, metadata, worksheetIndex, pricingItems }) {
  const cells = new Map()
  const summary = { priced: 0, unpriced: 0, conflict: 0, missing: 0 }
  if (!metadata || metadata.workbookId == null || worksheetIndex !== metadata.selectedSheetIndex) return { cells, summary, issues: [] }

  let rateColumn = null, remarkColumn = null
  try {
    if (metadata.columns?.rate) rateColumn = columnLetterToNumber(metadata.columns.rate)
    if (metadata.columns?.remark) remarkColumn = columnLetterToNumber(metadata.columns.remark)
  } catch {
    return { cells, summary, mappingError: 'Saved Rate or Remark column mapping is invalid; live values are not shown.' }
  }

  const references = metadata.references ?? []
  const pricingById = new Map((pricingItems ?? []).map((item) => [item.sourceItemId, item]))
  const issues = new Set()
  for (const reference of references) {
    if (reference.workbookId !== metadata.workbookId || reference.worksheetIndex !== metadata.selectedSheetIndex || !Number.isSafeInteger(reference.excelRow) || reference.excelRow < metadata.firstRow || reference.excelRow > metadata.lastRow || !reference.sourceItemId) continue

    const pricing = pricingById.get(reference.sourceItemId)
    const remark = findLiveItemRemark(project, sheets, reference.sourceItemId)
    const status = pricing?.status ?? 'missing-reference'
    if (status === 'priced') summary.priced += 1
    else if (status === 'unpriced') summary.unpriced += 1
    else if (status === 'missing-reference') summary.missing += 1
    else summary.conflict += 1
    if (status !== 'priced') issues.add(pricing?.reason || (status === 'missing-reference' ? 'Imported item is no longer available in the project.' : 'The current item cannot be priced safely.'))

    if (rateColumn && pricing?.status === 'priced' && Number.isFinite(pricing.sellingUnitPrice)) {
      cells.set(`${reference.excelRow}:${rateColumn}`, {
        kind: 'rate', value: pricing.sellingUnitPrice, status: 'live', label: 'Live selling rate',
      })
    }
    if (remarkColumn && remark.available) {
      cells.set(`${reference.excelRow}:${remarkColumn}`, {
        kind: 'remark', value: remark.value, status: 'live', label: remark.value ? 'Live Reports remark' : 'Reports remark cleared',
      })
    }
  }
  return { cells, summary, issues: [...issues].slice(0, 3) }
}
