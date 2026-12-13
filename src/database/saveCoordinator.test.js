import assert from 'node:assert/strict'
import test from 'node:test'
import { createSaveCoordinator } from './saveCoordinator.js'
import { combineSheetRowDeletionIntents, createSheetRowDeletionIntent } from './repositories.js'

const sheet = (id, value = 0) => ({ id, projectId: 'project', data: { value } })

test('flush saves the latest scheduled snapshot and reports status in order', async () => {
  const writes = [], statuses = []
  const coordinator = createSaveCoordinator(async (value) => { writes.push(value) }, async () => {})
  coordinator.subscribe('one', (status) => statuses.push(status))
  coordinator.schedule(sheet('one', 1))
  coordinator.schedule(sheet('one', 2))
  await coordinator.flushProject('project')
  assert.deepEqual(writes.map((value) => value.data.value), [2])
  assert.deepEqual(statuses, ['Saving...', 'Saved'])
})

test('failed writes retain a retryable snapshot and do not block later project writes', async () => {
  const writes = [], statuses = []
  let fail = true
  const coordinator = createSaveCoordinator(async (value) => {
    writes.push(value.id)
    if (fail) { fail = false; throw new Error('offline') }
  }, async () => {})
  coordinator.subscribe('one', (status, error) => statuses.push([status, error?.message]))
  await assert.rejects(coordinator.saveNow(sheet('one')), /offline/)
  await coordinator.saveNow(sheet('two'))
  await coordinator.retry('one')
  assert.deepEqual(writes, ['one', 'two', 'one'])
  assert.deepEqual(statuses.map(([status]) => status), ['Saving...', 'Save failed', 'Saving...', 'Saved'])
})

test('group save flushes pending sheets then saves the supplier snapshot together', async () => {
  const calls = [], statuses = []
  const coordinator = createSaveCoordinator(async (value) => { calls.push(['single', value.id, value.data.value]) },
    async (values) => { calls.push(['group', ...values.map((value) => value.data.value)]) })
  coordinator.subscribe('one', (status) => statuses.push(status))
  coordinator.schedule(sheet('one', 1))
  await coordinator.saveGroup(() => [sheet('one', 2), sheet('two', 3)])
  assert.deepEqual(calls, [['single', 'one', 1], ['group', 2, 3]])
  assert.deepEqual(statuses, ['Saving...', 'Saving...', 'Saved'])
})

test('failed group without prior individual saves retries both sheets atomically', async () => {
  const singles = [], groups = [], statuses = []
  let fail = true
  const coordinator = createSaveCoordinator(async (value) => { singles.push(value.id) },
    async (values) => { groups.push(values.map((value) => [value.id, value.data.value])); if (fail) throw new Error('group offline') })
  coordinator.subscribe('one', (status, error) => statuses.push(['one', status, error?.message]))
  coordinator.subscribe('two', (status, error) => statuses.push(['two', status, error?.message]))
  await assert.rejects(coordinator.saveGroup([sheet('one', 2), sheet('two', 3)]), /group offline/)
  fail = false
  await coordinator.retry('one')
  assert.deepEqual(singles, [])
  assert.deepEqual(groups, [[['one', 2], ['two', 3]], [['one', 2], ['two', 3]]])
  for (const id of ['one', 'two']) assert.deepEqual(statuses.filter(([sheetId]) => sheetId === id).map(([, status]) => status), ['Saving...', 'Save failed', 'Saving...', 'Saved'])
})

test('failed groups remain dirty for project and all-project flushes', async () => {
  const coordinator = createSaveCoordinator(async () => {}, async () => { throw new Error('storage full') })
  await assert.rejects(coordinator.saveGroup([sheet('one'), sheet('two')]), /storage full/)
  await assert.rejects(coordinator.flushProject('project'), /storage full/)
  await assert.rejects(coordinator.flushAll(), /storage full/)
  await assert.rejects(coordinator.retry('two'), /storage full/)
})

test('group retry uses newer edits and never writes an affected sheet individually', async () => {
  const groups = [], singles = []
  let fail = true
  let first = sheet('one', 1)
  const coordinator = createSaveCoordinator(async (value) => { singles.push(value) }, async (values) => {
    groups.push(values.map((value) => value.data.value))
    if (fail) throw new Error('offline')
  })
  await assert.rejects(coordinator.saveGroup(() => [first, sheet('two', 2)]), /offline/)
  first = sheet('one', 3)
  coordinator.schedule(first)
  fail = false
  await coordinator.flushProject('project')
  assert.deepEqual(groups, [[1, 2], [3, 2]])
  assert.deepEqual(singles, [])
})

test('a later edit automatically retries a failed group instead of remaining Saving forever', async () => {
  let fail = true
  const writes = []
  let signalSaved
  const saved = new Promise((resolve) => { signalSaved = resolve })
  const coordinator = createSaveCoordinator(async () => { throw new Error('An affected sheet must not save alone.') }, async (values) => {
    writes.push(values.map((value) => value.data.value))
    if (fail) throw new Error('offline')
    signalSaved()
  })
  await assert.rejects(coordinator.saveGroup([sheet('one', 1), sheet('two', 2)]), /offline/)
  fail = false
  coordinator.schedule(sheet('one', 3))
  await saved
  assert.deepEqual(writes, [[1, 2], [3, 2]])
})

