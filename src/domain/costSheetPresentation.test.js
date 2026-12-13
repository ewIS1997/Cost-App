import test from 'node:test'
import assert from 'node:assert/strict'
import { addCostSheetGroupMember, buildCostSheetFabricationRows, buildCostSheetMaterialRows, COST_SHEET_GROUP_NAME_LIMIT, mergeCostSheetFabrications, mergeCostSheetMaterials, normalizeCostSheetPresentation, removeCostSheetGroupMember, reorderCostSheetFabricationRows, reorderCostSheetMaterialRows, reorderVisibleCostSheetRows, renameCostSheetFabricationGroup, renameCostSheetMaterialGroup, unmergeCostSheetFabricationGroup, unmergeCostSheetMaterialGroup, validateCostSheetPresentation } from './costSheetPresentation.js'
import { calculateCostSheet } from './costSheet.js'

const resources = [
  { key: 'a', name: 'Steel A', unit: 'kg', totalQuantity: 2, averageCost: 10, totalCost: 20 },
  { key: 'b', name: 'Steel B', unit: 'kg', totalQuantity: 4, averageCost: 20, totalCost: 80 },
  { key: 'c', name: 'Cable', unit: 'm', totalQuantity: 5, averageCost: 8, totalCost: 40 },
]

test('merged material derives summed quantities/costs and arithmetic mean of resource averages', () => {
  const presentation = mergeCostSheetMaterials({ materialGroups: [], materialRowOrder: ['resource:a', 'resource:b', 'resource:c'] }, ['a', 'b'], 'Steel', 'g1')
  const rows = buildCostSheetMaterialRows(resources, presentation)
  assert.equal(rows[0].name, 'Steel')
  assert.equal(rows[0].averageCost, 15)
  assert.equal(rows[0].totalQuantity, 6)
  assert.equal(rows[0].totalCost, 100)
  assert.equal(rows[0].unit, 'kg')
  assert.equal(rows.reduce((sum, row) => sum + row.totalCost, 0), 140)
  const totals = calculateCostSheet({ materials: rows, materialCost: rows.reduce((sum, row) => sum + row.totalCost, 0), fabricationCost: 30, installationCost: 20 }, { transportation: { mode: 'percentage', value: 5 } })
  const originalTotals = calculateCostSheet({ materials: resources, materialCost: resources.reduce((sum, row) => sum + row.totalCost, 0), fabricationCost: 30, installationCost: 20 }, { transportation: { mode: 'percentage', value: 5 } })
  assert.equal(totals.directCost, originalTotals.directCost)
  assert.equal(totals.sellingPrice, originalTotals.sellingPrice)
})

test('merged resource average excludes unavailable averages and identifies mixed units', () => {
  const presentation = mergeCostSheetMaterials({}, ['a', 'b'], 'Mixed', 'g1')
  const rows = buildCostSheetMaterialRows([
    { ...resources[0], averageCost: null },
    { ...resources[1], unit: 'm', averageCost: 20 },
  ], presentation)
  assert.equal(rows[0].averageCost, 20)
  assert.equal(rows[0].unit, 'Mixed units')
  const none = buildCostSheetMaterialRows([{ ...resources[0], averageCost: null }, { ...resources[1], averageCost: null }], presentation)
  assert.equal(none[0].averageCost, null)
})

test('merge, rename, reorder, and unmerge preserve stable member order', () => {
  const initial = { materialGroups: [], materialRowOrder: ['resource:a', 'resource:b', 'resource:c'] }
  const merged = mergeCostSheetMaterials(initial, ['b', 'a'], 'Metal', 'g1')
  assert.deepEqual(merged.materialRowOrder, ['group:g1', 'resource:c'])
  const renamed = renameCostSheetMaterialGroup(merged, 'g1', 'Steel')
  assert.equal(renamed.materialGroups[0].name, 'Steel')
  const reordered = reorderCostSheetMaterialRows(renamed, ['resource:c', 'group:g1'])
  assert.deepEqual(unmergeCostSheetMaterialGroup(reordered, 'g1').materialRowOrder, ['resource:c', 'resource:b', 'resource:a'])
})

test('long group names can be merged, renamed, and validated in both tables', () => {
  const longName = 'Curtain wall system including framing, glazing, seals and accessories '.repeat(6).trim()
  assert.ok(longName.length > 80 && longName.length < COST_SHEET_GROUP_NAME_LIMIT)
  for (const [merge, rename, key] of [
    [mergeCostSheetMaterials, renameCostSheetMaterialGroup, 'materialGroups'],
    [mergeCostSheetFabrications, renameCostSheetFabricationGroup, 'fabricationGroups'],
  ]) {
    const merged = merge({}, ['a', 'b'], longName, 'g')
    assert.equal(merged[key][0].name, longName)
    assert.deepEqual(validateCostSheetPresentation(merged), [])
    const renamed = rename(merged, 'g', `${longName} complete`)
    assert.equal(renamed[key][0].name, `${longName} complete`)
    assert.deepEqual(validateCostSheetPresentation(renamed), [])
    const tooLong = 'x'.repeat(COST_SHEET_GROUP_NAME_LIMIT + 1)
    assert.throws(() => merge({}, ['a', 'b'], tooLong, 'g'), /Group name must/)
    assert.throws(() => rename(merged, 'g', tooLong), /Group name must/)
    assert.ok(validateCostSheetPresentation({ ...merged, [key]: [{ ...merged[key][0], name: tooLong }] }).length)
  }
})

