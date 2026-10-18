import test from 'node:test'
import assert from 'node:assert/strict'
import { createLatestRequestController } from './latestRequest.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('a late earlier parse success or failure cannot replace the latest selection', async () => {
  const requests = createLatestRequestController()
  const first = deferred(), second = deferred()
  let selected = '', error = ''
  const firstRun = requests.run(() => first.promise, (value) => { selected = value }, (cause) => { error = cause.message })
  const secondRun = requests.run(() => second.promise, (value) => { selected = value }, (cause) => { error = cause.message })
  second.resolve('new workbook')
  await secondRun
  first.reject(new Error('old parse failed'))
  await firstRun
  assert.equal(selected, 'new workbook')
  assert.equal(error, '')
})

test('closing or clearing the upload invalidates outstanding parse completion', async () => {
  const requests = createLatestRequestController()
  const pending = deferred()
  let selected = ''
  const run = requests.run(() => pending.promise, (value) => { selected = value }, () => { selected = 'error' })
  requests.cancel()
  pending.resolve('closed workbook')
  await run
  assert.equal(selected, '')
})
