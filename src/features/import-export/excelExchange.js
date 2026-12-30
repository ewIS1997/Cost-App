import * as XLSX from 'xlsx'
import { getRowDerivedValues } from '../../domain/calculations.js'
import { toExcelArithmeticExpression } from '../../domain/arithmetic.js'
import { EXCEL_IMPORT_LIMIT } from '../../domain/constants.js'
import { createBlankRow, normalizeBoqCode, normalizeResourceText, normalizeText, parseNumeric } from '../../domain/normalization.js'
import { createProjectSummaryRows } from '../../domain/reportRows.js'

const HEADER_ALIASES = {
  boqCode: ['boqcode', 'boqitem', 'boqitemcode', 'itemcode'],
  resource: ['resource', 'resourcedescription', 'description'],
  cqbi: ['cqbi'],
  unit: ['unit', 'uom'],
  cr: ['cr'],
  rate: ['rate'],
  override: ['override', 'costoverride'],
  boqQty: ['boqqty', 'boqquantity', 'quantity'],
  remark: ['remark', 'remarks', 'note', 'notes'],
}

const normalizeHeader = (value) => String(value ?? '').trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
const isBlank = (value) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
const includeEveryRow = () => true

function safeFilePart(value) {
  // Control characters are explicitly stripped from downloaded filenames.
  // eslint-disable-next-line no-control-regex
  const clean = String(value ?? '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').slice(0, 80)
  return clean || 'Cost-Load'
}

const SUMMARY_HEADERS = ['BQ Code', 'BQ Item Description', 'Unit Price', 'Total Price', 'Remark', 'BOQ Quantity']
const RESOURCE_HEADERS = ['Resource Name', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'Total Cost']
const WIDTHS = [32, 36, 20, 20, 42, 18, 20]
const SUMMARY_COLUMN = { unitPrice: 3, totalPrice: 4, quantity: 6 }
const RESOURCE_COLUMN = { cqbi: 2, cr: 4, rate: 5, cost: 6, totalCost: 7, quantity: 8 }
const QUANTITY_FORMAT = '#,##0.########;[Red]-#,##0.########;0'
const MONEY_FORMAT = '#,##0.00;[Red]-#,##0.00;0.00'
const RESOURCE_NUMBER_FORMAT = QUANTITY_FORMAT
const MAX_TEXT_LINES_PER_ROW = 23
const TEXT_LINE_HEIGHT = 16
const COLORS = {
  summary: 'FF17324D', detail: 'FF0D6B72', white: 'FFFFFFFF', text: 'FF243447',
  band: 'FFF4F8F9', border: 'FFD8E3E8', input: 'FFF0F7FB', calculated: 'FFE8F3F2', snapshot: 'FFF1F3F5',
}
const CELL_BORDER = { style: 'thin', color: { argb: COLORS.border } }
const SUMMARY_OUTLINE = { style: 'medium', color: { argb: COLORS.summary } }
const RESOURCE_DIVIDER = { style: 'medium', color: { argb: COLORS.detail } }

function borderRow(row, count, { summaryTop = false, summaryBottom = false, resourceBottom = false, summarySides = false } = {}) {
  for (let column = 1; column <= count; column += 1) {
    row.getCell(column).border = {
      top: summaryTop ? SUMMARY_OUTLINE : CELL_BORDER,
      bottom: summaryBottom ? SUMMARY_OUTLINE : resourceBottom ? RESOURCE_DIVIDER : CELL_BORDER,
      left: summarySides && column === 1 ? SUMMARY_OUTLINE : CELL_BORDER,
      right: summarySides && column === count ? SUMMARY_OUTLINE : CELL_BORDER,
    }
  }
}

function itemKey(row) {
  return row.sourceItemId ? `import:${row.sourceItemId}` : `legacy:${normalizeBoqCode(row.boqCode)}`
}

function hasResourceLoading(row) {
  return Boolean(String(row.resource ?? '').trim() || String(row.unit ?? '').trim())
    || [row.cqbi, row.cr, row.rate].some((value) => value !== null && value !== undefined)
}

function buildSections(sheet) {
  const rowsByItem = new Map()
  for (const row of sheet.data.rows) {
    const key = itemKey(row)
    const rows = rowsByItem.get(key) ?? []
    if (hasResourceLoading(row)) rows.push(row)
    rowsByItem.set(key, rows)
  }
  return createProjectSummaryRows([sheet], [], { includeCostRow: includeEveryRow }).map((summary) => ({
    summary,
    rows: rowsByItem.get(summary.sourceItemId ? `import:${summary.sourceItemId}` : `legacy:${summary.boqCode}`) ?? [],
  }))
}

