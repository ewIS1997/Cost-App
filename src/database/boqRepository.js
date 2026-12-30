import { database } from './database.js'
import { createBlankWorksheet, normalizeBoqCode } from '../domain/normalization.js'
import { validateProject, validateWorksheet } from '../domain/validation.js'
import { validatePricingFactor } from '../features/upload-boq/boqPricing.js'
import { BOQ_COLUMN_FIELDS, normalizeBoqMapping } from '../features/upload-boq/boqWorkbookParse.js'
import { isWorksheetRowPopulated } from '../domain/worksheetRowContent.js'
import { assertCostDraft } from '../domain/costRevisions.js'
import { availableBoqItemKeys } from '../domain/boqCategories.js'

export function isSheetPristineForBoqImport(project, sheet) {
  return Boolean(project && sheet && !sheet.data.rows.some(isWorksheetRowPopulated)
    && !Object.keys(sheet.data.reportDescriptions ?? {}).length
    && !Object.keys(sheet.data.reportRemarks ?? {}).length
    && !Object.keys(sheet.data.reportItemText ?? {}).length)
}

// Retained for validating legacy callers/backups; new imports are worksheet-scoped.
export function isProjectPristineForBoqImport(project, sheets) {
  return Boolean(project && Array.isArray(sheets) && sheets.length && !project.unassignedItems?.length
    && sheets.every((sheet) => isSheetPristineForBoqImport(project, sheet)))
}

export async function loadBoqWorkbookMetadata(projectId, sheetId) {
  if (sheetId) {
    const metadata = await database.boqSheetWorkbooks.get(sheetId)
    return metadata?.projectId === projectId ? metadata : null
  }
  const records = await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
  if (records.length > 1) throw new Error('Choose a worksheet to view its original BOQ.')
  return records[0] ?? null
}

export async function listBoqWorkbookMetadata(projectId) {
  return database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
}

export async function sheetHasImageAttachments(sheetId) {
  return (await database.attachments.where('sheetId').equals(sheetId).count()) > 0
}

export async function loadBoqWorkbookBlob(projectId, sheetId) {
  const metadata = await loadBoqWorkbookMetadata(projectId, sheetId)
  if (!metadata) return null
  const record = await database.boqWorkbookBlobs.get(metadata.workbookId)
  if (!record || record.projectId !== projectId || record.workbookId !== metadata.workbookId || !(record.blob instanceof Blob)) throw new Error('The saved original BOQ workbook is unavailable or corrupt.')
  return record.blob
}

export async function loadBoqExportSnapshot(projectId, sheetId) {
  return database.transaction('r', database.projects, database.sheets, database.boqSheetWorkbooks, database.boqWorkbookBlobs, async () => {
    const [project, sheets, metadata] = await Promise.all([
      database.projects.get(projectId), database.sheets.where('projectId').equals(projectId).toArray(), database.boqSheetWorkbooks.get(sheetId),
    ])
    if (!project || !metadata || metadata.projectId !== projectId) throw new Error('The linked project or original BOQ is unavailable.')
    const blobRecord = await database.boqWorkbookBlobs.get(metadata.workbookId)
    if (!blobRecord || blobRecord.projectId !== projectId || !(blobRecord.blob instanceof Blob)) throw new Error('The saved original BOQ workbook is unavailable or corrupt.')
    return { project, sheets: sheets.sort((a, b) => a.position - b.position), metadata, blob: blobRecord.blob }
  })
}

export async function savePricingFactor(projectId, value) {
  const pricingFactor = validatePricingFactor(value)
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('The project no longer exists.')
    assertCostDraft(project)
    const updated = { ...project, pricingFactor, updatedAt: new Date().toISOString() }
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    const errors = validateProject(updated, sheets)
    if (errors.length) throw new Error(errors[0])
    await database.projects.put(updated)
    return updated
  })
}

