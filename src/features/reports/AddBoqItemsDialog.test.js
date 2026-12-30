import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createFilterDomHarness } from '../filtering/test-support/filterDomHarness.js'

test('BOQ dialog preserves drafts, blocks duplicates/navigation and saves the whole batch once', async (t) => {
  const harness = await createFilterDomHarness()
  const { dom, React } = harness
  const originalStyle = globalThis.getComputedStyle
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
  const prototype = dom.window.HTMLElement.prototype
  Object.defineProperty(prototype, 'offsetHeight', { configurable: true, get() { return 400 } })
  Object.defineProperty(prototype, 'offsetWidth', { configurable: true, get() { return 900 } })
  prototype.scrollTo = function ({ top = 0 }) { this.scrollTop = top }
  const { AddBoqItemsDialog } = await harness.load('/src/features/reports/AddBoqItemsDialog.jsx')
  const { useWorkspaceStore } = await harness.load('/src/stores/workspaceStore.js')
  const { database } = await harness.load('/src/database/database.js')
  const { createProjectRecord, createSheetRecord } = await harness.load('/src/domain/normalization.js')
  await database.delete(); await database.open()
  t.after(async () => {
    await harness.act(async () => useWorkspaceStore.getState().clear())
    database.close(); await database.delete()
    await harness.close()
    if (originalStyle) globalThis.getComputedStyle = originalStyle
    else delete globalThis.getComputedStyle
  })
  const sheet = createSheetRecord('project', 'Destination', 0)
  const project = { ...createProjectRecord('Dialog test', sheet.id), id: 'project' }
  await database.projects.put(project); await database.sheets.put(sheet)
  await useWorkspaceStore.getState().load(project.id)
  let closeCount = 0
  const render = async (key) => harness.render(React.createElement(AddBoqItemsDialog, { key, projectId: project.id, onClose: () => { closeCount++ } }))
  const button = (text) => [...document.querySelectorAll('.boq-entry-dialog button')].find((element) => element.textContent === text)
  const paste = async (text) => {
    const event = new dom.window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (type) => type === 'text/plain' ? text : '' } })
    await harness.act(async () => document.querySelector('.boq-entry-dialog textarea').dispatchEvent(event))
    await harness.flush()
  }
  await render('cancel')
  assert.ok(button('Next: Select Sheet').disabled)
  await paste('A\tOne\tm\t1\n a \tTwo\tm\t2')
  assert.ok(button('Next: Select Sheet').disabled)
  assert.match(document.querySelector('.boq-entry-dialog').textContent, /repeated/)
  await harness.click(button('Cancel'))
  assert.match(document.querySelector('.boq-entry-dialog').textContent, /Discard unsaved/)
  await harness.click(button('Keep Editing'))
  assert.equal(document.querySelector('textarea').value, 'A')
  await harness.click(button('Clear All'))
  await harness.click(button('Clear All'))
  assert.equal(document.querySelector('textarea').value, '')
  assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 0)
  await paste('A\tOne\nm\t2')
  await harness.click(button('Cancel'))
  await harness.click(button('Discard Items'))
  assert.equal(closeCount, 1)
  assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 0)

  await render('save')
  await paste('A\tOne\tm\t1\nB\tTwo\tea\t0')
  await assert.rejects(useWorkspaceStore.getState().guardNavigation(), /Finish or correct/)
  await harness.click(button('Next: Select Sheet'))
  assert.equal(document.querySelector('.boq-entry-destination select').value, '')
  assert.ok(button('Add 2 Items').disabled)
  await harness.click(button('Back'))
  assert.equal(document.querySelector('textarea').value, 'A')
  await harness.click(button('Next: Select Sheet'))
  await harness.input(document.querySelector('.boq-entry-destination select'), sheet.id)
  assert.equal(button('Add 2 Items').disabled, false)
  const state = useWorkspaceStore.getState()
  const realSave = state.applyReportTableChanges
  let release
  const pending = new Promise((resolve) => { release = resolve })
  let saveCalls = 0
  useWorkspaceStore.setState({ applyReportTableChanges: async (input) => { saveCalls++; await pending; return realSave(input) } })
  try {
    await harness.act(async () => { const save = button('Add 2 Items'); save.click(); save.click() })
    assert.equal(saveCalls, 1)
    assert.ok(button('Adding…').disabled)
    await harness.click(document.querySelector('.boq-entry-dialog [aria-label="Close dialog"]'))
    assert.equal(closeCount, 1, 'Closing while saving does nothing')
    await harness.act(async () => { release(); await pending })
    // Wait for the durable mutation, not just the event's initial promise.
    await harness.act(async () => {
      await new Promise((resolve) => {
        const unsubscribe = useWorkspaceStore.subscribe((next) => { if (next.reportUndoCount) { unsubscribe(); resolve() } })
        if (useWorkspaceStore.getState().reportUndoCount) { unsubscribe(); resolve() }
      })
    })
    await harness.flush()
    assert.equal((await database.sheets.get(sheet.id)).data.rows.length, 2)
    assert.equal(useWorkspaceStore.getState().reportUndoCount, 1)
    assert.equal(closeCount, 2)
  } finally { useWorkspaceStore.setState({ applyReportTableChanges: realSave }) }
})
