import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, duplicateProject, exportProjectSnapshot, importProjectAsNew, saveProjectMetadata, saveProjectResourceCategories, saveProjectResourceCategoryDefinition } from './repositories.js'
import { getProjectResourceKey } from '../domain/projectResources.js'
import { validateProjectBackup } from '../domain/validation.js'

test('custom categories persist through assignments, metadata, duplication and project backups', async () => {
  await database.delete(); await database.open()
  const { project } = await createProjectWithFirstSheet('Category project')
  const defined = await saveProjectResourceCategoryDefinition(project.id, ' Equipment ')
  const category = defined.resourceCategoryDefinitions[0]
  const key = getProjectResourceKey('Crane', 'day')
  await saveProjectResourceCategories(project.id, [{ key, category: category.value }])
  await saveProjectMetadata(project)
  const stored = await database.projects.get(project.id)
  assert.equal(stored.resourceCategoryDefinitions[0].label, 'Equipment')
  assert.equal(stored.resourceCategories[key], category.value)
  await assert.rejects(saveProjectResourceCategoryDefinition(project.id, 'eQuIpMeNt'), /already exists/)
  await assert.rejects(saveProjectResourceCategories(project.id, [{ key, category: 'custom:unknown' }]), /invalid/i)
  const copy = await duplicateProject(project.id, 'Category copy')
  assert.deepEqual(copy.project.resourceCategoryDefinitions, stored.resourceCategoryDefinitions)
  assert.deepEqual(copy.project.resourceCategories, stored.resourceCategories)
  const backup = { backupType: 'boq-cost-load-project', schemaVersion: 11, exportedAt: new Date().toISOString(), ...await exportProjectSnapshot(project.id) }
  assert.deepEqual(validateProjectBackup(backup), [])
  const imported = await importProjectAsNew(backup)
  assert.deepEqual(imported.project.resourceCategoryDefinitions, stored.resourceCategoryDefinitions)
  assert.deepEqual(imported.project.resourceCategories, stored.resourceCategories)
})
