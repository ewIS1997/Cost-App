import { EXCEL_IMPORT_LIMIT } from '../../domain/constants.js'
import { preflightXlsxArchive, xlsxPreflightUserMessage } from './xlsxArchivePreflight.js'
import { adaptExcelJsWorksheet, adaptExcelJsWorksheetForOriginal, parseXlsxPreviewOnly } from './xlsxPreviewReader.js'
import { loadXlsxWorkbookForInspection } from './xlsxWorkbookInspection.js'

export const BOQ_COLUMN_FIELDS = Object.freeze([
  { key: 'boqCode', label: 'BOQ Code', required: true, defaultValue: 'A' },
  { key: 'description', label: 'Description', defaultValue: 'B' },
  { key: 'boqQty', label: 'BOQ Quantity', required: true, defaultValue: 'C' },
  { key: 'unit', label: 'Unit', defaultValue: 'D' },
  { key: 'rate', label: 'Rate', defaultValue: 'E' },
  { key: 'totalAmount', label: 'Amount', defaultValue: 'F' },
  { key: 'remark', label: 'Remark', defaultValue: 'G' },
])

const MAX_EXCEL_COLUMN = 16384
const MAX_EXCEL_ROW = 1048576

export function getSelectedBoqWorksheet(worksheets, selectedIndex) {
  if (selectedIndex === '') return undefined
  return worksheets.find((worksheet) => worksheet.index === Number(selectedIndex))
}

export function buildBoqSampleRows(worksheet, { firstRow, lastRow, columns }) {
  const first = Number(firstRow)
  const last = Number(lastRow)
  if (!worksheet || !Number.isSafeInteger(first) || first < 1 || first > MAX_EXCEL_ROW || !Number.isSafeInteger(last) || last < first || last > MAX_EXCEL_ROW) return []

  return Array.from({ length: Math.min(8, last - first + 1) }, (_, index) => {
    const row = first + index
    const cells = Object.entries(columns)
      .filter(([, column]) => column)
      .map(([key, column]) => {
        try {
          const columnNumber = columnLetterToNumber(column)
          return { key, column, text: worksheet.findCell(row, columnNumber)?.text ?? '' }
        } catch {
          return { key, column, text: '' }
        }
      })
    return { row, cells }
  })
}

export function columnLetterToNumber(value) {
  if (typeof value !== 'string' || !/^[A-Z]+$/i.test(value.trim())) throw new Error('Enter a valid Excel column letter (A through XFD).')
  let number = 0
  for (const character of value.trim().toUpperCase()) number = number * 26 + character.charCodeAt(0) - 64
  if (number > MAX_EXCEL_COLUMN) throw new Error('Excel columns cannot extend beyond XFD.')
  return number
}

export function columnNumberToLetter(number) {
  if (!Number.isSafeInteger(number) || number < 1 || number > MAX_EXCEL_COLUMN) throw new Error('Excel column number is outside the supported range.')
  let result = ''
  while (number) {
    number -= 1
    result = String.fromCharCode(65 + number % 26) + result
    number = Math.floor(number / 26)
  }
  return result
}

export function normalizeBoqMapping(mapping = {}) {
  const normalized = {}
  for (const field of BOQ_COLUMN_FIELDS) {
    const raw = mapping[field.key] ?? (field.required ? '' : null)
    const value = raw === null || raw === '' ? null : String(raw).trim().toUpperCase()
    if (field.required && !value) throw new Error(`${field.label} column is required.`)
    if (value) columnLetterToNumber(value)
    normalized[field.key] = value
  }
  const mapped = Object.entries(normalized).filter(([, value]) => value)
  if (new Set(mapped.map(([, value]) => value)).size !== mapped.length) throw new Error('Each mapped field must use a different Excel column.')
  return normalized
}

function worksheetBounds(worksheet) {
  let firstRow = Infinity, lastRow = 0, firstColumn = Infinity, lastColumn = 0
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      if (cell.value === null || cell.value === undefined) return
      firstRow = Math.min(firstRow, rowNumber)
      lastRow = Math.max(lastRow, rowNumber)
      firstColumn = Math.min(firstColumn, columnNumber)
      lastColumn = Math.max(lastColumn, columnNumber)
    })
  })
  return lastRow ? { firstRow, lastRow, firstColumn, lastColumn } : null
}

