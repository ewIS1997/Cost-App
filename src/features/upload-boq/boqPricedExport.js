import { NUMERIC_ABSOLUTE_LIMIT } from '../../domain/constants.js'
import { BOQ_COLUMN_FIELDS, normalizeBoqMapping, readBoqCodeCell, readBoqQuantityCell } from './boqWorkbookParse.js'
import { assessBoqArchiveTargets, createPatchedBoqArchive } from './xlsxPricedArchive.js'
import { loadXlsxWorkbookForInspection } from './xlsxWorkbookInspection.js'
function cellAddress(column, row) {
  return `${column}${row}`
}

function mergedChild(sheet, cell) {
  return (sheet.model.merges ?? []).some((range) => {
    const [start, end] = range.split(':').map((address) => sheet.getCell(address))
    return cell.row >= start.row && cell.row <= end.row && cell.col >= start.col && cell.col <= end.col && cell.address !== start.address
  })
}

function workbookRisk(workbook) {
  const protectedSheet = workbook.worksheets.find((item) => item.protection || item.model?.sheetProtection)
  if (protectedSheet) return `Worksheet “${protectedSheet.name}” is protected; export is blocked. Remove protection from every workbook sheet and upload a safe copy.`
  return ''
}

export function prepareBoqPricedExport(workbook, metadata, pricingPlan) {
  if (!workbook || !metadata || !pricingPlan) throw new Error('The export inputs are incomplete.')
  if (typeof metadata.workbookId !== 'string' || !metadata.workbookId || !Number.isInteger(metadata.firstRow) || !Number.isInteger(metadata.lastRow) || metadata.firstRow < 1 || metadata.lastRow < metadata.firstRow || !Number.isInteger(metadata.selectedSheetIndex) || metadata.selectedSheetIndex < 0 || !Array.isArray(metadata.sheetNames) || new Set(metadata.sheetNames).size !== metadata.sheetNames.length || metadata.selectedSheetIndex >= metadata.sheetNames.length || typeof metadata.selectedSheetName !== 'string' || metadata.sheetNames[metadata.selectedSheetIndex] !== metadata.selectedSheetName) throw new Error('Saved workbook metadata is invalid; export is read-only.')
  try {
    if (!metadata.columns || Object.keys(metadata.columns).length !== BOQ_COLUMN_FIELDS.length || BOQ_COLUMN_FIELDS.some(({ key }) => !Object.hasOwn(metadata.columns, key)) || Object.values(metadata.columns).some((column) => column !== null && (typeof column !== 'string' || column !== column.trim().toUpperCase()))) throw new Error('Invalid mapping shape.')
    normalizeBoqMapping(metadata.columns)
  } catch (error) { throw new Error(`Saved workbook column mapping is invalid or ambiguous: ${error.message}`, { cause: error }) }
  const refs = metadata.references
  if (!Array.isArray(refs)) throw new Error('Saved item references are invalid; export is read-only.')
  const referenceIds = new Set()
  const coordinates = new Set()
  const referencesById = new Map()
  for (const ref of refs) {
    const coordinate = `${ref?.workbookId}:${ref?.worksheetIndex}:${ref?.excelRow}`
    if (typeof ref?.sourceItemId !== 'string' || !ref.sourceItemId || referenceIds.has(ref.sourceItemId) || ref.workbookId !== metadata.workbookId || ref.worksheetIndex !== metadata.selectedSheetIndex || ref.worksheetName !== metadata.selectedSheetName || !Number.isInteger(ref.excelRow) || ref.excelRow < metadata.firstRow || ref.excelRow > metadata.lastRow || typeof ref.originalCodeCellText !== 'string' || typeof ref.importBoqQty !== 'number' || !Number.isFinite(ref.importBoqQty) || Math.abs(ref.importBoqQty) > NUMERIC_ABSOLUTE_LIMIT || coordinates.has(coordinate)) throw new Error('Saved item references have invalid ownership or duplicate source coordinates; export is read-only.')
    referenceIds.add(ref.sourceItemId)
    referencesById.set(ref.sourceItemId, ref)
    coordinates.add(coordinate)
  }
  if (referenceIds.size !== metadata.references?.length || pricingPlan.items.length !== referenceIds.size || pricingPlan.items.some((item) => !referenceIds.has(item.sourceItemId))) throw new Error('Pricing rows do not match the saved original item references.')
  if (workbook.worksheets.length !== metadata.sheetNames.length || workbook.worksheets.some((sheet, index) => sheet.name !== metadata.sheetNames[index])) throw new Error('Workbook worksheet names or order do not match the saved source metadata.')
  const worksheet = workbook.worksheets[metadata.selectedSheetIndex]
  if (!worksheet || worksheet.name !== metadata.selectedSheetName) throw new Error('The original source worksheet no longer matches the saved reference.')
  const risk = workbookRisk(workbook)
  const destinations = ['rate', 'totalAmount', 'remark'].filter((key) => metadata.columns?.[key])
  const priceDestinations = destinations.filter((key) => key !== 'remark')
  const entries = pricingPlan.items.map((item) => {
    const entry = { ...item, exportStatus: item.status, exportIssues: [], overwriteWarnings: [], targets: [] }
    const reference = referencesById.get(item.sourceItemId)
    if (!reference || ['workbookId', 'worksheetIndex', 'worksheetName', 'excelRow', 'originalCodeCellText', 'importBoqQty'].some((key) => item[key] !== reference[key])) {
      entry.exportStatus = 'conflict'; entry.exportIssues.push('Pricing item does not match its saved source reference.'); return entry
    }
    if (!Number.isInteger(item.excelRow) || item.excelRow < metadata.firstRow || item.excelRow > metadata.lastRow) { entry.exportStatus = 'conflict'; entry.exportIssues.push('Original row is outside the selected import range.'); return entry }
    if (risk) { entry.exportStatus = 'conflict'; entry.exportIssues.push(risk); return entry }
    const sourceCode = worksheet.getCell(`${metadata.columns.boqCode}${item.excelRow}`)
    const sourceQty = worksheet.getCell(`${metadata.columns.boqQty}${item.excelRow}`)
    const code = readBoqCodeCell(sourceCode, sourceCode.address)
    if (code.classification !== 'valid' || code.fingerprint !== reference.originalCodeCellText) { entry.exportStatus = 'conflict'; entry.exportIssues.push('Original BOQ Code cell no longer matches its saved fingerprint.'); return entry }
    if (readBoqQuantityCell(sourceQty, NUMERIC_ABSOLUTE_LIMIT).value !== reference.importBoqQty) { entry.exportStatus = 'conflict'; entry.exportIssues.push('Original BOQ Quantity cell no longer matches its imported numeric value.'); return entry }
    const itemIsPriced = item.status === 'priced'
    const validPrices = typeof item.sellingUnitPrice === 'number' && Number.isFinite(item.sellingUnitPrice)
      && typeof item.sellingTotalAmount === 'number' && Number.isFinite(item.sellingTotalAmount)
    const mayWritePrices = itemIsPriced && validPrices && priceDestinations.length > 0
    if (itemIsPriced && !validPrices) entry.exportIssues.push('Calculated Rate and Amount must both be finite numbers before this item can be exported.')
    if (itemIsPriced && validPrices && !priceDestinations.length) entry.exportIssues.push('No Rate or Amount export destination is mapped.')
    for (const key of destinations) {
      if (key !== 'remark' && !mayWritePrices) continue
      if (key === 'remark' && !itemIsPriced && !item.remark) continue
      const letter = metadata.columns[key]
      const address = cellAddress(letter, item.excelRow)
      const cell = worksheet.getCell(address)
      if (letter === metadata.columns.boqCode || letter === metadata.columns.boqQty || mergedChild(worksheet, cell) || (cell.value && typeof cell.value === 'object')) {
        entry.exportIssues.push(`${key} destination ${address} is a source cell, merged child, formula, or locked cell.`)
        continue
      }
      if (cell.value !== null && cell.value !== undefined && cell.value !== '') entry.overwriteWarnings.push(`${address} contains a value that will be replaced.`)
      entry.targets.push({ key, address, ...(key === 'remark' ? { remark: item.remark ?? '' } : {}) })
    }
    const priceTargets = entry.targets.filter((target) => target.key !== 'remark')
    if (priceTargets.length !== (mayWritePrices ? priceDestinations.length : 0)) {
      entry.targets = entry.targets.filter((target) => target.key === 'remark')
    }
    entry.priceReady = mayWritePrices && priceTargets.length === priceDestinations.length
    entry.remarkReady = entry.targets.some((target) => target.key === 'remark')
    entry.exportStatus = entry.priceReady ? 'ready' : entry.remarkReady ? 'remark-only' : entry.exportIssues.length && itemIsPriced ? 'conflict' : item.status
    return entry
  })
  const targetAddresses = new Map()
  for (const entry of entries) for (const target of entry.targets) {
    const other = targetAddresses.get(target.address)
    if (other) for (const participant of [entry, other]) {
      participant.exportIssues.push(`Duplicate target cell ${target.address}.`)
      participant.targets = participant.targets.filter((candidate) => candidate.address !== target.address)
    }
    else targetAddresses.set(target.address, entry)
  }
  return summarizeExportPlan({ entries, pricedCount: entries.filter((entry) => entry.status === 'priced').length, conflictCount: entries.filter((entry) => entry.exportStatus === 'conflict').length, missingReferenceCount: entries.filter((entry) => entry.status === 'missing-reference').length, unmapped: ['rate', 'totalAmount', 'remark'].filter((key) => !metadata.columns?.[key]) })
}

