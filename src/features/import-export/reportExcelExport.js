import { normalizeBoqCode } from '../../domain/normalization.js'
import { summarizeReportProject } from '../../domain/reportSummary.js'
import { createReportDetailRows } from '../../domain/reportDetailRows.js'
import { createProjectSummaryRows } from '../../domain/reportRows.js'
import { boqCategoryLabel, boqSummaryItemKey } from '../../domain/boqCategories.js'

const SUMMARY_HEADERS = ['Sheet Number', 'BOQ Code', 'Description', 'BOQ Qty', 'Unit', 'Unit Cost', 'Total Cost', '% of Project', 'Remark', 'Category']
const DETAIL_HEADERS = ['Sheet', 'BOQ Code', 'Resource', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'BOQ Qty', 'Total Cost', 'Remark']
const HEADER_COLOR = 'FF17324D'
const HEADER_FONT = { name: 'Aptos', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
const NUMBER_FORMAT = '#,##0.########;[Red]-#,##0.########;0'
const MONEY_FORMAT = '#,##0.00;[Red]-#,##0.00;0.00'

function addStyledTable(workbook, name, headers, rows, widths, numberColumns = [], moneyColumns = []) {
  const worksheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }], properties: { defaultRowHeight: 20 } })
  worksheet.columns = headers.map((header, index) => ({ key: `column${index}`, width: widths[index] }))
  worksheet.addRow(headers)
  worksheet.getRow(1).height = 30
  worksheet.getRow(1).eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_COLOR } }
    cell.font = HEADER_FONT
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    cell.border = { bottom: { style: 'medium', color: { argb: 'FF9AAAB8' } } }
  })
  for (const values of rows) {
    const row = worksheet.addRow(values)
    row.alignment = { vertical: 'top', wrapText: true }
    row.eachCell((cell, column) => {
      if (numberColumns.includes(column)) cell.numFmt = NUMBER_FORMAT
      if (moneyColumns.includes(column)) cell.numFmt = MONEY_FORMAT
    })
  }
  worksheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: headers.length } }
  return worksheet
}

async function addReportImages(workbook, attachments, summaryRows) {
  const worksheet = workbook.addWorksheet('Report Images', { views: [{ state: 'frozen', ySplit: 1 }, { showGridLines: false }], properties: { defaultRowHeight: 20 } })
  worksheet.columns = [
    { key: 'sheet', width: 28 },
    { key: 'code', width: 20 },
    { key: 'image', width: 18 },
    { key: 'preview', width: 46 },
  ]
  worksheet.addRow(['Sheet', 'BOQ Code', 'Image', 'Preview'])
  worksheet.getRow(1).height = 30
  worksheet.getRow(1).eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_COLOR } }
    cell.font = HEADER_FONT
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  })

  const rowsByAttachmentKey = new Map()
  for (const row of summaryRows) {
    const sheetId = row.attachmentSheetId ?? row.sheetId
    const code = normalizeBoqCode(row.attachmentCode ?? row.boqCode)
    if (!sheetId || !code) continue
    const key = `${sheetId}\u0000${code}`
    const group = rowsByAttachmentKey.get(key) ?? []
    group.push(row)
    rowsByAttachmentKey.set(key, group)
  }

  const orderedAttachments = attachments.slice().sort((a, b) =>
    String(a.sheetId).localeCompare(String(b.sheetId)) || normalizeBoqCode(a.boqCode).localeCompare(normalizeBoqCode(b.boqCode)) || (a.position ?? 0) - (b.position ?? 0))
  const imageNumbers = new Map()
  for (const attachment of orderedAttachments) {
    const code = normalizeBoqCode(attachment.boqCode)
    const row = rowsByAttachmentKey.get(`${attachment.sheetId}\u0000${code}`)?.[0]
    if (!row) continue
    if (!attachment.blob || typeof attachment.blob.arrayBuffer !== 'function') throw new Error(`Image for BOQ item ${row.boqCode || '(no code)'} on ${row.sheet} is unavailable for Excel export.`)
    if (!['image/png', 'image/jpeg'].includes(attachment.mimeType)) throw new Error(`Image for BOQ item ${row.boqCode || '(no code)'} has an unsupported format.`)
    const numberKey = `${attachment.sheetId}\u0000${code}`
    const imageNumber = (imageNumbers.get(numberKey) ?? 0) + 1
    imageNumbers.set(numberKey, imageNumber)
    const excelRow = worksheet.addRow([row.sheet, row.boqCode || 'Unassigned', `Image ${imageNumber}`, '']).number
    worksheet.getRow(excelRow).height = 96
    const bytes = new Uint8Array(await attachment.blob.arrayBuffer())
    const extension = attachment.mimeType === 'image/png' ? 'png' : 'jpeg'
    const imageId = workbook.addImage({ buffer: bytes, extension })
    const sourceWidth = Math.max(1, Number(attachment.width) || 240)
    const sourceHeight = Math.max(1, Number(attachment.height) || 160)
    const scale = Math.min(300 / sourceWidth, 120 / sourceHeight, 1)
    worksheet.addImage(imageId, {
      tl: { col: 3, row: excelRow - 1 },
      ext: { width: Math.max(1, Math.round(sourceWidth * scale)), height: Math.max(1, Math.round(sourceHeight * scale)) },
      editAs: 'oneCell',
    })
  }
  return worksheet
}

