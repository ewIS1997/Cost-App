import { REMARK_LIMIT } from '../../domain/constants.js'
import { writingPreferences } from '../../domain/writingPreferences.js'
import { normalizeReportRemark } from '../../domain/reportRemarks.js'
import { discardRemarkLearningEvent, finishRemarkLearningEvent, renewRemarkLearningEventLease, settleTargetRemarkLearningEvents, stageRemarkLearningEvent } from '../../database/repositories.js'

// One in-flight save per Reports Remark target. Navigation guards, print and
// Save can all fire together; they must share the same commit and learning.
const inFlight = new Map()

/**
 * Persist one Reports Remark and learn its words exactly once.
 * Returns { changed, saved, learned, learningError? }.
 * - changed false: the normalized text matched the previous text.
 * - saved true: the worksheet transaction committed.
 * - learningError set: the remark is saved but word/phrase learning will retry.
 * - a thrown error with `remarkSaved` false: nothing persisted, retry the draft.
 */
export function saveReportsRemarkWithLearning(options) {
  const key = options.sourceItemId
    ? `${options.sheetId}:import:${options.sourceItemId}`
    : `${options.sheetId}:${options.boqCode}`
  const pending = inFlight.get(key)
  if (pending) return pending
  const run = runSave(options).finally(() => { if (inFlight.get(key) === run) inFlight.delete(key) })
  inFlight.set(key, run)
  return run
}

async function runSave({ projectId, sheetId, boqCode, sourceItemId, previousText, nextText, validateTarget, mutateSheet, flushProject }) {
  const text = normalizeReportRemark(nextText)
  const previous = normalizeReportRemark(previousText)
  if (text.length > REMARK_LIMIT) throw new Error(`Remark must be ${REMARK_LIMIT} characters or fewer.`)
  if (text === previous) return { changed: false, saved: false, learned: false }
  if (validateTarget?.() === false) throw new Error('The Reports Remark item is no longer available. Refresh the report and try again.')
  if (!writingPreferences().learning) {
    mutateSheet()
    await flushProject(projectId)
    return { changed: true, saved: true, learned: false }
  }
  // Resolve any earlier pending event for this target before a different text
  // replaces it, so a persisted earlier remark still learns exactly once.
  await settleTargetRemarkLearningEvents({ sheetId, boqCode, sourceItemId, nextText: text })
  const eventId = await stageRemarkLearningEvent({ projectId, sheetId, boqCode, sourceItemId, previousText: previous, text })
  try {
    // Re-check stable identity immediately before the mutation.
    if (validateTarget?.() === false) throw new Error('The Reports Remark item is no longer available. Refresh the report and try again.')
    mutateSheet()
  } catch (error) {
    // No worksheet write was scheduled, so the event must never teach words.
    await discardRemarkLearningEvent(eventId).catch(() => {})
    throw error
  }
  try {
    await renewRemarkLearningEventLease(eventId)
    await flushProject(projectId)
  } catch (error) {
    // The worksheet may still persist through the save coordinator's retry.
    // Keep the event and its lease so a later history load can recover it.
    await renewRemarkLearningEventLease(eventId).catch(() => {})
    throw error
  }
  try {
    const { applied } = await finishRemarkLearningEvent(eventId)
    if (applied && typeof window !== 'undefined') window.dispatchEvent(new Event('smart-writing-history-updated'))
    return { changed: true, saved: true, learned: applied }
  } catch (learningError) {
    // The remark is already persisted; keep the event for the next history load.
    return { changed: true, saved: true, learned: false, learningError }
  }
}
