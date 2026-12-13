const BLOB_COLLECTIONS = ['attachmentBlobs', 'rfiImageBlobs', 'boqWorkbookBlobs', 'costRevisionAssets']
const RECORD_KEYS = {
  sheets: ['id'], assemblies: ['id'], attachments: ['id'], attachmentBlobs: ['id'],
  rfiImageBlobs: ['id'], boqSheetWorkbooks: ['sheetId', 'workbookId'],
  boqWorkbookBlobs: ['workbookId'], costRevisions: ['id'], costRevisionAssets: ['id'],
}

function toBase64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return btoa(binary)
}

function fromBase64(value, label) {
  if (typeof value !== 'string' || !value || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`${label} is missing or invalid.`)
  }
  let binary
  try { binary = atob(value) } catch { throw new Error(`${label} is not valid base64.`) }
  return new Uint8Array([...binary].map((character) => character.charCodeAt(0)))
}

export async function encodeDeletedProjectRevisions(entries = []) {
  return Promise.all(entries.map(async (entry) => {
    const records = structuredClone(entry.records)
    for (const collection of BLOB_COLLECTIONS) {
      records[collection] = await Promise.all((records[collection] ?? []).map(async (record) => {
        if (!(record.blob instanceof Blob)) throw new Error(`Deleted revision asset ${record.id} is missing.`)
        const encoded = { ...record, blobData: toBase64(new Uint8Array(await record.blob.arrayBuffer())), blobType: record.blob.type }
        delete encoded.blob
        return encoded
      }))
    }
    return { ...entry, records }
  }))
}

export function decodeDeletedProjectRevisions(entries = []) {
  if (!Array.isArray(entries)) throw new Error('Deleted revisions must be an array.')
  return entries.map((entry) => {
    if (!entry || typeof entry.revisionId !== 'string' || typeof entry.familyId !== 'string' || !entry.project || !entry.records) {
      throw new Error('Deleted revision backup record is malformed.')
    }
    const records = structuredClone(entry.records)
    for (const collection of BLOB_COLLECTIONS) {
      records[collection] = (records[collection] ?? []).map((record) => {
        const bytes = fromBase64(record.blobData, `Deleted revision asset ${record.id}`)
        const decoded = { ...record, blob: new Blob([bytes], { type: record.blobType || 'application/octet-stream' }) }
        delete decoded.blobData
        delete decoded.blobType
        return decoded
      })
    }
    return { ...entry, records }
  })
}