function styleHeader(row, count, color) {
  row.height = 30
  for (let column = 1; column <= count; column += 1) {
    const cell = row.getCell(column)
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }
    cell.font = { name: 'Aptos', size: 10, bold: true, color: { argb: COLORS.white } }
    cell.alignment = { vertical: 'middle', wrapText: true }
  }
  borderRow(row, count, color === COLORS.summary ? { summaryTop: true, summarySides: true } : { resourceBottom: true })
}

function styleValues(row, count, banded = false) {
  row.height = 28
  for (let column = 1; column <= count; column += 1) {
    const cell = row.getCell(column)
    cell.font = { name: 'Aptos', size: 10, color: { argb: COLORS.text } }
    cell.alignment = { vertical: 'top', wrapText: true, horizontal: typeof cell.value === 'number' ? 'right' : 'left' }
    if (banded) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.band } }
  }
  borderRow(row, count)
}

function shadeCell(cell, color, bold = false) {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }
  if (bold) cell.font = { name: 'Aptos', size: 10, bold: true, color: { argb: COLORS.text } }
}

function setCalculatedCell(cell, formula, cachedValue) {
  cell.value = { formula, result: typeof cachedValue === 'number' && Number.isFinite(cachedValue) ? cachedValue : '' }
  cell.alignment = { vertical: 'top', horizontal: 'right', wrapText: true }
  shadeCell(cell, COLORS.calculated, true)
}

function excelNumericInput(row, field) {
  const expression = row.expressions?.[field]
  if (expression === undefined) return row[field] ?? null
  const converted = typeof expression === 'string' && expression.length <= 256
    ? toExcelArithmeticExpression(expression) : { error: 'Invalid stored equation.' }
  if (converted.error || converted.value !== row[field]) {
    throw new Error(`BQ ${normalizeBoqCode(row.boqCode) || '(unassigned)'}, resource ${row.resource || row.id}, ${field}: stored equation does not match its numeric value or cannot be exported.`)
  }
  return { formula: converted.formula, result: row[field] }
}

function wrappedTextLines(value, charactersPerLine) {
  return String(value ?? '').split('\n').flatMap((line) => {
    const characters = Array.from(line)
    if (!characters.length) return ['']
    const lines = []
    for (let index = 0; index < characters.length; index += charactersPerLine) {
      lines.push(characters.slice(index, index + charactersPerLine).join(''))
    }
    return lines
  })
}

function addTextContinuationRows(worksheet, descriptionLines, remarkLines) {
  const count = Math.max(descriptionLines.length, remarkLines.length)
  let lastRow = null
  for (let start = MAX_TEXT_LINES_PER_ROW; start < count; start += MAX_TEXT_LINES_PER_ROW) {
    const description = descriptionLines.slice(start, start + MAX_TEXT_LINES_PER_ROW)
    const remark = remarkLines.slice(start, start + MAX_TEXT_LINES_PER_ROW)
    const row = worksheet.addRow([
      description.length ? 'Description continued' : '', description.join('\n'), '',
      remark.length ? 'Remark continued' : '', remark.join('\n'),
    ])
    styleValues(row, SUMMARY_HEADERS.length, true)
    row.height = Math.max(28, TEXT_LINE_HEIGHT * Math.max(description.length, remark.length) + 8)
    row.getCell(1).font = { name: 'Aptos', size: 10, italic: true, color: { argb: COLORS.text } }
    row.getCell(4).font = { name: 'Aptos', size: 10, italic: true, color: { argb: COLORS.text } }
    borderRow(row, SUMMARY_HEADERS.length, { summarySides: true })
    lastRow = row
  }
  return lastRow
}

