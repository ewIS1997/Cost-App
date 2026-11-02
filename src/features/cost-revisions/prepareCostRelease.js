import { loadCostState, commitCostRevision } from '../../database/costRevisionRepository.js'
import { summarizeCostSnapshot } from '../../domain/costRevisions.js'
import { inspectBoqPricedExport, buildBoqPricedWorkbook } from '../upload-boq/boqPricedExport.js'
import { planBoqPricing } from '../upload-boq/boqPricing.js'
import { createId } from '../../domain/normalization.js'

export async function prepareCostRelease(projectId) {
  const captured = await loadCostState(projectId)
  const attachments = captured.snapshot.attachments
  const workbooks = captured.workbooks
  const snapshot = structuredClone(captured.snapshot)
  const summary = summarizeCostSnapshot(snapshot)
  const warnings = []
  if (summary.incompleteCount) warnings.push({ code: 'incomplete-lines', message: `${summary.incompleteCount} cost line(s) have incomplete inputs.` })
  const artifacts = []
  const assets = [...captured.assets]

  for (const { metadata, blob } of workbooks) {
    const sourceSheet = snapshot.sheets.find((sheet) => sheet.id === metadata.sheetId)
    if (!sourceSheet) throw new Error(`Original BOQ worksheet ${metadata.sheetId} is unavailable.`)
    const exportSnapshot = { project: captured.project, sheets: snapshot.sheets, metadata, blob }
    const pricing = planBoqPricing(exportSnapshot)
    let assetId = null, status = 'unavailable', reason = ''
    let checked = null
    try {
      checked = await inspectBoqPricedExport(blob, metadata, pricing)
      if (checked.readyCount > 0) {
        const built = await buildBoqPricedWorkbook(blob, metadata, pricing)
        const issuedBlob = new Blob([built.buffer], { type: built.mimeType })
        if (!issuedBlob.size || !Number.isFinite(issuedBlob.size)) throw new Error('The generated priced workbook is empty or invalid.')
        assetId = createId()
        assets.push({ id: assetId, revisionId: null, projectId, kind: 'priced-boq', blob: issuedBlob })
        status = checked.partial ? 'partial' : 'complete'
      } else {
        reason = 'No safely priced items were available for this original BOQ; no issued workbook was created.'
      }
    } catch (error) {
      reason = `A priced workbook could not be safely prepared: ${error instanceof Error ? error.message : String(error)}`
    }
    if (status === 'unavailable') {
      if (!reason) reason = 'No safely priced items were available for this original BOQ; no issued workbook was created.'
      warnings.push({ code: 'no-priced-boq', sheetId: metadata.sheetId, message: `${metadata.fileName}: ${reason}` })
    } else {
      if (checked.partial) warnings.push({ code: 'partial-priced-boq', sheetId: metadata.sheetId, message: `${metadata.fileName}: ${checked.readyCount} of ${checked.entries.length} item(s) will be included.` })
      if (checked.overwrites.length) warnings.push({ code: 'boq-overwrites', sheetId: metadata.sheetId, message: `${metadata.fileName}: ${checked.overwrites.length} existing mapped cell value(s) will be overwritten.` })
      if (checked.unmapped.length) warnings.push({ code: 'boq-unmapped-fields', sheetId: metadata.sheetId, message: `${metadata.fileName}: ${checked.unmapped.join(', ')} field(s) have no export destination.` })
    }
    artifacts.push({ sheetId: metadata.sheetId, fileName: metadata.fileName, assetId, status, reason,
      readyCount: checked?.readyCount ?? 0, pricedCount: checked?.pricedCount ?? 0,
      conflictCount: checked?.conflictCount ?? 0, missingReferenceCount: checked?.missingReferenceCount ?? 0,
      overwrites: checked?.overwrites ?? [], unmapped: checked?.unmapped ?? [] })
  }

  // Reuse the exact original workbook metadata and staged blobs captured before parsing.
  for (const workbook of snapshot.boqWorkbooks) {
    const match = artifacts.find((item) => item.sheetId === workbook.metadata.sheetId)
    workbook.issuedAssetId = match?.assetId ?? null
  }
  snapshot.attachments = attachments
  return {
    project: captured.project,
    snapshot,
    summary,
    warnings,
    artifacts,
    assets,
    confirm: async ({ note, acknowledgeWarnings = false, origin = 'user' }) => {
      if (warnings.length && !acknowledgeWarnings) throw new Error('Review and acknowledge the release warnings before continuing.')
      const committedSnapshot = { snapshot, assets, summary }
      return commitCostRevision({ projectId, expectedProject: captured.project, expectedSnapshot: committedSnapshot, note, origin, warnings, artifacts, extraAssets: [] })
    },
  }
}

const baselineAttempts = new Map()
export async function ensureLegacyCostBaseline(projectId) {
  if (baselineAttempts.has(projectId)) return baselineAttempts.get(projectId)
  const operation = (async () => {
    const { project } = await loadCostState(projectId)
    if (!project.legacyBaselinePending) return null
    const preview = await prepareCostRelease(projectId)
    return preview.confirm({ note: 'Created from existing project', acknowledgeWarnings: true, origin: 'existing-project-baseline' })
  })()
  baselineAttempts.set(projectId, operation)
  try { return await operation }
  finally { baselineAttempts.delete(projectId) }
}

export function validateReleasePreview(preview) {
  if (!preview?.snapshot || !preview?.summary) throw new Error('Release preview is incomplete.')
  return preview
}
