import test from 'node:test'
import assert from 'node:assert/strict'
import { createCostSheetSaveQueue } from './costSheetSaveQueue.js'

test('serializes rapid edits and persists the newest snapshot last', async () => {
  const saves = []
  let finishFirst
  const queue = createCostSheetSaveQueue(async (_projectId, value) => {
    saves.push(value.amount.value)
    if (saves.length === 1) await new Promise((resolve) => { finishFirst = resolve })
  })
  const first = queue.enqueue('p1', { amount: { mode: 'amount', value: 1 } })
  const second = queue.enqueue('p1', { amount: { mode: 'amount', value: 2 } })
  finishFirst()
  await Promise.all([first, second])
  assert.deepEqual(saves, [1, 2])
  assert.equal(queue.getState().status, 'saved')
})

test('retains failed latest snapshot and retries it; flush rejects until saved', async () => {
  const saves = []
  let fail = true
  const queue = createCostSheetSaveQueue(async (_projectId, value) => {
    saves.push(value.amount.value)
    if (fail) { fail = false; throw new Error('offline') }
  })
  await assert.rejects(queue.enqueue('p1', { amount: { mode: 'amount', value: 56355.9 } }), /offline/)
  assert.equal(queue.getState().status, 'failed')
  assert.equal(queue.getLatest().adjustments.amount.value, 56355.9)
  await assert.rejects(queue.flush(), /offline/)
  await queue.retry()
  await queue.flush()
  assert.deepEqual(saves, [56355.9, 56355.9])
  assert.equal(queue.getState().status, 'saved')
})
