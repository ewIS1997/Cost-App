import assert from 'node:assert/strict'
import test from 'node:test'
import { createFilterDomHarness } from '../filtering/test-support/filterDomHarness.js'
import { readBoqEntryClipboard } from './boqEntryClipboard.js'

const clipboard = (text, html = '') => ({ getData: (type) => type === 'text/plain' ? text : html })

test('clipboard adapter preserves quoted multiline Excel cells and rejects malformed/image-only input', () => {
  assert.deepEqual(readBoqEntryClipboard(clipboard('0012\t"First\n""quoted"" line"\tm\t2\r\n')), [['0012', 'First\n"quoted" line', 'm', '2']])
  assert.throws(() => readBoqEntryClipboard(clipboard('A\t"unfinished')), /unfinished/)
  assert.throws(() => readBoqEntryClipboard(clipboard('A\t"closed"invalid')), /invalid quoted/)
  assert.throws(() => readBoqEntryClipboard({ items: [{ kind: 'file', type: 'image/png' }] }), /not an image/)
})

test('draft grid handles paste growth, errors, keyboard, HTML clipboard and virtual row count', async (t) => {
  const harness = await createFilterDomHarness()
  t.after(() => harness.close())
  const { React, dom } = harness
  const previousDOMParser = globalThis.DOMParser
  globalThis.DOMParser = dom.window.DOMParser
  t.after(() => { if (previousDOMParser) globalThis.DOMParser = previousDOMParser; else delete globalThis.DOMParser })
  const prototype = dom.window.HTMLElement.prototype
  Object.defineProperty(prototype, 'offsetHeight', { configurable: true, get() { return this.classList.contains('boq-entry-viewport') ? 400 : 48 } })
  Object.defineProperty(prototype, 'offsetWidth', { configurable: true, get() { return 900 } })
  Object.defineProperty(prototype, 'clientHeight', { configurable: true, get() { return this.classList.contains('boq-entry-viewport') ? 400 : 48 } })
  Object.defineProperty(prototype, 'scrollHeight', { configurable: true, get() { return this.classList.contains('boq-entry-viewport') ? Number.parseFloat(this.firstElementChild?.style.height ?? '0') : 48 } })
  Object.defineProperty(dom.window.HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get() { return this.value.includes('\n') ? 76 : 34 } })
  prototype.scrollTo = function ({ top = 0 }) {
    if (this.scrollTop === top) return
    this.scrollTop = top
    dom.window.requestAnimationFrame(() => this.dispatchEvent(new dom.window.Event('scroll')))
  }
  const { BoqEntryGrid } = await harness.load('/src/features/reports/BoqEntryGrid.jsx')
  const { createBoqEntryRow, editBoqEntryCell, pasteBoqEntryMatrix, validateBoqEntryDraft, withTrailingBoqEntryRow } = await harness.load('/src/domain/boqEntryDraft.js')
  let latestRows
  let error
  const gridRef = React.createRef()
  function Fixture({ count = 1 }) {
    const [rows, setRows] = React.useState(() => Array.from({ length: count }, createBoqEntryRow))
    latestRows = rows
    return React.createElement(BoqEntryGrid, {
      ref: gridRef, rows, issues: validateBoqEntryDraft(rows).issues,
      onEdit: (rowId, field, value) => setRows((current) => editBoqEntryCell(current, rowId, field, value)),
      onDelete: (rowId) => setRows((current) => withTrailingBoqEntryRow(current.filter((row) => row.id !== rowId))),
      onPasteMatrix: (matrix, row, column) => setRows(pasteBoqEntryMatrix(rows, matrix, row, column)),
      onError: (message) => { error = message },
    })
  }
  const editor = (label) => document.querySelector(`textarea[aria-label="${label}"]`)
  const paste = async (target, text, html = '') => {
    const event = new dom.window.Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: clipboard(text, html) })
    await harness.act(async () => target.dispatchEvent(event))
    await harness.flush()
    return event
  }
  await harness.render(React.createElement(Fixture))
  assert.ok(editor('BOQ Code, row 1'))
  assert.equal((await paste(editor('BOQ Code, row 1'), '0012\t"Line one\nLine two"\tm\t0\r\nA\tSecond\tea\t2')).defaultPrevented, true)
  assert.equal(latestRows.length, 3)
  assert.equal(editor('BOQ Code, row 1').value, '0012')
  assert.equal(editor('BOQ Description, row 1').style.height, '78px')
  await harness.key(editor('BOQ Code, row 1'), 'Tab')
  assert.equal(document.activeElement.getAttribute('aria-label'), 'BOQ Description, row 1')
  assert.equal((await harness.key(editor('BOQ Description, row 1'), 'Enter', { shiftKey: true })).defaultPrevented, false)
  assert.equal((await harness.key(editor('BOQ Description, row 1'), 'Enter', { isComposing: true })).defaultPrevented, false)
  await harness.key(editor('BOQ Description, row 1'), 'Enter')
  assert.equal(document.activeElement.getAttribute('aria-label'), 'BOQ Description, row 2')
  await paste(editor('BOQ Code, row 2'), ' 0012 ')
  assert.equal(editor('BOQ Code, row 1').getAttribute('aria-invalid'), 'true')
  assert.equal(editor('BOQ Code, row 2').getAttribute('aria-invalid'), 'true')
  const before = structuredClone(latestRows)
  await paste(editor('BOQ QTY, row 1'), '1\t2')
  assert.match(error, /beyond/)
  assert.deepEqual(latestRows, before)
  assert.deepEqual(readBoqEntryClipboard(clipboard('', '<table><tr><td>HTML-1</td><td>Text</td><td>m</td><td>1</td></tr></table>')), [['HTML-1', 'Text', 'm', '1']])
  await paste(editor('BOQ Code, row 3'), '', '<table><tr><td>HTML-1</td><td>Text</td><td>m</td><td>1</td></tr></table>')
  assert.equal(latestRows[2].boqCode, 'HTML-1')
  await harness.click(document.querySelector('[aria-label="Delete row 2"]'))
  assert.equal(editor('BOQ Code, row 1').getAttribute('aria-invalid'), 'false')
  await harness.render(React.createElement(Fixture, { key: 'large', count: 10000 }))
  assert.ok(document.querySelectorAll('textarea').length < 200, 'Only visible rows and overscan are mounted')
  assert.equal(document.querySelector('[role="table"]').getAttribute('aria-rowcount'), '10001')
  await harness.act(async () => gridRef.current.focusCell(9999, 3))
  await harness.flush()
  await harness.flush()
  assert.equal(document.activeElement.getAttribute('aria-label'), 'BOQ QTY, row 10000')
  assert.equal((await harness.key(document.activeElement, 'Tab')).defaultPrevented, false, 'Tab can exit the last cell')
})
