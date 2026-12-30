import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReportingRow } from './costSheetReporting.js'
import { getReportingOverride, normalizeCostSheetReporting, removeReportingOverride, resetCostSheetReporting, setReportingOverride, validateCostSheetReporting } from './costSheetReportingSettings.js'
import { mergeCostSheetMaterials, removeCostSheetGroupMember, renameCostSheetMaterialGroup, reorderCostSheetMaterialRows, unmergeCostSheetMaterialGroup, validateCostSheetPresentation } from './costSheetPresentation.js'
import { formatCostSheetHalfNumber } from './costSheetFormatting.js'
import { commonReportingUnit } from './costSheetReportingUnits.js'

const row = Object.freeze({ rowId: 'resource:a', memberKeys: ['a'], name: 'Aluminium', unit: 'kg', totalQuantity: 6000, averageCost: 25, totalCost: 150000 })
const factor = { rowId: row.rowId, displayName: null, displayUnit: 'm²', quantitySource: 'factor', conversionFactor: 12, manualQuantity: null }
const manual = { ...factor, displayName: 'Doors', displayUnit: 'No.', quantitySource: 'manual', conversionFactor: null, manualQuantity: 80 }
const transform = (config, changes = {}) => buildReportingRow({ row: { ...row, ...changes }, table: 'material', config })

test('anchor ratios retain both sides through serialization and preserve the source amount', () => {
  const ratio = { ...factor, conversionFactor: 8, conversionOutput: 6 }
  const saved = setReportingOverride({}, 'material', ratio)
  const restored = normalizeCostSheetReporting(JSON.parse(JSON.stringify(saved.reporting)))
  assert.deepEqual(restored.material[0], ratio)
  const converted = transform(restored.material[0], { unit: 'psc', totalQuantity: 1082.7, totalCost: 27067.5 })
  assert.equal(formatCostSheetHalfNumber(converted.totalQuantity, {}, converted), '812.025')
  assert.ok(Math.abs(converted.averageCost - 100 / 3) < 1e-10)
  assert.equal(converted.totalCost, 27067.5)
  for (const conversionOutput of [0, -2, null, Infinity, '6']) {
    assert.throws(() => setReportingOverride({}, 'material', { ...ratio, conversionOutput }))
  }
  assert.throws(() => setReportingOverride({}, 'material', { ...manual, conversionOutput: 6 }))
})

test('original quantities only accept equivalent unit labels', () => {
  const alias = { ...factor, quantitySource: 'original', conversionFactor: null, displayUnit: 'pcs' }
  const result = transform(alias, { unit: 'psc' })
  assert.equal(result.unit, 'pcs')
  assert.equal(result.totalQuantity, row.totalQuantity)
  assert.equal(result.averageCost, row.averageCost)
  assert.equal(transform(alias).reportingMeta.valid, false)
})

test('conversion direction, precision and rate use original unrounded amounts', () => {
  const converted = transform(factor)
  assert.equal(converted.totalQuantity, 500)
  assert.equal(converted.averageCost, 300)
  assert.equal(converted.totalCost, row.totalCost)
  const tonnes = { ...factor, displayUnit: 'Ton', conversionFactor: 1000 }
  assert.equal(transform(tonnes, { totalQuantity: 15000 }).totalQuantity, 15)
  const fractional = transform(tonnes, { totalQuantity: 250, totalCost: 5.625 })
  assert.equal(formatCostSheetHalfNumber(fractional.totalQuantity, {}, fractional), '0.25')
  assert.equal(fractional.averageCost, 22.5)
  assert.equal(transform({ ...factor, conversionFactor: 7 }).averageCost, 150000 / (6000 / 7))
})

test('manual quantities remain fixed through scope changes and accept zero cost', () => {
  assert.equal(transform(manual, { totalCost: 120000 }).averageCost, 1500)
  assert.equal(transform(manual, { totalCost: 160000, totalQuantity: 5 }).averageCost, 2000)
  assert.equal(transform(manual, { totalCost: 0 }).averageCost, 0)
  assert.equal(transform(manual, { unit: 'Mixed units', rowId: 'group:g' }).totalQuantity, 80)
})

test('mixed and incomplete engineering quantities block factor conversion', () => {
  assert.equal(transform(factor, { unit: 'Mixed units', rowId: 'group:g' }).totalQuantity, null)
  assert.equal(transform(factor, { incompleteQuantityLines: 1 }).averageCost, null)
  assert.equal(transform(factor, { totalQuantity: 0 }).averageCost, null)
  assert.equal(transform(factor, { totalQuantity: Infinity }).totalQuantity, null)
  assert.equal(commonReportingUnit(['No.', 'Nos']), 'No.')
  assert.equal(commonReportingUnit(['m', 'm²']), null)
})

test('invalid configuration cannot be saved or imported', () => {
  for (const value of [null, 0, -1, '', NaN, Infinity]) {
    assert.throws(() => setReportingOverride({}, 'material', { ...factor, conversionFactor: value }))
    assert.throws(() => setReportingOverride({}, 'material', { ...manual, manualQuantity: value }))
  }
  const empty = normalizeCostSheetReporting()
  for (const settings of [{ version: 2 }, { material: [factor, factor] }, { material: [{ ...factor, quantitySource: 'unknown' }] }, { fabrication: [null] }]) {
    assert.ok(validateCostSheetReporting({ ...empty, ...settings }).length)
  }
})

test('merged overrides survive rename and reorder; member settings resume on either dissolution path', () => {
  const individual = setReportingOverride({}, 'material', factor)
  const merged = mergeCostSheetMaterials(individual, ['a', 'b'], 'Group', 'g')
  const grouped = setReportingOverride(merged, 'material', { ...manual, rowId: 'group:g' })
  const renamed = renameCostSheetMaterialGroup(grouped, 'g', 'New group')
  const ordered = reorderCostSheetMaterialRows(renamed, ['group:g'])
  assert.deepEqual(validateCostSheetPresentation(ordered), [])
  assert.equal(ordered.reporting.material.length, 2)
  assert.deepEqual(resetCostSheetReporting(ordered).materialGroups, renamed.materialGroups)
  assert.equal(removeReportingOverride(ordered, 'material', row.rowId).reporting.material.length, 1)
  for (const next of [unmergeCostSheetMaterialGroup(ordered, 'g'), removeCostSheetGroupMember(ordered, 'material', 'g', 'a', ['group:g'])]) {
    assert.deepEqual(next.reporting.material, [factor])
    assert.equal(getReportingOverride(next.reporting, 'material', 'group:g'), null)
  }
  assert.equal(grouped.materialGroups[0].name, 'Group')
})
