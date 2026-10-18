import assert from 'node:assert/strict'
import test from 'node:test'
import { waitForImageDecode } from './imageReadiness.js'

test('already failed image settles as an error without awaiting an event that has passed', async () => {
  const image = { complete: true, naturalWidth: 0, decode: () => Promise.reject(new Error('bad image')) }
  assert.equal(await waitForImageDecode(image), false)
})

test('a successful image is ready and a stalled image settles within the timeout', async () => {
  assert.equal(await waitForImageDecode({ complete: true, naturalWidth: 120 }), true)
  const stalled = { complete: false, naturalWidth: 0, addEventListener() {}, removeEventListener() {} }
  assert.equal(await waitForImageDecode(stalled, 5), false)
})
