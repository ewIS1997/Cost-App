import { normalizeBoqCode } from './normalization.js'

/** Check a Reports Remark target by imported identity, or by legacy sheet/code. */
export function isReportRemarkTargetCurrent(sheet, { boqCode, sourceItemId, expectedText } = {}) {
  if (!sheet) return false
  const code = normalizeBoqCode(boqCode)
  if (sourceItemId) {
    return sheet.data.rows.some((row) => row.sourceItemId === sourceItemId && normalizeBoqCode(row.boqCode) === code)
      && (expectedText === undefined || sheet.data.reportItemText?.[sourceItemId]?.remark === expectedText)
  }
  return sheet.data.rows.some((row) => !row.sourceItemId && normalizeBoqCode(row.boqCode) === code)
    && (expectedText === undefined || (sheet.data.reportRemarks?.[code] ?? '') === expectedText)
}
