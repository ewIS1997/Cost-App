import test from 'node:test'
import assert from 'node:assert/strict'
import { validateBoqWorkbookBackup } from './boqWorkbookBackup.js'

const workbookBackup = (columns) => ({
  metadata: {
    projectId: 'project-1', workbookId: 'workbook-1', fileName: 'source.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2, columns,
    importedAt: '2026-01-01T00:00:00.000Z',
    references: [{ sourceItemId: 'item-1', workbookId: 'workbook-1', worksheetName: 'BOQ', worksheetIndex: 0, excelRow: 2, originalCode: 'A', originalCodeCellText: 'A', importBoqQty: 1 }],
  },
  data: 'eA==',
})

const baseColumns = { boqCode: 'A', description: 'B', boqQty: 'C', unit: null, rate: null, totalAmount: null, remark: null }

test('BOQ workbook backup validation accepts late columns through XFD and rejects XFE', () => {
  for (const column of ['Y', 'Z', 'AA', 'YZ', 'ZZ', 'XFD']) {
    const columns = { ...baseColumns, description: column }
    assert.deepEqual(validateBoqWorkbookBackup(workbookBackup(columns), 'project-1'), [], `${column} should be accepted`)
  }
  const invalid = validateBoqWorkbookBackup(workbookBackup({ ...baseColumns, description: 'XFE' }), 'project-1')
  assert.ok(invalid.some((error) => /column mapping/i.test(error)))
})

test('BOQ workbook backup validation enforces recognized, distinct mapping keys', () => {
  for (const columns of [
    { ...baseColumns, description: 'A' },
    { ...baseColumns, extra: 'D' },
    { ...baseColumns, unit: undefined },
    { ...baseColumns, boqCode: null },
  ]) assert.ok(validateBoqWorkbookBackup(workbookBackup(columns), 'project-1').some((error) => /column mapping/i.test(error)))
})
