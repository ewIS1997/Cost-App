import test from 'node:test'
import assert from 'node:assert/strict'
import { createAnnotation, moveAnnotation, resizeAnnotation, toNormalizedPoint } from './rfiAnnotations.js'
import { createEmptyRfiDocument, createRfiRow, validateRfiDocument } from './rfiDocument.js'

test('annotation pointer positions and transformations stay normalized and resize independently', () => {
  const point = toNormalizedPoint(150, 75, { left: 50, top: 25, width: 200, height: 100 })
  assert.deepEqual(point, { x: 0.5, y: 0.5 })
  const shape = createAnnotation('curved-arrow', { x: 0.2, y: 0.3 }, { x: 0.7, y: 0.8 }, { id: 'a1' })
  const moved = moveAnnotation(shape, 0.1, -0.1)
  assert.ok(Math.abs(moved.geometry.start.x - 0.3) < 1e-9)
  assert.ok(Math.abs(moved.geometry.start.y - 0.2) < 1e-9)
  const resized = resizeAnnotation(shape, 2, 2, { x: 0.2, y: 0.3 })
  assert.deepEqual(resized.geometry.start, { x: 0.2, y: 0.3 })
  assert.ok(resized.geometry.end.x <= 1 && resized.geometry.end.y <= 1)
})

test('all supported normalized annotation shapes pass persisted RFI validation', () => {
  const timestamp = new Date().toISOString()
  const { document, row } = createRfiRow(createEmptyRfiDocument('p', timestamp), timestamp)
  const starts = { x: 0.2, y: 0.2 }, ends = { x: 0.7, y: 0.7 }
  const shapes = ['arrow', 'curved-arrow', 'revision-cloud', 'rectangle', 'circle', 'highlight', 'callout']
    .map((type, index) => createAnnotation(type, starts, ends, { id: `shape-${index}`, text: 'Refer to detail A' }))
  const updated = structuredClone(row)
  updated.cells.inquiry.blocks[0].richText.content[0].content = [{ type: 'text', text: 'Review detail' }]
  updated.cells.inquiry.blocks.push({ type: 'image', imageId: 'image-1', displayWidth: 65, annotations: shapes })
  assert.deepEqual(validateRfiDocument({ ...document, sheets: document.sheets.map((sheet) => ({ ...sheet, rows: [updated] })) }, 'p'), [])
})
