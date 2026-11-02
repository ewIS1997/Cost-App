import { EXCEL_IMPORT_LIMIT } from './constants.js'
import { BOQ_COLUMN_FIELDS, normalizeBoqMapping } from '../features/upload-boq/boqWorkbookParse.js'

export async function encodeBoqWorkbook(metadata, blobRecord) {
  if (!metadata || !blobRecord?.blob || blobRecord.workbookId !== metadata.workbookId || blobRecord.projectId !== metadata.projectId) throw new Error('Original BOQ backup data is incomplete or has mismatched ownership.')
  if (blobRecord.blob.size > EXCEL_IMPORT_LIMIT) throw new Error('Original BOQ workbook exceeds the backup size limit.')
  const bytes = new Uint8Array(await blobRecord.blob.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return { metadata: structuredClone(metadata), data: btoa(binary) }
}

export function decodeBoqWorkbook(value) {
  if (typeof value?.data !== 'string' || !value.metadata) throw new Error('Original BOQ workbook backup data is missing.')
  let binary
  try { binary = atob(value.data) } catch { throw new Error('Original BOQ workbook backup data is not valid base64.') }
  if (binary.length > EXCEL_IMPORT_LIMIT) throw new Error('Original BOQ workbook exceeds the 25 MiB upload limit.')
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return { metadata: structuredClone(value.metadata), blobRecord: { workbookId: value.metadata.workbookId, projectId: value.metadata.projectId, blob: new Blob([bytes], { type: value.metadata.mimeType }) } }
}

export function validateBoqWorkbookMetadata(metadata, projectId) {
  const errors = []
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return ['Original BOQ metadata is malformed.']
  if (metadata.projectId !== projectId || typeof metadata.workbookId !== 'string' || !metadata.workbookId) errors.push('Original BOQ backup ownership is invalid.')
  if (typeof metadata.fileName !== 'string' || !metadata.fileName.toLowerCase().endsWith('.xlsx')) errors.push('Original BOQ filename is invalid.')
  if (!Array.isArray(metadata.sheetNames) || !metadata.sheetNames.length || metadata.sheetNames[metadata.selectedSheetIndex] !== metadata.selectedSheetName) errors.push('Original BOQ worksheet selection is invalid.')
  if (!Number.isInteger(metadata.selectedSheetIndex) || metadata.selectedSheetIndex < 0 || metadata.selectedSheetIndex >= (metadata.sheetNames?.length ?? 0) || metadata.sheetNames.some((name) => typeof name !== 'string' || !name)) errors.push('Original BOQ worksheet order is invalid.')
  if (typeof metadata.mimeType !== 'string' || !metadata.mimeType.includes('spreadsheetml')) errors.push('Original BOQ MIME type is invalid.')
  if (!Number.isFinite(Date.parse(metadata.importedAt))) errors.push('Original BOQ import timestamp is invalid.')
  const columns = metadata.columns
  if (!columns || Object.keys(columns).length !== BOQ_COLUMN_FIELDS.length || BOQ_COLUMN_FIELDS.some(({ key }) => !Object.hasOwn(columns, key))) errors.push('Original BOQ column mapping shape is invalid.')
  else {
    try {
      const normalized = normalizeBoqMapping(columns)
      if (Object.entries(columns).some(([key, value]) => value !== normalized[key])) errors.push('Original BOQ column mappings are not normalized.')
    } catch (error) {
      errors.push(`Original BOQ column mapping is invalid: ${error.message}`)
    }
  }
  if (!Number.isInteger(metadata.firstRow) || !Number.isInteger(metadata.lastRow) || metadata.firstRow < 1 || metadata.lastRow < metadata.firstRow || metadata.lastRow - metadata.firstRow >= 10000) errors.push('Original BOQ row range is invalid.')
  if (!Array.isArray(metadata.references) || !metadata.references.length) errors.push('Original BOQ source references are missing.')
  else {
    const ids = new Set(), locations = new Set()
    for (const reference of metadata.references) {
      const location = `${reference.worksheetIndex}:${reference.excelRow}`
      if (reference.workbookId !== metadata.workbookId || typeof reference.sourceItemId !== 'string' || !reference.sourceItemId || reference.sourceItemId.length > 160 || ids.has(reference.sourceItemId) || locations.has(location) || !Number.isInteger(reference.excelRow) || reference.excelRow < metadata.firstRow || reference.excelRow > metadata.lastRow || !Number.isInteger(reference.worksheetIndex) || metadata.sheetNames?.[reference.worksheetIndex] !== reference.worksheetName || typeof reference.originalCode !== 'string' || typeof reference.originalCodeCellText !== 'string' || !Number.isFinite(reference.importBoqQty)) errors.push('Original BOQ source references are invalid or duplicated.')
      ids.add(reference.sourceItemId); locations.add(location)
    }
  }
  return errors
}

export function validateBoqWorkbookBackup(value, projectId) {
  if (!value || typeof value !== 'object' || !value.metadata || typeof value.data !== 'string') return ['Original BOQ backup record is malformed.']
  const errors = validateBoqWorkbookMetadata(value.metadata, projectId)
  if (value.data.length > Math.ceil(EXCEL_IMPORT_LIMIT * 4 / 3) + 8 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.data)) errors.push('Original BOQ workbook data is invalid or too large.')
  return errors
}