function writeSection(worksheet, { summary, rows }, index) {
  styleHeader(worksheet.addRow(SUMMARY_HEADERS), SUMMARY_HEADERS.length, COLORS.summary)
  const summaryRow = worksheet.addRow([summary.boqCode || 'Unassigned', summary.description ?? '', null,
    null, summary.remark ?? '', summary.boqQty ?? null])
  styleValues(summaryRow, SUMMARY_HEADERS.length, true)
  summaryRow.getCell(1).font = { name: 'Aptos', size: 11, bold: true, color: { argb: COLORS.summary } }
  const descriptionLines = wrappedTextLines(summary.description, 34)
  const remarkLines = wrappedTextLines(summary.remark, 40)
  summaryRow.height = Math.max(28, TEXT_LINE_HEIGHT * Math.min(MAX_TEXT_LINES_PER_ROW, Math.max(descriptionLines.length, remarkLines.length)) + 8)
  for (const column of [SUMMARY_COLUMN.unitPrice, SUMMARY_COLUMN.totalPrice]) summaryRow.getCell(column).numFmt = MONEY_FORMAT
  const quantityCell = summaryRow.getCell(SUMMARY_COLUMN.quantity)
  quantityCell.numFmt = QUANTITY_FORMAT
  shadeCell(quantityCell, COLORS.snapshot)
  borderRow(summaryRow, SUMMARY_HEADERS.length, { summarySides: true })
  const lastTextRow = addTextContinuationRows(worksheet, descriptionLines, remarkLines)
  borderRow(lastTextRow ?? summaryRow, SUMMARY_HEADERS.length, { summaryBottom: true, summarySides: true })

  styleHeader(worksheet.addRow(RESOURCE_HEADERS), RESOURCE_HEADERS.length, COLORS.detail)
  const firstResourceRow = worksheet.rowCount + 1
  rows.forEach((resource, rowIndex) => {
    const derived = getRowDerivedValues(resource)
    const line = worksheet.addRow([resource.resource ?? '', excelNumericInput(resource, 'cqbi'), resource.unit ?? '', excelNumericInput(resource, 'cr'),
      excelNumericInput(resource, 'rate'), null, null, excelNumericInput(resource, 'boqQty')])
    styleValues(line, RESOURCE_HEADERS.length, (index + rowIndex) % 2 === 0)
    for (const column of [RESOURCE_COLUMN.cqbi, RESOURCE_COLUMN.cr]) line.getCell(column).numFmt = QUANTITY_FORMAT
    for (const column of [RESOURCE_COLUMN.rate, RESOURCE_COLUMN.cost, RESOURCE_COLUMN.totalCost]) {
      line.getCell(column).numFmt = RESOURCE_NUMBER_FORMAT
    }
    for (const column of [RESOURCE_COLUMN.cqbi, RESOURCE_COLUMN.cr, RESOURCE_COLUMN.rate]) {
      const cell = line.getCell(column)
      shadeCell(cell, COLORS.input)
      cell.alignment = { vertical: 'top', horizontal: 'right', wrapText: true }
    }
    const number = line.number
    setCalculatedCell(line.getCell(RESOURCE_COLUMN.cost), `IF(COUNT(B${number},D${number},E${number})=3,B${number}*D${number}*E${number},"")`, derived.cost)
    setCalculatedCell(line.getCell(RESOURCE_COLUMN.totalCost), `IF(AND(ISNUMBER(F${number}),ISNUMBER(H${number})),F${number}*H${number},"")`, derived.totalCost)
  })
  const totalPriceFormula = rows.length ? `SUM(G${firstResourceRow}:G${worksheet.rowCount})` : 'SUM(0)'
  const summaryNumber = summaryRow.number
  setCalculatedCell(summaryRow.getCell(SUMMARY_COLUMN.totalPrice), totalPriceFormula, summary.totalCost)
  setCalculatedCell(summaryRow.getCell(SUMMARY_COLUMN.unitPrice),
    `IF(AND(ISNUMBER(F${summaryNumber}),F${summaryNumber}<>0),D${summaryNumber}/F${summaryNumber},"")`, summary.unitCost)
}

