import test from 'node:test'
import assert from 'node:assert/strict'
import { deleteRevisionAndRefresh } from './revisionDeletion.js'

test('revision deletion preserves repository failure as an uncommitted failure', async () => {
  let refreshCalled = false
  await assert.rejects(deleteRevisionAndRefresh(
    async () => { throw new Error('transaction failed') },
    async () => { refreshCalled = true },
  ), /transaction failed/)
  assert.equal(refreshCalled, false)
})

test('post-commit refresh failure is returned separately from successful deletion', async () => {
  const result = { nextRevisionId: 'survivor-id' }
  const outcome = await deleteRevisionAndRefresh(
    async () => result,
    async () => { throw new Error('route refresh failed') },
  )
  assert.equal(outcome.result, result)
  assert.match(outcome.refreshError.message, /route refresh failed/)
})