async function parseBoqWorkbookInternal(file, { allowReadOnlyPreview = false } = {}) {
  if (!file || typeof file.name !== 'string') throw new Error('Choose an Excel workbook to continue.')
  if (!file.name.toLowerCase().endsWith('.xlsx')) throw new Error('Upload BOQ supports .xlsx files only. Save the workbook as .xlsx and try again.')
  if (!Number.isFinite(file.size) || file.size <= 0) throw new Error('The selected workbook is empty.')
  if (file.size > EXCEL_IMPORT_LIMIT) throw new Error('The workbook exceeds the 25 MiB upload limit.')
  let bytes
  try { bytes = await file.arrayBuffer() } catch { throw new Error('The selected workbook could not be read.') }
  let archive
  try { archive = preflightXlsxArchive(bytes) }
  catch (error) { throw new Error(xlsxPreflightUserMessage(error), { cause: error }) }
  const originalBlob = file.slice(0, file.size, file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  let workbook
  try { ({ workbook } = await loadXlsxWorkbookForInspection(bytes)) }
  catch (error) {
    if (!allowReadOnlyPreview) throw new Error(xlsxPreflightUserMessage(error), { cause: error })
    try {
      const readOnly = await parseXlsxPreviewOnly(bytes, archive)
      return {
        workbook: null,
        importable: false,
        readOnlyReason: `This workbook could not be prepared safely for import (${error.message}). Preview is read-only.`,
        readOnlyWorkbook: readOnly,
        loadPreviewWorksheet: (index) => readOnly.loadWorksheet(index),
        loadOriginalWorksheet: (index) => readOnly.loadWorksheet(index),
        originalBlob,
        fileName: file.name,
        worksheets: readOnly.names.map((name, index) => ({ index, name, bounds: null })),
      }
    } catch (previewError) {
      throw new Error(`The workbook cannot be previewed safely. ${previewError.message}`, { cause: previewError })
    }
  }
  return {
    workbook,
    importable: true,
    readOnlyWorkbook: null,
    originalBlob,
    fileName: file.name,
     loadPreviewWorksheet: (index, options) => {
        const worksheet = workbook.worksheets[index]
        if (!worksheet) throw new Error('Choose a worksheet from the workbook.')
        return adaptExcelJsWorksheet(worksheet, options)
     },
     loadOriginalWorksheet: (index) => {
       const worksheet = workbook.worksheets[index]
       if (!worksheet) throw new Error('Choose a worksheet from the workbook.')
       return adaptExcelJsWorksheetForOriginal(worksheet)
     },
    worksheets: workbook.worksheets.map((worksheet, index) => ({ index, name: worksheet.name, bounds: worksheetBounds(worksheet) })),
  }
}

export function parseBoqWorkbook(file) { return parseBoqWorkbookInternal(file) }

export function parseBoqWorkbookForPreview(file) { return parseBoqWorkbookInternal(file, { allowReadOnlyPreview: true }) }

export function validateBoqRange(firstRow, lastRow) {
  const first = Number(firstRow), last = Number(lastRow)
  if (!Number.isSafeInteger(first) || first < 1) throw new Error('First row must be a positive whole number.')
  if (first > MAX_EXCEL_ROW) throw new Error(`Excel rows cannot extend beyond ${MAX_EXCEL_ROW.toLocaleString()}.`)
  if (!Number.isSafeInteger(last) || last < first) throw new Error('Last row must be a whole number at or after the first row.')
  if (last > MAX_EXCEL_ROW) throw new Error(`Excel rows cannot extend beyond ${MAX_EXCEL_ROW.toLocaleString()}.`)
  if (last - first + 1 > 10000) throw new Error('The selected range cannot exceed 10,000 rows.')
  return { firstRow: first, lastRow: last }
}

export function getBoqCellValue(worksheet, rowNumber, column) {
  if (!column) return null
  return worksheet.getCell(rowNumber, columnLetterToNumber(column)).value
}

export function readBoqCodeCell(cell, coordinate = cell?.address ?? 'unknown cell') {
  const value = cell?.value
  if (value === null || value === undefined || value === '') return { classification: 'blank', display: '', fingerprint: '' }
  if (typeof value === 'string') {
    const display = value
    return display.trim() ? { classification: 'valid', display, fingerprint: display } : { classification: 'blank', display: '', fingerprint: '' }
  }
  if (value && typeof value === 'object' && Array.isArray(value.richText)) {
    const display = value.richText.map((part) => part?.text ?? '').join('')
    return display.trim() ? { classification: 'valid', display, fingerprint: display } : { classification: 'blank', display: '', fingerprint: '' }
  }
  if (typeof value === 'number') {
    const format = cell.numFmt
    if (Number.isSafeInteger(value) && value >= 0 && /^0+$/.test(format ?? '')) {
      const display = String(value).padStart(format.length, '0')
      return { classification: 'valid', display, fingerprint: display }
    }
    return { classification: 'blocking', display: '', fingerprint: '', error: `Cell ${coordinate} has an ambiguous numeric BOQ Code. Format BOQ codes as Text and resave.` }
  }
  return { classification: 'blocking', display: '', fingerprint: '', error: `Cell ${coordinate} has an unsupported BOQ Code value. Format BOQ codes as Text and resave.` }
}

export function readBoqQuantityCell(cell, absoluteLimit = Infinity) {
  let value = cell?.value
  if (value && typeof value === 'object' && Object.hasOwn(value, 'formula')) value = value.result
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= absoluteLimit
    ? { classification: 'finite numeric', value }
    : { classification: 'invalid', value: null }
}
