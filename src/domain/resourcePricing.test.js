import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateProjectPricing, pricingSettings, resourceKey, validPricing } from './resourcePricing.js'
import { planBoqPricing } from '../features/upload-boq/boqPricing.js'
import { createProjectSummaryRows } from './reportRows.js'
import { detectResourceCategory } from './resourceCategories.js'
import { calculateCostSheet, commercialCostSheet, summarizeCostSheetResources } from './costSheet.js'
import { buildCostSheetPdfReport } from './costSheetPdfReport.js'
import { buildCostSheetClipboardMatrix } from './costSheetClipboard.js'

const line = (resource, rate, overrides = {}) => ({ resource, unit: 'm²', boqCode: 'CW-01', boqQty: 100, cqbi: 1, cr: 1, rate, ...overrides })
const sheet = (rows, id = 's') => ({ id, data: { rows } })
const factors = { wastage: 5, overhead: 10, profit: 15, externalProfit: 8 }

test('legacy sheet markups do not reprice existing BOQs; fixed factors reconcile after quantity changes', () => {
  const outside = line('Fabrication supplier', 40, { sourceItemId: 'one' })
  const rows = [line('Steel', 100, { sourceItemId: 'one' }), outside, line('Installation', 50, { sourceItemId: 'two' })]
  const sheets = [sheet(rows)]
  const external = { [resourceKey(outside)]: true }
  const project = { resourcePricing: { ...factors, external } }
  const before = calculateProjectPricing(project, sheets)
  const fixed = value => ({ mode: 'amount', value })
  project.costSheetAdjustments = { profit: fixed(123456), wastage: fixed(5555), overheads: fixed(4567) }
  assert.equal(calculateProjectPricing(project, sheets).total, before.total)
  project.costSheetAdjustments = { ...before.adjustments, wastage: fixed(500), transportation: fixed(300), overheads: fixed(1200), profit: fixed(1700), externalProfit: fixed(1000) }
  const priced = calculateProjectPricing(project, sheets)
  assert.equal(priced.settings.profit, 100 / 11)
  assert.equal(priced.settings.externalProfit, 20)
  assert.equal(priced.total, 23700)
  assert.equal(priced.items.get('import:two').wastage, 0)
  assert.equal(priced.items.get('import:two').externalProfit, 0)
  rows[0].boqQty = outside.boqQty = 103
  const next = calculateProjectPricing(project, sheets)
  assert.deepEqual(next.amounts, priced.amounts)
  assert.notEqual(next.settings.profit, priced.settings.profit)
  const summary = summarizeCostSheetResources(sheets, [], {}, undefined, external)
  assert.equal(summary.fabricationCost, 0)
  assert.equal(summary.externalCost, 4120)
  const calculated = commercialCostSheet(next)
  assert.equal(calculated.totalCost, 21420)
  assert.equal(calculated.rounding, Number((next.total - 24120).toFixed(2)))
  assert.equal(calculated.estimatedProfit, 2700 + calculated.rounding)
  const report = buildCostSheetPdfReport({ project, summary, calculated, presentation: {} })
  assert.equal(report.totals.sellingPrice, next.total)
  const matrix = buildCostSheetClipboardMatrix(report)
  assert.equal(matrix.find(row => row[0] === outside.resource)[4], '4120')
  assert.equal(Number(matrix.at(-1)[1]), next.total)
  const metadata = { workbookId: 'book', references: ['one', 'two'].map((sourceItemId, i) => ({ workbookId: 'book', sourceItemId, importBoqQty: i ? 100 : 103 })) }
  assert.equal(planBoqPricing({ project, sheets, metadata }).items.reduce((sum, item) => sum + item.sellingTotalAmount, 0), next.total)
})

test('fixed factors with no eligible costs are flagged, not added to rounding or external work', () => {
  const external = line('Supplier', 20)
  const pricing = calculateProjectPricing({ resourcePricing: { external: { [resourceKey(external)]: true } },
    costSheetAdjustments: { pricingVersion: 1, profit: { mode: 'amount', value: 900 } } }, [sheet([external, line('Orphan', 500, { boqCode: '' })])])
  assert.deepEqual(pricing.unavailable, ['profit'])
  assert.equal(pricing.commercial.rounding, 0)
  assert.equal(pricing.total, 2000)
  assert.equal(pricing.issues.length, 2)
})

test('transport and overhead share the internal base, before profit, in BOQ and Excel', () => {
  const rows = [line('Glass', 100000), line('Fabrication', 20000), line('Installation', 30000), line('Steel', 9000)]
    .map(row => ({ ...row, boqQty: 1, sourceItemId: 'one' }))
  const project = {
    resourcePricing: { wastage: 2, overhead: 8, profit: 7, externalProfit: 10, external: { [resourceKey(rows[3])]: true } },
    costSheetAdjustments: { transportation: { mode: 'percentage', value: 3 } },
  }
  const sheets = [sheet(rows)]
  const result = calculateProjectPricing(project, sheets)
  assert.equal(result.transportBase, 152000)
  assert.equal(result.amounts.transportation, 4560)
  assert.equal(result.amounts.overhead, 12160)
  assert.equal(result.total, 191419.35)
  const metadata = { workbookId: 'book', references: [{ workbookId: 'book', sourceItemId: 'one', importBoqQty: 1 }] }
  assert.equal(planBoqPricing({ project, sheets, metadata }).items[0].sellingTotalAmount, result.total)
  const summary = { materialCost: 109000, fabricationCost: 20000, installationCost: 30000 }
  assert.equal(calculateCostSheet(summary, project.costSheetAdjustments, result.transportBase).transportation.amount, 4560)
})

