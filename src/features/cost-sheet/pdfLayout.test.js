import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { jsPDF } from 'jspdf'
import { drawCostSheet, wageGroups } from './pdfLayout.js'
import { buildCostSheetPdfReport } from '../../domain/costSheetPdfReport.js'
import { costSheetData, costSheetScope } from '../../domain/costSheetScope.js'

function render(count) {
  const doc = new jsPDF()
  for (const style of ['normal', 'bold']) {
    const name = style === 'normal' ? 'NotoSans.ttf' : 'NotoSans-Bold.ttf'
    doc.addFileToVFS(name, readFileSync(new URL(`../../assets/fonts/${name}`, import.meta.url), 'base64'))
    doc.addFont(name, 'NotoSans', style)
  }
  const rows = Array.from({ length: count }, (_, i) => ({ resource: `Panel ${i}`, unit: 'm²', boqQty: 10, rate: 12, cr: 1, cqbi: 1, boqCode: String(i + 1) }))
  const sheets = [{ id: 'a', name: 'Facade', data: { rows } }]
  const project = { name: 'Exhibition Center', projectRevisionNumber: 2 }
  const scope = costSheetScope(project, sheets, ['a'])
  const report = buildCostSheetPdfReport({ project, ...costSheetData(project, sheets, scope), worksheetLabel: scope.label })
  const text = doc.text.bind(doc)
  const labels = []
  doc.text = (label, x, y, options) => {
    assert.ok(y <= 291 && x <= 204, `Outside print area: ${label}`)
    labels.push({ label, page: doc.getNumberOfPages() })
    return text(label, x, y, options)
  }
  drawCostSheet(doc, report)
  assert.ok(doc.output('arraybuffer').byteLength > 0)
  return { pages: doc.getNumberOfPages(), labels }
}

test('compact sheet fits on A4 and keeps scope, revision and priced total', () => {
  const { pages, labels } = render(30)
  assert.equal(pages, 1)
  assert.ok(labels.some(r => r.label.startsWith('REV-02')))
  assert.ok(labels.some(r => r.label.includes('Facade')))
  const total = labels.findIndex(r => r.label === 'TOTAL SELLING PRICE (SAR)')
  assert.equal(labels[total + 1].label, '3,600.00')
})

test('large sheets repeat headers and keep the subtotal and commercial summary together', () => {
  const { pages, labels } = render(175)
  assert.ok(pages > 2)
  assert.equal(labels.filter(r => r.label === 'Exhibition Center').length, pages)
  const materials = labels.filter(r => r.label.startsWith('Panel '))
  assert.equal(materials.length, 175)
  assert.equal(materials.at(-1).page, labels.find(r => r.label === 'TOTAL MATERIAL COST').page)
  assert.equal(labels.find(r => r.label.startsWith('SUMMARY')).page, pages)
  assert.equal(labels.find(r => r.label.startsWith('TOTAL SELLING PRICE')).page, pages)
})

test('pair only unambiguous wages with compatible units', () => {
  const fab = { name: 'Window - Fabrication Cost', category: 'Fabrication', unit: 'm²' }
  const install = { name: 'Window Installation', category: 'Installation', unit: 'm²' }
  assert.deepEqual(wageGroups([install, fab]), [{ name: 'Window', rows: [fab, install] }])
  assert.equal(wageGroups([install, fab, fab]).length, 3)
  assert.equal(wageGroups([{ ...install, unit: 'kg' }, fab]).length, 2)
})