export async function haveSameBlobBytes(left, right) {
  if (!(left instanceof Blob) || !(right instanceof Blob) || left.size !== right.size) return false
  const [leftBytes, rightBytes] = await Promise.all([left.arrayBuffer(), right.arrayBuffer()])
  const a = new Uint8Array(leftBytes), b = new Uint8Array(rightBytes)
  return a.every((byte, index) => byte === b[index])
}

function summarizeExportPlan(plan) {
  const ready = plan.entries.filter((entry) => entry.priceReady || entry.exportStatus === 'ready')
  const withWrites = plan.entries.filter((entry) => entry.targets.length)
  const remarkCount = plan.entries.filter((entry) => entry.targets.some((target) => target.key === 'remark')).length
  return {
    ...plan,
    readyCount: ready.length,
    remarkCount,
    remarkOnlyCount: plan.entries.filter((entry) => !(entry.priceReady || entry.exportStatus === 'ready') && entry.targets.some((target) => target.key === 'remark')).length,
    writeCount: withWrites.length,
    targetCount: withWrites.reduce((count, entry) => count + entry.targets.length, 0),
    pricedCount: plan.entries.filter((entry) => entry.status === 'priced').length,
    conflictCount: plan.entries.filter((entry) => entry.exportStatus === 'conflict' || entry.exportIssues.length > 0).length,
    missingReferenceCount: plan.entries.filter((entry) => entry.exportStatus === 'missing-reference').length,
    overwrites: withWrites.flatMap((entry) => entry.overwriteWarnings),
    partial: withWrites.length < plan.entries.length,
  }
}

