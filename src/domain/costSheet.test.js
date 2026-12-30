import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateCostSheet, classifyCostSheetResource, formatCostSheetAdjustmentValue, resolveCostSheetAdjustment, summarizeCostSheetResources, validateCostSheetAdjustments } from './costSheet.js'
import { getProjectResourceKey } from './projectResources.js'

const row = (id, resource, unit, { cqbi = 1, cr = 1, boqQty = 1, rate = 10, override = null } = {}) => ({ id, resource, unit, cqbi, cr, boqQty, rate, override })

test('classifies only explicit Fabrication and Installation as non-material', () => {
  assert.equal(classifyCostSheetResource('fabrication'), 'fabrication')
  assert.equal(classifyCostSheetResource('installation'), 'installation')
  for (const category of [undefined, 'uncategorized', 'material', 'others', 'custom:equipment']) assert.equal(classifyCostSheetResource(category), 'material')
})

test('groups materials across sheets and unassigned items by normalized name and unit', () => {
  const key = getProjectResourceKey('Cement', 'bag')
  const summary = summarizeCostSheetResources([
    { id: 's1', position: 0, data: { rows: [row('1', 'Cement', 'bag', { boqQty: 2 }), row('2', 'Cement', 'ton')] } },
    { id: 's2', position: 1, data: { rows: [row('3', ' cement ', ' BAG ', { boqQty: 3, rate: 20 })] } },
  ], [{ rows: [row('4', 'CEMENT', 'bag', { boqQty: 1, override: 50 })] }], { [key]: 'material' })
  assert.equal(summary.materials.length, 2)
  const bags = summary.materials.find((item) => item.unit.toLowerCase() === 'bag')
  assert.equal(bags.totalQuantity, 6)
  assert.equal(bags.totalCost, 90)
  assert.equal(bags.averageCost, 90 / 6)
})

test('separates Fabrication and Installation costs and reconciles known costs', () => {
  const fab = getProjectResourceKey('Labor', 'hr')
  const install = getProjectResourceKey('Cable', 'm')
  const summary = summarizeCostSheetResources([{ data: { rows: [row('1', 'Steel', 'kg', { boqQty: 4 }), row('2', 'Labor', 'hr', { rate: 30 }), row('3', 'Cable', 'm', { rate: 5 })] } }], [], { [fab]: 'fabrication', [install]: 'installation' })
  assert.equal(summary.materialCost + summary.fabricationCost + summary.installationCost, 75)
  assert.equal(summary.fabricationCost, 30)
  assert.equal(summary.installationCost, 5)
  assert.equal(summary.fabrications[0].unitCost, 30)
  assert.equal(summary.installations[0].unitCost, 5)
})

test('aggregates Fabrication and Installation resources by exact resource identity across sheets and unassigned items', () => {
  const fabrication = getProjectResourceKey('Fabrication Curtain Wall', 'ea')
  const installation = getProjectResourceKey('Installation Curtain Wall', 'ea')
  const summary = summarizeCostSheetResources([
    { position: 0, data: { rows: [row('1', 'Fabrication Curtain Wall', 'ea', { rate: 10, boqQty: 2 })] } },
    { position: 1, data: { rows: [row('2', ' fabrication curtain wall ', 'ea', { rate: 5, boqQty: 2 }), row('3', 'Installation Curtain Wall', 'ea', { rate: 6 })] } },
  ], [{ rows: [row('4', 'Installation Curtain Wall', 'ea', { rate: 4 })] }], { [fabrication]: 'fabrication', [installation]: 'installation' })
  assert.deepEqual(summary.fabrications.map(({ name, totalCost }) => ({ name, totalCost })), [{ name: 'Fabrication Curtain Wall', totalCost: 30 }])
  assert.deepEqual(summary.installations.map(({ name, totalCost }) => ({ name, totalCost })), [{ name: 'Installation Curtain Wall', totalCost: 10 }])
  assert.equal(summary.fabricationCost, 30)
  assert.equal(summary.installationCost, 10)
  assert.equal(summary.fabrications[0].totalQuantity, 4)
  assert.equal(summary.fabrications[0].unitCost, 7.5)
  assert.equal(summary.installations[0].totalQuantity, 2)
  assert.equal(summary.installations[0].unitCost, 5)
})

test('Fabrication and Installation unit cost is unavailable for zero or entirely incomplete quantity', () => {
  const fab = getProjectResourceKey('Fabrication Zero Quantity', 'ea')
  const installation = getProjectResourceKey('Installation Partial Quantity', 'ea')
  const summary = summarizeCostSheetResources([{ data: { rows: [
    row('1', 'Fabrication Zero Quantity', 'ea', { rate: 10, boqQty: 0 }),
    row('2', 'Installation Partial Quantity', 'ea', { rate: 10, boqQty: 2 }),
    row('3', 'Installation Partial Quantity', 'ea', { rate: 5, boqQty: null }),
  ] } }], [], { [fab]: 'fabrication', [installation]: 'installation' })
  assert.equal(summary.fabrications[0].unitCost, null)
  assert.equal(summary.installations[0].unitCost, 10)
  assert.equal(summary.installations[0].incompleteQuantityLines, 1)
})

