import { BOQ_CODE_LIMIT, DESCRIPTION_LIMIT, NUMERIC_ABSOLUTE_LIMIT, REMARK_LIMIT, ROW_LIMIT, UNIT_LIMIT } from '../../domain/constants.js'
import { createBlankRow, createId, normalizeBoqCode } from '../../domain/normalization.js'
import { validateWorksheet } from '../../domain/validation.js'
import { createBlankWorksheet } from '../../domain/normalization.js'
import { isWorksheetRowPopulated } from '../../domain/worksheetRowContent.js'
import { columnLetterToNumber, getBoqCellValue, normalizeBoqMapping, readBoqCodeCell, readBoqQuantityCell, validateBoqRange } from './boqWorkbookParse.js'

const textLimits = { boqCode: BOQ_CODE_LIMIT, description: DESCRIPTION_LIMIT, unit: UNIT_LIMIT, remark: REMARK_LIMIT }
const present = (value) => value !== null && value !== undefined

function valueText(value, worksheet, rowNumber, column) {
  if (!present(value) || value === '') return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'object' && value && 'richText' in value && Array.isArray(value.richText)) return value.richText.map((part) => part.text ?? '').join('')
  throw new Error(`Cell ${column}${rowNumber} has an unsupported value type.`)
}

export function buildBoqImportPlan({ workbook, worksheetIndex, firstRow, lastRow, columns, targetSheet, replace = false }) {
  const worksheet = workbook?.worksheets?.[worksheetIndex]
  if (!worksheet) throw new Error('Choose a worksheet from the uploaded workbook.')
  const range = validateBoqRange(firstRow, lastRow)
  const mapping = normalizeBoqMapping(columns)
  const rows = [], references = [], reportItemText = {}, skippedRows = [], reasonCounts = { missingCode: 0, invalidQuantity: 0 }
  const blockingErrors = []
  for (let excelRow = range.firstRow; excelRow <= range.lastRow; excelRow += 1) {
    const codeCell = worksheet.getCell(excelRow, columnLetterToNumber(mapping.boqCode))
    const code = readBoqCodeCell(codeCell, `${mapping.boqCode}${excelRow}`)
    const quantity = readBoqQuantityCell(worksheet.getCell(excelRow, columnLetterToNumber(mapping.boqQty)), NUMERIC_ABSOLUTE_LIMIT)
    const reasons = []
    if (code.classification === 'blank') { reasons.push('Missing BOQ Code'); reasonCounts.missingCode += 1 }
    if (quantity.classification === 'invalid') { reasons.push('Missing or invalid numeric BOQ Quantity'); reasonCounts.invalidQuantity += 1 }
    if (reasons.length) { skippedRows.push({ excelRow, reasons }); continue }
    if (code.classification === 'blocking') { blockingErrors.push(code.error); continue }
    const sourceItemId = createId()
    const originalCode = code.display
    try {
      if (originalCode.length > BOQ_CODE_LIMIT) throw new Error(`Cell ${mapping.boqCode}${excelRow} exceeds the ${BOQ_CODE_LIMIT} character BOQ Code limit.`)
    } catch (error) { blockingErrors.push(error.message); continue }
    const optional = {}
    for (const key of ['description', 'unit', 'remark']) {
      const column = mapping[key]
      try {
        const text = column ? valueText(getBoqCellValue(worksheet, excelRow, column), worksheet, excelRow, column) : ''
        if (text.length > textLimits[key]) throw new Error(`Cell ${column}${excelRow} exceeds the ${textLimits[key]} character limit for ${key}.`)
        optional[key] = text
      } catch (error) { blockingErrors.push(error.message) }
    }
    const row = { ...createBlankRow(), boqCode: normalizeBoqCode(originalCode), resource: '', cqbi: null, cr: null, rate: null, override: null, boqQty: quantity.value, unit: optional.unit ?? '', sourceItemId }
    rows.push(row)
    reportItemText[sourceItemId] = { description: optional.description ?? '', remark: optional.remark ?? '', unit: optional.unit ?? '' }
    references.push({ sourceItemId, workbookId: null, worksheetName: worksheet.name, worksheetIndex, excelRow, originalCode, originalCodeCellText: code.fingerprint, importBoqQty: quantity.value })
  }
  const examined = range.lastRow - range.firstRow + 1
  if (blockingErrors.length) throw Object.assign(new Error('Fix the blocking workbook values before importing.'), { blockingErrors })
  if (!rows.length) throw Object.assign(new Error('No eligible BOQ rows were found; nothing was imported.'), { examined, skipped: skippedRows.length, reasonCounts, skippedRows })
  const candidateSheet = replace
    ? { ...structuredClone(targetSheet), data: createBlankWorksheet() }
    : structuredClone(targetSheet)
  if (replace) {
    candidateSheet.data.rows = rows
    candidateSheet.data.reportRemarks = {}
    candidateSheet.data.reportDescriptions = {}
    candidateSheet.data.reportItemText = reportItemText
  } else {
    candidateSheet.data.rows = [...(candidateSheet.data.rows ?? []).filter(isWorksheetRowPopulated), ...rows]
    candidateSheet.data.reportItemText = { ...(candidateSheet.data.reportItemText ?? {}), ...reportItemText }
  }
  const validation = validateWorksheet(candidateSheet.data, candidateSheet.name)
  if (validation.length) throw Object.assign(new Error('The import exceeds project data limits.'), { blockingErrors: validation })
  if (candidateSheet.data.rows.length > ROW_LIMIT) throw new Error(`Import would exceed the ${ROW_LIMIT} row worksheet limit.`)
  return { candidateSheet, rows, references, reportItemText, skippedRows, reasonCounts, examined, imported: rows.length, skipped: skippedRows.length, mapping, worksheetName: worksheet.name, worksheetIndex, ...range }
}
