import test from 'node:test'
import assert from 'node:assert/strict'
import { REMARK_LIMIT } from './constants.js'
import { planReportRemarkPaste, reportRemarkClipboardText } from './reportRemarkPaste.js'

const rows = [
  { sheetId: 's1', boqCode: 'A', remark: '' },
  { sheetId: 's2', boqCode: 'A', remark: 'old' },
]

test('plans one-column paste against visible row identities, including repeated codes on different sheets', () => {
  assert.deepEqual(planReportRemarkPaste('first\r\nsecond', rows, 0), [
    { sheetId: 's1', boqCode: 'A', previousText: '', nextText: 'first' },
    { sheetId: 's2', boqCode: 'A', previousText: 'old', nextText: 'second' },
  ])
})

test('preserves a quoted multiline Excel cell as one remark', () => {
  assert.equal(planReportRemarkPaste('"line one\nline two"', rows, 0)[0].nextText, 'line one\nline two')
})

test('rejects multi-column, overflow, and oversized clipboard ranges', () => {
  assert.throws(() => planReportRemarkPaste('a\tb', rows, 0), /single remark column/)
  assert.throws(() => planReportRemarkPaste('a\nb\nc', rows, 0), /last visible/)
  assert.throws(() => planReportRemarkPaste('x'.repeat(REMARK_LIMIT + 1), rows, 0), /character limit/)
})

test('an empty clipboard cell is represented as an empty remark for intentional clearing', () => {
  assert.equal(reportRemarkClipboardText({ getData: (type) => type === 'text/plain' ? '' : '' }), '')
  assert.deepEqual(planReportRemarkPaste('', rows, 1), [
    { sheetId: 's2', boqCode: 'A', previousText: 'old', nextText: '' },
  ])
})

test('clipboard images are rejected as remark paste data', () => {
  const imageItem = { kind: 'file', type: 'image/png' }
  assert.throws(() => reportRemarkClipboardText({ getData: () => '', items: [imageItem] }), /not an image/)
})
