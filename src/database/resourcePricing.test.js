import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, loadProjectWithSheets, saveProjectMetadata, saveResourcePricing, saveProjectCostSheetAdjustments } from './repositories.js'
import { calculateProjectPricing } from '../domain/resourcePricing.js'
import { getProjectResourceKey } from '../domain/projectResources.js'

test('shared Cost Sheet edits survive reopening and Resources replaces only the edited fixed amount', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Shared pricing')
  await saveResourcePricing(project.id, { field: 'profit', value: 9 })
  const { adjustments } = calculateProjectPricing((await loadProjectWithSheets(project.id)).project)
  assert.equal(adjustments.profit.value, 9)
  adjustments.overheads = { mode: 'amount', value: 300 }
  adjustments.profit = { mode: 'amount', value: 150 }
  adjustments.externalProfit = { mode: 'percentage', value: 12 }
  await saveProjectCostSheetAdjustments(project.id, adjustments)
  await saveResourcePricing(project.id, { field: 'overhead', value: 8 })
  const saved = calculateProjectPricing((await loadProjectWithSheets(project.id)).project)
  assert.equal(saved.settings.overhead, 8)
  assert.equal(saved.settings.externalProfit, 12)
  assert.deepEqual(saved.adjustments.profit, adjustments.profit)
  await assert.rejects(saveProjectCostSheetAdjustments(project.id, { ...adjustments, profit: { mode: 'percentage', value: 100 } }))
})

test('transportation edits on either page persist in the same project adjustment', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Freight')
  const overheads = { mode: 'amount', value: 123 }
  await saveProjectCostSheetAdjustments(project.id, { overheads, transportation: { mode: 'amount', value: 250 } })
  await saveResourcePricing(project.id, { field: 'transportation', value: 3.25 })
  const saved = (await loadProjectWithSheets(project.id)).project.costSheetAdjustments
  assert.deepEqual(saved, { overheads, transportation: { mode: 'percentage', value: 3.25 } })
  await saveProjectCostSheetAdjustments(project.id, { ...saved, transportation: { mode: 'percentage', value: 4 } })
  assert.equal(calculateProjectPricing((await loadProjectWithSheets(project.id)).project).settings.transportation, 4)
  await assert.rejects(saveResourcePricing(project.id, { field: 'transportation', value: -1 }))
})

test('concurrent factor edits survive a metadata update and reopening, isolated to the working project', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Commercial')
  const other = await createProjectWithFirstSheet('Other')
  const resource = getProjectResourceKey('Steel', 'kg')
  await Promise.all([{ field: 'profit', value: 12.5 }, { field: 'wastage', value: 5 }, { resource, value: true }]
    .map(edit => saveResourcePricing(project.id, edit)))
  await saveProjectMetadata(project)
  const saved = (await loadProjectWithSheets(project.id)).project.resourcePricing
  assert.deepEqual(saved, { profit: 12.5, wastage: 5, overhead: 0, externalProfit: 0, external: { [resource]: true } })
  assert.equal((await loadProjectWithSheets(other.project.id)).project.resourcePricing, undefined)
  await assert.rejects(saveResourcePricing(project.id, { field: 'profit', value: 100 }))
  const reverted = await saveResourcePricing(project.id, { resource, value: false })
  assert.deepEqual(reverted.resourcePricing.external, {})
  await database.projects.update(project.id, { costRevisionState: 'released' })
  await assert.rejects(saveResourcePricing(project.id, { resource, value: true }), /working revision/)
})
