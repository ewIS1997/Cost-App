import test from 'node:test'
import assert from 'node:assert/strict'
import { UNIT_LIMIT } from './constants.js'
import { validateReportItemText, writeImportedItemText } from './reportItemText.js'
import { writeReportDescription } from './reportDescriptions.js'
import { writeReportRemark } from './reportRemarks.js'
import { validateProject } from './validation.js'
import { createBlankRow, createProjectRecord, createSheetRecord } from './normalization.js'

test('imported BOQ unit survives clearing both report text fields, including an explicitly empty unit', () => {
  for (const unit of ['m²', '']) {
    const draft = { reportItemText: { source: { description: 'Work', remark: 'Note', unit } } }
    writeReportDescription(draft, 'CW-1', '', 'source')
    writeReportRemark(draft, 'CW-1', '', 'source')
    assert.deepEqual(draft.reportItemText.source, { description: '', remark: '', unit })
    writeImportedItemText(draft, 'source', 'remark', 'Then clear')
    writeImportedItemText(draft, 'source', 'remark', '')
    assert.deepEqual(draft.reportItemText.source, { description: '', remark: '', unit })
  }
})

test('imported BOQ unit is optional on old items but validated when supplied', () => {
  const text = { description: '', remark: '' }
  assert.deepEqual(validateReportItemText({ source: text }), [])
  assert.deepEqual(validateReportItemText({ source: { ...text, unit: 'm³' } }), [])
  for (const unit of [null, 42, 'x'.repeat(UNIT_LIMIT + 1)]) {
    assert.match(validateReportItemText({ source: { ...text, unit } })[0], /invalid shape/)
  }
  assert.match(validateReportItemText({ source: { ...text, unexpected: 'value' } })[0], /invalid shape/)
})

test('an unassigned imported BOQ unit is validated without allowing it on legacy items', () => {
  const sheet = createSheetRecord('p', 'Sheet', 0)
  const project = createProjectRecord('Project', sheet.id)
  project.id = 'p'
  const item = { id: 'u', sourceItemId: 'source', boqCode: 'A', description: '', remark: '', boqUnit: 'm²', attachmentSheetId: null, attachmentCode: '', rows: [{ ...createBlankRow(), sourceItemId: 'source', boqCode: 'A' }] }
  project.unassignedItems = [item]
  assert.deepEqual(validateProject(project, [sheet]), [])
  item.boqUnit = 4
  assert.match(validateProject(project, [sheet]).join(' '), /BOQ unit is invalid/)
  item.boqUnit = 'm²'
  delete item.sourceItemId
  delete item.rows[0].sourceItemId
  assert.match(validateProject(project, [sheet]).join(' '), /BOQ unit is invalid/)
})