function imagesByItem(sections, rows, attachments) {
  const sectionKeys = new Set(sections.map(({ summary }) => summary.sourceItemId ? `import:${summary.sourceItemId}` : `legacy:${summary.boqCode}`))
  const rowsById = new Map(rows.map((row) => [row.id, row]))
  const sectionKeysByCode = new Map()
  for (const { summary } of sections) {
    const code = normalizeBoqCode(summary.boqCode)
    if (!code) continue
    const keys = sectionKeysByCode.get(code) ?? []
    keys.push(summary.sourceItemId ? `import:${summary.sourceItemId}` : `legacy:${code}`)
    sectionKeysByCode.set(code, keys)
  }
  const images = new Map()
  for (const attachment of attachments) {
    const code = normalizeBoqCode(attachment.boqCode)
    const candidates = sectionKeysByCode.get(code) ?? []
    if (!candidates.length) continue
    const owners = new Set((attachment.itemRowIds ?? []).map((id) => rowsById.get(id))
      .filter((row) => row && normalizeBoqCode(row.boqCode) === code)
      .map(itemKey).filter((key) => sectionKeys.has(key)))
    const key = owners.size === 1 ? [...owners][0] : owners.size === 0 && candidates.length === 1 ? candidates[0] : null
    if (!key) throw new Error(`Images for BQ ${code} cannot be assigned to one item. Resolve the ambiguous image ownership before exporting.`)
    const group = images.get(key) ?? []
    group.push(attachment)
    images.set(key, group)
  }
  for (const group of images.values()) group.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  return images
}

async function writeItemImages(workbook, worksheet, images) {
  const slotWidths = [WIDTHS.slice(0, 4), WIDTHS.slice(4)].map((columns) => columns.reduce((sum, width) => sum + width * 7, -18))
  for (let index = 0; index < images.length; index += 2) {
    const gallery = worksheet.addRow([])
    gallery.height = 96
    for (let slot = 0; slot < 2 && index + slot < images.length; slot += 1) {
      const image = images[index + slot]
      if (!image.blob) throw new Error(`Image ${image.boqCode} is unavailable for Excel export.`)
      const bytes = new Uint8Array(await image.blob.arrayBuffer())
      const imageId = workbook.addImage({ buffer: bytes, extension: image.mimeType === 'image/png' ? 'png' : 'jpeg' })
      const width = Math.max(1, Number(image.width) || 240)
      const height = Math.max(1, Number(image.height) || 160)
      const scale = Math.min(slotWidths[slot] / width, 120 / height, 1)
      worksheet.addImage(imageId, { tl: { col: slot === 0 ? 0 : 4, row: gallery.number - 1 },
        ext: { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }, editAs: 'oneCell' })
    }
  }
}

export async function createCostLoadWorkbook(projectName, sheet, ExcelJSModule, attachments = []) {
  const imported = ExcelJSModule ?? await import('exceljs')
  const ExcelJS = imported.default ?? imported
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'BOQ Cost Load'
  workbook.subject = 'BOQ Cost Load'
  workbook.title = `${projectName} — ${sheet.name}`
  workbook.calcProperties = { calcMode: 'auto', fullCalcOnLoad: true, forceFullCalc: true }

  const worksheet = workbook.addWorksheet('Cost Load', { views: [{ showGridLines: false }], properties: { defaultRowHeight: 20 } })
  worksheet.columns = [...WIDTHS.map((width) => ({ width })), { width: 16, hidden: true }]
  const sections = buildSections(sheet)
  const images = imagesByItem(sections, sheet.data.rows, attachments)
  for (const [index, section] of sections.entries()) {
    if (index) worksheet.addRow([])
    writeSection(worksheet, section, index)
    const key = section.summary.sourceItemId ? `import:${section.summary.sourceItemId}` : `legacy:${section.summary.boqCode}`
    await writeItemImages(workbook, worksheet, images.get(key) ?? [])
  }

  return workbook
}