export function safeReportFilePart(value) {
  // eslint-disable-next-line no-control-regex
  const clean = String(value ?? '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').slice(0, 80)
  return clean || 'Project'
}

export async function createReportWorkbook({ projectName, project, sheets = [], unassignedItems = [], attachments = [], includeImages = false }, ExcelJSModule) {
  const imported = ExcelJSModule ?? await import('exceljs')
  const ExcelJS = imported.default ?? imported
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'BOQ Cost Load'
  workbook.subject = 'Project reports'
  workbook.title = `${projectName} — Project Reports`
  workbook.calcProperties = { calcMode: 'auto', fullCalcOnLoad: true, forceFullCalc: true }

  const summaryRows = createProjectSummaryRows(sheets, unassignedItems)
  const summaryData = summaryRows.map((row) => [
    row.unassignedId ? 'Items needing a sheet' : row.sheet,
    row.boqCode || 'Unassigned',
    row.description ?? '',
    row.boqQty ?? null,
    row.unit ?? '',
    row.unitCost ?? null,
    row.totalCost ?? null,
    row.percentage === null ? null : row.percentage / 100,
    row.remark ?? '',
    boqCategoryLabel(project, boqSummaryItemKey(row)),
  ])
  const summaryWorksheet = addStyledTable(workbook, 'Project Summary', SUMMARY_HEADERS, summaryData, [28, 20, 44, 14, 12, 16, 16, 16, 40, 24], [4], [6, 7])
  summaryWorksheet.getColumn(8).numFmt = '0.00%'
  const totalRow = summaryWorksheet.addRow(['', '', 'Full project total', '', '', '', summarizeReportProject(sheets, unassignedItems).total, '', '', ''])
  totalRow.font = { bold: true }
  totalRow.getCell(7).numFmt = MONEY_FORMAT

  const detailRows = createReportDetailRows(sheets, unassignedItems)
  const detailData = detailRows.map(({ sheet, boqCode, row, derived }) => {
    return [sheet, normalizeBoqCode(boqCode), row.resource ?? '', row.cqbi ?? null, row.unit ?? '', row.cr ?? null, row.rate ?? null,
      derived.cost ?? null, row.boqQty ?? null, derived.totalCost ?? null, row.remark ?? '']
  })
  addStyledTable(workbook, 'Resource Detail', DETAIL_HEADERS, detailData, [28, 20, 40, 14, 12, 14, 16, 16, 14, 16, 40], [4, 6, 9], [7, 8, 10])

  if (includeImages) await addReportImages(workbook, attachments, summaryRows)
  return workbook
}

export async function exportReportToExcel(options) {
  const workbook = await createReportWorkbook(options)
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeReportFilePart(options.projectName)}-Reports.xlsx`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
  return { summaryCount: createProjectSummaryRows(options.sheets, options.unassignedItems).length, detailCount: createReportDetailRows(options.sheets, options.unassignedItems).length }
}