function validateImportMetadata(projectId, sheetId, candidateSheet, metadata, blob) {
  if (!(blob instanceof Blob) || !metadata || metadata.projectId !== projectId || !candidateSheet) throw new Error('The prepared BOQ import is incomplete.')
  if (!metadata.workbookId || metadata.sheetNames?.[metadata.selectedSheetIndex] !== metadata.selectedSheetName || !Array.isArray(metadata.references) || !metadata.references.length) throw new Error('The workbook selection or source references are invalid.')
  if (!metadata.columns || Object.keys(metadata.columns).length !== BOQ_COLUMN_FIELDS.length || BOQ_COLUMN_FIELDS.some(({ key }) => !Object.hasOwn(metadata.columns, key)) || Object.values(metadata.columns).some((column) => column !== null && (typeof column !== 'string' || column !== column.trim().toUpperCase()))) throw new Error('The manual workbook column mapping is invalid.')
  try { normalizeBoqMapping(metadata.columns) }
  catch (error) { throw new Error(`The manual workbook column mapping is invalid: ${error.message}`, { cause: error }) }
  const ids = new Set(), locations = new Set()
  for (const reference of metadata.references) {
    const location = `${reference.worksheetIndex}:${reference.excelRow}`
    if (reference.workbookId !== metadata.workbookId || !reference.sourceItemId || ids.has(reference.sourceItemId) || locations.has(location) || reference.worksheetIndex !== metadata.selectedSheetIndex || reference.worksheetName !== metadata.selectedSheetName || !Number.isInteger(reference.excelRow) || reference.excelRow < metadata.firstRow || reference.excelRow > metadata.lastRow || !Number.isFinite(reference.importBoqQty)) throw new Error('The workbook source references are ambiguous or inconsistent.')
    ids.add(reference.sourceItemId); locations.add(location)
  }
  const sourceIds = new Set(candidateSheet.data.rows.map((row) => row.sourceItemId).filter(Boolean))
  if (sourceIds.size !== ids.size || metadata.references.some((reference) => !sourceIds.has(reference.sourceItemId))) throw new Error('Imported rows and source references do not match.')
  if (candidateSheet.id !== sheetId || candidateSheet.projectId !== projectId) throw new Error('The prepared worksheet no longer matches the active project.')
}

function assertNoMovedReferences(project, sheets, metadata, targetSheetId) {
  const ids = new Set(metadata.references.map((reference) => reference.sourceItemId))
  const moved = sheets.some((sheet) => sheet.id !== targetSheetId && sheet.data.rows.some((row) => ids.has(row.sourceItemId)))
    || (project.unassignedItems ?? []).some((item) => ids.has(item.sourceItemId) || (item.rows ?? []).some((row) => ids.has(row.sourceItemId)))
  if (moved) throw new Error('This BOQ has imported items on another worksheet or in Unassigned. Move them back or explicitly delete them before replacing or removing this BOQ.')
}

function assertNoForeignReferences(sheet, workbookRecords, ownedWorkbookId = null) {
  const foreignIds = new Set(workbookRecords.filter((record) => record.workbookId !== ownedWorkbookId)
    .flatMap((record) => record.references.map((reference) => reference.sourceItemId)))
  if (sheet.data.rows.some((row) => foreignIds.has(row.sourceItemId))) {
    throw new Error('This worksheet contains imported items owned by another BOQ. Move those items back before replacing or removing this BOQ.')
  }
}