export function applyArchiveTargetIssues(plan, targetIssues) {
  if (!targetIssues.length) return summarizeExportPlan(plan)
  const issuesByAddress = new Map(targetIssues.map((issue) => [issue.address, issue.message]))
  const entries = plan.entries.map((entry) => {
    const issues = entry.targets.map((target) => issuesByAddress.get(target.address)).filter(Boolean)
    if (!issues.length) return entry
    const affected = entry.targets.filter((target) => issuesByAddress.has(target.address))
    const priceIssue = affected.some((target) => target.key !== 'remark')
    const targets = entry.targets.filter((target) => !issuesByAddress.has(target.address) && !(priceIssue && target.key !== 'remark'))
    const overwriteWarnings = entry.overwriteWarnings.filter((warning) => targets.some((target) => warning.startsWith(`${target.address} `)))
    const wasPriceReady = entry.priceReady || entry.exportStatus === 'ready'
    const priceReady = wasPriceReady && targets.some((target) => target.key !== 'remark') && targets.filter((target) => target.key !== 'remark').length === entry.targets.filter((target) => target.key !== 'remark').length
    const remarkReady = targets.some((target) => target.key === 'remark')
    return { ...entry, priceReady, remarkReady, exportStatus: priceReady ? 'ready' : remarkReady ? 'remark-only' : 'conflict', exportIssues: [...entry.exportIssues, ...issues], overwriteWarnings, targets }
  })
  return summarizeExportPlan({ ...plan, entries })
}

export async function inspectBoqPricedExport(originalBlob, metadata, pricingPlan) {
  if (!(originalBlob instanceof Blob)) throw new Error('The saved original BOQ file is unavailable.')
  const { workbook } = await loadXlsxWorkbookForInspection(await originalBlob.arrayBuffer())
  const plan = prepareBoqPricedExport(workbook, metadata, pricingPlan)
  const targetIssues = await assessBoqArchiveTargets(originalBlob, metadata, plan)
  return applyArchiveTargetIssues(plan, targetIssues)
}

export async function buildBoqPricedWorkbook(originalBlob, metadata, pricingPlan) {
  if (!(originalBlob instanceof Blob)) throw new Error('The saved original BOQ file is unavailable.')
  const exportPlan = await inspectBoqPricedExport(originalBlob, metadata, pricingPlan)
  if (!exportPlan.targetCount) throw new Error('No safely mapped prices or remarks can be exported. No workbook was downloaded.')
  const archive = await createPatchedBoqArchive(originalBlob, metadata, exportPlan)
  return { ...archive, exportPlan }
}

export function pricedBoqFilename(fileName) {
  const base = [...String(fileName ?? 'BOQ').replace(/\.xlsx$/i, '')].map((character) => '<>:"/\\|?*'.includes(character) || character.charCodeAt(0) < 32 ? '-' : character).join('').trim() || 'BOQ'
  return `${base}-Priced-BOQ.xlsx`
}
