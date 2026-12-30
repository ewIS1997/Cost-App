import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCostSheetClipboardMatrix, buildCostSheetClipboardText } from './costSheetClipboard.js'
import { buildCostSheetPdfReport } from './costSheetPdfReport.js'
import { mergeCostSheetMaterials, reorderCostSheetMaterialRows } from './costSheetPresentation.js'
import { parseClipboardText } from '../features/cost-grid/clipboard.js'

function fixture(overrides = {}) {
  return {
    projectName: 'Example Project', revision: 2, date: '2026-11-22T12:00:00Z', preferences: { currencyLabel: 'SAR', costDecimals: 0 },
    materialRows: [{ name: 'Steel', unit: 'kg', totalQuantity: 12.25, averageCost: 12.75, totalCost: 1234.24 }],
    fabricationRows: [{ name: 'Welding', unit: 'h', totalQuantity: 1.25, unitCost: 3.12345, totalCost: 4.75, category: 'Fabrication', incompleteQuantityLines: 1 }],
    totals: { materialCost: 1234.24, fabricationCost: 4.75, installationCost: 0, materialIncludingWastage: 1234.36345, directCost: 1239.11345, sellingPrice: 1239.2369 },
    adjustments: { wastage: { percentage: 0.01, amount: 0.12345 }, transportation: { percentage: 0.01, amount: 0.12345 }, overheads: { percentage: 0, amount: 0 }, profit: { percentage: 0, amount: 0 } },
    ...overrides,
  }
}

test('Excel report has the exact section order, metadata, headers and rectangular rows', () => {
  const matrix = buildCostSheetClipboardMatrix(fixture())
  assert.ok(matrix.every((row) => row.length === 7))
  assert.deepEqual(matrix.slice(0, 5).map((row) => row.slice(0, 2)), [
    ['COST SHEET', ''], ['Project', 'Example Project'], ['Revision', '2'], ['Report date', '2026-11-22'], ['Currency', 'SAR'],
  ])
  const sections = ['MATERIAL', 'MATERIAL WASTAGE', 'FABRICATION & INSTALLATION', 'TOTAL DIRECT COST', 'TRANSPORTATION, OVERHEADS & PROFIT', 'FINAL PROJECT PRICE']
  assert.deepEqual(matrix.filter((row) => sections.includes(row[0])).map((row) => row[0]), sections)
  for (const section of sections) assert.ok(matrix[matrix.findIndex((row) => row[0] === section) - 1].every((cell) => cell === ''))
  const resourceHeaders = matrix.filter((row) => row[0] === 'Resource')
  assert.deepEqual(resourceHeaders, [
    ['Resource', 'Unit', 'Total Quantity', 'Average Cost (SAR)', 'Total Cost (SAR)', '', ''],
    ['Resource', 'Unit', 'Total Quantity', 'Unit Cost (SAR)', 'Total Cost (SAR)', 'Category', 'Notes'],
  ])
  assert.equal(matrix.at(-1)[0], 'Total Selling Price')
  assert.equal(buildCostSheetClipboardMatrix(fixture({ preferences: {} }))[4][1], 'SAR')
  assert.equal(buildCostSheetClipboardMatrix(fixture({ preferences: { currencyLabel: 'USD' } }))[7][3], 'Average Cost (USD)')
})

test('Excel resource cells round to halves while totals, unit costs and percentage points retain precision', () => {
  const matrix = buildCostSheetClipboardMatrix(fixture())
  assert.deepEqual(matrix.find((row) => row[0] === 'Steel'), ['Steel', 'kg', '12.5', '13', '1234', '', ''])
  assert.deepEqual(matrix.find((row) => row[0] === 'Welding'), ['Welding', 'h', '1.5', '3.12345', '5', 'Fabrication', 'Partial quantity'])
  assert.equal(matrix.find((row) => row[0] === 'Total Material Cost')[1], '1234.24')
  assert.deepEqual(matrix.find((row) => row[0] === 'Material Wastage').slice(0, 3), ['Material Wastage', '0.01', '0.12345'])
  assert.equal(matrix.at(-1)[1], '1239.2369')
})