test('an edit arriving during a grouped write is saved before the group reports Saved', async () => {
  const groups = [], statuses = []
  let releaseFirst, signalStarted
  const firstWrite = new Promise((resolve) => { releaseFirst = resolve })
  const started = new Promise((resolve) => { signalStarted = resolve })
  const coordinator = createSaveCoordinator(async () => { throw new Error('An affected sheet must not save alone.') }, async (values) => {
    groups.push(values.map((value) => value.data.value))
    if (groups.length === 1) { signalStarted(); await firstWrite }
  })
  coordinator.subscribe('one', (status) => statuses.push(status))
  const saving = coordinator.saveGroup([sheet('one', 1), sheet('two', 2)])
  await started
  coordinator.schedule(sheet('one', 3))
  releaseFirst()
  await saving
  assert.deepEqual(groups, [[1, 2], [3, 2]])
  assert.deepEqual(statuses, ['Saving...', 'Saving...', 'Saved'])
})

test('concurrent retry and flush share one grouped transaction', async () => {
  let writes = 0, fail = true
  const coordinator = createSaveCoordinator(async () => {}, async () => { writes++; if (fail) throw new Error('offline') })
  await assert.rejects(coordinator.saveGroup([sheet('one'), sheet('two')]), /offline/)
  fail = false
  await Promise.all([coordinator.retry('one'), coordinator.retry('two'), coordinator.flushProject('project')])
  assert.equal(writes, 2)
})

test('overlapping groups retain all affected sheets and the latest values', async () => {
  const writes = []
  let releaseFirst, signalStarted
  const firstWrite = new Promise((resolve) => { releaseFirst = resolve })
  const started = new Promise((resolve) => { signalStarted = resolve })
  const coordinator = createSaveCoordinator(async () => {}, async (values) => {
    writes.push(values.map((value) => [value.id, value.data.value]))
    if (writes.length === 1) { signalStarted(); await firstWrite }
  })
  const first = coordinator.saveGroup([sheet('one', 1), sheet('two', 2)])
  await started
  const second = coordinator.saveGroup([sheet('two', 4), sheet('three', 5)])
  releaseFirst()
  await Promise.all([first, second])
  assert.deepEqual(writes, [[['one', 1], ['two', 2]], [['one', 1], ['two', 4], ['three', 5]]])
})

test('a failed older individual write blocks its group until the individual write recovers', async () => {
  const writes = []
  let fail = true
  const coordinator = createSaveCoordinator(async (value) => {
    writes.push(['single', value.data.value])
    if (fail) throw new Error('individual offline')
  }, async (values) => { writes.push(['group', ...values.map((value) => value.data.value)]) })
  coordinator.schedule(sheet('one', 1))
  await assert.rejects(coordinator.saveGroup([sheet('one', 2), sheet('two', 3)]), /individual offline/)
  assert.deepEqual(writes, [['single', 1]])
  fail = false
  await coordinator.flushProject('project')
  assert.deepEqual(writes, [['single', 1], ['single', 1], ['group', 2, 3]])
})

test('an unrelated worksheet still saves individually while another group awaits retry', async () => {
  const singles = [], groups = []
  let fail = true
  const coordinator = createSaveCoordinator(async (value) => { singles.push(value.id) }, async (values) => {
    groups.push(values.map((value) => value.id))
    if (fail) throw new Error('offline')
  })
  await assert.rejects(coordinator.saveGroup([sheet('one'), sheet('two')]), /offline/)
  await coordinator.saveNow(sheet('three'))
  assert.deepEqual(singles, ['three'])
  fail = false
  await coordinator.flushAll()
  assert.deepEqual(groups, [['one', 'two'], ['one', 'two']])
})

test('an edit arriving during a write persists the newest snapshot before reporting saved', async () => {
  const writes = [], statuses = []
  let releaseFirst
  const firstWrite = new Promise((resolve) => { releaseFirst = resolve })
  let firstStarted
  const started = new Promise((resolve) => { firstStarted = resolve })
  const coordinator = createSaveCoordinator(async (value) => {
    writes.push(value.data.value)
    if (writes.length === 1) { firstStarted(); await firstWrite }
  }, async () => {})
  coordinator.subscribe('one', (status) => statuses.push(status))
  const saving = coordinator.saveNow(sheet('one', 1))
  await started
  coordinator.schedule(sheet('one', 2))
  releaseFirst()
  await saving
  await coordinator.flushProject('project')
  assert.deepEqual(writes, [1, 2])
  assert.deepEqual(statuses, ['Saving...', 'Saving...', 'Saved'])
})

test('a failed in-flight deletion retains both deletion intents for the latest retry', async () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const original = { id: 'one', projectId: 'project', data: { rows } }
  const afterA = { ...original, data: { rows: rows.slice(1) } }
  const afterB = { ...original, data: { rows: rows.slice(2) } }
  let begin, fail
  const started = new Promise((resolve) => { begin = resolve })
  const firstWrite = new Promise((_, reject) => { fail = reject })
  const attempts = []
  const combinedIntents = []
  const coordinator = createSaveCoordinator(async (sheet, _, intent) => {
    attempts.push({ sheet, intent })
    if (attempts.length === 1) { begin(); await firstWrite }
  }, async () => {}, (older, newer) => {
    combinedIntents.push([older, newer])
    return combineSheetRowDeletionIntents(older, newer)
  })
  const firstIntent = createSheetRowDeletionIntent(original, ['a'])
  const saving = coordinator.saveNow(afterA, firstIntent)
  await started
  const secondIntent = createSheetRowDeletionIntent(afterA, ['b'])
  coordinator.schedule(afterB, secondIntent)
  fail(new Error('storage unavailable'))
  await assert.rejects(saving, /storage unavailable/)
  await coordinator.retry('one')
  assert.deepEqual(attempts[1].sheet.data.rows, [{ id: 'c' }])
  assert.deepEqual(combinedIntents, [[firstIntent, secondIntent]])
  assert.notEqual(attempts[1].intent, firstIntent)
  assert.notEqual(attempts[1].intent, secondIntent)
})
