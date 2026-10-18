import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { database } from './database.js'
import { createSaveCoordinator } from './saveCoordinator.js'
import { saveCoordinator, saveSheetAndProjectTimestamp, saveSheetsAndProjectTimestamp } from './repositories.js'
import { createBlankRow, createProjectRecord, createSheetRecord } from '../domain/normalization.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'

test('a failed grouped IndexedDB transaction leaves both sheets unchanged and retries atomically', async () => {
  await database.delete()
  await database.open()
  try {
    const first = createSheetRecord('project', 'One', 0)
    const second = createSheetRecord('project', 'Two', 1)
    await database.projects.put({ ...createProjectRecord('Project', first.id), id: 'project' })
    await database.sheets.bulkAdd([first, second])
    const changed = [first, second].map((sheet, index) => ({
      ...sheet,
      data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: `ITEM-${index + 1}`, rate: index + 10 }] },
    }))
    const coordinator = createSaveCoordinator(saveSheetAndProjectTimestamp, saveSheetsAndProjectTimestamp)
    await database.sheets.delete(second.id)
    await assert.rejects(coordinator.saveGroup(changed), /worksheet no longer exists/)
    assert.deepEqual((await database.sheets.get(first.id)).data.rows, [])
    await database.sheets.add(second)
    await coordinator.retry(first.id)
    assert.equal((await database.sheets.get(first.id)).data.rows[0].rate, 10)
    assert.equal((await database.sheets.get(second.id)).data.rows[0].rate, 11)
  } finally {
    database.close()
    await database.delete()
  }
})

test('failed project-wide edits block navigation and the UI retry persists both sheets', async () => {
  await database.delete()
  await database.open()
  try {
    const first = createSheetRecord('project', 'One', 0)
    const second = createSheetRecord('project', 'Two', 1)
    await database.projects.put({ ...createProjectRecord('Project', first.id), id: 'project' })
    await database.sheets.bulkAdd([first, second])
    await useWorkspaceStore.getState().load('project')
    await database.sheets.delete(second.id)
    const changes = [first, second].map((sheet, index) => ({
      sheetId: sheet.id,
      data: { ...sheet.data, rows: [{ ...createBlankRow(), boqCode: `ITEM-${index + 1}`, rate: index + 10 }] },
    }))
    useWorkspaceStore.getState().applySheetGroup(changes)
    await assert.rejects(saveCoordinator.flushProject('project'), /worksheet no longer exists/)
    assert.equal(useWorkspaceStore.getState().saveStatus, 'Save failed')
    await assert.rejects(useWorkspaceStore.getState().guardNavigation(), /worksheet no longer exists/)
    assert.deepEqual((await database.sheets.get(first.id)).data.rows, [])
    await database.sheets.add(second)
    await useWorkspaceStore.getState().retryFailedSaves()
    assert.equal(useWorkspaceStore.getState().saveStatus, 'Saved')
    assert.equal((await database.sheets.get(first.id)).data.rows[0].rate, 10)
    assert.equal((await database.sheets.get(second.id)).data.rows[0].rate, 11)
  } finally {
    useWorkspaceStore.getState().clear()
    database.close()
    await database.delete()
  }
})
