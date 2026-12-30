import Dexie from 'dexie'
import { database } from './database.js'
import { remapBoqCategoryAssignments } from '../domain/boqCategories.js'
import { createId } from '../domain/normalization.js'
import { createCostSnapshot, createRevisionRecord, getRevisionedProjectData, normalizeReleaseNote, restoreProjectFromCostSnapshot } from '../domain/costRevisions.js'
import { validateProject, validateWorksheet, validateAssemblies, validateSheetOwnedBoqMetadata } from '../domain/validation.js'
import { getBlobSha256, verifyRevisionAssetDigest } from '../domain/costRevisionAssets.js'
import { createProjectRevisionName, createUniqueProjectRouteSlug } from '../domain/projectRoutes.js'
import { createEmptyResourceScenarioDocument, flushResourceScenarioDocument, loadResourceScenarioDocument, remapResourceScenarioDocument } from './resourceScenarioRepository.js'

const timestamp = () => new Date().toISOString()

async function blobsHaveSameBytes(left, right) {
  if (!(left instanceof Blob) || !(right instanceof Blob) || left.size !== right.size) return false
  const [leftBuffer, rightBuffer] = await Promise.all([left.arrayBuffer(), right.arrayBuffer()])
  const leftBytes = new Uint8Array(leftBuffer)
  const rightBytes = new Uint8Array(rightBuffer)
  return leftBytes.every((byte, index) => byte === rightBytes[index])
}

function stagedAssetById(assets) {
  return new Map(assets.map((asset) => [asset.id, asset]))
}

async function assertLiveAssetsMatchSnapshot({ projectId, snapshot, assets, attachmentBlobs, workbookBlobs }) {
  const assetsById = stagedAssetById(assets)
  const attachmentBlobsById = new Map(attachmentBlobs.map((record) => [record.id, record]))
  const workbookBlobsById = new Map(workbookBlobs.map((record) => [record.workbookId, record]))
  for (const attachment of snapshot.attachments ?? []) {
    const staged = assetsById.get(attachment.assetId)
    const live = attachmentBlobsById.get(attachment.id)
    if (!staged || staged.kind !== 'attachment-image' || staged.projectId !== projectId
      || !live || live.projectId !== projectId || live.sheetId !== attachment.sheetId
      || !(await blobsHaveSameBytes(live.blob, staged.blob))) {
      throw new Error('Project costs changed while preparing this release. Refresh and review the release again.')
    }
  }
  for (const workbook of snapshot.boqWorkbooks ?? []) {
    const staged = assetsById.get(workbook.assetId)
    const metadata = workbook.metadata
    const live = workbookBlobsById.get(metadata.workbookId)
    if (!staged || staged.kind !== 'original-boq' || staged.projectId !== projectId
      || !live || live.projectId !== projectId
      || !(await blobsHaveSameBytes(live.blob, staged.blob))) {
      throw new Error('Project costs changed while preparing this release. Refresh and review the release again.')
    }
  }
}

/** Read a consistent, blob-free cost snapshot and its binary assets. */
export async function loadCostState(projectId) {
  const captured = await database.transaction('r', database.projects, database.sheets, database.assemblies, database.attachments, database.attachmentBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Project not found.')
    const sheets = (await database.sheets.where('projectId').equals(projectId).toArray()).sort((a, b) => a.position - b.position)
    const assemblies = await database.assemblies.where('projectId').equals(projectId).toArray()
    const attachmentRecords = await database.attachments.where('projectId').equals(projectId).toArray()
    const attachmentImages = await database.attachmentBlobs.where('projectId').equals(projectId).toArray()
    const boqMetadata = await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
    const workbookBlobs = await database.boqWorkbookBlobs.where('projectId').equals(projectId).toArray()
    return { project, sheets, assemblies, attachmentRecords, attachmentImages, boqMetadata, workbookBlobs }
  })

  const attachmentById = new Map(captured.attachmentImages.map((record) => [record.id, record]))
  const workbookBlobsById = new Map(captured.workbookBlobs.map((record) => [record.workbookId, record]))
  const boqRecords = captured.boqMetadata.map((metadata) => ({ metadata, record: workbookBlobsById.get(metadata.workbookId) }))
  if (boqRecords.some(({ record }) => !record || record.projectId !== projectId || !(record.blob instanceof Blob))) {
    throw new Error('An original BOQ workbook is unavailable; revision preparation was cancelled.')
  }
  const assets = []
  const attachments = captured.attachmentRecords.map((record) => {
    const blobRecord = attachmentById.get(record.id)
    const blob = blobRecord?.blob
    if (!(blob instanceof Blob)) throw new Error(`Attachment ${record.id} is missing its image data; release preparation was cancelled.`)
    const assetId = createId()
    assets.push({ id: assetId, revisionId: null, projectId, kind: 'attachment-image', blob })
    return { ...record, assetId }
  })
  const workbooks = boqRecords.map(({ metadata, record }) => {
    const { blob } = record
    const assetId = createId()
    assets.push({ id: assetId, revisionId: null, projectId, kind: 'original-boq', blob })
    return { metadata, assetId, blob }
  })
  const snapshot = createCostSnapshot({ project: captured.project, sheets: captured.sheets, assemblies: captured.assemblies, attachments, boqWorkbooks: workbooks })
  return { project: captured.project, snapshot, assets, workbooks }
}

