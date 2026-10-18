import { database } from './database.js'
import { createId } from '../domain/normalization.js'
import { collectRfiImageIds, createEmptyRfiDocument, duplicateRfiRowValue, validateRfiDocument, RFI_IMAGE_MAX_BYTES } from '../domain/rfiDocument.js'

const now = () => new Date().toISOString()
const assertValid = (errors) => { if (errors.length) throw new Error(`RFI validation failed: ${errors.join(' ')}`) }
const activeFlushers = new Map()

export function registerRfiFlusher(projectId, flush) {
  const registration = Symbol(projectId)
  const registrations = activeFlushers.get(projectId) ?? new Map()
  registrations.set(registration, flush)
  activeFlushers.set(projectId, registrations)
  return () => {
    registrations.delete(registration)
    if (!registrations.size) activeFlushers.delete(projectId)
  }
}

export async function flushRfiProject(projectId) {
  const registrations = [...(activeFlushers.get(projectId)?.values() ?? [])]
  for (const flush of registrations) await flush()
}

export async function flushAllRfiProjects() {
  for (const projectId of activeFlushers.keys()) await flushRfiProject(projectId)
}

export async function loadRfiDocument(projectId) {
  const project = await database.projects.get(projectId)
  if (!project) throw new Error('Project not found.')
  return (await database.rfiDocuments.get(projectId)) ?? createEmptyRfiDocument(projectId)
}

export async function getRfiImage(imageId, projectId) {
  const record = await database.rfiImageBlobs.get(imageId)
  if (!record || record.projectId !== projectId) return null
  return record
}

export async function listRfiImageMetadata(projectId) {
  return database.rfiImageBlobs.where('projectId').equals(projectId).toArray().then((records) => records.map((record) => { const metadata = { ...record }; delete metadata.blob; return metadata }))
}

function validateBlob(blob, projectId) {
  if (!blob || typeof Blob === 'undefined' || !(blob.blob instanceof Blob) || blob.projectId !== projectId
    || !['image/png', 'image/jpeg', 'image/webp'].includes(blob.mimeType) || blob.blob.type !== blob.mimeType
    || blob.blob.size > RFI_IMAGE_MAX_BYTES || !Number.isInteger(blob.width) || blob.width < 1 || !Number.isInteger(blob.height) || blob.height < 1) {
    throw new Error('RFI image data is invalid or exceeds the 8 MB prepared image limit.')
  }
}

export async function commitRfiDocument({ projectId, expectedRevision, document, newBlobs = [], removedImageIds = [] }) {
  assertValid(validateRfiDocument(document, projectId))
  if (!Number.isInteger(expectedRevision) || document.revision !== expectedRevision) throw new Error('The RFI draft revision does not match its loaded revision.')
  for (const blob of newBlobs) validateBlob(blob, projectId)
  if (new Set(newBlobs.map((blob) => blob.id)).size !== newBlobs.length) throw new Error('RFI image IDs must be unique.')
  const saved = await database.transaction('rw', database.projects, database.rfiDocuments, database.rfiImageBlobs, async () => {
    if (!await database.projects.get(projectId)) throw new Error('The project no longer exists.')
    const current = await database.rfiDocuments.get(projectId)
    const revision = current?.revision ?? 0
    if (revision !== expectedRevision) return { conflict: true, document: current ?? createEmptyRfiDocument(projectId) }
    const newIds = new Set(newBlobs.map((blob) => blob.id))
    for (const id of collectRfiImageIds(document)) {
      const existing = newIds.has(id) ? null : await database.rfiImageBlobs.get(id)
      if (!newIds.has(id) && (!existing || existing.projectId !== projectId)) throw new Error('The RFI document references an unavailable image.')
    }
    for (const blob of newBlobs) {
      const existing = await database.rfiImageBlobs.get(blob.id)
      if (existing && existing.projectId !== projectId) throw new Error('An RFI image ID is already owned by another project.')
      await database.rfiImageBlobs.put({ ...blob, createdAt: blob.createdAt ?? now() })
    }
    const committed = { ...structuredClone(document), revision: revision + 1, updatedAt: now() }
    await database.rfiDocuments.put(committed)
    const referenced = new Set(collectRfiImageIds(committed))
    const candidates = new Set([...removedImageIds, ...(await database.rfiImageBlobs.where('projectId').equals(projectId).primaryKeys())])
    for (const id of candidates) if (!referenced.has(id)) {
      const image = await database.rfiImageBlobs.get(id)
      if (image?.projectId === projectId) await database.rfiImageBlobs.delete(id)
    }
    return { conflict: false, document: committed }
  })
  if (saved.conflict) return saved
  return saved
}

export async function duplicateRfiRow({ projectId, expectedRevision, document, rowId, sheetId = document?.sheets?.[0]?.id }) {
  if (!Number.isInteger(expectedRevision) || document?.revision !== expectedRevision) throw new Error('The RFI draft revision does not match its loaded revision.')
  const sheet = document.sheets?.find((item) => item.id === sheetId)
  if (!sheet) throw new Error('The selected RFI sheet no longer exists.')
  const source = sheet.rows.find((row) => row.id === rowId)
  if (!source) throw new Error('The RFI row to duplicate no longer exists.')
  const imageIds = source ? (source.cells.inquiry?.blocks ?? []).filter((block) => block.type === 'image').map((block) => block.imageId) : []
  return database.transaction('rw', database.projects, database.rfiDocuments, database.rfiImageBlobs, async () => {
    if (!await database.projects.get(projectId)) throw new Error('The project no longer exists.')
    const current = await database.rfiDocuments.get(projectId)
    if ((current?.revision ?? 0) !== expectedRevision) return { conflict: true, document: current }
    const { document: copy, row } = duplicateRfiRowValue(sheet, rowId)
    const idMap = new Map(imageIds.map((id) => [id, createId()]))
    const copied = structuredClone(row)
    for (const cell of Object.values(copied.cells)) for (const block of cell.blocks) if (block.type === 'image') {
      const image = await database.rfiImageBlobs.get(block.imageId)
      if (!image || image.projectId !== projectId) throw new Error('An image used by this RFI row is unavailable.')
      const id = idMap.get(block.imageId)
      await database.rfiImageBlobs.add({ ...image, id, createdAt: now() })
      block.imageId = id
      block.annotations = block.annotations.map((annotation) => ({ ...annotation, id: createId() }))
    }
    const rows = [...copy.rows]; rows[row.position] = copied
    const next = { ...document, sheets: document.sheets.map((item) => item.id === sheetId ? { ...copy, rows: rows.map((value, position) => ({ ...value, position })) } : item) }
    assertValid(validateRfiDocument(next, projectId))
    const committed = { ...next, revision: expectedRevision + 1, updatedAt: now() }
    await database.rfiDocuments.put(committed)
    return { conflict: false, document: committed }
  })
}

export async function deleteRfiProjectData(projectId) {
  await database.transaction('rw', database.rfiDocuments, database.rfiImageBlobs, async () => {
    await database.rfiDocuments.delete(projectId)
    await database.rfiImageBlobs.where('projectId').equals(projectId).delete()
  })
}

export async function clearAllRfiData() {
  await database.transaction('rw', database.rfiDocuments, database.rfiImageBlobs, async () => {
    await database.rfiDocuments.clear()
    await database.rfiImageBlobs.clear()
  })
}
