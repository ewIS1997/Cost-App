import test from 'node:test'
import assert from 'node:assert/strict'
import { costSheetData, costSheetScope } from './costSheetScope.js'
import { buildCostSheetPdfReport } from './costSheetPdfReport.js'
import { buildCostSheetClipboardMatrix } from './costSheetClipboard.js'
import { calculateProjectPricing, resourceKey } from './resourcePricing.js'
import { buildCostSheetBoqIndex } from './costSheetBoqIndex.js'
import { buildCostSheetReportRows } from './costSheetReportRows.js'

const row = (resource, rate) => ({ resource, rate, unit: 'm', boqCode: '01', boqQty: 100, cqbi: 1, cr: 1 })
const sheets = ['Civil', 'Mechanical', 'Electrical'].map((name, i) => ({ name, id: String(i), data: { rows: [row(name, i + 1), row('Supplier', 2)] } }))
const fixed = value => ({ mode: 'amount', value })

function managementOptions(rows, manualQuantity, grouped = false) {
  const sheets = rows.map((line, i) => ({ id: String(i), name: `Sheet ${i}`, data: { rows: [line] } }))
  const keys = rows.map(resourceKey)
  const rowId = grouped ? 'group:steel' : `resource:${keys[0]}`
  const config = { rowId, displayName: null, displayUnit: 'm', quantitySource: 'manual', manualQuantity, conversionFactor: null }
  const presentation = {
    materialGroups: grouped ? [{ id: 'steel', name: 'Steel', memberKeys: keys }] : [],
    reporting: { version: 1, material: [config], fabrication: [] },
  }
  const project = { name: 'Project', costSheetPresentation: presentation }
  const scope = costSheetScope(project, sheets, ['0'])
  return { ...costSheetData(project, sheets, scope), project, presentation, mode: 'management', boqIndex: buildCostSheetBoqIndex(scope), worksheetLabel: scope.label }
}

test('manual quantities and unit rates agree in Management preview, PDF and Excel', () => {
  const opts = managementOptions([row('Steel', 10), row('Steel', 10)], 200)
  const visible = buildCostSheetReportRows(opts).materialRows[0]
  const report = buildCostSheetPdfReport(opts)
  assert.equal(visible.totalQuantity, 100)
  assert.equal(visible.averageCost, 10)
  assert.deepEqual(report.materialRows[0], visible)
  assert.deepEqual(buildCostSheetClipboardMatrix(report).find(cells => cells[0] === 'Steel').slice(2, 5).map(Number), [100, 10, 1000])
  assert.equal(opts.presentation.reporting.material[0].manualQuantity, 200)
})

test('manual group allocation includes members outside the preview and blocks incompatible units or missing data', () => {
  const rows = [row('Steel A', 10), { ...row('Steel B', 10), boqQty: 300 }]
  const opts = managementOptions(rows, 80, true)
  assert.equal(buildCostSheetPdfReport(opts).materialRows[0].totalQuantity, 20)
  for (const change of [{ unit: 'kg' }, { cqbi: null }]) {
    const invalid = managementOptions([rows[0], { ...rows[1], ...change }], 80, true)
    assert.equal(buildCostSheetReportRows(invalid).materialRows[0].averageCost, null)
    assert.throws(() => buildCostSheetPdfReport(invalid), /Review reporting settings/)
  }
})
const project = {
  name: 'Project', resourcePricing: { external: { [resourceKey(row('Supplier', 2))]: true } },
  costSheetAdjustments: { pricingVersion: 1, wastage: fixed(60), transportation: fixed(15), overheads: fixed(30), profit: fixed(120), externalProfit: fixed(90) },
}

test('previews reconcile repeated BOQ codes, fixed amounts and rounded selling prices', () => {
  const pricing = calculateProjectPricing(project, sheets)
  const all = costSheetScope(project, sheets, sheets.map(sheet => sheet.id))
  assert.deepEqual(all.ids, ['0', '1', '2'])
  assert.equal(costSheetData(project, sheets, all, pricing).calculated.sellingPrice, pricing.total)
  assert.deepEqual(calculateProjectPricing(project, sheets, sheets.slice(1), pricing), calculateProjectPricing(project, sheets, sheets.slice(1)))
  const data = ids => costSheetData(project, sheets, costSheetScope(project, sheets, ids)).calculated
  const civil = data(['0']), other = data(['1', '2']), full = data(null)
  assert.equal(civil.overheads.amount, 5)
  assert.equal(civil.externalProfit.amount, 30)
  for (const key of ['wastage', 'transportation', 'overheads', 'profit', 'externalProfit']) {
    assert.equal(civil[key].amount + other[key].amount, full[key].amount)
  }
  assert.equal(civil.sellingPrice + other.sellingPrice, calculateProjectPricing(project, sheets).total)
})

test('selected exports omit unassigned items and other worksheet rows', () => {
  const p = { name: 'Test', unassignedItems: [{ id: 'extra', rows: [row('Extra', 5)] }], resourcePricing: { overhead: 10 } }
  const scope = costSheetScope(p, sheets, ['0', 'deleted'])
  const data = costSheetData(p, sheets, scope)
  assert.equal(data.calculated.overheads.amount, 30)
  const report = buildCostSheetPdfReport({ project: p, ...data, worksheetLabel: scope.label })
  const cells = buildCostSheetClipboardMatrix(report).flat()
  assert.ok(cells.includes('1 of 3: Civil'))
  assert.ok(cells.includes('Civil'))
  assert.ok(!cells.includes('Extra') && !cells.includes('Mechanical'))
  assert.equal(costSheetScope(p, sheets, ['deleted']).unassignedItems.length, 1)
  assert.equal(costSheetScope(p, sheets, ['0','1','2']).unassignedItems.length, 0)
})