test('reordering a filtered view retains hidden material rows in their existing slots', () => {
  assert.deepEqual(
    reorderVisibleCostSheetRows(['a', 'b', 'c', 'd'], ['a', 'c'], 'c', 'a'),
    ['c', 'b', 'a', 'd'],
  )
})

test('saved order is respected, new resources append alphabetically, and stale group members do not add costs', () => {
  const presentation = {
    materialGroups: [{ id: 'g1', name: 'Steel', memberKeys: ['a', 'b'] }],
    materialRowOrder: ['resource:c', 'group:g1'],
  }
  const rows = buildCostSheetMaterialRows([...resources, { ...resources[0], key: 'd', name: 'Zinc' }], presentation)
  assert.deepEqual(rows.map((row) => row.rowId), ['resource:c', 'group:g1', 'resource:d'])
  const missing = buildCostSheetMaterialRows([resources[0]], presentation)
  assert.equal(missing[0].memberCount, 1)
  assert.equal(missing[0].totalCost, 20)
  assert.deepEqual(buildCostSheetMaterialRows([], presentation), [])
})

test('legacy and invalid settings normalize safely; malformed persisted data is rejected', () => {
  assert.deepEqual(normalizeCostSheetPresentation(undefined), { materialGroups: [], materialRowOrder: [], fabricationGroups: [], fabricationRowOrder: [] })
  assert.deepEqual(validateCostSheetPresentation(undefined), [])
  assert.ok(validateCostSheetPresentation({ materialGroups: [{ id: 'g', name: 'G', memberKeys: ['x', 'x'] }], materialRowOrder: [] }).length)
  assert.ok(validateCostSheetPresentation({ materialGroups: [], materialRowOrder: ['group:x', 'group:x'] }).length)
})

test('Fabrication and Installation can form a mixed group without changing original category totals', () => {
  const fabrications = [{ key: 'f', name: 'Panel', unit: 'm2', totalCost: 60, totalQuantity: 3, unitCost: 20, incompleteQuantityLines: 1 }]
  const installations = [{ key: 'i', name: 'Fixing', unit: 'ea', totalCost: 40, totalQuantity: 2, unitCost: 20, incompleteQuantityLines: 0 }]
  const individual = buildCostSheetFabricationRows(fabrications, installations, {})
  assert.deepEqual(Object.fromEntries(individual.map(({ totalQuantity, category }) => [category, totalQuantity])), { Fabrication: 3, Installation: 2 })
  const presentation = mergeCostSheetFabrications({}, ['f', 'i'], 'ACP work', 'fg1')
  const [group] = buildCostSheetFabricationRows(fabrications, installations, presentation)
  assert.equal(group.category, 'Mixed: Fabrication + Installation')
  assert.equal(group.unit, 'Mixed units')
  assert.equal(group.totalQuantity, 5)
  assert.equal(group.totalCost, 100)
  assert.equal(group.unitCost, 20)
  assert.equal(group.incompleteQuantityLines, 1)
  assert.equal(fabrications[0].totalCost, 60)
  assert.equal(installations[0].totalCost, 40)
  assert.deepEqual(group.memberKeys, ['f', 'i'])
  assert.deepEqual(validateCostSheetPresentation(presentation), [])
  assert.equal(buildCostSheetFabricationRows([{ ...fabrications[0], totalQuantity: 0 }], [{ ...installations[0], totalQuantity: 0 }], presentation)[0].unitCost, null)
})

test('Fabrication group operations leave Material presentation untouched and reorder visible slots only', () => {
  const material = mergeCostSheetMaterials({}, ['a', 'b'], 'Metal', 'mg')
  const initial = { ...material, fabricationRowOrder: ['resource:f', 'resource:x', 'resource:i'] }
  const merged = mergeCostSheetFabrications(initial, ['f', 'i'], 'Work', 'fg')
  assert.deepEqual(merged.materialGroups, material.materialGroups)
  assert.deepEqual(merged.fabricationRowOrder, ['group:fg', 'resource:x'])
  const renamed = renameCostSheetFabricationGroup(merged, 'fg', 'Installation works')
  const ordered = reorderCostSheetFabricationRows(renamed, ['resource:x', 'group:fg'])
  const unmerged = unmergeCostSheetFabricationGroup(ordered, 'fg')
  assert.deepEqual(unmerged.fabricationRowOrder, ['resource:x', 'resource:f', 'resource:i'])
  assert.deepEqual(unmerged.materialGroups, material.materialGroups)
  assert.deepEqual(reorderVisibleCostSheetRows(['a', 'b', 'c', 'd'], ['a', 'c'], 'c', 'a'), ['c', 'b', 'a', 'd'])
  assert.throws(() => mergeCostSheetFabrications(merged, ['f', 'x'], 'Wrong'), /ungrouped/)
  assert.ok(validateCostSheetPresentation({ ...merged, fabricationRowOrder: ['group:missing'] }).length)
})