test('legacy overrides do not price rows with incomplete inputs', () => {
  const key = getProjectResourceKey('Fabrication Partial', 'ea')
  const summary = summarizeCostSheetResources([{ data: { rows: [
    row('1', 'Fabrication Partial', 'ea', { rate: 10, boqQty: 2 }),
    row('2', 'Fabrication Partial', 'ea', { cqbi: null, cr: 1, boqQty: 3, override: 40 }),
  ] } }], [], { [key]: 'fabrication' })
  assert.equal(summary.fabrications[0].totalCost, 20)
  assert.equal(summary.fabrications[0].totalQuantity, 2)
  assert.equal(summary.fabrications[0].unitCost, 10)
  assert.equal(summary.fabrications[0].incompleteQuantityLines, 1)
  assert.equal(summary.incompleteQuantityLines, 1)
})

test('counts incomplete costs and quantities without emitting non-finite values', () => {
  const summary = summarizeCostSheetResources([{ data: { rows: [row('1', 'Partial', 'ea', { rate: null, cqbi: null }), row('2', 'Zero', 'ea', { cqbi: 0 })] } }])
  assert.equal(summary.incompleteCostLines, 1)
  assert.equal(summary.incompleteQuantityLines, 1)
  assert.equal(summary.materials.find((item) => item.name === 'Partial').totalCost, 0)
  assert.equal(summary.materials.find((item) => item.name === 'Zero').averageCost, null)
  assert.deepEqual(resolveCostSheetAdjustment({ mode: 'amount', value: 5 }, 0), { amount: 5, percentage: null, error: '' })
})

test('retains the entered percentage at a zero base and later recalculates its amount', () => {
  assert.deepEqual(resolveCostSheetAdjustment({ mode: 'percentage', value: 5 }, 0), { amount: 0, percentage: 5, error: '' })
  assert.deepEqual(resolveCostSheetAdjustment({ mode: 'percentage', value: 5 }, 100000), { amount: 5000, percentage: 5, error: '' })
  assert.deepEqual(resolveCostSheetAdjustment({ mode: 'amount', value: 0 }, 0), { amount: 0, percentage: 0, error: '' })
  assert.deepEqual(resolveCostSheetAdjustment({ mode: 'amount', value: 200 }, 0), { amount: 200, percentage: null, error: '' })
})

test('formats adjustment inputs without rounding their stored values', () => {
  assert.equal(formatCostSheetAdjustmentValue(56355.9, 'amount'), '56355.90')
  assert.equal(formatCostSheetAdjustmentValue(3.12567, 'percentage'), '3.126')
  assert.equal(formatCostSheetAdjustmentValue(3, 'percentage'), '3')
  assert.equal(formatCostSheetAdjustmentValue(3.1254, 'percentage'), '3.125')
})

test('reports known and unknown costs from unnamed rows without classifying them', () => {
  const summary = summarizeCostSheetResources([
    { data: { rows: [row('1', '', 'ea', { override: 25 }), row('2', '', 'ea', { rate: null }), row('3', 'Named', 'ea')] } },
  ], [{ rows: [row('4', '', 'ea', { override: 10 })] }])
  assert.equal(summary.unnamedKnownCost, 20)
  assert.equal(summary.unnamedCostLineCount, 2)
  assert.equal(summary.unnamedIncompleteCostLines, 1)
  assert.equal(summary.materialCost, 10)
})

test('synchronizes percentages and fixed amounts from the correct bases', () => {
  assert.equal(resolveCostSheetAdjustment({ mode: 'percentage', value: 5 }, 100000).amount, 5000)
  assert.equal(resolveCostSheetAdjustment({ mode: 'amount', value: 8000 }, 100000).percentage, 8)
  const summary = { materials: [], materialCost: 100000, fabricationCost: 300000, installationCost: 100000, incompleteCostLines: 0, incompleteQuantityLines: 0 }
  const totals = calculateCostSheet(summary, { wastage: { mode: 'percentage', value: 5 }, transportation: { mode: 'percentage', value: 3 }, overheads: { mode: 'amount', value: 20000 }, profit: { mode: 'amount', value: 0 } })
  assert.equal(totals.wastage.amount, 5000)
  assert.equal(totals.directCost, 505000)
  assert.equal(totals.transportation.amount, 15150)
  assert.equal(totals.overheads.percentage, 20000 / 505000 * 100)
  assert.equal(totals.sellingPrice, 540150)
})

test('validates saved adjustment shapes and tolerates the legacy missing field', () => {
  assert.deepEqual(validateCostSheetAdjustments(undefined), [])
  assert.deepEqual(validateCostSheetAdjustments({ wastage: { mode: 'percentage', value: 5 } }), [])
  assert.ok(validateCostSheetAdjustments({ profit: { mode: 'unknown', value: 2 } }).length)
  assert.ok(validateCostSheetAdjustments({ profit: { mode: 'amount', value: -2 } }).length)
})
