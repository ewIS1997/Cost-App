import assert from 'node:assert/strict'
import test from 'node:test'
import { isReportRemarkTargetCurrent } from './reportRemarkTarget.js'

const sheet = {
  id: 'sheet-1',
  data: {
    rows: [
      { id: 'a-row', boqCode: 'CW-1', sourceItemId: 'source-a' },
      { id: 'b-row', boqCode: 'CW-1', sourceItemId: 'source-b' },
      { id: 'legacy-row', boqCode: 'CW-2' },
    ],
    reportItemText: {
      'source-a': { description: '', remark: 'Alpha note' },
      'source-b': { description: '', remark: 'Beta note' },
    },
    reportRemarks: { 'CW-2': 'Legacy note' },
  },
}

test('Report Remark target validation isolates same-code imported items', () => {
  assert.equal(isReportRemarkTargetCurrent(sheet, { boqCode: 'cw-1', sourceItemId: 'source-a', expectedText: 'Alpha note' }), true)
  assert.equal(isReportRemarkTargetCurrent(sheet, { boqCode: 'CW-1', sourceItemId: 'source-b', expectedText: 'Beta note' }), true)
  assert.equal(isReportRemarkTargetCurrent(sheet, { boqCode: 'CW-1', sourceItemId: 'missing', expectedText: 'Alpha note' }), false)
  assert.equal(isReportRemarkTargetCurrent(sheet, { boqCode: 'CW-1', sourceItemId: 'source-a', expectedText: 'Beta note' }), false)
})

test('Report Remark target validation supports legacy code groups and rejects imported siblings', () => {
  assert.equal(isReportRemarkTargetCurrent(sheet, { boqCode: 'cw-2', expectedText: 'Legacy note' }), true)
  assert.equal(isReportRemarkTargetCurrent(sheet, { boqCode: 'CW-1', expectedText: 'Alpha note' }), false)
  assert.equal(isReportRemarkTargetCurrent(null, { boqCode: 'CW-2' }), false)
})
