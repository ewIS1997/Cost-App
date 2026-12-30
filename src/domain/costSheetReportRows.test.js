import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateCostSheet, summarizeCostSheetResources } from './costSheet.js'
import { buildCostSheetBoqIndex } from './costSheetBoqIndex.js'
import { buildCostSheetPdfReport } from './costSheetPdfReport.js'
import { buildCostSheetClipboardMatrix } from './costSheetClipboard.js'
import { buildCostSheetReportRows } from './costSheetReportRows.js'
import { mergeCostSheetMaterials } from './costSheetPresentation.js'
import { setReportingOverride } from './costSheetReportingSettings.js'
import { costSheetDisplayRows, emptyCostSheetSessionView, normalizeCostSheetSessionView, switchCostSheetMode } from './costSheetSessionView.js'
import { getProjectResourceKey } from './projectResources.js'

const louver = { sourceItemId: 'a', boqCode: 'LVR', boqQty: 500, resource: 'Aluminium', unit: 'kg', cqbi: 1, cr: 12, rate: 25 }
const key = (row) => getProjectResourceKey(row.resource, row.unit)
const linked = (rowId) => ({ rowId, displayName: 'Louver System', displayUnit: 'm²', quantitySource: 'boq', conversionFactor: null, manualQuantity: null })

function fixture(rows, presentation, categories = {}) {
  const sheets = [{ id: 's', data: { rows, reportItemText: { a: { unit: 'm²' }, b: { unit: 'm2' } } } }]
  const summary = summarizeCostSheetResources(sheets, [], categories)
  const calculated = calculateCostSheet(summary, {
    wastage: { mode: 'percentage', value: 5 }, transportation: { mode: 'amount', value: 500 },
    overheads: { mode: 'percentage', value: 10 }, profit: { mode: 'percentage', value: 15 },
  })
  return { project: { name: 'QA' }, mode: 'management', summary, calculated, presentation, boqIndex: buildCostSheetBoqIndex({ sheets }) }
}

test('management converts kg to area, follows new BOQ quantities and weights different consumption rates', () => {
  const presentation = setReportingOverride({}, 'material', linked(`resource:${key(louver)}`))
  const single = buildCostSheetReportRows(fixture([louver], presentation)).materialRows[0]
  assert.equal(single.totalQuantity, 500)
  assert.equal(single.averageCost, 300)
  const rows = [{ ...louver, boqQty: 300 }, { ...louver, boqQty: 200, sourceItemId: 'b', cr: 18 }]
  const combined = buildCostSheetReportRows(fixture(rows, presentation)).materialRows[0]
  assert.equal(combined.totalCost, 180000)
  assert.equal(combined.averageCost, 360)
  assert.equal(buildCostSheetReportRows(fixture(rows.slice(1), presentation)).materialRows[0].totalQuantity, 200)
})

test('mixed group and labor rows share the correct area and preserve every engineering amount across outputs', () => {
  const materials = [louver,
    { ...louver, resource: 'Brackets', unit: 'No.', cr: 2, rate: 10 },
    { ...louver, resource: 'Accessories', unit: 'Set', cr: 1, rate: 30 },
    { ...louver, resource: 'Coating', rate: 25000 / 6000 },
  ]
  const fab = { ...louver, resource: 'Workshop', unit: 'hours', cr: 3, rate: 20 }
  const install = { ...fab, resource: 'Site' }
  const groups = mergeCostSheetMaterials({}, materials.map(key), 'Package', 'g')
  const configured = setReportingOverride(groups, 'material', linked('group:g'))
  const presentation = setReportingOverride(configured, 'fabrication', { ...linked(`resource:${key(fab)}`), displayName: null })
  const input = fixture([...materials, fab, install], presentation, { [key(fab)]: 'fabrication', [key(install)]: 'installation' })
  const original = structuredClone(input)
  const management = buildCostSheetPdfReport(input)
  const engineering = buildCostSheetPdfReport({ ...input, mode: 'engineering' })
  assert.deepEqual(input, original)
  assert.deepEqual(management.totals, engineering.totals)
  assert.deepEqual(management.adjustments, engineering.adjustments)
  assert.equal(management.totals.materialCost, 200000)
  assert.equal(management.fabricationRows.find((row) => row.name === 'Workshop').unitCost, 60)
  assert.deepEqual(management.materialRows, buildCostSheetReportRows(input).materialRows)
  const matrix = buildCostSheetClipboardMatrix(management)
  assert.deepEqual(matrix.find(([name]) => name === 'Louver System'), ['Louver System', 'm²', '500', '400', '200000', '', ''])
  assert.equal(costSheetDisplayRows(management.materialRows, { unit: { selected: ['m²'] } }).length, 1)
  assert.equal(costSheetDisplayRows(engineering.materialRows, { unit: { selected: ['m²'] } }).length, 0)
  const unconfigured = buildCostSheetReportRows({ ...input, presentation: groups }).materialRows[0]
  assert.equal(unconfigured.totalQuantity, null)
  assert.equal(unconfigured.averageCost, null)
  assert.equal(unconfigured.totalCost, 200000)
})

test('management export keeps fractional costs and ratios while engineering retains half rounding', () => {
  const presentation = setReportingOverride({}, 'material', { ...linked(`resource:${key(louver)}`), quantitySource: 'factor', conversionFactor: 8, conversionOutput: 6 })
  const input = fixture([{ ...louver, rate: 0.1234 }], presentation)
  const report = buildCostSheetPdfReport(input)
  const [converted] = report.materialRows
  assert.equal(converted.totalQuantity, 4500)
  const cells = buildCostSheetClipboardMatrix(report).find(([name]) => name === 'Louver System')
  assert.equal(Number(cells[4]), converted.totalCost)
  assert.equal(Number(cells[3]), converted.totalCost / 4500)
  const engineering = buildCostSheetPdfReport({ ...input, mode: 'engineering' })
  assert.equal(buildCostSheetClipboardMatrix(engineering).find(([name]) => name === 'Aluminium')[4], '740.5')
})

test('invalid reporting is blocked before hide-zero and preserves access to engineering export', () => {
  const presentation = setReportingOverride({}, 'material', linked(`resource:${key(louver)}`))
  const input = fixture([{ ...louver, boqQty: 0 }], presentation)
  const row = buildCostSheetReportRows(input).materialRows[0]
  assert.equal(row.totalQuantity, 0)
  assert.equal(row.averageCost, null)
  assert.throws(() => buildCostSheetPdfReport({ ...input, hideZeroCost: true }), /Louver System/)
  assert.doesNotThrow(() => buildCostSheetPdfReport({ ...input, mode: 'engineering' }))
})

test('mode-specific filters survive session serialization and repeated switches', () => {
  const view = emptyCostSheetSessionView()
  view.filters.material.unit = { selected: ['kg'] }
  const next = switchCostSheetMode(view, 'management')
  next.filters.material.unit = { selected: ['m²'] }
  const restored = normalizeCostSheetSessionView(JSON.parse(JSON.stringify(next)))
  assert.equal(restored.mode, 'management')
  assert.deepEqual(restored.filters.material.unit.selected, ['m²'])
  assert.deepEqual(switchCostSheetMode(restored, 'engineering').filters.material.unit.selected, ['kg'])
})
