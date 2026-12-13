import { REMARK_LIMIT } from './constants.js'
import { normalizeBoqCode, normalizeResourceText } from './normalization.js'
import { isPopulatedProjectRow } from './projectSummary.js'
import { hasImportedItemText } from './importedItemTextContent.js'

export function normalizeReportRemark(value) {
  return normalizeResourceText(value)
}

export function validateReportRemarks(value) {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Report remarks must be a BQ-code-to-text object.']
  const errors = []
  for (const [code, remark] of Object.entries(value)) {
    if (code !== '' && (!normalizeBoqCode(code) || code !== normalizeBoqCode(code))) errors.push(`Report remark key "${code}" must be a normalized BQ code.`)
    if (typeof remark !== 'string' || remark.length > REMARK_LIMIT) errors.push(`Report remark for ${code} must be text of at most ${REMARK_LIMIT} characters.`)
  }
  return errors
}

/** Resolve a stable grid row identity to its current sheet-level BQ group. */
export function resolveReportRemarkTarget(sheets, { sheetId, rowId }) {
  const sheet = sheets.find((item) => item.id === sheetId)
  const row = sheet?.data?.rows?.find((item) => item.id === rowId)
  if (!sheet || !row) return null
  return { sheetId, rowId, ...(row.sourceItemId ? { sourceItemId: row.sourceItemId } : {}), boqCode: normalizeBoqCode(row.boqCode) }
}

export function getReportRemark(sheets, { sheetId, boqCode, sourceItemId }) {
  const data = sheets.find((item) => item.id === sheetId)?.data
  return sourceItemId ? data?.reportItemText?.[sourceItemId]?.remark ?? '' : data?.reportRemarks?.[normalizeBoqCode(boqCode)] ?? ''
}

/** Save to the independently stored reportRemarks map; never touches row.remark. */
export function writeReportRemark(draft, boqCode, value, sourceItemId = null) {
  const code = normalizeBoqCode(boqCode)
  const remark = normalizeReportRemark(value)
  if (remark.length > REMARK_LIMIT) throw new Error(`Remark must be ${REMARK_LIMIT} characters or fewer.`)
  if (sourceItemId) {
    draft.reportItemText ??= {}
    const current = draft.reportItemText[sourceItemId] ?? { description: '', remark: '' }
    const next = { ...current, remark }
    if (!hasImportedItemText(next)) delete draft.reportItemText[sourceItemId]
    else draft.reportItemText[sourceItemId] = next
    return remark
  }
  draft.reportRemarks ??= {}
  if (remark) draft.reportRemarks[code] = remark
  else delete draft.reportRemarks[code]
  return remark
}

/** Keep independent item notes attached when worksheet edits rename whole BQ groups. */
export function reconcileReportRemarks(reportRemarks = {}, beforeRows = [], afterRows = []) {
  const currentRemarks = reportRemarks ?? {}
  if (!Object.keys(currentRemarks).length) return currentRemarks
  const beforePopulatedRows = beforeRows.filter(isPopulatedProjectRow)
  const afterPopulatedRows = afterRows.filter(isPopulatedProjectRow)
  const codesUnchanged = beforePopulatedRows.length === afterPopulatedRows.length && beforePopulatedRows.every((row, index) =>
    row.id === afterPopulatedRows[index]?.id && normalizeBoqCode(row.boqCode) === normalizeBoqCode(afterPopulatedRows[index]?.boqCode),
  )
  if (codesUnchanged) return reportRemarks

  const next = { ...currentRemarks }
  const beforeByCode = new Map()
  const afterByCode = new Map()
  const afterById = new Map(afterPopulatedRows.map((row) => [row.id, row]))
  const addToGroup = (groups, code, row) => {
    const group = groups.get(code) ?? []
    group.push(row)
    groups.set(code, group)
  }
  for (const row of beforePopulatedRows) {
    const code = normalizeBoqCode(row.boqCode)
    if (code || Object.hasOwn(currentRemarks, '')) addToGroup(beforeByCode, code, row)
  }
  for (const row of afterPopulatedRows) {
    const code = normalizeBoqCode(row.boqCode)
    addToGroup(afterByCode, code, row)
  }

  for (const [fromCode, rows] of beforeByCode) {
    const remark = next[fromCode]
    if (!remark || afterByCode.has(fromCode)) continue
    const survivingRows = rows.filter((row) => afterById.has(row.id))
    if (!survivingRows.length) {
      delete next[fromCode]
      continue
    }
    const destinations = new Set(survivingRows.map((row) => normalizeBoqCode(afterById.get(row.id)?.boqCode)))
    if (destinations.size > 1) throw new Error(`BQ item ${fromCode || '(unassigned)'} cannot be split while it has a Reports Remark. Move or clear the Reports Remark before splitting the item.`)
    if (destinations.size === 1) {
      const [toCode] = destinations
      const existing = next[toCode]
      const merged = existing && existing !== remark ? `${existing}\n${remark}` : existing || remark
      if (merged.length > REMARK_LIMIT) throw new Error(`BQ item ${fromCode || '(unassigned)'} cannot be merged into ${toCode}: its two Reports Remarks exceed ${REMARK_LIMIT} characters together. Shorten one of the Reports Remarks and try again.`)
      next[toCode] = merged
      delete next[fromCode]
    }
  }
  return next
}