export async function exportCostLoadToExcel(projectName, sheet, attachments = []) {
  const workbook = await createCostLoadWorkbook(projectName, sheet, undefined, attachments)
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeFilePart(projectName)}-${safeFilePart(sheet.name)}.xlsx`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

function indexHeaders(headers) {
  const normalized = headers.map(normalizeHeader)
  const indexes = {}
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    const index = normalized.findIndex((header) => aliases.includes(header))
    if (index >= 0) indexes[key] = index
  }
  return indexes
}

function readText(row, index, field) {
  if (index === undefined || index < 0 || isBlank(row[index])) return ''
  const value = field === 'resource' || field === 'remark' ? normalizeResourceText(row[index]) : normalizeText(row[index])
  const parsed = field === 'boqCode' ? normalizeBoqCode(value) : value
  return parsed
}

function readNumber(row, index, label, excelRow) {
  if (index === undefined || index < 0) return null
  const parsed = parseNumeric(row[index])
  if (parsed.error) throw new Error(`Excel row ${excelRow}, ${label}: ${parsed.error}`)
  return parsed.value
}

const matchesHeaders = (row, headers) => headers.every((header, index) => normalizeHeader(row[index]) === normalizeHeader(header))

function parseReviewWorksheet(matrix) {
  const rows = []
  let code = '', resourceSection = false
  for (let index = 0; index < matrix.length; index += 1) {
    const values = matrix[index] ?? []
    if (matchesHeaders(values, SUMMARY_HEADERS)) {
      const summaryValues = matrix[++index] ?? []
      code = readText(summaryValues, 0, 'boqCode')
      if (code === 'UNASSIGNED') code = ''
      resourceSection = false
      continue
    }
    if (matchesHeaders(values, RESOURCE_HEADERS)) { resourceSection = true; continue }
    if (!resourceSection || values.every(isBlank)) continue
    const row = createBlankRow()
    row.boqCode = code
    row.resource = readText(values, 0, 'resource')
    row.cqbi = readNumber(values, RESOURCE_COLUMN.cqbi - 1, 'CQBI', index + 1)
    row.unit = readText(values, 2, 'unit')
    row.cr = readNumber(values, RESOURCE_COLUMN.cr - 1, 'CR', index + 1)
    row.rate = readNumber(values, RESOURCE_COLUMN.rate - 1, 'Rate', index + 1)
    row.boqQty = readNumber(values, RESOURCE_COLUMN.quantity - 1, 'BOQ Qty', index + 1)
    rows.push(row)
  }
  return rows
}

export async function parseCostLoadExcel(file) {
  if (!file) throw new Error('Choose an Excel workbook to import.')
  if (file.size > EXCEL_IMPORT_LIMIT) throw new Error(`Excel workbooks must be ${Math.round(EXCEL_IMPORT_LIMIT / (1024 * 1024))} MB or smaller.`)
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false })
  if (!workbook.SheetNames.length) throw new Error('The workbook does not contain a worksheet.')
  // Prefer the named template only when it contains a supported header. A blank
  // or unrelated tab with that name must not hide a valid worksheet elsewhere.
  const candidates = workbook.SheetNames.map((name) => {
    // Keep empty worksheet rows so array indexes continue to equal Excel row numbers.
    const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: null, blankrows: true, range: 0 })
    const headerRowIndex = matrix.findIndex((row) => indexHeaders(row).boqCode !== undefined)
    const review = matrix.some((row) => matchesHeaders(row, SUMMARY_HEADERS)) && matrix.some((row) => matchesHeaders(row, RESOURCE_HEADERS))
    return { name, matrix, review, headerRowIndex, indexes: headerRowIndex >= 0 ? indexHeaders(matrix[headerRowIndex]) : null }
  })
  const validCandidates = candidates.filter((candidate) => candidate.indexes || candidate.review)
  const selected = validCandidates.find((candidate) => candidate.name.trim().toLocaleLowerCase() === 'boq template') ?? validCandidates[0]
  if (!selected) throw new Error('Could not find a supported BOQ Code header in any Excel worksheet.')
  const { name: sheetName, matrix, headerRowIndex, indexes } = selected
  if (selected.review) return { rows: parseReviewWorksheet(matrix), sourceSheetName: sheetName }

  const rows = []
  for (let sourceIndex = headerRowIndex + 1; sourceIndex < matrix.length; sourceIndex++) {
    const values = matrix[sourceIndex] ?? []
    const excelRow = sourceIndex + 1
    const code = readText(values, indexes.boqCode, 'boqCode')
    const resource = readText(values, indexes.resource, 'resource')
    const unit = readText(values, indexes.unit, 'unit')
    const remark = readText(values, indexes.remark, 'remark')
    const cqbi = readNumber(values, indexes.cqbi, 'CQBI', excelRow)
    const cr = readNumber(values, indexes.cr, 'CR', excelRow)
    const rate = readNumber(values, indexes.rate, 'Rate', excelRow)
    const boqQty = readNumber(values, indexes.boqQty, 'BOQ Qty', excelRow)
    const anyValue = Boolean(code || resource || unit || remark)
      || [cqbi, cr, rate, boqQty].some((value) => value !== null)
    if (!anyValue) continue

    const row = createBlankRow()
    row.boqCode = code
    row.resource = resource
    row.cqbi = cqbi
    row.unit = unit
    row.cr = cr
    row.rate = rate
    row.override = null
    row.boqQty = boqQty
    row.remark = remark
    rows.push(row)
  }
  return { rows, sourceSheetName: sheetName }
}
