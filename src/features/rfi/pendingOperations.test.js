import test from 'node:test'
import assert from 'node:assert/strict'
import { createPendingOperationTracker } from './pendingOperations.js'

test('flush wait remains pending until asynchronous editor operations finish', async () => {
  const sizes = [], tracker = createPendingOperationTracker((size) => sizes.push(size))
  let finish
  const imagePreparation = new Promise((resolve) => { finish = resolve })
  tracker.register(imagePreparation)
  let flushed = false
  const wait = tracker.waitForIdle().then(() => { flushed = true })
  await Promise.resolve()
  assert.equal(flushed, false)
  finish()
  await wait
  assert.equal(flushed, true)
  assert.deepEqual(sizes, [1, 0])
})

test('pending-operation errors propagate to flush callers and remove the settled task', async () => {
  const tracker = createPendingOperationTracker()
  tracker.register(Promise.reject(new Error('image preparation failed')))
  await assert.rejects(tracker.waitForIdle(), /image preparation failed/)
  assert.equal(tracker.size, 0)
})
