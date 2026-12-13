import { DESCRIPTION_LIMIT } from './constants.js'
import { normalizeBoqCode, normalizeResourceText } from './normalization.js'
import { isPopulatedProjectRow } from './projectSummary.js'
import { hasImportedItemText } from './importedItemTextContent.js'

export const normalizeReportDescription = (value) => normalizeResourceText(value)

export function validateReportDescriptions(value) {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Report descriptions must be a BQ-code-to-text object.']
  const errors = []
  for (const [code, description] of Object.entries(value)) {
    if (code !== '' && (!normalizeBoqCode(code) || code !== normalizeBoqCode(code))) errors.push(`Report description key "${code}" must be a normalized BQ code.`)
    if (typeof description !== 'string' || description.length > DESCRIPTION_LIMIT) errors.push(`Report description for ${code} must be text of at most ${DESCRIPTION_LIMIT} characters.`)
  }
  return errors
}

export function writeReportDescription(draft, boqCode, value, sourceItemId = null) {
  if (sourceItemId) {
    const description = normalizeReportDescription(value)
    if (description.length > DESCRIPTION_LIMIT) throw new Error(`Description must be ${DESCRIPTION_LIMIT} characters or fewer.`)
    draft.reportItemText ??= {}
    const current = draft.reportItemText[sourceItemId] ?? { description: '', remark: '' }
    const next = { ...current, description }
    if (!hasImportedItemText(next)) delete draft.reportItemText[sourceItemId]
    else draft.reportItemText[sourceItemId] = next
    return description
  }
  const code = normalizeBoqCode(boqCode)
  const description = normalizeReportDescription(value)
  if (description.length > DESCRIPTION_LIMIT) throw new Error(`Description must be ${DESCRIPTION_LIMIT} characters or fewer.`)
  draft.reportDescriptions ??= {}
  if (description) draft.reportDescriptions[code] = description
  else delete draft.reportDescriptions[code]
  return description
}

export function reconcileReportDescriptions(reportDescriptions = {}, beforeRows = [], afterRows = []) {
  const current = reportDescriptions ?? {}
  if (!Object.keys(current).length) return current
  const before = beforeRows.filter(isPopulatedProjectRow)
  const after = afterRows.filter(isPopulatedProjectRow)
  if (before.length === after.length && before.every((row, index) =>
    row.id === after[index]?.id && normalizeBoqCode(row.boqCode) === normalizeBoqCode(after[index]?.boqCode))) return reportDescriptions

  const next = { ...current }
  const beforeByCode = new Map()
  const afterCodes = new Set(after.map((row) => normalizeBoqCode(row.boqCode)))
  const afterById = new Map(after.map((row) => [row.id, row]))
  for (const row of before) {
    const code = normalizeBoqCode(row.boqCode)
    if (!Object.hasOwn(current, code)) continue
    const rows = beforeByCode.get(code) ?? []
    rows.push(row)
    beforeByCode.set(code, rows)
  }
  for (const [fromCode, rows] of beforeByCode) {
    if (afterCodes.has(fromCode)) continue
    const surviving = rows.filter((row) => afterById.has(row.id))
    if (!surviving.length) { delete next[fromCode]; continue }
    const destinations = new Set(surviving.map((row) => normalizeBoqCode(afterById.get(row.id).boqCode)))
    if (destinations.size > 1) throw new Error(`BQ item ${fromCode || '(unassigned)'} cannot be split while it has a Description. Clear the Description before splitting the item.`)
    const [toCode] = destinations
    const existing = next[toCode]
    if (existing && existing !== next[fromCode]) throw new Error(`BQ items ${fromCode || '(unassigned)'} and ${toCode || '(unassigned)'} have different Descriptions. Clear or align one Description before merging them.`)
    next[toCode] = existing || next[fromCode]
    delete next[fromCode]
  }
  return next
}