test('fixed transportation is shared across sheets, excluding external and unallocated costs', () => {
  const external = line('External', 50)
  const project = { resourcePricing: { external: { [resourceKey(external)]: true } },
    costSheetAdjustments: { transportation: { mode: 'amount', value: 150 } } }
  const result = calculateProjectPricing(project, [sheet([line('FAB', 20), external]), sheet([line('Glass', 40), line('Orphan', 25, { boqCode: '' })], 'b')])
  assert.equal(result.settings.transportation, 2.5)
  assert.equal(result.items.get('s:CW-01').transportation, 50)
  assert.equal(result.items.get('b:CW-01').transportation, 100)
  assert.equal(result.total, 11150)
  const onlyExternal = calculateProjectPricing(project, [sheet([external])])
  assert.equal(onlyExternal.total, 5000)
  assert.equal(onlyExternal.amounts.transportation, 0)
  assert.equal(onlyExternal.issues.length, 1)
})

test('whole words and phrases detect labour without matching fragments or silently exempting ambiguous names', () => {
  for (const name of ['Aluminium FAB', 'Factory   Labour', 'Steel fabrication']) assert.equal(detectResourceCategory(name), 'fabrication')
  for (const name of ['Glass-INST', 'sItE labor', 'Steel erection', 'Installation crew']) assert.equal(detectResourceCategory(name), 'installation')
  assert.equal(detectResourceCategory('Fabric insulation instrument'), 'uncategorized')
  assert.equal(detectResourceCategory('Fabrication & Installation'), 'ambiguous')
})

test('reclassification changes the rounded tender with project-specific keywords, overrides and external pricing', () => {
  const row = line('Glass installation', 100)
  const sheets = [sheet([row])]
  const project = { resourcePricing: { wastage: 5, overhead: 10, externalProfit: 20 } }
  const price = () => calculateProjectPricing(project, sheets).total
  assert.equal(price(), 11000)
  row.resource = 'Glazing crew'
  assert.equal(price(), 11550)
  project.resourcePricing.keywords = { installation: 'glazing crew', fabrication: '' }
  assert.equal(price(), 11000)
  project.resourceCategories = { [resourceKey(row)]: 'material' }
  assert.equal(price(), 11550)
  project.resourcePricing.external = { [resourceKey(row)]: true }
  assert.equal(price(), 12500)
})

test('curtain wall: price each class once, reconcile rounded BOQ with project and workbook', () => {
  const rows = [line('Aluminium', 150), line('Glass', 120), line('Accessories', 40), line('Workshop', 50), line('Site', 60), line('Steel', 100)]
    .map(row => ({ ...row, sourceItemId: 'curtain' }))
  const project = {
    pricingFactor: 0.65,
    resourcePricing: { ...factors, external: { [resourceKey(rows[5])]: true } },
    resourceCategories: { [resourceKey(rows[3])]: 'fabrication', [resourceKey(rows[4])]: 'installation' },
  }
  const sheets = [sheet(rows)]
  const result = calculateProjectPricing(project, sheets)
  const item = result.items.get(createProjectSummaryRows(sheets)[0].id)
  assert.deepEqual([item.direct, item.wastage, item.overhead, item.rate, item.total], [52000, 1550, 4355, 672.28, 67228])
  assert.equal(item.adjustment.toFixed(2), '-0.39')
  assert.equal(item.estimatedProfit, 9323)
  assert.equal(item.margin.toFixed(2), '13.87')
  assert.equal(result.total, 67228)
  assert.deepEqual(result.issues, [])
  const metadata = { workbookId: 'book', references: [{ workbookId: 'book', sourceItemId: 'curtain', importBoqQty: 100 }] }
  const exported = planBoqPricing({ project, sheets, metadata }).items[0]
  assert.equal(exported.sellingUnitPrice, item.rate)
  assert.equal(exported.sellingTotalAmount, result.total)
})

test('external overrides category on every sheet and pending BOQ; reverting restores original rules', () => {
  const row = line('Welding', 92), key = resourceKey(row)
  const sheets = [sheet([row]), sheet([line(' WELDING ', 92)], 'second')]
  const project = { resourcePricing: { ...factors, external: { [key]: true } }, resourceCategories: { [key]: 'installation' },
    unassignedItems: [{ id: 'pending', boqCode: row.boqCode, rows: [row] }] }
  const priced = calculateProjectPricing(project, sheets)
  assert.equal(priced.total, 30000)
  assert.deepEqual(priced.amounts, { wastage: 0, transportation: 0, overhead: 0, profit: 0, externalProfit: 2400 })
  const reverted = calculateProjectPricing({ ...project, resourcePricing: factors }, sheets)
  assert.equal(reverted.amounts.wastage, 0)
  assert.equal(reverted.amounts.overhead, 2760)
  assert.equal(reverted.total, 35718)
  assert.equal(row.rate, 92)
})

test('zero defaults, valid percentages, missing inputs and decimal half-cent rounding', () => {
  assert.equal(pricingSettings().profit, 0)
  assert.equal(pricingSettings({ pricingFactor: 0.85 }).profit, 15)
  assert.equal(validPricing({ profit: 7.25, externalProfit: 99.99 }), true)
  for (const settings of [{ profit: 100 }, { externalProfit: 101 }, { overhead: -1 }, { wastage: NaN }]) assert.equal(validPricing(settings), false)
  const result = calculateProjectPricing({}, [sheet([line('Trim', 1.005), line('Labour', 22, { boqCode: 'Z', boqQty: 0 }),
    line('Missing rate', null, { boqCode: 'B' }), line('Orphan', 25, { boqCode: '' })])])
  assert.equal(result.total, 101)
  assert.equal(result.issues.length, 3)
  assert.equal(result.items.get('s:Z').margin, null)
  assert.equal(result.items.get('s:B').rate, null)
})