export async function listCostRevisions(projectId) {
  return (await database.costRevisions.where('projectId').equals(projectId).toArray()).sort((a, b) => b.number - a.number)
}

export async function getCostRevision(revisionId) {
  const revision = await database.costRevisions.get(revisionId)
  return revision ?? null
}

/** Create an editable, independent project from an immutable released snapshot. */
export async function materializeReleasedRevision(revisionId) {
  const revision = await getCostRevision(revisionId)
  if (!revision) throw new Error('This released revision is unavailable.')
  const sourceProject = await database.projects.get(revision.projectId)
  if (!sourceProject) throw new Error('The project that owns this release is unavailable.')
  const familyId = sourceProject.revisionFamilyId ?? sourceProject.id
  await flushResourceScenarioDocument(sourceProject.id)
  const sourceScenarioDocument = await loadResourceScenarioDocument(sourceProject.id)
  const existing = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
  const reused = existing.find((project) => project.sourceReleaseId === revision.id)
  if (reused) return reused

  // A current released project already is the editable representation of its latest
  // checkpoint; opening it transitions that project to draft without changing history.
  if (sourceProject.costRevisionState === 'released' && sourceProject.latestCostRevisionNumber === revision.number) return sourceProject

  const snapshot = structuredClone(revision.snapshot)
  const projectId = createId()
  const timestamp = new Date().toISOString()
  const sheets = snapshot.sheets ?? []
  const sheetIds = new Map(sheets.map((sheet) => [sheet.id, createId()]))
  const rowIds = new Map()
  for (const sheet of sheets) for (const row of sheet.data?.rows ?? []) rowIds.set(row.id, createId())
  for (const item of snapshot.project?.unassignedItems ?? []) for (const row of item.rows ?? []) rowIds.set(row.id, createId())
  const sourceIds = new Set([
    ...sheets.flatMap((sheet) => (sheet.data?.rows ?? []).map((row) => row.sourceItemId).filter(Boolean)),
    ...(snapshot.project?.unassignedItems ?? []).flatMap((item) => [item.sourceItemId, ...(item.rows ?? []).map((row) => row.sourceItemId)].filter(Boolean)),
    ...(snapshot.boqWorkbooks ?? []).flatMap((item) => (item.metadata?.references ?? []).map((reference) => reference.sourceItemId)),
  ])
  const sourceIdMap = new Map([...sourceIds].map((id) => [id, createId()]))
  const mapRow = (row) => ({ ...row, id: rowIds.get(row.id) ?? createId(), ...(row.sourceItemId ? { sourceItemId: sourceIdMap.get(row.sourceItemId) } : {}) })
  const clonedSheets = sheets.map((sheet, position) => ({
    ...sheet, id: sheetIds.get(sheet.id), projectId, position, createdAt: timestamp, updatedAt: timestamp,
    data: { ...sheet.data, rows: (sheet.data?.rows ?? []).map(mapRow), ...(sheet.data?.reportItemText ? { reportItemText: Object.fromEntries(Object.entries(sheet.data.reportItemText).map(([id, value]) => [sourceIdMap.get(id) ?? id, value])) } : {}) },
  }))
  const itemIds = new Map((snapshot.project?.unassignedItems ?? []).map((item) => [item.id, createId()]))
  const unassignedItems = (snapshot.project?.unassignedItems ?? []).map((item) => ({ ...item, id: itemIds.get(item.id), ...(item.sourceItemId ? { sourceItemId: sourceIdMap.get(item.sourceItemId) } : {}), attachmentSheetId: sheetIds.get(item.attachmentSheetId) ?? null, rows: (item.rows ?? []).map(mapRow) }))
  const assemblies = (snapshot.assemblies ?? []).map((assembly) => ({ ...assembly, id: createId(), projectId, rows: (assembly.rows ?? []).map((row) => ({ ...row })), createdAt: timestamp, updatedAt: timestamp }))
  const attachmentAssets = await Promise.all((snapshot.attachments ?? []).map(async (attachment) => {
    const asset = await getRevisionAsset(revision.id, attachment.assetId)
    if (asset.kind !== 'attachment-image') throw new Error('A released attachment has an unexpected file type; no project was created.')
    const savedMetadata = { ...attachment }
    delete savedMetadata.assetId
    const sheetId = sheetIds.get(attachment.sheetId)
    if (!sheetId) throw new Error('A released attachment references an unavailable worksheet; no project was created.')
    if ((attachment.itemRowIds ?? []).some((id) => !rowIds.has(id))) throw new Error('A released attachment references an unavailable row; no project was created.')
    return { metadata: { ...savedMetadata, id: createId(), projectId, sheetId, itemRowIds: (attachment.itemRowIds ?? []).map((id) => rowIds.get(id)) }, blob: asset.blob }
  }))
  const workbookAssets = await Promise.all((snapshot.boqWorkbooks ?? []).map(async (item) => {
    const asset = await getRevisionAsset(revision.id, item.assetId)
    if (asset.kind !== 'original-boq') throw new Error('A released original BOQ has an unexpected file type; no project was created.')
    const workbookId = createId()
    const sheetId = sheetIds.get(item.metadata.sheetId)
    if (!sheetId) throw new Error('A released workbook references an unavailable worksheet; no project was created.')
    const metadata = { ...item.metadata, projectId, sheetId, workbookId, references: (item.metadata.references ?? []).map((reference) => ({ ...reference, workbookId, sourceItemId: sourceIdMap.get(reference.sourceItemId) ?? reference.sourceItemId })) }
    return { metadata, blob: asset.blob }
  }))
  const allProjects = await database.projects.toArray()
  const familyNumber = Math.max(-1, ...existing.map((item) => item.projectRevisionNumber ?? 0)) + 1
  const baseName = createProjectRevisionName(sourceProject.name, familyNumber)
  const project = {
    ...sourceProject, ...(snapshot.project ?? {}), id: projectId, name: baseName, revisionFamilyId: familyId,
    projectRevisionNumber: familyNumber, sourceProjectId: sourceProject.id, sourceReleaseId: revision.id,
    costRevisionState: 'draft', latestCostRevisionNumber: null, legacyBaselinePending: false,
    unassignedItems, boqCategoryAssignments: remapBoqCategoryAssignments(snapshot.project?.boqCategoryAssignments, { sheetIds, sourceIds: sourceIdMap, unassignedIds: itemIds }), activeSheetId: sheetIds.get(snapshot.project?.activeSheetId) ?? clonedSheets[0]?.id,
    routeSlug: createUniqueProjectRouteSlug(baseName, allProjects), routeAliases: [], createdAt: timestamp, updatedAt: timestamp,
  }
  const errors = [...validateProject(project, clonedSheets), ...clonedSheets.flatMap((sheet) => validateWorksheet(sheet.data)), ...validateAssemblies(assemblies, projectId), ...validateSheetOwnedBoqMetadata(workbookAssets.map(({ metadata }) => metadata), [project], clonedSheets, new Set(clonedSheets.map((sheet) => sheet.id)))]
  if (errors.length) throw new Error(`Released project copy is invalid: ${errors[0]}`)
  let created = false
  await database.transaction('rw', database.projects, database.sheets, database.assemblies, database.attachments, database.attachmentBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.costRevisions, database.resourceScenarioDocuments, async () => {
    const currentRevision = await database.costRevisions.get(revisionId)
    if (!currentRevision || currentRevision.projectId !== revision.projectId) throw new Error('This released revision is unavailable.')
    const currentFamily = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
    const existingCopy = currentFamily.find((item) => item.sourceReleaseId === revisionId)
    if (existingCopy) { Object.assign(project, existingCopy); return }
    if (sourceProject.costRevisionState === 'released' && sourceProject.latestCostRevisionNumber === revision.number) { Object.assign(project, sourceProject); return }
    const nextNumber = Math.max(-1, ...currentFamily.map((item) => item.projectRevisionNumber ?? 0)) + 1
    if (nextNumber !== familyNumber) throw new Error('Another revision workspace was created at the same time. Refresh and try again.')
    if (await database.projects.where('[revisionFamilyId+projectRevisionNumber]').equals([familyId, familyNumber]).first()) throw new Error('Another revision workspace was created at the same time. Refresh and try again.')
    await database.projects.add(project)
    await database.resourceScenarioDocuments.add(remapResourceScenarioDocument(sourceScenarioDocument ?? createEmptyResourceScenarioDocument(sourceProject.id), projectId))
    await database.sheets.bulkAdd(clonedSheets)
    if (assemblies.length) await database.assemblies.bulkAdd(assemblies)
    if (attachmentAssets.length) {
      await database.attachments.bulkAdd(attachmentAssets.map(({ metadata }) => metadata))
      await database.attachmentBlobs.bulkAdd(attachmentAssets.map(({ metadata, blob }) => ({ id: metadata.id, projectId, sheetId: metadata.sheetId, blob })))
    }
    if (workbookAssets.length) {
      await database.boqSheetWorkbooks.bulkAdd(workbookAssets.map(({ metadata }) => metadata))
      await database.boqWorkbookBlobs.bulkAdd(workbookAssets.map(({ metadata, blob }) => ({ workbookId: metadata.workbookId, projectId, blob })))
    }
    created = true
  })
  return created ? project : (await database.projects.where('revisionFamilyId').equals(familyId).toArray()).find((item) => item.sourceReleaseId === revisionId) ?? sourceProject
}

