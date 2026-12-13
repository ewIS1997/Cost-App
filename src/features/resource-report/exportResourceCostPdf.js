import fontDataUrl from '../../assets/fonts/NotoSans.ttf?inline'
import { reportCost, reportDateLabel, reportNumber, reportRate, reportShare } from './resourceReportFormat.js'

const INK = [35, 53, 65]
const MUTED = [85, 101, 113]
const ACCENT = [31, 112, 111]
const MARGIN = 13

const pdfValue = (value) => value.replaceAll('—', '-')

export async function exportResourceCostPdf({ report, projectName, reportDate, preferences, chartImage }) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  doc.addFileToVFS('NotoSans.ttf', fontDataUrl.split(',')[1])
  doc.addFont('NotoSans.ttf', 'NotoSans', 'normal')
  doc.setFont('NotoSans')
  const width = doc.internal.pageSize.getWidth()
  const height = doc.internal.pageSize.getHeight()
  const validChartImage = report.categories.length <= 8 && chartImage?.startsWith('data:image/png;base64,')

  const heading = (label, x, y, size = 12, color = INK) => {
    doc.setFont('NotoSans', 'normal')
    doc.setFontSize(size)
    doc.setTextColor(...color)
    doc.text(String(label), x, y)
  }
  const tableOptions = {
    theme: 'grid',
    margin: { left: MARGIN, right: MARGIN, bottom: 20 },
    styles: { font: 'NotoSans', fontSize: 8, cellPadding: 2, textColor: INK, lineColor: [226, 233, 237], lineWidth: 0.12, overflow: 'linebreak' },
    headStyles: { fillColor: [237, 244, 245], textColor: INK, font: 'NotoSans', fontStyle: 'normal' },
    alternateRowStyles: { fillColor: [249, 251, 252] },
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
  }

  heading('RESOURCE COST REPORT', MARGIN, 17, 17)
  heading(projectName, MARGIN, 25, 10)
  heading(`Live project resources  |  All Cost Load sheets  |  ${reportDateLabel(reportDate)}`, MARGIN, 31, 8, MUTED)
  doc.setDrawColor(219, 228, 232)
  doc.line(MARGIN, 35, width - MARGIN, 35)

  const metrics = [
    ['Known resource cost', reportCost(report.knownCost, preferences)],
    ['Total resources', String(report.resourceCount)],
    ['Needs review', String(report.needsReviewCount)],
  ]
  metrics.forEach(([label, value], index) => {
    const x = MARGIN + index * 92
    heading(label, x, 44, 8, MUTED)
    heading(value, x, 52, 12, ACCENT)
  })

  heading('Cost by category', MARGIN, 64, 11)
  let categoryY = 68
  if (validChartImage) {
    doc.addImage(chartImage, 'PNG', MARGIN, 67, 148, 65)
    categoryY = 72
  }
  autoTable(doc, {
    ...tableOptions,
    startY: categoryY,
    margin: { ...tableOptions.margin, left: validChartImage ? 172 : MARGIN },
    head: [['Category', 'Resources', 'Known cost']],
    body: report.categories.map(({ label, count, knownCost }) => [label, String(count), pdfValue(reportCost(knownCost, preferences))]),
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } },
  })

  const flagged = report.rows.filter(({ issues }) => issues.length > 0)
  let issueY = Math.max(validChartImage ? 142 : 72, doc.lastAutoTable.finalY + 11)
  if (issueY > height - 36) { doc.addPage(); issueY = 18 }
  heading('Needs attention', MARGIN, issueY, 11)
  if (flagged.length) {
    autoTable(doc, {
      ...tableOptions,
      startY: issueY + 4,
      head: [['Resource', 'Issues']],
      body: flagged.map(({ name, unit, issues }) => [`${name}${unit ? ` / ${unit}` : ''}`, issues.join(', ')]),
      columnStyles: { 0: { cellWidth: 80 } },
    })
  } else heading('No resources need review.', MARGIN, issueY + 8, 9, MUTED)

  doc.addPage()
  heading('All resources', MARGIN, 17, 13)
  heading('Highest known cost first', MARGIN, 23, 8, MUTED)
  if (report.rows.length) {
    autoTable(doc, {
      ...tableOptions,
      startY: 27,
      head: [['Resource', 'Category', 'Unit', 'Total quantity', 'Rate', 'Known cost', 'Cost share', 'Issues']],
      body: report.rows.map((row) => [
        row.name, row.categoryLabel, row.unit || '-',
        `${pdfValue(reportNumber(row.quantity, preferences?.quantityDecimals, preferences))}${row.incompleteQuantityLines ? ' *' : ''}`,
        pdfValue(reportRate(row, preferences)),
        `${pdfValue(reportCost(row.totalCost, preferences))}${row.incompleteCostLines ? ' *' : ''}`,
        pdfValue(reportShare(row.costShare, preferences)), row.issues.join(', ') || '-',
      ]),
      columnStyles: { 0: { cellWidth: 38 }, 1: { cellWidth: 26 }, 2: { cellWidth: 14 }, 3: { cellWidth: 30, halign: 'right' }, 4: { cellWidth: 30, halign: 'right' }, 5: { cellWidth: 34, halign: 'right' }, 6: { cellWidth: 22, halign: 'right' }, 7: { cellWidth: 77 } },
    })
  } else heading('No resources in this project yet.', MARGIN, 34, 9, MUTED)

  const pages = doc.internal.getNumberOfPages()
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    doc.setDrawColor(219, 228, 232)
    doc.line(MARGIN, height - 15, width - MARGIN, height - 15)
    heading('* Partial value. Known costs exclude lines without a calculable cost. Review flagged resources before using this as a final estimate.', MARGIN, height - 10, 7, MUTED)
    doc.setFont('NotoSans', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(...MUTED)
    doc.text(`${page} / ${pages}`, width - MARGIN, height - 10, { align: 'right' })
  }
  const safeName = projectName.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'project'
  doc.save(`resource-cost-report-${safeName}-${reportDate.slice(0, 10)}.pdf`)
}
