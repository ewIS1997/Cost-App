import fontDataUrl from '../../assets/fonts/NotoSans.ttf?inline'
import boldFontDataUrl from '../../assets/fonts/NotoSans-Bold.ttf?inline'
import { formatNumber } from '../../domain/calculations.js'
import { formatCostSheetHalfNumber } from '../../domain/costSheetFormatting.js'

const INK = [31, 47, 58]
const MUTED = [88, 104, 115]
const ACCENT = [31, 112, 111]
const RULE = [217, 228, 232]
const MARGIN = 15
const BOTTOM = 22
const COMPACT_RESOURCE_TABLE_STYLES = {
  bodyStyles: { cellPadding: { top: 0.7, bottom: 0.7, left: 1.4, right: 1.4 } },
  headStyles: { cellPadding: { top: 1.1, bottom: 1.1, left: 1.4, right: 1.4 } },
}

export async function exportCostSheetPdf(report) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  doc.addFileToVFS('NotoSans.ttf', fontDataUrl.split(',')[1])
  doc.addFont('NotoSans.ttf', 'NotoSans', 'normal')
  doc.addFileToVFS('NotoSans-Bold.ttf', boldFontDataUrl.split(',')[1])
  doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold')
  doc.setFont('NotoSans', 'normal')
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const currency = report.preferences.currencyLabel || 'SAR'
  const number = (value, decimals = report.preferences.costDecimals) => value === null || value === undefined
    ? '—'
    : formatNumber(value, { decimals, useGrouping: report.preferences.useGrouping }) || '0'
  const money = (value) => `${number(value)} ${currency}`
  const halfNumber = (value) => formatCostSheetHalfNumber(value, { useGrouping: report.preferences.useGrouping })

  const text = (label, x, y, size = 9, color = INK, options) => {
    doc.setFont('NotoSans', 'normal')
    doc.setFontSize(size)
    doc.setTextColor(...color)
    doc.text(String(label), x, y, options)
  }
  const line = (y) => { doc.setDrawColor(...RULE); doc.line(MARGIN, y, pageWidth - MARGIN, y) }
  const nextSection = (label, afterY) => {
    let y = afterY + 10
    if (y > pageHeight - BOTTOM - 18) { doc.addPage(); y = MARGIN + 4 }
    text(label, MARGIN, y, 11, ACCENT)
    line(y + 3)
    return y + 6
  }
  const tableStyle = {
    theme: 'grid',
    margin: { left: MARGIN, right: MARGIN, bottom: BOTTOM },
    styles: { font: 'NotoSans', fontStyle: 'normal', fontSize: 8, cellPadding: 2.2, textColor: INK, lineColor: RULE, lineWidth: 0.12, overflow: 'linebreak' },
    headStyles: { fillColor: [231, 243, 242], textColor: INK, font: 'NotoSans', fontStyle: 'normal' },
    alternateRowStyles: { fillColor: [249, 251, 252] },
    showHead: 'everyPage', rowPageBreak: 'avoid',
  }
  const mergedResourceCell = (row) => row.rowId?.startsWith('group:')
    ? { content: row.name, groupName: row.name }
    : row.name
  const mergedNameHooks = (resourceColumnWidth) => ({
    didParseCell: ({ cell, section, column }) => {
      if (section !== 'body' || column.index !== 0 || !cell.raw?.groupName) return
      const width = resourceColumnWidth - cell.padding('left') - cell.padding('right')
      doc.setFontSize(cell.styles.fontSize)
      doc.setFont('NotoSans', 'bold')
      cell.raw.nameLines = doc.splitTextToSize(cell.raw.groupName, width)
      cell.text = cell.raw.nameLines
    },
    willDrawCell: ({ cell, section, column }) => {
      if (section === 'body' && column.index === 0 && cell.raw?.groupName) cell.text = []
    },
    didDrawCell: ({ cell, section, column }) => {
      if (section !== 'body' || column.index !== 0 || !cell.raw?.groupName) return
      const lineHeight = cell.styles.fontSize * doc.getLineHeightFactor() / doc.internal.scaleFactor
      let y = cell.y + cell.padding('top') + cell.styles.fontSize * 0.85 / doc.internal.scaleFactor
      const x = cell.x + cell.padding('left')
      doc.setFontSize(cell.styles.fontSize)
      doc.setTextColor(...INK)
      doc.setFont('NotoSans', 'bold')
      for (const lineText of cell.raw.nameLines) { doc.text(lineText, x, y); y += lineHeight }
    },
  })
  const drawTable = (startY, head, body, columnStyles, styles = {}) => {
    autoTable(doc, {
      ...tableStyle,
      ...styles,
      headStyles: { ...tableStyle.headStyles, ...styles.headStyles },
      startY, head: [head],
      body: body.length ? body : [[{ content: 'No resources to display.', colSpan: head.length }]],
      columnStyles,
    })
    return doc.lastAutoTable.finalY
  }
  const twoColumn = (startY, rows) => drawTable(startY, ['Description', `Amount (${currency})`], rows, { 0: { cellWidth: 116 }, 1: { halign: 'right' } })

  text('COST SHEET', MARGIN, 21, 18, INK)
  text(report.projectName, MARGIN, 30, 11)
  text(`Revision ${report.revision}  |  ${report.date.slice(0, 10)}  |  Currency: ${currency}`, MARGIN, 36, 8, MUTED)
  line(40)
  let y = nextSection('MATERIAL', 36)
  y = drawTable(y, ['Resource', 'Unit', 'Total quantity', `Average cost (${currency})`, `Total cost (${currency})`], report.materialRows.map((row) => [mergedResourceCell(row), row.unit || '—', halfNumber(row.totalQuantity), halfNumber(row.averageCost), halfNumber(row.totalCost)]), { 0: { cellWidth: 65 }, 1: { cellWidth: 19 }, 2: { cellWidth: 27, halign: 'right' }, 3: { cellWidth: 33, halign: 'right' }, 4: { cellWidth: 36, halign: 'right' } }, { ...COMPACT_RESOURCE_TABLE_STYLES, ...mergedNameHooks(65) })
  y = twoColumn(y + 3, [['Total Material Cost', money(report.totals.materialCost)]])

  y = nextSection('MATERIAL WASTAGE', y)
  y = drawTable(y, ['Description', 'Percentage (%)', `Amount (${currency})`], [
    ['Material Wastage', number(report.adjustments.wastage.percentage), number(report.adjustments.wastage.amount)],
    ['Total Material Including Wastage', '', money(report.totals.materialIncludingWastage)],
  ], { 0: { cellWidth: 82 }, 1: { cellWidth: 38, halign: 'right' }, 2: { halign: 'right' } })

  y = nextSection('FABRICATION & INSTALLATION', y)
  y = drawTable(y, ['Resource', 'Unit', 'Total quantity', 'Category', `Unit cost (${currency})`, `Total cost (${currency})`], report.fabricationRows.map((row) => [
    mergedResourceCell(row), row.unit || '—', halfNumber(row.totalQuantity), row.category,
    `${row.unitCost === null ? '—' : number(row.unitCost)}${row.incompleteQuantityLines > 0 ? ' *' : ''}`,
    halfNumber(row.totalCost),
  ]), { 0: { cellWidth: 50 }, 1: { cellWidth: 16 }, 2: { cellWidth: 25, halign: 'right' }, 3: { cellWidth: 29 }, 4: { cellWidth: 28, halign: 'right' }, 5: { cellWidth: 32, halign: 'right' } }, { ...COMPACT_RESOURCE_TABLE_STYLES, ...mergedNameHooks(50) })
  y = twoColumn(y + 3, [
    ['Total Fabrication Cost', money(report.totals.fabricationCost)],
    ['Total Installation Cost', money(report.totals.installationCost)],
  ])

  y = nextSection('TOTAL DIRECT COST', y)
  y = twoColumn(y, [
    ['Total Material Including Wastage', money(report.totals.materialIncludingWastage)],
    ['Total Fabrication Cost', money(report.totals.fabricationCost)],
    ['Total Installation Cost', money(report.totals.installationCost)],
    ['Total Direct Cost', money(report.totals.directCost)],
  ])

  y = nextSection('TRANSPORTATION, OVERHEADS & PROFIT', y)
  y = drawTable(y, ['Description', 'Percentage (%)', `Amount (${currency})`], [
    ['Transportation', number(report.adjustments.transportation.percentage), money(report.adjustments.transportation.amount)],
    ['Overheads', number(report.adjustments.overheads.percentage), money(report.adjustments.overheads.amount)],
    ['Profit', number(report.adjustments.profit.percentage), money(report.adjustments.profit.amount)],
  ], { 0: { cellWidth: 82 }, 1: { cellWidth: 38, halign: 'right' }, 2: { halign: 'right' } })

  y = nextSection('FINAL PROJECT PRICE', y)
  y = twoColumn(y, [['Total Direct Cost', money(report.totals.directCost)], ['Transportation', money(report.adjustments.transportation.amount)], ['Overheads', money(report.adjustments.overheads.amount)], ['Profit', money(report.adjustments.profit.amount)]])
  if (y > pageHeight - BOTTOM - 14) { doc.addPage(); y = MARGIN + 4 }
  doc.setFillColor(...ACCENT)
  doc.roundedRect(MARGIN, y + 4, pageWidth - MARGIN * 2, 14, 2, 2, 'F')
  text('TOTAL SELLING PRICE', MARGIN + 4, y + 13, 10, [255, 255, 255])
  text(money(report.totals.sellingPrice), pageWidth - MARGIN - 4, y + 13, 12, [255, 255, 255], { align: 'right' })

  const pages = doc.internal.getNumberOfPages()
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    line(pageHeight - 16)
    text(`${report.projectName}  ·  Cost Sheet  ·  Rev. ${report.revision}`, MARGIN, pageHeight - 11, 7, MUTED)
    text(`Page ${page} of ${pages}`, pageWidth - MARGIN, pageHeight - 11, 7, MUTED, { align: 'right' })
    if (report.fabricationRows.some((row) => row.incompleteQuantityLines > 0)) text('* Effective quantities incomplete; available unit cost uses known quantity.', MARGIN, pageHeight - 7, 6, MUTED)
  }
  const safeName = report.projectName.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'project'
  return { blob: doc.output('blob'), filename: `cost-sheet-${safeName}-${report.date.slice(0, 10)}.pdf` }
}