export async function getRevisionAsset(revisionId, assetId) {
  const record = await database.costRevisionAssets.get(assetId)
  if (!record || record.revisionId !== revisionId || !(record.blob instanceof Blob)) throw new Error('This revision file is unavailable or corrupt.')
  await verifyRevisionAssetDigest(record)
  return record
}

/** Resolve content digests for the image and original workbook assets in a snapshot. */
export async function getCostSnapshotAssetDigests(snapshot, { revisionId, assets = [] } = {}) {
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]))
  const references = [
    ...(snapshot.attachments ?? []).map((item) => ({ id: item.assetId, kind: 'attachment-image' })),
    ...(snapshot.boqWorkbooks ?? []).map((item) => ({ id: item.assetId, kind: 'original-boq' })),
  ]
  const digests = new Map()
  for (const reference of references) {
    if (!reference.id) throw new Error('A revision comparison asset reference is missing.')
    const asset = revisionId
      ? await getRevisionAsset(revisionId, reference.id)
      : assetsById.get(reference.id)
    if (!asset || asset.kind !== reference.kind || !(asset.blob instanceof Blob)) {
      throw new Error('A revision comparison asset is unavailable or has an unexpected type.')
    }
    digests.set(reference.id, await verifyRevisionAssetDigest(asset))
  }
  return digests
}

