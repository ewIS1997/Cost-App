import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { createReportWorkbook, safeReportFilePart } from './reportExcelExport.js'

const makeRow = (id, boqCode, values = {}) => ({
  id, boqCode, resource: 'Concrete', cqbi: 1, unit: 'm3', cr: 2, rate: 10, override: null, boqQty: 3, remark: '', ...values,
})
const makeSheet = (id, name, rows) => ({ id, name, data: { rows } })

test('creates both complete project report worksheets with numeric values and unassigned items', async () => {
  const sheets = [makeSheet('s1', 'Basement', [makeRow('r1', 'C-1', { cqbi: 1, cr: 1, rate: 10, boqQty: 2 })])]
  const unassignedItems = [{ id: 'u1', boqCode: 'U-1', description: 'Unassigned item', rows: [makeRow('ur1', 'U-1', { cqbi: 1, cr: 1, rate: 4, boqQty: 2 })] }]
  const workbook = await createReportWorkbook({ projectName: 'Project', sheets, unassignedItems }, ExcelJS)
  const summary = workbook.getWorksheet('Project Summary')
  const detail = workbook.getWorksheet('Resource Detail')

  assert.deepEqual(workbook.worksheets.map((worksheet) => worksheet.name), ['Project Summary', 'Resource Detail'])
  assert.equal(summary.getRow(1).getCell(1).value, 'Sheet Number')
  assert.equal(summary.getRow(2).getCell(1).value, 'Basement')
  assert.equal(summary.getRow(3).getCell(1).value, 'Items needing a sheet')
  assert.equal(summary.getRow(3).getCell(7).value, 8)
  assert.equal(summary.getRow(2).getCell(8).value, 20 / 28)
  assert.equal(summary.getRow(4).getCell(3).value, 'Full project total')
  assert.equal(summary.getRow(4).getCell(7).value, 28)
  assert.equal(detail.rowCount, 3)
  assert.equal(detail.getRow(2).getCell(1).value, 'Basement')
  assert.equal(detail.getRow(2).getCell(8).value, 10)
  assert.equal(detail.getRow(2).getCell(10).value, 20)
  assert.deepEqual(detail.getRow(1).values.slice(1), ['Sheet', 'BOQ Code', 'Resource', 'CQBI', 'Unit', 'CR', 'Rate', 'Cost', 'BOQ Qty', 'Total Cost', 'Remark'])
  assert.equal(detail.getRow(3).getCell(1).value, 'Items needing a sheet')
  assert.equal(detail.getRow(3).getCell(2).value, 'U-1')
  assert.equal(detail.getRow(3).getCell(8).value, 4)
  assert.equal(detail.getRow(3).getCell(10).value, 8)

  const buffer = await workbook.xlsx.writeBuffer()
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(buffer)
  assert.deepEqual(reopened.worksheets.map((worksheet) => worksheet.name), ['Project Summary', 'Resource Detail'])
})

test('includes a separate image worksheet only when requested and embeds matching images', async () => {
  const sheets = [makeSheet('s1', 'Basement', [makeRow('r1', 'C-1')])]
  const onePixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64')
  const attachments = [{ sheetId: 's1', boqCode: 'c-1', position: 0, mimeType: 'image/png', width: 1, height: 1, blob: new Blob([onePixelPng], { type: 'image/png' }) }]

  const withoutImages = await createReportWorkbook({ projectName: 'Project', sheets, attachments }, ExcelJS)
  assert.equal(withoutImages.getWorksheet('Report Images'), undefined)

  const withImages = await createReportWorkbook({ projectName: 'Project', sheets, attachments, includeImages: true }, ExcelJS)
  const imageSheet = withImages.getWorksheet('Report Images')
  assert.ok(imageSheet)
  assert.equal(imageSheet.getRow(2).getCell(1).value, 'Basement')
  assert.equal(imageSheet.getRow(2).getCell(2).value, 'C-1')
  assert.equal(imageSheet.getImages().length, 1)
  const buffer = await withImages.xlsx.writeBuffer()
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(buffer)
  assert.equal(reopened.getWorksheet('Report Images').getImages().length, 1)
})

test('fails clearly when an included attachment has no image blob', async () => {
  const sheets = [makeSheet('s1', 'Basement', [makeRow('r1', 'C-1')])]
  await assert.rejects(
    createReportWorkbook({ projectName: 'Project', sheets, includeImages: true, attachments: [{ sheetId: 's1', boqCode: 'C-1', mimeType: 'image/jpeg' }] }, ExcelJS),
    /unavailable for Excel export/,
  )
})

test('sanitizes project names for download filenames', () => {
  assert.equal(safeReportFilePart(' Project/One. '), 'Project-One')
  assert.equal(safeReportFilePart('...'), 'Project')
})

test('workbook excludes unnamed costs and details but retains unnamed-only BOQ metadata', async () => {
  const sheets = [makeSheet('s1', 'First', [
    makeRow('named', 'A', { cr: 1, rate: 100, boqQty: 2 }),
    makeRow('blank', 'A', { resource: '', cr: 1, rate: 50, boqQty: 10 }),
    makeRow('empty-item', 'EMPTY', { resource: '  ', override: 25, boqQty: 2 }),
  ])]
  sheets[0].data.reportDescriptions = { EMPTY: 'Keep empty BOQ' }
  const unassignedItems = [{ id: 'u1', boqCode: 'U', rows: [
    makeRow('u-named', 'U', { override: 20, boqQty: 2 }),
    makeRow('u-blank', 'U', { resource: null, override: 10, boqQty: 2 }),
  ] }]
  const workbook = await createReportWorkbook({ projectName: 'Project', sheets, unassignedItems }, ExcelJS)
  const summary = workbook.getWorksheet('Project Summary')
  const detail = workbook.getWorksheet('Resource Detail')
  assert.equal(summary.getRow(2).getCell(4).value, 10)
  assert.equal(summary.getRow(2).getCell(6).value, 20)
  assert.equal(summary.getRow(2).getCell(7).value, 200)
  assert.ok(Math.abs(summary.getRow(2).getCell(8).value - 200 / 240) < 1e-12)
  assert.equal(summary.getRow(3).getCell(2).value, 'EMPTY')
  assert.equal(summary.getRow(3).getCell(3).value, 'Keep empty BOQ')
  assert.equal(summary.getRow(3).getCell(6).value, 0)
  assert.equal(summary.getRow(3).getCell(7).value, 0)
  assert.equal(summary.getRow(4).getCell(7).value, 40)
  assert.equal(summary.getRow(5).getCell(3).value, 'Full project total')
  assert.equal(summary.getRow(5).getCell(7).value, 240)
  assert.equal(detail.rowCount, 3)
  assert.deepEqual([detail.getRow(2).getCell(10).value, detail.getRow(3).getCell(10).value], [200, 40])
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer())
  assert.equal(reopened.getWorksheet('Project Summary').getRow(5).getCell(7).value, 240)
  assert.equal(reopened.getWorksheet('Resource Detail').rowCount, 3)
})