export async function commitOriginalBoqImport({ projectId, expectedSheetId, expectedProjectUpdatedAt, expectedSheetUpdatedAt, expectedWorkbookId = null, operation = 'upload', candidateSheet, metadata, blob }) {
  validateImportMetadata(projectId, expectedSheetId, candidateSheet, metadata, blob)
  if (!['upload', 'replace'].includes(operation)) throw new Error('Unknown BOQ import operation.')
  const result = await database.transaction('rw', database.projects, database.sheets, database.projectFamilies, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.attachments, database.attachmentBlobs, async () => {
    const project = await database.projects.get(projectId)
    const sheets = (await database.sheets.where('projectId').equals(projectId).toArray()).sort((a, b) => a.position - b.position)
    const target = sheets.find((sheet) => sheet.id === expectedSheetId)
    if (!project || !target || project.activeSheetId !== expectedSheetId) throw new Error('The active worksheet changed during import. Reopen Upload BOQ and try again.')
    assertCostDraft(project)
    const family = await database.projectFamilies.get(project.revisionFamilyId ?? project.id)
    if (family && family.selectedRevisionId !== project.id) throw new Error('This is no longer the selected project revision. Select it again and reopen Upload BOQ.')
    if (target.projectId !== projectId || candidateSheet.projectId !== target.projectId || candidateSheet.id !== target.id) throw new Error('The target worksheet does not belong to the selected project revision.')
    if ((expectedProjectUpdatedAt && project.updatedAt !== expectedProjectUpdatedAt) || (expectedSheetUpdatedAt && target.updatedAt !== expectedSheetUpdatedAt)) throw new Error('The project changed during import. Reopen Upload BOQ and review the preview again.')
    const oldMetadata = await database.boqSheetWorkbooks.get(expectedSheetId)
    if (oldMetadata && oldMetadata.projectId !== projectId) throw new Error('The linked BOQ belongs to a different project.')
    if (operation === 'upload' && oldMetadata) throw new Error('This worksheet already has an original BOQ. Choose Replace BOQ.')
    if (operation === 'replace' && (!oldMetadata || oldMetadata.workbookId !== expectedWorkbookId)) throw new Error('The linked BOQ changed while preparing the replacement. Reopen the upload workflow.')
    if (operation === 'upload' && !isSheetPristineForBoqImport(project, target)) throw new Error('Upload BOQ is available only for an empty worksheet.')
    if (operation === 'upload' && await database.attachments.where('sheetId').equals(target.id).count()) throw new Error('Remove existing worksheet images before uploading an original BOQ.')
    if (oldMetadata) assertNoMovedReferences(project, sheets, oldMetadata, target.id)
    const workbookRecords = await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
    assertNoForeignReferences(target, workbookRecords, oldMetadata?.workbookId)
    const errors = [...validateWorksheet(candidateSheet.data), ...validateProject({ ...project, pricingFactor: project.pricingFactor ?? 1 }, sheets.map((sheet) => sheet.id === target.id ? candidateSheet : sheet))]
    if (errors.length) throw new Error(`BOQ import validation failed: ${errors.join(' ')}`)
    if (await database.boqWorkbookBlobs.get(metadata.workbookId)) throw new Error('This workbook ID is already in use.')
    const savedMetadata = { ...metadata, projectId, sheetId: target.id }
    if (savedMetadata.references.some((reference) => reference.workbookId !== savedMetadata.workbookId)) throw new Error('The prepared BOQ references do not match the workbook.')
    const timestamp = new Date().toISOString()
    if (oldMetadata) {
      const attachments = await database.attachments.where('sheetId').equals(target.id).toArray()
      if (attachments.some((attachment) => attachment.projectId !== projectId || attachment.sheetId !== target.id)) throw new Error('Worksheet images have inconsistent project ownership; replacement was cancelled.')
      const ids = attachments.map((attachment) => attachment.id)
      await database.attachmentBlobs.bulkDelete(ids); await database.attachments.bulkDelete(ids)
      await database.boqWorkbookBlobs.delete(oldMetadata.workbookId)
      await database.boqSheetWorkbooks.delete(target.id)
    }
    await database.sheets.put({ ...candidateSheet, updatedAt: timestamp })
    await database.boqSheetWorkbooks.add(savedMetadata)
    await database.boqWorkbookBlobs.add({ workbookId: savedMetadata.workbookId, projectId, blob })
    await database.projects.put({ ...project, pricingFactor: project.pricingFactor ?? 1, updatedAt: timestamp })
    return savedMetadata
  })
  if (operation === 'replace' && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('boq-attachments-updated', { detail: { sheetId: expectedSheetId } }))
  return result
}

export async function removeOriginalBoq({ projectId, sheetId, expectedWorkbookId, expectedSheetUpdatedAt }) {
  const result = await database.transaction('rw', database.projects, database.sheets, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.attachments, database.attachmentBlobs, async () => {
    const project = await database.projects.get(projectId), sheet = await database.sheets.get(sheetId), metadata = await database.boqSheetWorkbooks.get(sheetId)
    if (!project || !sheet || sheet.projectId !== projectId || !metadata || metadata.workbookId !== expectedWorkbookId) throw new Error('The worksheet or linked BOQ changed. Refresh and try again.')
    assertCostDraft(project)
    if (typeof expectedSheetUpdatedAt !== 'string' || sheet.updatedAt !== expectedSheetUpdatedAt) throw new Error('The worksheet changed since you opened Remove BOQ. Reopen the confirmation and review it again.')
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    assertNoMovedReferences(project, sheets, metadata, sheetId)
    const workbookRecords = await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
    assertNoForeignReferences(sheet, workbookRecords, metadata.workbookId)
    const ids = await database.attachments.where('sheetId').equals(sheetId).primaryKeys()
    await database.attachmentBlobs.bulkDelete(ids); await database.attachments.bulkDelete(ids)
    await database.boqWorkbookBlobs.delete(metadata.workbookId); await database.boqSheetWorkbooks.delete(sheetId)
    const timestamp = new Date().toISOString()
    await database.sheets.put({ ...sheet, data: createBlankWorksheet(), updatedAt: timestamp })
    const remaining = sheets.map((item) => item.id === sheetId ? { ...item, data: { ...item.data, rows: [] } } : item)
    const validKeys = availableBoqItemKeys(remaining, project.unassignedItems ?? [])
    const boqCategoryAssignments = Object.fromEntries(Object.entries(project.boqCategoryAssignments ?? {}).filter(([key]) => validKeys.has(key)))
    await database.projects.put({ ...project, boqCategoryAssignments, updatedAt: timestamp })
    return timestamp
  })
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('boq-attachments-updated', { detail: { sheetId } }))
  return result
}

export { normalizeBoqCode }
