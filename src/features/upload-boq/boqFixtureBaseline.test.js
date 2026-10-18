import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'

async function makeFixture() {
  const workbook = new ExcelJS.Workbook()
  const boq = workbook.addWorksheet('BOQ Source')
  workbook.addWorksheet('Second Sheet')
  boq.addRow(['Code', 'Description', 'Quantity', 'Unit', 'Rate', 'Amount', 'Remark'])
  boq.addRow(['0012', 'First', 0, 'm', 10, 0, 'note'])
  boq.addRow([])
  boq.addRow(['DUP', 'Repeated code A', 1.23456, 'm', 20, 24.69, 'A'])
  boq.addRow(['DUP', 'Repeated code B', { formula: '1+1', result: 2 }, 'm', 30, 60, 'B'])
  boq.addRow(['', 'Missing code', 3])
  boq.addRow(['NO-QTY', 'Missing quantity'])
  boq.addRow(['TEXT-QTY', 'Text quantity', '4'])
  boq.addRow(['FORMULA-NO-CACHE', 'No cached result', { formula: '4+1' }])
  boq.getCell('E4').numFmt = '$#,##0.00'
  boq.getCell('G4').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF0000' } }
  boq.mergeCells('H4:I4')
  boq.getCell('J4').value = { formula: '1+1', result: 2 }
  boq.getCell('AA4').value = 'beyond Z'
  boq.getCell('AA100').value = 'sparse'
  return { workbook, boq, bytes: await workbook.xlsx.writeBuffer() }
}

test('Upload BOQ baseline fixture is deterministic and ExcelJS exposes required cell facts', async () => {
  const { bytes } = await makeFixture()
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes)
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['BOQ Source', 'Second Sheet'])
  const sheet = workbook.getWorksheet('BOQ Source')
  assert.equal(sheet.getCell('A2').value, '0012')
  assert.equal(sheet.getCell('C2').value, 0)
  assert.equal(sheet.getCell('C4').value, 1.23456)
  assert.deepEqual(sheet.getCell('C5').value, { formula: '1+1', result: 2 })
  assert.deepEqual(sheet.getCell('C9').value, { formula: '4+1' })
  assert.equal(typeof sheet.getCell('C8').value, 'string')
  assert.equal(sheet.getCell('E4').numFmt, '$#,##0.00')
  assert.equal(sheet.getCell('G4').fill.fgColor.argb, 'FFFF0000')
  assert.equal(sheet.getCell('I4').isMerged, true)
  assert.equal(sheet.getCell('J4').value.result, 2)
  assert.equal(sheet.getColumn('AA').letter, 'AA')
  assert.equal(sheet.rowCount, 100)
  assert.ok(bytes.byteLength > 0)
})
