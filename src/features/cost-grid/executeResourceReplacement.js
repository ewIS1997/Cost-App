import { createId, normalizeBoqCode } from '../../domain/normalization.js'
import { planResourceReplacement } from '../../domain/resourceCopy.js'
import { createSheetRowDeletionIntent } from '../../database/repositories.js'

/** Flush, validate the current destination, replace its resources, and await persistence. */
export async function executeResourceReplacement({
  store,
  sheetId,
  projectId,
  destinationCode,
  sourceRows,
  preserveDestinationCqbi = false,
  isCurrent = () => true,
  createRowId = createId,
}) {
  const beforeFlush = store.getState()
  if (beforeFlush.project?.id !== projectId || !beforeFlush.sheets.some((sheet) => sheet.id === sheetId)) {
    throw new Error('The worksheet is no longer available.')
  }
  await beforeFlush.flushProject(projectId)

  const state = store.getState()
  if (!isCurrent() || state.project?.id !== projectId || state.activeSheetId !== sheetId) return { status: 'cancelled' }
  const sheet = state.sheets.find((item) => item.id === sheetId)
  if (!sheet) return { status: 'cancelled' }
  const code = normalizeBoqCode(destinationCode)
  const destinationRows = sheet.data.rows.filter((row) => normalizeBoqCode(row.boqCode) === code)
  if (!destinationRows.length) throw new Error(`Destination BOQ ${code} is no longer available.`)
  if (new Set(destinationRows.map((row) => row.sourceItemId ?? 'legacy')).size > 1) {
    throw new Error(`BOQ ${code} identifies multiple imported items. Resource replacement is unavailable for this ambiguous code.`)
  }

  const plan = planResourceReplacement(sourceRows, destinationRows, code, createRowId, { preserveDestinationCqbi })
  const deletionIntent = plan.removedRowIds.length ? createSheetRowDeletionIntent(sheet, plan.removedRowIds) : undefined
  state.mutateSheet(sheetId, (draft) => {
    const insertionIndex = draft.rows.findIndex((row) => normalizeBoqCode(row.boqCode) === code)
    draft.rows = draft.rows.filter((row) => normalizeBoqCode(row.boqCode) !== code)
    draft.rows.splice(insertionIndex, 0, ...plan.rows)
  }, deletionIntent, plan.removedRowIds.length ? plan.removedRowIds : undefined)
  await store.getState().flushProject(projectId)
  return { status: 'saved', copiedCount: plan.rows.length }
}