export function validateDeletedProjectRevisionBackups(entries, projects, families) {
  const errors = []
  if (!Array.isArray(entries)) return ['Deleted revisions must be an array.']
  const familyById = new Map(families.map((family) => [family.id, family]))
  const projectIds = new Set(projects.map((project) => project.id))
  const deletedFamilyById = new Map(entries.filter((entry) => entry && typeof entry.revisionId === 'string')
    .map((entry) => [entry.revisionId, entry.familyId]))
  const deletedIds = new Set(), deletedNumbers = new Set()
  for (const entry of entries) {
    const project = entry?.project, records = entry?.records
    const numberKey = `${entry?.familyId}\u0000${entry?.revisionNumber}`
    if (!entry || typeof entry.revisionId !== 'string' || !entry.revisionId || deletedIds.has(entry.revisionId)
      || typeof entry.familyId !== 'string' || !Number.isInteger(entry.revisionNumber) || entry.revisionNumber < 0
      || !Number.isFinite(Date.parse(entry.deletedAt)) || !project || project.id !== entry.revisionId
      || (project.revisionFamilyId ?? project.id) !== entry.familyId || project.projectRevisionNumber !== entry.revisionNumber
      || !familyById.has(entry.familyId) || !projectIds.has(familyById.get(entry.familyId)?.selectedRevisionId)
      || projectIds.has(entry.revisionId) || deletedNumbers.has(numberKey) || !records) {
      errors.push('Deleted revision backup metadata or family ownership is invalid.')
      continue
    }
    deletedIds.add(entry.revisionId); deletedNumbers.add(numberKey)
    if (entry.wasSelected && !projects.some((live) => live.id === entry.selectedSurvivorId && (live.revisionFamilyId ?? live.id) === entry.familyId)
      && deletedFamilyById.get(entry.selectedSurvivorId) !== entry.familyId) errors.push(`Deleted revision ${entry.revisionId} has an invalid selected survivor.`)
    for (const collection of Object.keys(RECORD_KEYS)) {
      if (!Array.isArray(records[collection])) errors.push(`Deleted revision ${entry.revisionId} has an invalid ${collection} collection.`)
      else {
        const keys = new Set()
        for (const record of records[collection]) {
          const [primaryKey, uniqueKey] = RECORD_KEYS[collection]
          const id = record?.[primaryKey]
          const key = `${collection}\u0000${id}`
          if (!record || record.projectId !== entry.revisionId || typeof id !== 'string' || !id || keys.has(key)
            || (uniqueKey && (typeof record[uniqueKey] !== 'string' || !record[uniqueKey]))) errors.push(`Deleted revision ${entry.revisionId} has invalid or duplicate ${collection} ownership.`)
          keys.add(key)
          if (uniqueKey) {
            const unique = `${collection}\u0000${record?.[uniqueKey]}`
            if (keys.has(unique)) errors.push(`Deleted revision ${entry.revisionId} has duplicate ${collection} identity.`)
            keys.add(unique)
          }
        }
      }
    }
    for (const collection of BLOB_COLLECTIONS) for (const asset of records[collection] ?? []) {
      if (typeof asset.blobData !== 'string' || !asset.blobData || typeof asset.blobType !== 'string') errors.push(`Deleted revision ${entry.revisionId} is missing asset data.`)
    }
    if (records.rfiDocument && records.rfiDocument.projectId !== entry.revisionId) errors.push(`Deleted revision ${entry.revisionId} has an invalid RFI document owner.`)
    validateBlobPairs(entry, errors)
    const family = familyById.get(entry.familyId)
    if (family && family.nextRevisionNumber <= entry.revisionNumber) errors.push(`Project family ${entry.familyId} next revision number would reuse a deleted revision number.`)
  }
  for (const entry of entries) if (entry && Number.isInteger(entry.revisionNumber)) {
    if (projects.some((project) => (project.revisionFamilyId ?? project.id) === entry.familyId && project.projectRevisionNumber === entry.revisionNumber)) errors.push(`Deleted revision ${entry.revisionId} duplicates a live revision number.`)
  }
  return [...new Set(errors)]
}

function validateBlobPairs(entry, errors) {
  const records = entry.records
  const pair = (metadata, blobs, key, label) => {
    const blobsByKey = new Map(blobs.map((blob) => [blob[key], blob]))
    if (blobsByKey.size !== blobs.length || metadata.length !== blobs.length) errors.push(`Deleted revision ${entry.revisionId} has missing or orphan ${label} blobs.`)
    for (const record of metadata) if (!blobsByKey.has(record[key])) errors.push(`Deleted revision ${entry.revisionId} is missing ${label} blob ${record[key]}.`)
    for (const blob of blobs) if (!metadata.some((record) => record[key] === blob[key])) errors.push(`Deleted revision ${entry.revisionId} has an orphan ${label} blob ${blob[key]}.`)
  }
  pair(records.attachments, records.attachmentBlobs, 'id', 'attachment')
  pair(records.boqSheetWorkbooks, records.boqWorkbookBlobs, 'workbookId', 'BOQ workbook')
  const rfiIds = new Set(records.rfiImageBlobs.map((image) => image.id))
  const referencedRfiIds = new Set()
  if (records.rfiDocument) {
    const visit = (value) => {
      if (!value || typeof value !== 'object') return
      if (value.type === 'image' && typeof value.imageId === 'string') referencedRfiIds.add(value.imageId)
      for (const child of Object.values(value)) if (child && typeof child === 'object') Array.isArray(child) ? child.forEach(visit) : visit(child)
    }
    visit(records.rfiDocument)
  }
  for (const id of referencedRfiIds) if (!rfiIds.has(id)) errors.push(`Deleted revision ${entry.revisionId} is missing RFI image ${id}.`)
  for (const id of rfiIds) if (!referencedRfiIds.has(id)) errors.push(`Deleted revision ${entry.revisionId} has an orphan RFI image ${id}.`)
}
