import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCostSheetPdfReport } from './costSheetPdfReport.js'
import { mergeCostSheetFabrications, mergeCostSheetMaterials, reorderCostSheetFabricationRows } from './costSheetPresentation.js'

test('PDF snapshots retain fractional source values and totals without mutating inputs', () => {
  const summary = {
    materials: [{ key: 'm', name: 'Material', unit: 'ea', totalQuantity: 1.23, averageCost: 4.56, totalCost: 5.6088 }],
    fabrications: [{ key: 'f', name: 'Fabrication', unit: 'ea', totalQuantity: 2.34, totalCost: 7.8912, incompleteQuantityLines: 0 }],
    installations: [],
    materialCost: 5.6088, fabricationCost: 7.8912, installationCost: 0,
  }
  const calculated = {
    materialIncludingWastage: 5.6088, directCost: 13.5, sellingPrice: 14.85123,
    wastage: { percentage: 0, amount: 0 }, transportation: { percentage: 10.0091, amount: 1.35123 },
    overheads: { percentage: 0, amount: 0 }, profit: { percentage: 0, amount: 0 },
  }
  const input = { project: { name: 'Precision' }, summary, calculated, presentation: {}, preferences: { costDecimals: 0, quantityDecimals: 0 } }
  const original = structuredClone(input)
  const report = buildCostSheetPdfReport(input)
  assert.equal(report.materialRows[0].totalQuantity, 1.23)
  assert.equal(report.materialRows[0].averageCost, 4.56)
  assert.equal(report.materialRows[0].totalCost, 5.6088)
  assert.equal(report.fabricationRows[0].totalQuantity, 2.34)
  assert.equal(report.fabricationRows[0].totalCost, 7.8912)
  assert.equal(report.totals.materialCost, 5.6088)
  assert.equal(report.totals.fabricationCost, 7.8912)
  assert.equal(report.totals.sellingPrice, 14.85123)
  assert.equal(report.adjustments.transportation.amount, 1.35123)
  assert.deepEqual(input, original)
})

test('PDF snapshot uses the complete saved presentation, not column-filtered screen rows', () => {
  const summary = {
    materials: [{ key: 'm', name: 'Material', unit: 'ea', totalCost: 0, totalQuantity: 1, averageCost: 0 }],
    fabrications: [{ key: 'f', name: 'F', unit: 'ea', totalCost: 40, totalQuantity: 2, incompleteQuantityLines: 0 }],
    installations: [{ key: 'i', name: 'I', unit: 'ea', totalCost: 60, totalQuantity: 3, incompleteQuantityLines: 0 }],
    materialCost: 0, fabricationCost: 40, installationCost: 60,
  }
  const presentation = reorderCostSheetFabricationRows(mergeCostSheetFabrications({}, ['f', 'i'], 'Mixed work', 'g'), ['group:g'])
  const calculated = { materialIncludingWastage: 0, directCost: 100, sellingPrice: 110, wastage: { percentage: 0, amount: 0 }, transportation: { percentage: 10, amount: 10 }, overheads: { percentage: 0, amount: 0 }, profit: { percentage: 0, amount: 0 } }
  const input = { project: { name: 'Project', projectRevisionNumber: 2 }, summary, presentation, calculated, date: '2026-11-16T00:00:00Z' }
  const hidden = buildCostSheetPdfReport({ ...input, hideZeroCost: true, preferences: { quantityDecimals: 3 } })
  assert.equal(hidden.materialRows.length, 0)
  assert.deepEqual(hidden.fabricationRows.map((row) => row.name), ['Mixed work'])
  assert.equal(hidden.fabricationRows[0].category, 'Mixed: Fabrication + Installation')
  assert.equal(hidden.fabricationRows[0].totalQuantity, 5)
  assert.equal(hidden.preferences.quantityDecimals, 3)
  assert.deepEqual([hidden.totals.fabricationCost, hidden.totals.installationCost, hidden.totals.sellingPrice], [40, 60, 110])
  assert.equal(buildCostSheetPdfReport(input).materialRows.length, 1)
  assert.equal(buildCostSheetPdfReport(input).materialRows[0].unit, 'ea')
  assert.equal(hidden.fabricationRows[0].unit, 'ea')
})

test('PDF resource rows retain separate units for resources and mixed-unit groups', () => {
  const summary = {
    materials: [
      { key: 'm1', name: 'Steel', unit: 'kg', totalQuantity: 2, averageCost: 10, totalCost: 20 },
      { key: 'm2', name: 'Cable', unit: 'm', totalQuantity: 3, averageCost: 10, totalCost: 30 },
      { key: 'm3', name: 'Unspecified', unit: '', totalQuantity: 1, averageCost: 10, totalCost: 10 },
    ],
    fabrications: [{ key: 'f', name: 'Fab', unit: 'kg', totalQuantity: 2, totalCost: 20, incompleteQuantityLines: 0 }],
    installations: [{ key: 'i', name: 'Install', unit: 'm', totalQuantity: 3, totalCost: 30, incompleteQuantityLines: 0 }],
    materialCost: 60, fabricationCost: 20, installationCost: 30,
  }
  const presentation = mergeCostSheetFabrications(mergeCostSheetMaterials({}, ['m1', 'm2'], 'Materials', 'mg'), ['f', 'i'], 'Work', 'fg')
  const calculated = { materialIncludingWastage: 60, directCost: 110, sellingPrice: 110, wastage: { percentage: 0, amount: 0 }, transportation: { percentage: 0, amount: 0 }, overheads: { percentage: 0, amount: 0 }, profit: { percentage: 0, amount: 0 } }
  const report = buildCostSheetPdfReport({ project: { name: 'Project' }, summary, presentation, calculated })
  assert.deepEqual(report.materialRows.map(({ name, unit }) => [name, unit]), [['Materials', 'Mixed units'], ['Unspecified', '']])
  assert.deepEqual(report.fabricationRows.map(({ name, unit }) => [name, unit]), [['Work', 'Mixed units']])
})
