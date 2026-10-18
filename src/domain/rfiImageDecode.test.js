import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyRfiImageBlobs } from './attachmentBackup.js'

const image = { id: 'supporting-image', blob: new Blob(['image'], { type: 'image/png' }), width: 120, height: 80 }

test('backup image decoding rejects invalid pixels and mismatched metadata before import', async () => {
  await assert.rejects(verifyRfiImageBlobs([image], async () => { throw new Error('invalid image') }), /supporting-image.*could not be decoded/)
  await assert.rejects(verifyRfiImageBlobs([image], async () => ({ width: 90, height: 80 })), /supporting-image.*recorded dimensions/)
  await verifyRfiImageBlobs([image], async () => ({ width: 120, height: 80 }))
})
