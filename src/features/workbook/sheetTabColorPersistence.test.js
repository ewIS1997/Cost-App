import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from '../../database/database.js'
import { createProjectWithFirstSheet, loadProjectWithSheets } from '../../database/repositories.js'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'

test('tab color persists through save, reload and duplication, and can be removed', async () => {
  useWorkspaceStore.getState().clear()
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Tab colors')
    const sheetId = sheets[0].id
    await useWorkspaceStore.getState().load(project.id)
    const setColor = async (color) => {
      useWorkspaceStore.getState().updateSheetView(sheetId, (data) => { data.tabColor = color })
      await useWorkspaceStore.getState().flushProject(project.id)
    }
    await setColor('#2563eb')
    assert.equal((await loadProjectWithSheets(project.id)).sheets[0].data.tabColor, '#2563eb')
    await useWorkspaceStore.getState().duplicateSheet(sheetId, 'Colored copy')
    const reloaded = await loadProjectWithSheets(project.id)
    assert.equal(reloaded.sheets.find((sheet) => sheet.name === 'Colored copy').data.tabColor, '#2563eb')
    await setColor(null)
    assert.equal((await loadProjectWithSheets(project.id)).sheets.find((sheet) => sheet.id === sheetId).data.tabColor, null)
    assert.equal((await loadProjectWithSheets(project.id)).sheets.find((sheet) => sheet.name === 'Colored copy').data.tabColor, '#2563eb')
  } finally {
    useWorkspaceStore.getState().clear()
    await database.delete()
  }
})
