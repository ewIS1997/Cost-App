import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, duplicateProject, exportProjectSnapshot, importProjectAsNew, saveBoqCategoryChange, saveProjectMetadata } from './repositories.js'
import { createBlankRow } from '../domain/normalization.js'

test('BOQ categories save atomically, survive metadata writes, and remap on duplication and import', async () => {
  await database.delete(); await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('BOQ categories')
  const sheet = sheets[0]
  const row = { ...createBlankRow(), boqCode: 'CW-1', resource: 'Glass' }
  await database.sheets.put({ ...sheet, data: { ...sheet.data, rows: [row] } })
  const key = `legacy:${sheet.id}:CW-1`
  const { categoryId } = await saveBoqCategoryChange(project.id, { type: 'create', name: 'Curtain Wall', keys: [key] })
  await saveProjectMetadata(project)
  const stored = await database.projects.get(project.id)
  assert.equal(stored.boqCategoryAssignments[key], categoryId)
  await assert.rejects(saveBoqCategoryChange(project.id, { type: 'assign', categoryId, keys: [key, 'legacy:missing:X'] }), /changed/)
  assert.equal((await database.projects.get(project.id)).boqCategoryAssignments[key], categoryId)
  const copy = await duplicateProject(project.id, 'BOQ copy')
  assert.equal(copy.project.boqCategoryAssignments[`legacy:${copy.sheets[0].id}:CW-1`], categoryId)
  const revision = await duplicateProject(project.id, 'BOQ revision', { asRevision: true })
  assert.equal(revision.project.boqCategoryAssignments[`legacy:${revision.sheets[0].id}:CW-1`], categoryId)
  const backup = { backupType: 'boq-cost-load-project', schemaVersion: 11, exportedAt: new Date().toISOString(), ...await exportProjectSnapshot(project.id) }
  const imported = await importProjectAsNew(backup)
  assert.equal(imported.project.boqCategoryAssignments[`legacy:${imported.sheets[0].id}:CW-1`], categoryId)
  await saveBoqCategoryChange(project.id, { type: 'delete', categoryId })
  assert.deepEqual((await database.projects.get(project.id)).boqCategoryAssignments, {})
  assert.equal((await database.projects.get(copy.project.id)).boqCategoryAssignments[`legacy:${copy.sheets[0].id}:CW-1`], categoryId)
})

test('a 2,000-item assignment is atomic and leaves unselected items untouched', async () => {
  await database.delete(); await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Bulk categories')
    const sheet = sheets[0]
    const rows = Array.from({ length: 2001 }, (_, index) => ({ ...createBlankRow(), boqCode: `CODE-${index}` }))
    await database.sheets.put({ ...sheet, data: { ...sheet.data, rows } })
    const keys = rows.slice(0, 2000).map((row) => `legacy:${sheet.id}:${row.boqCode}`)
    const { categoryId } = await saveBoqCategoryChange(project.id, { type: 'create', name: 'Bulk', keys })
    const stored = await database.projects.get(project.id)
    assert.equal(Object.keys(stored.boqCategoryAssignments).length, 2000)
    assert.equal(stored.boqCategoryAssignments[keys[1999]], categoryId)
    assert.equal(stored.boqCategoryAssignments[`legacy:${sheet.id}:CODE-2000`], undefined)
    await assert.rejects(saveBoqCategoryChange(project.id, { type: 'assign', categoryId: null, keys: [...keys, 'legacy:missing:CODE'] }), /changed/)
    assert.equal(Object.keys((await database.projects.get(project.id)).boqCategoryAssignments).length, 2000)
  } finally { database.close(); await database.delete() }
})
