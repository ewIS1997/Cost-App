import { DESCRIPTION_LIMIT, REMARK_LIMIT, UNIT_LIMIT } from './constants.js'
import { normalizeReportDescription } from './reportDescriptions.js'
import { normalizeReportRemark } from './reportRemarks.js'
import { isPopulatedProjectRow } from './projectSummary.js'
import { hasImportedItemText } from './importedItemTextContent.js'

export function validateReportItemText(value) {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Report item text must be an imported-item-to-text object.']
  const errors = []
  for (const [id, text] of Object.entries(value)) {
    if (!id.trim() || id.length > 160) errors.push('Report item text keys must be nonempty imported IDs of at most 160 characters.')
    if (!text || typeof text !== 'object' || Array.isArray(text) || Object.keys(text).some((key) => !['description', 'remark', 'unit'].includes(key)) || typeof text.description !== 'string' || text.description.length > DESCRIPTION_LIMIT || typeof text.remark !== 'string' || text.remark.length > REMARK_LIMIT || (Object.hasOwn(text, 'unit') && (typeof text.unit !== 'string' || text.unit.length > UNIT_LIMIT))) errors.push(`Report item text for ${id} has an invalid shape or value.`)
  }
  return errors
}

export function reconcileReportItemText(reportItemText = {}, beforeRows = [], afterRows = []) {
  void beforeRows
  if (reportItemText === undefined) return undefined
  const ids = new Set(afterRows.filter(isPopulatedProjectRow).map((row) => row.sourceItemId).filter(Boolean))
  const next = { ...reportItemText }
  for (const id of Object.keys(next)) if (!ids.has(id)) delete next[id]
  return next
}

export function writeImportedItemText(draft, sourceItemId, key, value) {
  if (typeof sourceItemId !== 'string' || !sourceItemId) throw new Error('An imported item identity is required to edit this text.')
  const text = key === 'description' ? normalizeReportDescription(value) : normalizeReportRemark(value)
  const limit = key === 'description' ? DESCRIPTION_LIMIT : REMARK_LIMIT
  if (text.length > limit) throw new Error(`${key === 'description' ? 'Description' : 'Remark'} must be ${limit} characters or fewer.`)
  draft.reportItemText ??= {}
  const next = { ...(draft.reportItemText[sourceItemId] ?? { description: '', remark: '' }), [key]: text }
  if (!hasImportedItemText(next)) delete draft.reportItemText[sourceItemId]
  else draft.reportItemText[sourceItemId] = next
  return text
}
