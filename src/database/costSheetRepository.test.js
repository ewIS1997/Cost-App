import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, duplicateProject, exportProjectSnapshot, importProjectAsNew, saveProjectCostSheetAdjustments, saveProjectCostSheetPresentation, saveProjectMetadata } from './repositories.js'

test('Cost Sheet adjustments persist, duplicate, and round-trip through project backups', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Cost Sheet project')
  const adjustments = {
    wastage: { mode: 'percentage', value: 5 },
    transportation: { mode: 'amount', value: 200 },
    overheads: { mode: 'amount', value: 0 },
    profit: { mode: 'percentage', value: 3 },
  }
  await saveProjectCostSheetAdjustments(project.id, adjustments)
  const stored = await database.projects.get(project.id)
  assert.deepEqual(stored.costSheetAdjustments, adjustments)
  await saveProjectMetadata(project)
  assert.deepEqual((await database.projects.get(project.id)).costSheetAdjustments, adjustments)

  const duplicate = await duplicateProject(project.id, 'Cost Sheet copy')
  assert.deepEqual(duplicate.project.costSheetAdjustments, adjustments)
  const backup = { backupType: 'boq-cost-load-project', schemaVersion: 11, exportedAt: new Date().toISOString(), ...await exportProjectSnapshot(project.id) }
  const imported = await importProjectAsNew(backup)
  assert.deepEqual(imported.project.costSheetAdjustments, adjustments)
})

test('released project rejects Cost Sheet adjustment edits', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Released cost sheet')
  await database.projects.update(project.id, { costRevisionState: 'released', latestCostRevisionNumber: 1 })
  await assert.rejects(saveProjectCostSheetAdjustments(project.id, { profit: { mode: 'amount', value: 1 } }), /read-only/)
})

test('Cost Sheet presentation persists through metadata save, duplication, and project backups', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Presentation project')
  const presentation = {
    reporting: { version: 1, material: [{ rowId: 'group:g1', quantitySource: 'manual', displayUnit: 'm²', displayName: 'Steel system', manualQuantity: 500, conversionFactor: null }], fabrication: [] },
    materialGroups: [{ id: 'g1', name: 'Steel', memberKeys: ['a', 'b'] }], materialRowOrder: ['group:g1', 'resource:c'],
    fabricationGroups: [{ id: 'fg1', name: 'Mixed work', memberKeys: ['f', 'i'] }], fabricationRowOrder: ['resource:x', 'group:fg1'],
  }
  const adjustments = { wastage: { mode: 'percentage', value: 5 }, transportation: { mode: 'amount', value: 100 } }
  await Promise.all([
    saveProjectCostSheetPresentation(project.id, presentation),
    saveProjectCostSheetAdjustments(project.id, adjustments),
  ])
  await saveProjectMetadata(project)
  assert.deepEqual((await database.projects.get(project.id)).costSheetPresentation, presentation)
  assert.deepEqual((await database.projects.get(project.id)).costSheetAdjustments, adjustments)
  const duplicate = await duplicateProject(project.id, 'Presentation copy')
  assert.deepEqual(duplicate.project.costSheetPresentation, presentation)
  assert.deepEqual(duplicate.project.costSheetAdjustments, adjustments)
  const backup = { backupType: 'boq-cost-load-project', schemaVersion: 11, exportedAt: new Date().toISOString(), ...await exportProjectSnapshot(project.id) }
  const imported = await importProjectAsNew(backup)
  assert.deepEqual(imported.project.costSheetPresentation, presentation)
  assert.deepEqual(imported.project.costSheetAdjustments, adjustments)
})

test('released project rejects Cost Sheet presentation edits', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Released presentation')
  await database.projects.update(project.id, { costRevisionState: 'released', latestCostRevisionNumber: 1 })
  await assert.rejects(saveProjectCostSheetPresentation(project.id, { materialGroups: [], materialRowOrder: [] }), /read-only/)
})

test('overlapping Fabrication groups and unknown order tokens are rejected before saving', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Invalid Cost Sheet groups')
  const value = { materialGroups: [], materialRowOrder: [], fabricationGroups: [
    { id: 'one', name: 'One', memberKeys: ['a', 'b'] },
    { id: 'two', name: 'Two', memberKeys: ['a', 'c'] },
  ], fabricationRowOrder: [] }
  await assert.rejects(saveProjectCostSheetPresentation(project.id, value), /belongs to more than one group/)
  await assert.rejects(saveProjectCostSheetPresentation(project.id, { ...value, fabricationGroups: [], fabricationRowOrder: ['group:missing'] }), /unknown group/)
})
