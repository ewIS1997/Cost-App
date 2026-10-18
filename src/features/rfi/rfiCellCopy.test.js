import test from 'node:test'
import assert from 'node:assert/strict'
import { copyWholeRfiCell, rfiCellClipboardHtml, writeRfiCellClipboard } from './rfiCellCopy.js'

const doc = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

test('copy at a caret copies the complete cell, including text and pasted table cells', () => {
  const cell = { blocks: [
    { type: 'text', richText: doc('Question') },
    { type: 'table', rows: [[doc('A'), doc('B')], [doc('C'), doc('D')]] },
  ] }
  const data = new Map()
  let prevented = false
  const event = { clipboardData: { setData: (type, value) => data.set(type, value) }, preventDefault: () => { prevented = true } }
  assert.equal(copyWholeRfiCell(event, cell, true), true)
  assert.equal(data.get('text/plain'), 'Question\nA\tB\nC\tD')
  assert.equal(prevented, true)
})

test('copy leaves highlighted text or a selected image to the native editor', () => {
  let prevented = false
  const event = { clipboardData: { setData: () => { throw new Error('Should not replace selection') } }, preventDefault: () => { prevented = true } }
  assert.equal(copyWholeRfiCell(event, { blocks: [] }, false), false)
  assert.equal(prevented, false)
})

test('copy with an image writes text, an embedded HTML image, and an actual image to the clipboard', async () => {
  const cell = { blocks: [{ type: 'text', richText: doc('Check <this> & that') }, { type: 'image', imageId: 'picture' }] }
  const png = new Blob(['picture bytes'], { type: 'image/png' })
  const html = await rfiCellClipboardHtml(cell, async () => ({ blob: png }), () => Promise.resolve('data:image/png;base64,cGlj'))
  assert.match(html, /Check &lt;this&gt; &amp; that/)
  assert.match(html, /<img src="data:image\/png;base64,cGlj"/)

  const oldClipboardItem = globalThis.ClipboardItem
  const oldNavigator = globalThis.navigator
  const oldFileReader = globalThis.FileReader
  try {
    globalThis.ClipboardItem = class { constructor(items) { this.items = items } }
    globalThis.FileReader = class { readAsDataURL() { this.result = 'data:image/png;base64,cGlj'; this.onload() } }
    let written
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { write: async (items) => { written = items } } } })
    await writeRfiCellClipboard(cell, async () => ({ blob: png }))
    assert.equal(await written[0].items['text/plain'].text(), 'Check <this> & that')
    assert.equal(await written[0].items['image/png'], png)
    assert.match(await written[0].items['text/html'].then((value) => value.text()), /<img src="data:image\/png;base64,cGlj"/)
  } finally {
    globalThis.ClipboardItem = oldClipboardItem
    globalThis.FileReader = oldFileReader
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: oldNavigator })
  }
})