test('Fabrication presentation accepts legacy records, appends new resources, and drops missing members from a group row', () => {
  const f = { key: 'f', name: 'Fabrication one', unit: 'ea', totalCost: 12, totalQuantity: 2, incompleteQuantityLines: 0 }
  const i = { key: 'i', name: 'Installation two', unit: 'ea', totalCost: 18, totalQuantity: 3, incompleteQuantityLines: 0 }
  const extra = { key: 'z', name: 'New fabrication', unit: 'ea', totalCost: 7, totalQuantity: 1, incompleteQuantityLines: 0 }
  const legacy = { materialGroups: [], materialRowOrder: [] }
  assert.deepEqual(validateCostSheetPresentation(legacy), [])
  const presentation = mergeCostSheetFabrications(legacy, ['f', 'i'], 'Fabrication group', 'g')
  const rows = buildCostSheetFabricationRows([f, extra], [i], presentation)
  assert.deepEqual(rows.map((row) => row.rowId), ['group:g', 'resource:z'])
  assert.equal(rows[0].category, 'Mixed: Fabrication + Installation')
  const stale = buildCostSheetFabricationRows([f], [], presentation)[0]
  assert.equal(stale.memberCount, 1)
  assert.equal(stale.totalCost, 12)
  assert.equal(stale.category, 'Fabrication')
  assert.equal(buildCostSheetFabricationRows([f, extra], [], mergeCostSheetFabrications({}, ['f', 'z'], 'Same category', 'g'))[0].category, 'Fabrication')
  assert.ok(validateCostSheetPresentation({ ...presentation, fabricationGroups: [{ id: 'g', name: 'Bad', memberKeys: ['f', 'f'] }] }).length)
})

for (const table of ['material', 'fabrication']) {
  test(`${table} group membership preserves unfiltered order and dissolves when two members remain`, () => {
    const initial = table === 'material'
      ? mergeCostSheetMaterials({ materialGroups: [], materialRowOrder: ['resource:c', 'resource:a', 'resource:b'] }, ['a', 'b'], 'Group', 'g')
      : mergeCostSheetFabrications({ fabricationRowOrder: ['resource:c', 'resource:a', 'resource:b'] }, ['a', 'b'], 'Group', 'g')
    const groupKey = table === 'material' ? 'materialGroups' : 'fabricationGroups'
    const orderKey = table === 'material' ? 'materialRowOrder' : 'fabricationRowOrder'
    const ids = ['resource:c', 'group:g', 'resource:hidden']
    const added = addCostSheetGroupMember(initial, table, 'g', 'c', ['a', 'b', 'c', 'hidden'], ids)
    assert.deepEqual(added[groupKey][0].memberKeys, ['a', 'b', 'c'])
    assert.deepEqual(added[orderKey], ['group:g', 'resource:hidden'])
    if (table === 'material') {
      const [groupRow] = buildCostSheetMaterialRows(resources, added)
      assert.equal(groupRow.totalCost, 140)
      assert.equal(groupRow.totalQuantity, 11)
      assert.equal(groupRow.unit, 'Mixed units')
    }
    const removed = removeCostSheetGroupMember(added, table, 'g', 'a', ['group:g', 'resource:hidden'])
    assert.deepEqual(removed[orderKey], ['group:g', 'resource:a', 'resource:hidden'])
    assert.deepEqual(removed[groupKey][0].memberKeys, ['b', 'c'])
    const dissolved = removeCostSheetGroupMember(removed, table, 'g', 'c', ['group:g', 'resource:a', 'resource:hidden'])
    assert.deepEqual(dissolved[orderKey], ['resource:b', 'resource:c', 'resource:a', 'resource:hidden'])
    assert.deepEqual(dissolved[groupKey], [])
    assert.deepEqual(validateCostSheetPresentation(dissolved), [])
    assert.deepEqual(added[table === 'material' ? 'fabricationGroups' : 'materialGroups'], initial[table === 'material' ? 'fabricationGroups' : 'materialGroups'])
    assert.throws(() => addCostSheetGroupMember(added, table, 'g', 'a', ['a'], ['group:g']), /current group/)
    assert.throws(() => addCostSheetGroupMember(initial, table, 'missing', 'c', ['c'], ids), /no longer exists/)
    assert.throws(() => addCostSheetGroupMember(initial, table, 'g', 'c', ['a', 'b'], ids), /not available/)
    assert.throws(() => removeCostSheetGroupMember(initial, table, 'g', 'c', ids), /no longer in/)
    assert.throws(() => addCostSheetGroupMember(initial, table === 'material' ? 'fabrication' : 'material', 'g', 'c', ['c'], ids), /no longer exists/)
  })
}