export async function startCostRevision(projectId) {
  return database.transaction('rw', database.projects, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Project not found.')
    if (project.legacyBaselinePending) throw new Error('Complete or retry the legacy baseline before starting a revision.')
    if (project.costRevisionState === 'draft' && Number.isInteger(project.latestCostRevisionNumber)) return project
    if (project.costRevisionState !== 'released' || !Number.isInteger(project.latestCostRevisionNumber)) throw new Error('This project does not have a released revision to start from.')
    const updated = { ...project, costRevisionState: 'draft', updatedAt: timestamp() }
    await database.projects.put(updated)
    return updated
  })
}

export async function commitCostRevision({ projectId, expectedProject, expectedSnapshot, note, origin = 'user', warnings = [], artifacts = [], extraAssets = [] }) {
  normalizeReleaseNote(note)
  const summary = expectedSnapshot.summary
  const snapshot = expectedSnapshot.snapshot
  const stagedAssets = [...expectedSnapshot.assets, ...extraAssets]
  const releasedAt = timestamp()
  const revisionId = createId()
  const assets = await Promise.all(stagedAssets.map(async (asset) => {
    if (!(asset.blob instanceof Blob)) throw new Error('A release asset is missing its file data; no revision was saved.')
    return { ...asset, id: asset.id ?? createId(), revisionId, projectId, sha256: await getBlobSha256(asset.blob) }
  }))
  const assetIdSet = new Set(assets.map((asset) => asset.id))
  const invalidReference = [...(snapshot.attachments ?? []).map((record) => record.assetId), ...(snapshot.boqWorkbooks ?? []).map((record) => record.assetId)].some((id) => id && !assetIdSet.has(id))
  if (invalidReference) throw new Error('A release file reference is missing; no revision was saved.')

  return database.transaction('rw', database.projects, database.sheets, database.assemblies, database.attachments, database.attachmentBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.costRevisions, database.costRevisionAssets, async () => {
    const project = await database.projects.get(projectId)
    if (!project || project.costRevisionState !== expectedProject.costRevisionState) throw new Error('Project costs changed while preparing this release. Refresh and review the release again.')
    if (project.costRevisionState === 'released') throw new Error('This project is already released. Start a new revision before releasing.')
    const sheets = (await database.sheets.where('projectId').equals(projectId).toArray()).sort((a, b) => a.position - b.position)
    // Compare core state; the prepared snapshot includes asset references that are intentionally not part of live DB rows.
    const expectedSheets = snapshot.sheets
    const liveAssemblies = await database.assemblies.where('projectId').equals(projectId).toArray()
    const liveAttachments = await database.attachments.where('projectId').equals(projectId).toArray()
    const liveBoqs = await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
    const expectedAttachments = (snapshot.attachments ?? []).map((item) => { const record = { ...item }; delete record.assetId; return record })
    const expectedBoqs = (snapshot.boqWorkbooks ?? []).map(({ metadata }) => metadata)
    if (JSON.stringify(getRevisionedProjectData(project)) !== JSON.stringify(snapshot.project)
      || JSON.stringify(sheets) !== JSON.stringify(expectedSheets)
      || JSON.stringify(liveAssemblies) !== JSON.stringify(snapshot.assemblies ?? [])
      || JSON.stringify(liveAttachments) !== JSON.stringify(expectedAttachments)
      || JSON.stringify(liveBoqs) !== JSON.stringify(expectedBoqs)
      ) throw new Error('Project costs changed while preparing this release. Refresh and review the release again.')
    const attachmentBlobs = await database.attachmentBlobs.where('projectId').equals(projectId).toArray()
    const workbookBlobs = await database.boqWorkbookBlobs.where('projectId').equals(projectId).toArray()
    await Dexie.waitFor(assertLiveAssetsMatchSnapshot({ projectId, snapshot, assets, attachmentBlobs, workbookBlobs }))
    const existing = await database.costRevisions.where('projectId').equals(projectId).toArray()
    const number = existing.length ? Math.max(...existing.map((item) => item.number)) + 1 : 0
    const revision = createRevisionRecord({ id: revisionId, projectId, number, note, origin, snapshot, summary, warnings, artifacts, releasedAt })
    const validSheets = sheets.flatMap((sheet) => validateWorksheet(sheet.data))
    if (validSheets.length) throw new Error(`Cannot release invalid project data: ${validSheets[0]}`)
    const projectErrors = [...validateProject(project, sheets), ...validateAssemblies(await database.assemblies.where('projectId').equals(projectId).toArray(), projectId)]
    if (projectErrors.length) throw new Error(`Cannot release invalid project data: ${projectErrors[0]}`)
    await database.costRevisions.add(revision)
    if (assets.length) await database.costRevisionAssets.bulkAdd(assets)
    const updated = { ...project, costRevisionState: 'released', latestCostRevisionNumber: number, legacyBaselinePending: false, updatedAt: releasedAt }
    await database.projects.put(updated)
    return { revision, project: updated }
  })
}