test('Excel blanks are distinct from zero and empty tables retain totals', () => {
  const report = fixture({
    materialRows: [{ name: 'Zero', totalQuantity: 0, averageCost: null, totalCost: 0 }, { name: 'Missing', totalQuantity: undefined, averageCost: NaN, totalCost: Infinity }],
    fabricationRows: [{ name: 'Missing work', unitCost: null, totalQuantity: 0, totalCost: 0, incompleteQuantityLines: 0 }],
  })
  const matrix = buildCostSheetClipboardMatrix(report)
  assert.deepEqual(matrix.find((row) => row[0] === 'Zero').slice(1, 5), ['', '0', '', '0'])
  assert.deepEqual(matrix.find((row) => row[0] === 'Missing').slice(1, 5), ['', '', '', ''])
  assert.equal(matrix.find((row) => row[0] === 'Missing work')[6], '')
  const empty = buildCostSheetClipboardMatrix(fixture({ materialRows: [], fabricationRows: [] }))
  assert.equal(empty.filter((row) => row[0] === 'No resources to display.').length, 2)
  assert.equal(empty.at(-1)[0], 'Total Selling Price')
})

test('Excel TSV preserves quotes and multiline text, protects formula-like text, and does not mutate reports', () => {
  const report = fixture({
    projectName: '=HYPERLINK("example")',
    materialRows: [
      { name: 'Steel\nbar\t"wide"', unit: 'kg', totalQuantity: -1.25, averageCost: 1, totalCost: -2 },
      ...['=1+1', ' +formula', '-formula', '@formula', '\tformula', '\rformula'].map((name) => ({ name, unit: '=unit', totalQuantity: 0, averageCost: 0, totalCost: 0 })),
    ],
  })
  const original = structuredClone(report)
  const matrix = buildCostSheetClipboardMatrix(report)
  const text = buildCostSheetClipboardText(report)
  const parsed = parseClipboardText(text)
  // The shared parser normalizes carriage returns, including those inside quoted cells.
  assert.deepEqual(parsed, matrix.map((row) => row.map((cell) => cell.replace(/\r\n?/g, '\n'))))
  assert.ok(text.includes("'\rformula"))
  assert.equal(parsed[1][1], '\'=HYPERLINK("example")')
  assert.deepEqual(parsed.find((row) => row[0] === 'Steel\nbar\t"wide"').slice(2, 5), ['-1', '1', '-2'])
  for (const name of ['=1+1', ' +formula', '-formula', '@formula', '\tformula', '\rformula']) {
    assert.equal(parsed.find((row) => row[0] === `'${name.replace(/\r/g, '\n')}`)[1], '\'=unit')
  }
  assert.ok(text.includes('\r\n'))
  assert.ok(!text.endsWith('\r\n'))
  assert.deepEqual(report, original)
})

test('Excel snapshots respect saved groups and order, hide only raw zero costs, and keep complete totals', () => {
  const summary = {
    materials: [
      { key: 'a', name: 'A', unit: 'kg', totalQuantity: 0.1, averageCost: 0.1, totalCost: 0.1 },
      { key: 'b', name: 'B', unit: 'kg', totalQuantity: 0.1, averageCost: 0.1, totalCost: 0.1 },
      { key: 'small', name: 'Small', unit: 'kg', totalQuantity: 1, averageCost: 0.1, totalCost: 0.1 },
      { key: 'zero', name: 'Zero', unit: 'kg', totalQuantity: 1, averageCost: 0, totalCost: 0 },
    ],
    fabrications: [], installations: [], materialCost: 0.3, fabricationCost: 0, installationCost: 0,
  }
  const presentation = reorderCostSheetMaterialRows(mergeCostSheetMaterials({}, ['a', 'b'], 'Merged', 'g'), ['resource:small', 'group:g', 'resource:zero'])
  const calculated = { ...fixture().adjustments, materialIncludingWastage: 0.3, directCost: 0.3, sellingPrice: 0.3 }
  const input = { project: { name: 'Project' }, summary, presentation, calculated, date: '2026-11-22T00:00:00Z' }
  const matrix = buildCostSheetClipboardMatrix(buildCostSheetPdfReport({ ...input, hideZeroCost: true }))
  const start = matrix.findIndex((row) => row[0] === 'Resource') + 1
  assert.deepEqual(matrix.slice(start, start + 2).map((row) => row[0]), ['Small', 'Merged'])
  assert.equal(matrix[start][4], '0')
  assert.equal(matrix[start + 2][0], 'Total Material Cost')
  assert.equal(matrix[start + 2][1], '0.3')
  const visibleZero = buildCostSheetClipboardMatrix(buildCostSheetPdfReport({ ...input, hideZeroCost: false }))
  assert.ok(visibleZero.some((row) => row[0] === 'Zero'))
})
