import { REMARK_LIMIT } from './constants.js'
import { normalizeReportRemark } from './reportRemarks.js'
import { classifyClipboardPaste, parseClipboardText } from '../features/cost-grid/clipboard.js'

export function reportRemarkClipboardText(clipboardData) {
  const classified = classifyClipboardPaste(clipboardData)
  if (classified.type === 'text') return classified.text
  if (classified.type === 'image') throw new Error('Paste text or an Excel remark column, not an image.')
  return ''
}

export function planReportRemarkPaste(text, visibleRows, startIndex) {
  const matrix = parseClipboardText(text)
  if (!matrix.length || matrix.some((row) => row.length !== 1)) {
    throw new Error('Paste a single remark column from Excel.')
  }
  const values = matrix.map(([value]) => normalizeReportRemark(value))
  const targets = visibleRows.slice(startIndex, startIndex + values.length)
  if (targets.length !== values.length) throw new Error('The pasted range extends beyond the last visible BOQ item.')
  const invalid = values.findIndex((value) => value.length > REMARK_LIMIT)
  if (invalid !== -1) throw new Error(`Remark in pasted row ${invalid + 1} exceeds the ${REMARK_LIMIT}-character limit.`)
  return targets.map((row, index) => ({ sheetId: row.sheetId, boqCode: row.boqCode, previousText: row.remark ?? '', nextText: values[index] }))
}