export async function discardCostDraft(projectId) {
  return database.transaction('rw', database.projects, database.sheets, database.assemblies, database.attachments, database.attachmentBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.costRevisions, database.costRevisionAssets, async () => {
    const project = await database.projects.get(projectId)
    if (!project || project.costRevisionState !== 'draft' || !Number.isInteger(project.latestCostRevisionNumber)) throw new Error('There is no revision draft to discard.')
    const revisions = await database.costRevisions.where('projectId').equals(projectId).toArray()
    const latest = revisions.find((item) => item.number === project.latestCostRevisionNumber)
    if (!latest) throw new Error('The last released revision is unavailable; draft was not changed.')
    const assets = await database.costRevisionAssets.where('revisionId').equals(latest.id).toArray()
    await Dexie.waitFor(Promise.all(assets.map(verifyRevisionAssetDigest)))
    const assetMap = new Map(assets.map((asset) => [asset.id, asset]))
    const snapshot = latest.snapshot
    const restoredSheets = structuredClone(snapshot.sheets).map((sheet) => ({ ...sheet, projectId, updatedAt: timestamp() }))
    const revisionSheetIds = new Set(restoredSheets.map((sheet) => sheet.id))
     const restoredProject = { ...restoreProjectFromCostSnapshot(project, snapshot.project), activeSheetId: revisionSheetIds.has(snapshot.project.activeSheetId) ? snapshot.project.activeSheetId : restoredSheets[0]?.id, costRevisionState: 'released', latestCostRevisionNumber: latest.number, legacyBaselinePending: false, updatedAt: timestamp() }
    const currentSheets = await database.sheets.where('projectId').equals(projectId).toArray()
    const attachmentRecords = (snapshot.attachments ?? []).map((record) => {
      const { assetId, ...metadata } = record
      const asset = assetId ? assetMap.get(assetId) : null
      if (assetId && !asset) throw new Error('A released attachment is missing; draft was not changed.')
      return { metadata, blob: asset?.blob ?? null }
    })
    const workbookRecords = (snapshot.boqWorkbooks ?? []).map(({ metadata, assetId }) => {
      const asset = assetMap.get(assetId)
      if (!asset) throw new Error('A released original BOQ is missing; draft was not changed.')
      return { metadata: { ...metadata, projectId }, blob: asset.blob }
    })
    await database.sheets.where('projectId').equals(projectId).delete()
    if (restoredSheets.length) await database.sheets.bulkAdd(restoredSheets)
    await database.assemblies.where('projectId').equals(projectId).delete()
    if (snapshot.assemblies?.length) await database.assemblies.bulkAdd(snapshot.assemblies.map((item) => ({ ...item, projectId })))
    await database.attachments.where('projectId').equals(projectId).delete()
    await database.attachmentBlobs.where('projectId').equals(projectId).delete()
    if (attachmentRecords.length) await database.attachments.bulkAdd(attachmentRecords.map(({ metadata }) => metadata))
    const imageBlobs = attachmentRecords.filter((item) => item.blob).map(({ metadata, blob }) => ({ id: metadata.id, projectId, sheetId: metadata.sheetId, blob }))
    if (imageBlobs.length) await database.attachmentBlobs.bulkAdd(imageBlobs)
    await database.boqSheetWorkbooks.where('projectId').equals(projectId).delete()
    await database.boqWorkbookBlobs.where('projectId').equals(projectId).delete()
    if (workbookRecords.length) {
      await database.boqSheetWorkbooks.bulkAdd(workbookRecords.map((item) => item.metadata))
      await database.boqWorkbookBlobs.bulkAdd(workbookRecords.map(({ metadata, blob }) => ({ workbookId: metadata.workbookId, projectId, blob })))
    }
    await database.projects.put(restoredProject)
    return { project: restoredProject, sheets: restoredSheets, removedSheetIds: currentSheets.filter((sheet) => !revisionSheetIds.has(sheet.id)).map((sheet) => sheet.id) }
  })
}
