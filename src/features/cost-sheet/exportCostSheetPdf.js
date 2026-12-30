import fontDataUrl from '../../assets/fonts/NotoSans.ttf?inline'
import boldFontDataUrl from '../../assets/fonts/NotoSans-Bold.ttf?inline'
import { drawCostSheet } from './pdfLayout.js'

export async function exportCostSheetPdf(report) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true })
  doc.addFileToVFS('NotoSans.ttf', fontDataUrl.split(',')[1])
  doc.addFont('NotoSans.ttf', 'NotoSans', 'normal')
  doc.addFileToVFS('NotoSans-Bold.ttf', boldFontDataUrl.split(',')[1])
  doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold')
  drawCostSheet(doc, report)
  const safeName = report.projectName.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'project'
  const scope = report.worksheetLabel ? `-${report.worksheetLabel.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 70)}` : ''
  return { blob: doc.output('blob'), filename: `cost-sheet-${safeName}${scope}-${report.date.slice(0, 10)}.pdf` }
}
