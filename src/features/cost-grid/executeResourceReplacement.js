import { createId, normalizeBoqCode } from '../../domain/normalization.js'
import { planBulkPP, planResourceReplacement } from '../../domain/resourceCopy.js'
import { createSheetRowDeletionIntent } from '../../database/repositories.js'

/** Flush, validate the current destination, replace its resources, and await persistence. */
export async function executeResourceReplacement({
  store,
  sheetId,
  projectId,
  destinationCode,
  selectedIds,
  sourceCode,
  sourceSheetId = sheetId,
  sourceRows,
  preserveDestinationCqbi = false,
  isCurrent = () => true,
  createRowId = createId,
}) {
  const beforeFlush = store.getState()
  const original = beforeFlush.sheets.find(sheet => sheet.id === sheetId)
  if (beforeFlush.project?.id !== projectId || !original) {
    throw new Error('The worksheet is no longer available.')
  }
  await beforeFlush.flushProject(projectId)

  const state = store.getState()
  if (!isCurrent() || state.project?.id !== projectId || state.activeSheetId !== sheetId) return { status: 'cancelled' }
  const sheet = state.sheets.find((item) => item.id === sheetId)
  if (!sheet) return { status: 'cancelled' }
  if (selectedIds) {
    if (original.data !== sheet.data || state.project.costRevisionState === 'released') return { status: 'cancelled' }
    const excludedCode = sourceSheetId === sheetId ? sourceCode : null
    const plan = planBulkPP(sheet.data.rows, selectedIds, excludedCode, sourceRows, createRowId)
    if (!plan) return { status: 'empty' }
    const removed = plan.removedRowIds.length ? plan.removedRowIds : undefined
    const intent = removed && createSheetRowDeletionIntent(sheet, removed)
    state.mutateSheet(sheetId, draft => { draft.rows = plan.rows }, intent, removed)
    await store.getState().flushProject(projectId)
    return { status: 'saved', itemCount: plan.itemCount }
  }
  const code = normalizeBoqCode(destinationCode)
  const destinationRows = sheet.data.rows.filter((row) => normalizeBoqCode(row.boqCode) === code)
  if (!destinationRows.length) throw new Error(`Destination BOQ ${code} is no longer available.`)
  if (new Set(destinationRows.map((row) => row.sourceItemId ?? 'legacy')).size > 1) {
    throw new Error(`BOQ ${code} identifies multiple imported items. Resource replacement is unavailable for this ambiguous code.`)
  }

  // Cross-sheet PP uses the destination quantity even for exceptional source rows.
  const resources = preserveDestinationCqbi && sourceSheetId !== sheetId
    ? sourceRows.map(row => ({ ...row, boqQty: null })) : sourceRows
  const plan = planResourceReplacement(resources, destinationRows, code, createRowId, { preserveDestinationCqbi })
  const deletionIntent = plan.removedRowIds.length ? createSheetRowDeletionIntent(sheet, plan.removedRowIds) : undefined
  state.mutateSheet(sheetId, (draft) => {
    const insertionIndex = draft.rows.findIndex((row) => normalizeBoqCode(row.boqCode) === code)
    draft.rows = draft.rows.filter((row) => normalizeBoqCode(row.boqCode) !== code)
    draft.rows.splice(insertionIndex, 0, ...plan.rows)
  }, deletionIntent, plan.removedRowIds.length ? plan.removedRowIds : undefined)
  await store.getState().flushProject(projectId)
  return { status: 'saved', copiedCount: plan.rows.length }
}
