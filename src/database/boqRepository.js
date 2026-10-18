import { database } from './database.js'
import { createId } from '../domain/normalization.js'
import { validateProject, validateWorksheet } from '../domain/validation.js'
import { validatePricingFactor } from '../features/upload-boq/boqPricing.js'
import { BOQ_COLUMN_FIELDS, normalizeBoqMapping } from '../features/upload-boq/boqWorkbookParse.js'

const populated = (row) => Boolean(row?.boqCode || row?.resource || row?.sourceItemId || row?.cqbi !== null || row?.cr !== null || row?.rate !== null || row?.override !== null || row?.boqQty !== null || row?.remark)

export function isProjectPristineForBoqImport(project, sheets) {
  if (!project || !Array.isArray(sheets) || !sheets.length || project.unassignedItems?.length) return false
  return sheets.every((sheet) => !sheet.data.rows.some(populated)
    && !Object.keys(sheet.data.reportDescriptions ?? {}).length
    && !Object.keys(sheet.data.reportRemarks ?? {}).length
    && !Object.keys(sheet.data.reportItemText ?? {}).length)
}

export async function loadBoqWorkbookMetadata(projectId) {
  const project = await database.projects.get(projectId)
  if (!project) return null
  return (await database.boqWorkbooks.get(projectId)) ?? null
}

export async function loadBoqWorkbookBlob(projectId) {
  const metadata = await loadBoqWorkbookMetadata(projectId)
  if (!metadata) return null
  const record = await database.boqWorkbookBlobs.get(metadata.workbookId)
  if (!record || record.projectId !== projectId || record.workbookId !== metadata.workbookId || !(record.blob instanceof Blob)) throw new Error('The saved original BOQ workbook is unavailable or corrupt.')
  return record.blob
}

export async function loadBoqExportSnapshot(projectId) {
  return database.transaction('r', database.projects, database.sheets, database.boqWorkbooks, database.boqWorkbookBlobs, async () => {
    const [project, sheets, metadata] = await Promise.all([
      database.projects.get(projectId),
      database.sheets.where('projectId').equals(projectId).toArray(),
      database.boqWorkbooks.get(projectId),
    ])
    if (!project || !metadata) throw new Error('The linked project or original BOQ is unavailable.')
    const blobRecord = await database.boqWorkbookBlobs.get(metadata.workbookId)
    if (!blobRecord || blobRecord.projectId !== projectId || blobRecord.workbookId !== metadata.workbookId || !(blobRecord.blob instanceof Blob)) throw new Error('The saved original BOQ workbook is unavailable or corrupt.')
    return { project, sheets: sheets.sort((a, b) => a.position - b.position), metadata, blob: blobRecord.blob }
  })
}

export async function savePricingFactor(projectId, value) {
  const pricingFactor = validatePricingFactor(value)
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('The project no longer exists.')
    const updated = { ...project, pricingFactor, updatedAt: new Date().toISOString() }
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    const errors = validateProject(updated, sheets)
    if (errors.length) throw new Error(errors[0])
    await database.projects.put(updated)
    return updated
  })
}

export async function commitOriginalBoqImport({ projectId, expectedSheetId, expectedProjectUpdatedAt, expectedSheetUpdatedAt, candidateSheet, metadata, blob }) {
  if (!(blob instanceof Blob) || !metadata || metadata.projectId !== projectId || !candidateSheet) throw new Error('The prepared BOQ import is incomplete.')
  if (!metadata.workbookId || metadata.sheetNames?.[metadata.selectedSheetIndex] !== metadata.selectedSheetName || !Array.isArray(metadata.references) || !metadata.references.length) throw new Error('The workbook selection or source references are invalid.')
  try {
    if (!metadata.columns || Object.keys(metadata.columns).length !== BOQ_COLUMN_FIELDS.length || BOQ_COLUMN_FIELDS.some(({ key }) => !Object.hasOwn(metadata.columns, key)) || Object.values(metadata.columns).some((column) => column !== null && (typeof column !== 'string' || column !== column.trim().toUpperCase()))) throw new Error('Invalid mapping shape.')
    normalizeBoqMapping(metadata.columns)
  } catch (error) { throw new Error(`The manual workbook column mapping is invalid: ${error.message}`, { cause: error }) }
  const referenceIds = new Set(), referenceLocations = new Set()
  for (const reference of metadata.references) {
    const location = `${reference.worksheetIndex}:${reference.excelRow}`
    if (reference.workbookId !== metadata.workbookId || !reference.sourceItemId || referenceIds.has(reference.sourceItemId) || referenceLocations.has(location) || reference.worksheetIndex !== metadata.selectedSheetIndex || reference.worksheetName !== metadata.selectedSheetName || !Number.isInteger(reference.excelRow) || reference.excelRow < metadata.firstRow || reference.excelRow > metadata.lastRow || !Number.isFinite(reference.importBoqQty)) throw new Error('The workbook source references are ambiguous or inconsistent.')
    referenceIds.add(reference.sourceItemId); referenceLocations.add(location)
  }
  const candidateSourceIds = new Set(candidateSheet.data.rows.map((row) => row.sourceItemId).filter(Boolean))
  if (candidateSourceIds.size !== metadata.references.length || metadata.references.some((reference) => !candidateSourceIds.has(reference.sourceItemId))) throw new Error('Imported rows and source references do not match.')
  return database.transaction('rw', database.projects, database.sheets, database.boqWorkbooks, database.boqWorkbookBlobs, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('The project no longer exists.')
    if (await database.boqWorkbooks.get(projectId)) throw new Error('An original BOQ has already been uploaded for this project.')
    const sheets = (await database.sheets.where('projectId').equals(projectId).toArray()).sort((a, b) => a.position - b.position)
    if (!isProjectPristineForBoqImport(project, sheets)) throw new Error('Upload BOQ is available only for an empty project, and only once.')
    const target = sheets.find((sheet) => sheet.id === expectedSheetId)
    if (!target || project.activeSheetId !== expectedSheetId) throw new Error('The active worksheet changed during import. Reopen Upload BOQ and try again.')
    if ((expectedProjectUpdatedAt && project.updatedAt !== expectedProjectUpdatedAt) || (expectedSheetUpdatedAt && target.updatedAt !== expectedSheetUpdatedAt)) throw new Error('The project changed during import. Reopen Upload BOQ and review the preview again.')
    if (candidateSheet.id !== target.id || candidateSheet.projectId !== projectId) throw new Error('The prepared worksheet no longer matches the active project.')
    const finalSheets = sheets.map((sheet) => sheet.id === target.id ? candidateSheet : sheet)
    const finalProject = { ...project, pricingFactor: project.pricingFactor ?? 1, updatedAt: new Date().toISOString() }
    const errors = [...validateWorksheet(candidateSheet.data), ...validateProject(finalProject, finalSheets)]
    if (errors.length) throw new Error(`BOQ import validation failed: ${errors.join(' ')}`)
    if (await database.boqWorkbookBlobs.get(metadata.workbookId)) throw new Error('This workbook ID is already in use.')
    const savedMetadata = { ...metadata, projectId, workbookId: metadata.workbookId || createId() }
    if (!savedMetadata.references?.length || savedMetadata.references.some((reference) => reference.workbookId !== savedMetadata.workbookId)) throw new Error('The prepared BOQ references do not match the workbook.')
    await database.sheets.put(candidateSheet)
    await database.boqWorkbooks.add(savedMetadata)
    await database.boqWorkbookBlobs.add({ workbookId: savedMetadata.workbookId, projectId, blob })
    await database.projects.put(finalProject)
    return savedMetadata
  })
}
