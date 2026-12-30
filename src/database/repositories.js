// Dexie transaction facade: callers rely on atomic sheet/attachment writes and export flush ordering.
import Dexie from 'dexie'
import { database } from './database.js'
import { createAppSettings, createId, createProjectRecord, createSheetRecord, normalizeText } from '../domain/normalization.js'
import { createUniqueProjectRouteSlug, getProjectRouteSlug, validateProjectRouteIdentities } from '../domain/projectRoutes.js'
import { validateAllProjectsBackup, validateAssemblies, validateProject, validateProjectBackup, validateSettings, validateWorksheet } from '../domain/validation.js'
import { applyResourceCategoryAssignments, createResourceCategoryDefinition } from '../domain/resourceCategories.js'
import { adjustmentKey, factorLabels, pricingSettings, validFactor, validPricing } from '../domain/resourcePricing.js'
import { applyBoqCategoryChange, availableBoqItemKeys, reconcileProjectBoqCategories, reconcileSheetBoqCategories, remapBoqCategoryAssignments } from '../domain/boqCategories.js'
import { resourceCodeMoves } from '../domain/boqCodeEdits.js'
import { migrateAppSettings, migrateLegacyWorkbook, migrateLegacyWorksheet } from './migrations.js'
import { createDemoSheets } from '../domain/demoData.js'
import { createSaveCoordinator } from './saveCoordinator.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { isImageTargetCurrent, normalizeAttachmentCode } from '../domain/imageAttachments.js'
import { transitionItemAttachments } from '../domain/imageAttachmentTransitions.js'
import { decodeAttachmentFromBackup, encodeAttachmentForBackup, decodeRfiImageFromBackup, encodeRfiImageForBackup, verifyRfiImageBlobs } from '../domain/attachmentBackup.js'
import { extractRemarkPhrases } from '../domain/remarkSuggestions.js'
import { extractRemarkWords } from '../domain/remarkWords.js'
import { writingPreferences } from '../domain/writingPreferences.js'
import { normalizeReportRemark } from '../domain/reportRemarks.js'
import { extractRfiCellPlainText, getAllRfiRows } from '../domain/rfiDocument.js'
import { flushAllRfiProjects, flushRfiProject } from './rfiRepository.js'
import { encodeBoqWorkbook, decodeBoqWorkbook } from '../domain/boqWorkbookBackup.js'
import { migrateBackup } from './migrations.js'
import { assertCostDraft } from '../domain/costRevisions.js'
import { assertReportMutationBase } from '../domain/reportMutationBase.js'
import { decodeCostRevisionAssets, encodeCostRevisionAssets, verifyRevisionAssets } from '../domain/costRevisionBackup.js'
import { decodeDeletedProjectRevisions, encodeDeletedProjectRevisions } from '../domain/deletedRevisionBackup.js'
import { summarizeProjectRevision } from '../domain/projectRevisionSummary.js'
import { getProjectResourceKey } from '../domain/projectResources.js'
import { applyResourceRename, previewResourceRename } from '../domain/resourceRename.js'
import { setNumericEditValue } from '../domain/numericExpressions.js'
import { createEmptyResourceScenarioDocument, loadResourceScenarioDocument, remapResourceScenarioDocument, flushResourceScenarioDocument, validateScenarioDocument } from './resourceScenarioRepository.js'

const now=()=>new Date().toISOString()
const newest=(...values)=>values.reduce((a,b)=>Date.parse(a)>=Date.parse(b)?a:b)
function assertValid(errors,what) { if (errors.length) throw new Error(`${what} validation failed: ${errors.join(' ')}`) }
function cloneWithNewRowIds(data) { return {...structuredClone(data),rows:data.rows.map((row)=>({...row,id:createId()}))} }
// Explicit row deletion is the only operation allowed to remove a linked identity.
// An opaque intent is bound to the old sheet and to the exact IDs selected for deletion;
// arbitrary sheet saves (including an empty snapshot) cannot claim deletion implicitly.
const deletionIntents = new WeakMap()
export function createSheetRowDeletionIntent(oldSheet, rowIds) {
  if (!oldSheet?.id || !Array.isArray(rowIds) || !rowIds.length || new Set(rowIds).size !== rowIds.length) throw new Error('Select existing worksheet rows to delete.')
  const oldIds = new Set(oldSheet.data.rows.map((row) => row.id))
  if (rowIds.some((id) => !oldIds.has(id))) throw new Error('The selected rows are no longer available.')
  const intent = Object.freeze({})
  deletionIntents.set(intent, { sheetId: oldSheet.id, projectId: oldSheet.projectId, removed: new Set(rowIds), oldRows: oldSheet.data.rows.map((row) => ({ id: row.id, sourceItemId: row.sourceItemId })) })
  return intent
}
export function combineSheetRowDeletionIntents(previous, later) {
  const first = deletionIntents.get(previous), second = deletionIntents.get(later)
  const remaining = first?.oldRows.filter((row) => !first.removed.has(row.id))
  if (!first || !second || first.sheetId !== second.sheetId || first.projectId !== second.projectId
    || second.oldRows.length !== remaining.length
    || second.oldRows.some((row, index) => row.id !== remaining[index].id || row.sourceItemId !== remaining[index].sourceItemId)) throw new Error('The selected row deletion changed while pending. Save or retry the earlier edit first.')
  const intent = Object.freeze({})
  deletionIntents.set(intent, { ...first, removed: new Set([...first.removed, ...second.removed]) })
  return intent
}
function assertNoLinkedSheetReplacement(oldSheet, nextSheet, linkedWorkbook, intent) {
  if (!linkedWorkbook) return
  const oldRows = oldSheet.data.rows, nextRows = nextSheet.data.rows
  const previous = new Map(oldRows.map((row) => [row.id, row]))
  const next = new Map(nextRows.map((row) => [row.id, row]))
  const removed = oldRows.filter((row) => !next.has(row.id))
  const moves = resourceCodeMoves(oldRows, nextRows)
  const validOwner = (old, row) => old.sourceItemId === row.sourceItemId
    || (moves.has(row.id) && moves.get(row.id) === row.sourceItemId)
  const changedOwnership = oldRows.some((row) => row.sourceItemId && next.has(row.id) && !validOwner(row, next.get(row.id)))
  const replacement = removed.length && (nextRows.length === 0 || !oldRows.some((row) => row.sourceItemId && next.get(row.id)?.sourceItemId === row.sourceItemId))
  const authorized = deletionIntents.get(intent)
  const validDeletion = authorized?.sheetId === oldSheet.id && authorized.projectId === oldSheet.projectId
    && authorized.oldRows.length === oldRows.length
    && authorized.oldRows.every((row, index) => row.id === oldRows[index].id && row.sourceItemId === oldRows[index].sourceItemId)
    && removed.length === authorized.removed.size && removed.every((row) => authorized.removed.has(row.id))
    && nextRows.every((row) => {
      const old = previous.get(row.id)
      if (old) return !authorized.removed.has(row.id) && validOwner(old, row)
      // Explicit replacement may add resource lines, but only under an imported
      // item identity that survives this exact deletion operation.
      if (!row.sourceItemId) return true
      return oldRows.some((candidate) => candidate.sourceItemId === row.sourceItemId
        && !authorized.removed.has(candidate.id) && normalizeBoqCode(candidate.boqCode) === normalizeBoqCode(row.boqCode))
    })
  if (changedOwnership || (removed.some((row) => row.sourceItemId) || replacement) && !validDeletion) throw new Error('Whole-sheet replacement is blocked for a workbook-backed project. Delete selected rows using the explicit row deletion operation.')
}
function remapRfiDocument(document, projectId, imageIds, timestamp = now()) {
  if (!document) return null
  return { ...structuredClone(document), projectId, revision: 0, updatedAt: timestamp, sheets: document.sheets.map((sheet, position) => ({
    ...sheet, id: createId(), position,
    rows: sheet.rows.map((row, rowPosition) => ({ ...row, id: createId(), position: rowPosition,
      cells: Object.fromEntries(Object.entries(row.cells).map(([key, cell]) => [key, { blocks: cell.blocks.map((block) => block.type === 'image'
        ? { ...block, imageId: imageIds.get(block.imageId), annotations: block.annotations.map((annotation) => ({ ...annotation, id: createId() })) }
        : structuredClone(block)) }])) }))
  })) }
}
async function checkedProject(project,sheets) { assertValid(validateProject(project,sheets),'Persisted project'); return {project,sheets} }

export async function listAllProjectsWithSheetCounts() {
  // Listing materializes missing/conflicting route identities for older projects, so this is a write transaction.
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const projects = await database.projects.toArray()
    const sheets = await database.sheets.toArray()
    const ordered = [...projects].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id))
    const reservedIds = new Set(projects.map((project) => project.id))
    const aliasOwner = new Map()
    for (const project of ordered) for (const alias of Array.isArray(project.routeAliases) ? project.routeAliases : []) {
      if (typeof alias === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) && !reservedIds.has(alias) && !aliasOwner.has(alias)) aliasOwner.set(alias, project.id)
    }
    const assigned = []
    for (const project of ordered) {
      const requested = project.routeSlug
      const requestedAvailable = typeof requested === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(requested) && !reservedIds.has(requested) && !aliasOwner.has(requested) && !assigned.some((item) => getProjectRouteSlug(item) === requested)
      const routeSlug = requestedAvailable ? requested : createUniqueProjectRouteSlug(project.name, [...projects, ...assigned], project.id)
      assigned.push({ ...project, routeSlug })
    }
    const currentSlugs = new Set(assigned.map(getProjectRouteSlug)), usedAliases = new Set(), finalized = []
    for (const project of assigned) {
      const oldAliases = Array.isArray(project.routeAliases) ? project.routeAliases : []
      const routeAliases = [...new Set(oldAliases.filter((alias) => typeof alias === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(alias) && alias !== project.routeSlug && !reservedIds.has(alias) && !currentSlugs.has(alias) && !usedAliases.has(alias)))]
      routeAliases.forEach((alias) => usedAliases.add(alias))
      const routedProject = { ...project, routeAliases }
      if (project.routeSlug !== projects.find((item) => item.id === project.id)?.routeSlug || JSON.stringify(routeAliases) !== JSON.stringify(oldAliases)) await database.projects.put(routedProject)
      finalized.push(routedProject)
    }
    for (const project of finalized) {
      const related = sheets.filter((sheet) => sheet.projectId === project.id)
      const errors = validateProject(project, related)
      if (errors.length) throw new Error(`Project ${project.id} is corrupt: ${errors.join(' ')}`)
    }
    return finalized.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).map((project) => ({ ...project, sheetCount: sheets.filter((sheet) => sheet.projectId === project.id).length }))
  })
}
export async function listProjectsWithSheetCounts() {
  const projects = await listAllProjectsWithSheetCounts()
  const families = await database.projectFamilies.toArray()
  const familyById = new Map(families.map((family) => [family.id, family]))
  const groups = new Map()
  for (const project of projects) {
    const familyId = project.revisionFamilyId ?? project.id
    const revisions = groups.get(familyId) ?? []
    revisions.push(project)
    groups.set(familyId, revisions)
  }
  return [...groups].map(([familyId, revisions]) => {
    const family = familyById.get(familyId)
    const selected = revisions.find((item) => item.id === family?.selectedRevisionId) ?? revisions.find((item) => item.projectRevisionNumber === 0) ?? revisions[0]
    return { ...selected, name: family?.name ?? revisions.find((item) => item.id === familyId)?.name ?? selected.name,
      familyId, selectedRevisionId: selected.id, revisionCount: revisions.length, revisionNumbers: revisions.map((item) => item.projectRevisionNumber ?? 0).sort((a, b) => a - b) }
  }).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}
export async function loadProjectWithSheets(projectId) {
  const project=await database.projects.get(projectId); if (!project) return null
  const sheets=await database.sheets.where('[projectId+position]').between([projectId,Dexie.minKey],[projectId,Dexie.maxKey]).toArray()
  const orderedSheets=sheets.sort((a,b)=>a.position-b.position)
  const assemblies=await database.assemblies.where('projectId').equals(projectId).toArray()
  await checkedProject(project,orderedSheets)
  assertValid(validateAssemblies(assemblies,projectId),'Persisted assemblies')
  return {project,sheets:orderedSheets,assemblies:assemblies.sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base'}))}
}

const publicAttachment = (record) => { const metadata={...record};delete metadata.blob;return metadata }
async function hydrateAttachments(metadata){
  const blobs=await database.attachmentBlobs.bulkGet(metadata.map((record)=>record.id))
  return metadata.map((record,index)=>({...record,blob:blobs[index]?.blob}))
}
function splitAttachmentRecords(records){
  const metadata=[],imageBlobs=[]
  for(const record of records){const item={...record};const blob=item.blob;delete item.blob;metadata.push(item);if(blob)imageBlobs.push({id:item.id,projectId:item.projectId,sheetId:item.sheetId,blob})}
  return {metadata,imageBlobs}
}
function normalizeAttachmentOwnership(record,sourceSheet,targetSheet=sourceSheet,rowIdMap=null){
  if(!sourceSheet||!targetSheet)return {...record,originCode:record.originCode??record.boqCode,itemRowIds:record.itemRowIds??[]}
  const rowIdsBySource = rowIdMap ?? new Map(sourceSheet.data.rows.map((row,index)=>[row.id,targetSheet.data.rows[index]?.id]).filter(([,id])=>id))
  const rowIds=record.itemRowIds??sourceSheet.data.rows.filter((row)=>normalizeBoqCode(row.boqCode)===normalizeBoqCode(record.boqCode)).map((row)=>row.id)
  return {
    ...record,
    originCode:record.originCode??record.boqCode,
    itemRowIds:rowIds.map((rowId)=>rowIdsBySource.get(rowId)).filter(Boolean),
  }
}
const attachmentChange = (sheetId) => { if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('boq-attachments-updated',{detail:{sheetId}})) }

export async function listSheetAttachments(sheetId,{includeBlob=false}={}) {
  const records = await database.attachments.where('sheetId').equals(sheetId).toArray()
  const ordered=records.sort((a, b) => a.boqCode.localeCompare(b.boqCode) || a.position - b.position || a.createdAt.localeCompare(b.createdAt))
  if(!includeBlob)return ordered
  return hydrateAttachments(ordered)
}

export async function getImageAttachment(attachmentId) {
  const record = await database.attachments.get(attachmentId)
  if(!record)return null
  const image=await database.attachmentBlobs.get(attachmentId)
  return image?{...record,blob:image.blob}:record
}

export async function addImageAttachment({ projectId, sheetId, rowId, boqCode, blob, mimeType, width, height, validateTarget }) {
  const code = normalizeAttachmentCode(boqCode)
  if (typeof Blob==='undefined'||!(blob instanceof Blob) || !['image/png', 'image/jpeg'].includes(mimeType) || blob.type !== mimeType) throw new Error('The image attachment data is invalid.')
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) throw new Error('The image dimensions are invalid.')
  const saved=await database.transaction('rw', database.projects, database.sheets, database.attachments, database.attachmentBlobs, async () => {
    const sheet = await database.sheets.get(sheetId)
    if (!sheet || sheet.projectId !== projectId) throw new Error('The target worksheet is no longer available.')
    assertCostDraft(await database.projects.get(projectId))
    if(!isImageTargetCurrent(sheet.data.rows,rowId,code)||validateTarget?.()===false)throw new Error('The selected BQ item changed while the image was being prepared. Select the intended item and try again.')
    const existing = await database.attachments.where('[sheetId+boqCode]').equals([sheetId, code]).toArray()
    if(validateTarget?.()===false)throw new Error('The selected BQ item changed before the image could be saved. Select the intended item and try again.')
    if(existing.length>=20)throw new Error('A BQ item can have up to 20 attached images.')
    const itemRowIds=sheet.data.rows.filter((row)=>normalizeBoqCode(row.boqCode)===code).map((row)=>row.id)
    if (new Set(sheet.data.rows.filter((row)=>normalizeBoqCode(row.boqCode)===code).map((row)=>row.sourceItemId ?? 'legacy')).size > 1) throw new Error(`BOQ ${code} identifies multiple imported items; image ownership is ambiguous, so no image was saved.`)
    const record = { id: createId(), projectId, sheetId, boqCode: code, originCode:code, itemRowIds, position: existing.length ? Math.max(...existing.map((item) => item.position)) + 1 : 0, mimeType, width, height, createdAt: now() }
    await database.attachments.add(record)
    await database.attachmentBlobs.add({id:record.id,projectId,sheetId,blob})
    return publicAttachment(record)
  })
  attachmentChange(sheetId)
  return saved
}

export async function deleteImageAttachment(attachmentId) {
  const record=await database.attachments.get(attachmentId)
  if(!record)return
  await database.transaction('rw',database.projects,database.attachments,database.attachmentBlobs,async()=>{
    assertCostDraft(await database.projects.get(record.projectId))
    await database.attachments.delete(attachmentId)
    await database.attachmentBlobs.delete(attachmentId)
    const remaining=(await database.attachments.where('[sheetId+boqCode]').equals([record.sheetId,record.boqCode]).toArray()).sort((a,b)=>a.position-b.position)
    await database.attachments.bulkPut(remaining.map((item,position)=>({...item,position})))
  })
  attachmentChange(record.sheetId)
}

async function transitionAttachmentsInTransaction(sheetId,beforeRows,afterRows) {
  const beforeById=new Map(beforeRows.map((row)=>[row.id,normalizeBoqCode(row.boqCode)]))
  const codesChanged=beforeRows.length!==afterRows.length||afterRows.some((row)=>beforeById.get(row.id)!==normalizeBoqCode(row.boqCode))
  if(!codesChanged)return 0
  const attachments=await database.attachments.where('sheetId').equals(sheetId).toArray()
  if(!attachments.length)return 0
  const changed=transitionItemAttachments(attachments,beforeRows,afterRows)
  if(changed.length)await database.attachments.bulkPut(changed)
  return changed.length
}

async function duplicateSheetAttachments(sourceSheet,targetSheet,rowIdMap=null) {
  const attachments = await database.attachments.where('sheetId').equals(sourceSheet.id).toArray()
  const blobs=await database.attachmentBlobs.bulkGet(attachments.map((attachment)=>attachment.id))
  const rowIds=rowIdMap??new Map(sourceSheet.data.rows.map((row,index)=>[row.id,targetSheet.data.rows[index]?.id]).filter(([,id])=>id))
  const metadata=[],imageBlobs=[]
  if (attachments.some((attachment, index) => !blobs[index]?.blob)) throw new Error('An image attachment is missing its file data; project duplication was cancelled.')
  for (const attachment of attachments) {
    const ownerRowIds = attachment.itemRowIds
    if (!Array.isArray(ownerRowIds)) continue
    if (ownerRowIds.some((rowId) => typeof rowId !== 'string' || !rowId) || new Set(ownerRowIds).size !== ownerRowIds.length) {
      throw new Error('An image attachment has invalid row ownership; project duplication was cancelled.')
    }
    // This duplication-owned map is shared across sheets. Deleted rows retain image
    // ownership, so give their references consistent new identities without recreating rows.
    for (const ownerRowId of ownerRowIds) {
      if (!rowIds.has(ownerRowId)) rowIds.set(ownerRowId, createId())
    }
  }
  attachments.forEach((attachment,index)=>{
    const id=createId()
    const itemRowIds = attachment.itemRowIds
    metadata.push({...attachment,id,projectId:targetSheet.projectId,sheetId:targetSheet.id,...(Array.isArray(itemRowIds) ? { itemRowIds: itemRowIds.map((rowId) => rowIds.get(rowId)) } : {})})
    if(blobs[index])imageBlobs.push({...blobs[index],id,projectId:targetSheet.projectId,sheetId:targetSheet.id})
  })
  return {metadata,imageBlobs}
}
export async function createAssembly(assembly) {
  return database.transaction('rw',database.projects,database.assemblies,async()=>{
    const project=await database.projects.get(assembly.projectId); if(!project)throw new Error('Project not found.')
    assertCostDraft(project)
    const existing=await database.assemblies.where('projectId').equals(assembly.projectId).toArray()
    const name=normalizeText(assembly.name)
    if(existing.some((item)=>item.name.toLocaleLowerCase()===name.toLocaleLowerCase()))throw new Error('An assembly with this name already exists in the project.')
    const value={...structuredClone(assembly),name}
    assertValid(validateAssemblies([...existing,value],assembly.projectId),'Assembly')
    await database.assemblies.add(value)
    await database.projects.put({...project,updatedAt:newest(project.updatedAt,now())})
    return value
  })
}
export async function renameAssembly(assemblyId,name) {
  return database.transaction('rw',database.projects,database.assemblies,async()=>{
    const assembly=await database.assemblies.get(assemblyId); if(!assembly)throw new Error('Assembly not found.')
    const project=await database.projects.get(assembly.projectId); if(!project)throw new Error('Project not found.')
    assertCostDraft(project)
    const existing=await database.assemblies.where('projectId').equals(assembly.projectId).toArray()
    const normalized=normalizeText(name)
    if(existing.some((item)=>item.id!==assemblyId&&item.name.toLocaleLowerCase()===normalized.toLocaleLowerCase()))throw new Error('An assembly with this name already exists in the project.')
    const timestamp=newest(now(),project.updatedAt)
    const updated={...assembly,name:normalized,updatedAt:timestamp}
    assertValid(validateAssemblies(existing.map((item)=>item.id===assemblyId?updated:item),assembly.projectId),'Renamed assembly')
    await database.assemblies.put(updated); await database.projects.put({...project,updatedAt:timestamp}); return updated
  })
}
export async function deleteAssembly(assemblyId) {
  return database.transaction('rw',database.projects,database.assemblies,async()=>{
    const assembly=await database.assemblies.get(assemblyId); if(!assembly)return
    const project=await database.projects.get(assembly.projectId)
    if(project) assertCostDraft(project)
    await database.assemblies.delete(assemblyId)
    if(project)await database.projects.put({...project,updatedAt:newest(now(),project.updatedAt)})
  })
}
export async function createProjectWithFirstSheet(name,defaultDarkMode=false,defaultRemarkVisible=false) {
  const timestamp=now(), projectId=createId(); const sheet=createSheetRecord(projectId,'Sheet 1',0,timestamp,defaultRemarkVisible)
  const project={...createProjectRecord(name,sheet.id,defaultDarkMode,timestamp),id:projectId,revisionFamilyId:projectId,projectRevisionNumber:0,sourceProjectId:null,sourceReleaseId:null,costRevisionState:'draft',latestCostRevisionNumber:null,legacyBaselinePending:false,routeSlug:createUniqueProjectRouteSlug(name,await database.projects.toArray()),routeAliases:[]}
  assertValid(validateProject(project,[sheet]),'New project')
  await database.transaction('rw',database.projects,database.sheets,database.projectFamilies,database.resourceScenarioDocuments,async()=>{await database.projects.add(project);await database.sheets.add(sheet);await database.projectFamilies.add({id:projectId,name,selectedRevisionId:projectId,nextRevisionNumber:1,createdAt:timestamp,updatedAt:timestamp});await database.resourceScenarioDocuments.add(createEmptyResourceScenarioDocument(projectId))})
  return {project,sheets:[sheet]}
}
export async function createDemoProject() {
  const timestamp=now(),projectId=createId(),sheets=createDemoSheets(projectId,timestamp)
  const name='Riverside Community Centre — Sample Estimate'
  const project={...createProjectRecord(name,sheets[0].id,false,timestamp),id:projectId,revisionFamilyId:projectId,projectRevisionNumber:0,sourceProjectId:null,sourceReleaseId:null,costRevisionState:'draft',latestCostRevisionNumber:null,legacyBaselinePending:false,routeSlug:createUniqueProjectRouteSlug(name,await database.projects.toArray()),routeAliases:[]}
  assertValid(validateProject(project,sheets),'Demo project')
  await database.transaction('rw',database.projects,database.sheets,database.projectFamilies,database.resourceScenarioDocuments,async()=>{await database.projects.add(project);await database.sheets.bulkAdd(sheets);await database.projectFamilies.add({id:projectId,name,selectedRevisionId:projectId,nextRevisionNumber:1,createdAt:timestamp,updatedAt:timestamp});await database.resourceScenarioDocuments.add(createEmptyResourceScenarioDocument(projectId))})
  return {project,sheets}
}
export async function saveProjectMetadata(project) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const current = await database.projects.get(project.id)
    if (!current) throw new Error('Cannot save metadata for an unknown project.')
    if (JSON.stringify(project.unassignedItems ?? current.unassignedItems ?? []) !== JSON.stringify(current.unassignedItems ?? []) || project.pricingFactor !== current.pricingFactor) assertCostDraft(current)
    const sheets = await database.sheets.where('projectId').equals(project.id).toArray()
        const value = { ...current, ...project, resourceCategories: current.resourceCategories ?? {}, resourceCategoryDefinitions: current.resourceCategoryDefinitions ?? [], costSheetAdjustments: current.costSheetAdjustments ?? project.costSheetAdjustments, costSheetPresentation: current.costSheetPresentation ?? project.costSheetPresentation, boqCategoryDefinitions: current.boqCategoryDefinitions ?? [], boqCategoryAssignments: current.boqCategoryAssignments ?? {}, revisionFamilyId: current.revisionFamilyId ?? current.id, projectRevisionNumber: current.projectRevisionNumber ?? 0, sourceProjectId: current.sourceProjectId ?? null, sourceReleaseId: current.sourceReleaseId ?? null, costRevisionState: current.costRevisionState, latestCostRevisionNumber: current.latestCostRevisionNumber, legacyBaselinePending: current.legacyBaselinePending, updatedAt: newest(project.updatedAt, now(), current.updatedAt) }
    assertValid(validateProject(value, sheets), 'Project metadata')
    value.resourcePricing = current.resourcePricing
    await database.projects.put(value)
    return value
  })
}
export async function saveProjectCostSheetAdjustments(projectId, adjustments) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Cannot save Cost Sheet adjustments for an unknown project.')
    assertCostDraft(project)
    const value = { ...project, costSheetAdjustments: adjustments, updatedAt: newest(project.updatedAt, now()) }
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    assertValid(validateProject(value, sheets), 'Cost Sheet adjustments')
    await database.projects.put(value)
    return value
  })
}
export async function saveProjectCostSheetPresentation(projectId, presentation) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Cannot save Cost Sheet presentation for an unknown project.')
    assertCostDraft(project)
    const value = { ...project, costSheetPresentation: presentation, updatedAt: newest(project.updatedAt, now()) }
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    assertValid(validateProject(value, sheets), 'Cost Sheet presentation')
    await database.projects.put(value)
    return value
  })
}
export async function saveBoqCategoryChange(projectId, change) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Project no longer exists.')
    if (project.costRevisionState === 'released') throw new Error('Start a new revision before editing categories.')
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    const keys = [...new Set(change.keys ?? [])]
    const availableKeys = availableBoqItemKeys(sheets, project.unassignedItems ?? [])
    if (keys.length && (change.keys.length !== keys.length || keys.some((key) => !availableKeys.has(key)))) {
      throw new Error('One or more selected BOQ items changed. Select them again.')
    }
    const result = applyBoqCategoryChange(project, { ...change, keys })
    const value = { ...project, boqCategoryDefinitions: result.boqCategoryDefinitions, boqCategoryAssignments: result.boqCategoryAssignments, updatedAt: newest(project.updatedAt, now()) }
    assertValid(validateProject(value, sheets), 'BOQ categories')
    await database.projects.put(value)
    return { project: value, categoryId: result.categoryId }
  })
}

/** Change the worksheet, project and planning identities in one transaction. */
export async function renameProjectResource(projectId, preview, resolutions, expectedScenarioRevision) {
  return database.transaction('rw', database.projects, database.sheets, database.resourceScenarioDocuments, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Project no longer exists.')
    assertCostDraft(project)
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    const document = await database.resourceScenarioDocuments.get(projectId)
    if (!validateScenarioDocument(document, projectId)) throw new Error('Saved resource scenarios are unavailable or invalid; reload them before renaming.')
    if ((document.revision ?? 0) !== expectedScenarioRevision) throw new Error('Resource scenarios changed elsewhere. Reload before renaming.')
    const current = previewResourceRename(project, sheets, document, preview.sourceKey, preview.name)
    if (current.fingerprint !== preview.fingerprint || current.targetKey !== preview.targetKey || current.name !== preview.name) {
      throw new Error('The resource or merge details changed. Reopen the rename and try again.')
    }
    if (current.unchanged) return { project, sheets: [], document, summary: current }
    const changed = applyResourceRename(project, sheets, document, current, resolutions)
    const updatedSheets = sheets.map((sheet) => changed.changedSheets.find((item) => item.id === sheet.id) ?? sheet)
    for (const sheet of changed.changedSheets) assertValid(validateWorksheet(sheet.data), 'Resource rename')
    assertValid(validateProject(changed.project, updatedSheets), 'Resource rename')
    if (!validateScenarioDocument(changed.document, projectId)) throw new Error('Resource scenario data is invalid and was not saved.')
    const timestamp = newest(now(), project.updatedAt)
    const savedProject = { ...changed.project, updatedAt: timestamp }
    const savedSheets = changed.changedSheets.map((sheet) => ({ ...sheet, updatedAt: timestamp }))
    const scenarioChanged = JSON.stringify(changed.document.scenarios) !== JSON.stringify(document.scenarios)
    const savedDocument = scenarioChanged ? { ...changed.document, revision: (document.revision ?? 0) + 1, updatedAt: timestamp } : document
    if (savedSheets.length) await database.sheets.bulkPut(savedSheets)
    await database.projects.put(savedProject)
    if (scenarioChanged) await database.resourceScenarioDocuments.put(savedDocument)
    return { project: savedProject, sheets: savedSheets, document: savedDocument, summary: current }
  })
}

export async function saveResourcePricing(projectId, { field, value, resource }) {
  return database.transaction('rw', database.projects, async () => {
    const project = await database.projects.get(projectId)
    if (!project || project.costRevisionState === 'released') throw new Error('Open a working revision to edit pricing.')
    if (field === 'transportation' || (project.costSheetAdjustments?.pricingVersion === 1 && Object.hasOwn(factorLabels, field))) {
      if (!validFactor(field, value) || value > 1e12) throw new Error(`Invalid ${field} percentage.`)
      const costSheetAdjustments = { ...project.costSheetAdjustments, [adjustmentKey(field)]: { mode: 'percentage', value } }
      const updatedAt = newest(project.updatedAt, now())
      await database.projects.update(projectId, { costSheetAdjustments, updatedAt })
      return { costSheetAdjustments, updatedAt }
    }
    const settings = pricingSettings(project)
    if (resource) {
      if (value) settings.external[resource] = true
      else delete settings.external[resource]
    } else {
      settings[field] = value
    }
    if (!validPricing(settings)) throw new Error('Invalid pricing settings.')
    const updatedAt = newest(project.updatedAt, now())
    await database.projects.update(projectId, { resourcePricing: settings, updatedAt })
    return { resourcePricing: settings, updatedAt }
  })
}

export async function saveProjectResourceCategories(projectId, assignments) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Cannot save resource categories for an unknown project.')
    const resourceCategories = applyResourceCategoryAssignments(project.resourceCategories ?? {}, assignments, project.resourceCategoryDefinitions ?? [])
    const value = { ...project, resourceCategories, updatedAt: newest(project.updatedAt, now()) }
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    assertValid(validateProject(value, sheets), 'Resource categories')
    await database.projects.put(value)
    return value
  })
}
export async function saveProjectResourceCategoryDefinition(projectId, name) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Cannot save a category for an unknown project.')
    const definition = createResourceCategoryDefinition(name, project.resourceCategoryDefinitions ?? [])
    const value = { ...project, resourceCategoryDefinitions: [...(project.resourceCategoryDefinitions ?? []), definition], updatedAt: newest(project.updatedAt, now()) }
    const sheets = await database.sheets.where('projectId').equals(projectId).toArray()
    assertValid(validateProject(value, sheets), 'Resource categories')
    await database.projects.put(value)
    return value
  })
}
export async function renameProject(projectId,name) {
  return database.transaction('rw', database.projects, database.projectFamilies, database.sheets, async () => {
    const current = await database.projects.get(projectId)
    if (!current) throw new Error('Project not found.')
    const normalized=normalizeText(name),projects=await database.projects.toArray(),oldSlug=getProjectRouteSlug(current)
    const routeSlug=createUniqueProjectRouteSlug(normalized,projects,projectId)
    const routeAliases=[...new Set([...(current.routeAliases??[]),...(oldSlug===routeSlug?[]:[oldSlug])])].filter((slug)=>slug!==routeSlug)
    const project={...current,name:normalized,routeSlug,routeAliases,updatedAt:newest(current.updatedAt,now())}
    const sheets=await database.sheets.where('projectId').equals(projectId).toArray()
    const familyId = current.revisionFamilyId ?? current.id
    const family = await database.projectFamilies.get(familyId)
    assertValid(validateProject(project,sheets),'Renamed project')
    const familyProjects = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
    for (const member of familyProjects) {
      const renamed = member.id === project.id ? project : { ...member, name: normalized, updatedAt: newest(member.updatedAt, now()) }
      const memberSheets = member.id === project.id ? sheets : await database.sheets.where('projectId').equals(member.id).toArray()
      assertValid(validateProject(renamed,memberSheets),'Renamed project')
      await database.projects.put(renamed)
    }
    if (family) await database.projectFamilies.put({ ...family, name: normalized, updatedAt: now() })
    return project
  })
}
export async function saveSheetAndProjectTimestamp(sheet,projectTimestamp=now(), intent) {
  const dataErrors = validateWorksheet(sheet.data)
  assertValid(dataErrors, 'Worksheet')
  const moved = await database.transaction('rw', database.sheets, database.projects, database.attachments, database.boqSheetWorkbooks, async () => {
    const oldSheet = await database.sheets.get(sheet.id)
    const project = await database.projects.get(sheet.projectId)
    if (!oldSheet||!project) throw new Error('Cannot save a sheet whose project or sheet no longer exists.')
    assertCostDraft(project)
    assertNoLinkedSheetReplacement(oldSheet, sheet, await database.boqSheetWorkbooks.get(sheet.id), intent)
    const changed = await transitionAttachmentsInTransaction(sheet.id, oldSheet.data.rows, sheet.data.rows)
    const timestamp = newest(projectTimestamp, now(), oldSheet.updatedAt, project.updatedAt)
    await database.sheets.put({ ...sheet, updatedAt: newest(timestamp, sheet.updatedAt) })
    await database.projects.put({ ...project, boqCategoryAssignments: reconcileSheetBoqCategories(project.boqCategoryAssignments, sheet.id, oldSheet.data.rows, sheet.data.rows), updatedAt: timestamp })
    return changed
  })
  // Notify image views only after the sheet and attachment transaction commits.
  if (moved) attachmentChange(sheet.id)
}
export async function saveSheetsAndProjectTimestamp(sheets,projectTimestamp=now(), intents = new Map()) {
  if (!Array.isArray(sheets) || !sheets.length) return
  for (const sheet of sheets) assertValid(validateWorksheet(sheet.data), 'Worksheet')
  const projectId = sheets[0].projectId
  if (sheets.some((sheet) => sheet.projectId !== projectId)) throw new Error('A grouped save cannot span projects.')
  const movedSheetIds = await database.transaction('rw', database.sheets, database.projects, database.attachments, database.boqSheetWorkbooks, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('Cannot save sheets whose project no longer exists.')
    assertCostDraft(project)
    const oldSheets = await Promise.all(sheets.map((sheet) => database.sheets.get(sheet.id)))
    if (oldSheets.some((sheet) => !sheet)) throw new Error('Cannot save a grouped change because a worksheet no longer exists.')
    for (let index = 0; index < sheets.length; index += 1) assertNoLinkedSheetReplacement(oldSheets[index], sheets[index], await database.boqSheetWorkbooks.get(sheets[index].id), intents.get(sheets[index].id))
    const moved = []
    for (let index = 0; index < sheets.length; index++) {
      if (await transitionAttachmentsInTransaction(sheets[index].id, oldSheets[index].data.rows, sheets[index].data.rows)) moved.push(sheets[index].id)
    }
    const timestamp = newest(projectTimestamp, now(), project.updatedAt, ...oldSheets.map((sheet) => sheet.updatedAt))
    await database.sheets.bulkPut(sheets.map((sheet, index) => ({ ...sheet, updatedAt: newest(timestamp, sheet.updatedAt, oldSheets[index].updatedAt) })))
     const boqCategoryAssignments = sheets.reduce((assignments, sheet, index) => reconcileSheetBoqCategories(assignments, sheet.id, oldSheets[index].data.rows, sheet.data.rows), project.boqCategoryAssignments ?? {})
     await database.projects.put({ ...project, boqCategoryAssignments, updatedAt: timestamp })
    return moved
  })
  // Emit attachment updates after the atomic grouped transaction commits.
  movedSheetIds.forEach(attachmentChange)
}
/** Persist a Project Summary edit, including project-level unassigned items and image ownership, atomically. */
export async function saveReportTableChanges({ project, sheets, attachmentMoves = [], expectedBase }) {
  if (!project?.id) throw new Error('A Report edit requires an active project.')
  const movedSheetIds = await database.transaction('rw', database.projects, database.sheets, database.attachments, database.attachmentBlobs, database.boqSheetWorkbooks, async () => {
    const storedProject = await database.projects.get(project.id)
    if (!storedProject) throw new Error('The active project no longer exists.')
    assertCostDraft(storedProject)
    const storedSheets = await database.sheets.where('projectId').equals(project.id).toArray()
    if (expectedBase) assertReportMutationBase(storedProject, storedSheets, expectedBase)
    // A content-based Reports plan must not roll back a concurrent sheet rename/reorder.
    const storedById = new Map(storedSheets.map((sheet) => [sheet.id, sheet]))
    const replacements = new Map(sheets.map((sheet) => [sheet.id, expectedBase ? { ...storedById.get(sheet.id), data: sheet.data } : sheet]))
    const finalSheets = storedSheets.map((sheet) => replacements.get(sheet.id) ?? sheet)
    const boqCategoryAssignments = reconcileProjectBoqCategories(storedProject.boqCategoryAssignments, storedSheets, storedProject.unassignedItems, finalSheets, project.unassignedItems)
    const linkedWorkbooks = await database.boqSheetWorkbooks.where('projectId').equals(project.id).toArray()
    if (linkedWorkbooks.length) {
      const priorLinkedRows = storedSheets.flatMap((sheet) => sheet.data.rows.filter((row) => row.sourceItemId))
        .concat((storedProject.unassignedItems ?? []).flatMap((item) => (item.rows ?? []).filter((row) => row.sourceItemId)))
      const nextLinkedRows = finalSheets.flatMap((sheet) => sheet.data.rows.filter((row) => row.sourceItemId))
        .concat((project.unassignedItems ?? []).flatMap((item) => (item.rows ?? []).filter((row) => row.sourceItemId)))
      const retained = new Map(nextLinkedRows.map((row) => [row.id, row.sourceItemId]))
      if (priorLinkedRows.some((row) => retained.get(row.id) !== row.sourceItemId)) throw new Error('Whole-sheet replacement is blocked for a workbook-backed project. Imported item identities must survive Reports moves.')
    }
    for (const sheet of finalSheets) assertValid(validateWorksheet(sheet.data), 'Report worksheet')
    assertValid(validateProject({ ...project, boqCategoryAssignments, updatedAt: storedProject.updatedAt }, finalSheets), 'Report project')
    const moveSnapshots = []
    for (const move of attachmentMoves) {
      if (!move.fromSheetId || !move.toSheetId || (move.fromSheetId === move.toSheetId && normalizeBoqCode(move.fromCode) === normalizeBoqCode(move.toCode))) continue
      const sourceGroup = await database.attachments.where('[sheetId+boqCode]').equals([move.fromSheetId, normalizeBoqCode(move.fromCode)]).toArray()
      const selectedRowIds = new Set(move.rowIds ?? [])
      const source = []
      for (const attachment of sourceGroup) {
        if (!Array.isArray(attachment.itemRowIds)) {
          if (sourceGroup.length > 1) throw new Error(`Images for BOQ item ${move.fromCode} have ambiguous ownership and cannot be moved safely.`)
          source.push(attachment)
          continue
        }

        const ownerRowIds = attachment.itemRowIds
        if (!ownerRowIds.length) throw new Error(`Images for BOQ item ${move.fromCode} have no resource-row ownership and cannot be moved safely.`)
        const matchingOwnerCount = ownerRowIds.filter((rowId) => selectedRowIds.has(rowId)).length
        if (matchingOwnerCount > 0 && matchingOwnerCount < ownerRowIds.length) {
          throw new Error(`Image ownership for BOQ item ${move.fromCode} is shared across resource rows and cannot be moved safely.`)
        }
        if (matchingOwnerCount === ownerRowIds.length && ownerRowIds.length > 0) source.push(attachment)
      }
      const target = await database.attachments.where('[sheetId+boqCode]').equals([move.toSheetId, normalizeBoqCode(move.toCode)]).toArray()
      moveSnapshots.push({ move, source, nextPosition: target.reduce((max, item) => Math.max(max, item.position), -1) + 1 })
    }
    const moved = new Set(), affectedGroups = new Set()
    for (const { move, source, nextPosition } of moveSnapshots) {
      let position = nextPosition
      for (const attachment of source) {
        const next = { ...attachment, sheetId: move.toSheetId, boqCode: normalizeBoqCode(move.toCode), originCode: attachment.originCode ?? attachment.boqCode, itemRowIds: [...move.rowIds], position: position++ }
        await database.attachments.put(next)
        const blob = await database.attachmentBlobs.get(attachment.id)
        if (blob) await database.attachmentBlobs.put({ ...blob, sheetId: move.toSheetId })
        moved.add(move.fromSheetId); moved.add(move.toSheetId)
        affectedGroups.add(`${move.toSheetId}\u0000${normalizeBoqCode(move.toCode)}`)
      }
    }
    for (const key of affectedGroups) {
      const [sheetId, code] = key.split('\u0000')
      const group = (await database.attachments.where('[sheetId+boqCode]').equals([sheetId, code]).toArray()).sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
      await database.attachments.bulkPut(group.map((attachment, position) => ({ ...attachment, position })))
    }
    const timestamp = newest(now(), storedProject.updatedAt)
    if (sheets.length) await database.sheets.bulkPut([...replacements.values()].map((sheet) => ({ ...sheet, updatedAt: newest(timestamp, sheet.updatedAt) })))
    await database.projects.put({ ...storedProject, unassignedItems: project.unassignedItems ?? [], boqCategoryAssignments, updatedAt: timestamp })
    return [...moved]
  })
  movedSheetIds.forEach(attachmentChange)
  return true
}

/** Atomically applies resource rates to worksheet and unassigned rows after stale-preview validation. */
export async function applyProjectResourceRates(projectId, changes, expectedRows) {
  return database.transaction('rw', database.projects, database.sheets, async () => {
    const project = await database.projects.get(projectId)
    if (!project) throw new Error('The project no longer exists.')
    assertCostDraft(project)
    const sheets = (await database.sheets.where('projectId').equals(projectId).toArray()).sort((a, b) => a.position - b.position)
    const actual = new Map()
    for (const sheet of sheets) for (const row of sheet.data.rows) actual.set(`sheet:${sheet.id}:${row.id}`, row)
    for (const item of project.unassignedItems ?? []) for (const row of item.rows ?? []) actual.set(`item:${item.id}:${row.id}`, row)
    const keyFor = (snapshot) => `${snapshot.sheetId ? `sheet:${snapshot.sheetId}` : `item:${snapshot.itemId}`}:${snapshot.rowId}`
    if (!Array.isArray(expectedRows) || expectedRows.length !== actual.size || expectedRows.some((snapshot) => {
      const row = actual.get(keyFor(snapshot))
      return !row || row.resource !== snapshot.resource || row.unit !== snapshot.unit || row.rate !== snapshot.rate
        || (row.expressions?.rate ?? null) !== snapshot.rateExpression || row.cqbi !== snapshot.cqbi
        || row.cr !== snapshot.cr || row.boqQty !== snapshot.boqQty
    })) throw new Error('Project costs changed; refresh the preview and confirm again.')
    const byKey = new Map(changes.map((change) => [change.key, change]))
    const update = (row) => {
      const change = byKey.get(getProjectResourceKey(row.resource, row.unit))
      if (change) setNumericEditValue(row, 'rate', { value: change.rate, expression: change.expression ?? null })
    }
    const nextSheets = sheets.map((sheet) => ({ ...sheet, data: { ...sheet.data, rows: sheet.data.rows.map((row) => ({ ...row, expressions: row.expressions ? { ...row.expressions } : row.expressions })) } }))
    nextSheets.forEach((sheet) => sheet.data.rows.forEach(update))
    const nextProject = { ...project, unassignedItems: (project.unassignedItems ?? []).map((item) => ({ ...item, rows: (item.rows ?? []).map((row) => { const next = { ...row, expressions: row.expressions ? { ...row.expressions } : row.expressions }; update(next); return next }) })) }
    for (const sheet of nextSheets) assertValid(validateWorksheet(sheet.data), 'Resource rate update')
    assertValid(validateProject(nextProject, nextSheets), 'Resource rate update')
    const timestamp = newest(now(), project.updatedAt)
    await database.sheets.bulkPut(nextSheets.map((sheet) => ({ ...sheet, updatedAt: timestamp })))
    const savedProject = { ...nextProject, updatedAt: timestamp }
    await database.projects.put(savedProject)
    return { project: savedProject, sheets: nextSheets.map((sheet) => ({ ...sheet, updatedAt: timestamp })) }
  })
}
export async function createSheet(projectId,name,defaultRemarkVisible=false) {
  return database.transaction('rw',database.projects,database.sheets,async()=>{
    const project=await database.projects.get(projectId); if(!project) throw new Error('Project not found.')
    assertCostDraft(project)
    const sheets=await database.sheets.where('projectId').equals(projectId).toArray(); if(sheets.length>=100) throw new Error('A project cannot contain more than 100 sheets.')
    const sheet=createSheetRecord(projectId,name,sheets.length,now(),defaultRemarkVisible); const next=[...sheets,sheet]; assertValid(validateProject({...project,activeSheetId:sheet.id},next),'New sheet')
    const timestamp=newest(now(),project.updatedAt); await database.sheets.add({...sheet,updatedAt:timestamp}); await database.projects.put({...project,activeSheetId:sheet.id,updatedAt:timestamp}); return sheet
  })
}
export async function renameSheet(sheetId,name) {
  return database.transaction('rw',database.projects,database.sheets,async()=>{
    const sheet=await database.sheets.get(sheetId); if(!sheet) throw new Error('Sheet not found.')
    const project=await database.projects.get(sheet.projectId); const sheets=await database.sheets.where('projectId').equals(sheet.projectId).toArray()
    assertCostDraft(project)
    const renamed={...sheet,name:normalizeText(name)}; assertValid(validateProject(project,sheets.map((item)=>item.id===sheetId?renamed:item)),'Renamed sheet')
    const timestamp=newest(now(),project.updatedAt); await database.sheets.put({...renamed,updatedAt:timestamp}); await database.projects.put({...project,updatedAt:timestamp}); return renamed
  })
}
export async function duplicateSheet(sheetId,name) {
  return database.transaction('rw', database.projects, database.sheets, database.attachments, database.attachmentBlobs, async () => {
    const source = await database.sheets.get(sheetId)
    if (!source) throw new Error('Sheet not found.')
    if (source.data.rows.some((row) => row.sourceItemId)) throw new Error('This worksheet contains imported BOQ items and cannot be duplicated independently. Duplicate the whole project to retain its original workbook safely.')
    const project = await database.projects.get(source.projectId)
    assertCostDraft(project)
    const sheets = (await database.sheets.where('projectId').equals(source.projectId).toArray()).sort((a, b) => a.position - b.position)
    if (sheets.length >= 100) throw new Error('A project cannot contain more than 100 sheets.')
    const position = source.position + 1
    const timestamp = newest(now(), project.updatedAt)
    const copy = { ...structuredClone(source), id: createId(), name: normalizeText(name), position, data: cloneWithNewRowIds(source.data), createdAt: timestamp, updatedAt: timestamp }
    const next = sheets.map((s) => s.position >= position ? { ...s, position: s.position + 1 } : s)
    next.splice(position, 0, copy)
    assertValid(validateProject(project, next), 'Duplicated sheet')
    const attachments = await duplicateSheetAttachments(source, copy)
    await database.sheets.bulkPut(next.map((s) => ({ ...s, updatedAt: timestamp })))
    if (attachments.metadata.length) await database.attachments.bulkAdd(attachments.metadata)
    if (attachments.imageBlobs.length) await database.attachmentBlobs.bulkAdd(attachments.imageBlobs)
    await database.projects.put({ ...project, updatedAt: timestamp })
    return copy
  })
}
export async function deleteSheet(sheetId) {
  return database.transaction('rw',database.projects,database.sheets,database.attachments,database.attachmentBlobs,database.boqSheetWorkbooks,database.boqWorkbookBlobs,async()=>{
    const sheet=await database.sheets.get(sheetId); if(!sheet) return null
    const project=await database.projects.get(sheet.projectId); const sheets=(await database.sheets.where('projectId').equals(sheet.projectId).toArray()).sort((a,b)=>a.position-b.position)
    assertCostDraft(project)
    if(sheets.length===1) throw new Error('The only sheet in a project cannot be deleted.')
    const linkedWorkbook = await database.boqSheetWorkbooks.get(sheetId)
    if (linkedWorkbook) {
      const ids = new Set(linkedWorkbook.references.map((reference) => reference.sourceItemId))
      if (sheets.some((item) => item.id !== sheetId && item.data.rows.some((row) => ids.has(row.sourceItemId))) || (project.unassignedItems ?? []).some((item) => ids.has(item.sourceItemId) || item.rows?.some((row) => ids.has(row.sourceItemId)))) throw new Error('Cannot delete this worksheet while its imported BOQ items are on another worksheet or in Unassigned.')
    }
    const workbookRecords = await database.boqSheetWorkbooks.where('projectId').equals(sheet.projectId).toArray()
    const foreignSourceIds = new Set(workbookRecords.filter((record) => record.sheetId !== sheetId).flatMap((record) => record.references.map((reference) => reference.sourceItemId)))
    if (sheet.data.rows.some((row) => foreignSourceIds.has(row.sourceItemId))) throw new Error('Cannot delete this worksheet while it contains imported items owned by another worksheet BOQ.')
    const rest=sheets.filter((s)=>s.id!==sheetId).map((s,index)=>({...s,position:index})); const active=project.activeSheetId===sheetId?rest[Math.min(sheet.position,rest.length-1)].id:project.activeSheetId; const timestamp=newest(now(),project.updatedAt)
    const attachmentIds=await database.attachments.where('sheetId').equals(sheetId).primaryKeys();await database.attachmentBlobs.bulkDelete(attachmentIds);await database.attachments.bulkDelete(attachmentIds); if(linkedWorkbook){await database.boqSheetWorkbooks.delete(sheetId);await database.boqWorkbookBlobs.delete(linkedWorkbook.workbookId)} await database.sheets.delete(sheetId); await database.sheets.bulkPut(rest.map((s)=>({...s,updatedAt:timestamp})))
    const unassignedItems=(project.unassignedItems??[]).map((item)=>item.attachmentSheetId===sheetId?{...item,attachmentSheetId:null,attachmentCode:''}:item)
    await database.projects.put({...project,unassignedItems,activeSheetId:active,updatedAt:timestamp}); return active
  })
}
export async function duplicateProject(projectId,name,{ asRevision = false } = {}) {
  await flushRfiProject(projectId)
  await flushResourceScenarioDocument(projectId)
  const source=await loadProjectWithSheets(projectId); if(!source) throw new Error('Project not found.')
  const sourceScenarioDocument = await loadResourceScenarioDocument(projectId)
  const timestamp=now(), projectMap=new Map([[source.project.id,createId()]]), sheetMap=new Map(source.sheets.map((s)=>[s.id,createId()]))
  const sheets=source.sheets.map((s)=>({...structuredClone(s),id:sheetMap.get(s.id),projectId:projectMap.get(source.project.id),data:cloneWithNewRowIds(s.data),createdAt:timestamp,updatedAt:timestamp}))
  const assemblies=source.assemblies.map((assembly)=>({...structuredClone(assembly),id:createId(),projectId:projectMap.get(source.project.id),createdAt:timestamp,updatedAt:timestamp}))
  const sourceBoqs = await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
  const sourceBoqBlobs = new Map(await Promise.all(sourceBoqs.map(async (metadata) => [metadata.workbookId, await database.boqWorkbookBlobs.get(metadata.workbookId)])))
  if (sourceBoqs.some((metadata) => !sourceBoqBlobs.get(metadata.workbookId)?.blob)) throw new Error('An original BOQ workbook is missing; project duplication was cancelled.')
  const workbookIds = new Map(sourceBoqs.map((metadata) => [metadata.workbookId, createId()]))
  const sourceIds = new Set([...sourceBoqs.flatMap((boq) => boq.references.map((reference) => reference.sourceItemId)), ...source.sheets.flatMap((item) => item.data.rows.map((row) => row.sourceItemId).filter(Boolean)), ...(source.project.unassignedItems ?? []).flatMap((item) => [item.sourceItemId, ...(item.rows ?? []).map((row) => row.sourceItemId)].filter(Boolean))])
  const sourceItemIds = new Map([...sourceIds].map((id) => [id, createId()]))
  for (const copy of sheets) {
    copy.data.rows = copy.data.rows.map((row) => row.sourceItemId ? { ...row, sourceItemId: sourceItemIds.get(row.sourceItemId) } : row)
    if (copy.data.reportItemText) copy.data.reportItemText = Object.fromEntries(Object.entries(copy.data.reportItemText).map(([id, value]) => [sourceItemIds.get(id) ?? id, value]))
  }
  const rowIdMap=new Map()
  for (const original of source.sheets) {
    const copy = sheets.find((sheet) => sheet.id === sheetMap.get(original.id))
    original.data.rows.forEach((row, index) => { if (copy?.data.rows[index]) rowIdMap.set(row.id, copy.data.rows[index].id) })
  }
  source.project.unassignedItems?.forEach((item)=>item.rows.forEach((row)=>rowIdMap.set(row.id,createId())))
   const unassignedIdMap=new Map((source.project.unassignedItems??[]).map((item)=>[item.id,createId()]))
   const project={...source.project,id:projectMap.get(source.project.id),revisionFamilyId:projectMap.get(source.project.id),projectRevisionNumber:0,sourceProjectId:null,sourceReleaseId:null,costRevisionState:'draft',latestCostRevisionNumber:null,legacyBaselinePending:false,boqCategoryAssignments:remapBoqCategoryAssignments(source.project.boqCategoryAssignments,{sheetIds:sheetMap,sourceIds:sourceItemIds,unassignedIds:unassignedIdMap}),unassignedItems:(source.project.unassignedItems??[]).map((item)=>({...structuredClone(item),id:unassignedIdMap.get(item.id),...(item.sourceItemId?{sourceItemId:sourceItemIds.get(item.sourceItemId)}:{}),attachmentSheetId:sheetMap.get(item.attachmentSheetId)??null,rows:item.rows.map((row)=>({...row,id:rowIdMap.get(row.id),...(row.sourceItemId?{sourceItemId:sourceItemIds.get(row.sourceItemId)}:{})}))})),name,routeSlug:createUniqueProjectRouteSlug(name,await database.projects.toArray()),routeAliases:[],activeSheetId:sheetMap.get(source.project.activeSheetId),createdAt:timestamp,updatedAt:timestamp}
  assertValid(validateProject(project,sheets),'Duplicated project')
   const clonedBoqs = sourceBoqs.map((boq) => { const workbookId = workbookIds.get(boq.workbookId); return { ...structuredClone(boq), projectId: project.id, sheetId: sheetMap.get(boq.sheetId), workbookId, references: boq.references.map((reference) => ({ ...reference, workbookId, sourceItemId: sourceItemIds.get(reference.sourceItemId) })) } })
      await database.transaction('rw',database.projects,database.projectFamilies,database.sheets,database.assemblies,database.attachments,database.attachmentBlobs,database.rfiDocuments,database.rfiImageBlobs,database.boqSheetWorkbooks,database.boqWorkbookBlobs,database.resourceScenarioDocuments,async()=>{
      const liveSheets = (await database.sheets.where('projectId').equals(projectId).toArray()).sort((a, b) => a.position - b.position)
      const liveAssemblies = (await database.assemblies.where('projectId').equals(projectId).toArray()).sort((a, b) => a.id.localeCompare(b.id))
      const expectedAssemblies = [...source.assemblies].sort((a, b) => a.id.localeCompare(b.id))
      const liveBoqs = (await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()).sort((a, b) => a.workbookId.localeCompare(b.workbookId))
      const expectedBoqs = [...sourceBoqs].sort((a, b) => a.workbookId.localeCompare(b.workbookId))
      if (JSON.stringify(await database.projects.get(projectId)) !== JSON.stringify(source.project)
        || JSON.stringify(liveSheets) !== JSON.stringify(source.sheets)
        || JSON.stringify(liveAssemblies) !== JSON.stringify(expectedAssemblies)
        || JSON.stringify(liveBoqs) !== JSON.stringify(expectedBoqs)) throw new Error('Project changed while duplication was being prepared. Refresh and retry.')
      if (asRevision) {
        const liveSource = await database.projects.get(projectId)
        if (!liveSource) throw new Error('Project not found.')
        const familyId = liveSource.revisionFamilyId ?? liveSource.id
        const family = await database.projectFamilies.get(familyId)
        if (!family) throw new Error('Project family is unavailable; no revision was created.')
        const number = family.nextRevisionNumber
        project.revisionFamilyId = familyId
        project.projectRevisionNumber = number
        project.sourceProjectId = projectId
         project.name = family.name
         project.routeSlug = createUniqueProjectRouteSlug(`${family.name}-revision-${number}`, await database.projects.toArray())
         if (await database.projects.where('[revisionFamilyId+projectRevisionNumber]').equals([familyId, number]).first()) throw new Error('Another revision workspace was created at the same time. Retry the operation.')
         assertValid(validateProject(project, sheets), 'Revision workspace')
     }
    const sourceRfi=await database.rfiDocuments.get(projectId)
    const sourceRfiImages=await database.rfiImageBlobs.where('projectId').equals(projectId).toArray()
    const rfiImageIds=new Map(sourceRfiImages.map((image)=>[image.id,createId()]))
    const rfiDocument=remapRfiDocument(sourceRfi, project.id, rfiImageIds, timestamp)
    const rfiImages=sourceRfiImages.map((image)=>({...image,id:rfiImageIds.get(image.id),projectId:project.id,createdAt:timestamp}))
    const metadata=[],imageBlobs=[]
     for(const original of source.sheets){const target=sheets.find((sheet)=>sheet.id===sheetMap.get(original.id));const copies=await duplicateSheetAttachments(original,target,rowIdMap);metadata.push(...copies.metadata);imageBlobs.push(...copies.imageBlobs)}
     await database.projects.add(project);await database.resourceScenarioDocuments.add(remapResourceScenarioDocument(sourceScenarioDocument, project.id));await database.sheets.bulkAdd(sheets);if(assemblies.length)await database.assemblies.bulkAdd(assemblies);if(metadata.length)await database.attachments.bulkAdd(metadata);if(imageBlobs.length)await database.attachmentBlobs.bulkAdd(imageBlobs);if(rfiDocument)await database.rfiDocuments.add(rfiDocument);if(rfiImages.length)await database.rfiImageBlobs.bulkAdd(rfiImages);if(clonedBoqs.length){await database.boqSheetWorkbooks.bulkAdd(clonedBoqs);await database.boqWorkbookBlobs.bulkAdd(clonedBoqs.map((boq,index)=>({workbookId:boq.workbookId,projectId:project.id,blob:sourceBoqBlobs.get(sourceBoqs[index].workbookId).blob}))) }
    if (asRevision) {
      const familyId = project.revisionFamilyId
      const family = await database.projectFamilies.get(familyId)
      await database.projectFamilies.put({ ...family, selectedRevisionId: project.id, nextRevisionNumber: project.projectRevisionNumber + 1, updatedAt: timestamp })
    } else {
      await database.projectFamilies.add({ id: project.id, name, selectedRevisionId: project.id, nextRevisionNumber: 1, createdAt: timestamp, updatedAt: timestamp })
    }
  })
  return {project,sheets,assemblies}
}
export async function listProjectRevisionFamily(projectId) {
  const source = await database.projects.get(projectId)
  if (!source) throw new Error('Project not found.')
  const familyId = source.revisionFamilyId ?? source.id
  const family = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
  if (!family.some((project) => project.id === source.id)) family.push({ ...source, revisionFamilyId: familyId, projectRevisionNumber: source.projectRevisionNumber ?? 0, sourceProjectId: source.sourceProjectId ?? null, sourceReleaseId: source.sourceReleaseId ?? null })
  const familyRecord = await database.projectFamilies.get(familyId)
  return family
    .sort((left, right) => (left.projectRevisionNumber ?? 0) - (right.projectRevisionNumber ?? 0))
    .map((project) => ({ ...project, familyName: familyRecord?.name ?? project.name, selected: project.id === familyRecord?.selectedRevisionId }))
}

/** Read family projects and their own sheets, then derive each card's metrics. */
export async function listProjectRevisionSummaries(projectId) {
  return database.transaction('r', database.projects, database.projectFamilies, database.sheets, async () => {
    const family = await listProjectRevisionFamily(projectId)
    const projectIds = new Set(family.map((revision) => revision.id))
    const sheets = await database.sheets.where('projectId').anyOf([...projectIds]).toArray()
    const sheetsByProjectId = new Map(family.map((revision) => [revision.id, []]))
    for (const sheet of sheets) sheetsByProjectId.get(sheet.projectId)?.push(sheet)
    return family.map((revision) => ({
      ...revision,
      summary: summarizeProjectRevision(revision, sheetsByProjectId.get(revision.id) ?? []),
    }))
  })
}

export async function selectProjectRevision(familyId, revisionId) {
  return database.transaction('rw', database.projectFamilies, database.projects, async () => {
    const family = await database.projectFamilies.get(familyId)
    const revision = await database.projects.get(revisionId)
    if (!family || !revision || (revision.revisionFamilyId ?? revision.id) !== familyId) throw new Error('That revision is not part of this project.')
    if (family.selectedRevisionId !== revisionId) await database.projectFamilies.put({ ...family, selectedRevisionId: revisionId, updatedAt: now() })
    return revision
  })
}

async function deleteProjectRecords(projectId) {
  await database.sheets.where('projectId').equals(projectId).delete()
  await database.assemblies.where('projectId').equals(projectId).delete()
  await database.attachments.where('projectId').equals(projectId).delete()
  await database.attachmentBlobs.where('projectId').equals(projectId).delete()
  await database.rfiDocuments.delete(projectId)
  await database.rfiImageBlobs.where('projectId').equals(projectId).delete()
  await database.boqWorkbookBlobs.where('projectId').equals(projectId).delete()
  await database.boqSheetWorkbooks.where('projectId').equals(projectId).delete()
  await database.costRevisions.where('projectId').equals(projectId).delete()
  await database.costRevisionAssets.where('projectId').equals(projectId).delete()
  await database.resourceScenarioDocuments.delete(projectId)
  await database.projects.delete(projectId)
}

const revisionOwnedTables = () => [database.sheets, database.assemblies, database.attachments, database.attachmentBlobs,
  database.rfiDocuments, database.rfiImageBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs,
  database.costRevisions, database.costRevisionAssets, database.resourceScenarioDocuments]

async function readRevisionOwnedRecords(projectId) {
  return {
    projectId,
    sheets: await database.sheets.where('projectId').equals(projectId).toArray(),
    assemblies: await database.assemblies.where('projectId').equals(projectId).toArray(),
    attachments: await database.attachments.where('projectId').equals(projectId).toArray(),
    attachmentBlobs: await database.attachmentBlobs.where('projectId').equals(projectId).toArray(),
    rfiDocument: await database.rfiDocuments.get(projectId),
    rfiImageBlobs: await database.rfiImageBlobs.where('projectId').equals(projectId).toArray(),
    boqSheetWorkbooks: await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray(),
    boqWorkbookBlobs: await database.boqWorkbookBlobs.where('projectId').equals(projectId).toArray(),
    costRevisions: await database.costRevisions.where('projectId').equals(projectId).toArray(),
    costRevisionAssets: await database.costRevisionAssets.where('projectId').equals(projectId).toArray(),
    resourceScenarioDocument: await database.resourceScenarioDocuments.get(projectId) ?? createEmptyResourceScenarioDocument(projectId),
  }
}

async function restoreRevisionOwnedRecords(records) {
  for (const name of ['sheets', 'assemblies', 'attachments', 'attachmentBlobs', 'rfiImageBlobs', 'boqSheetWorkbooks',
    'boqWorkbookBlobs', 'costRevisions', 'costRevisionAssets']) {
    if (records[name]?.length) await database[name].bulkAdd(records[name])
  }
  if (records.rfiDocument) await database.rfiDocuments.add(records.rfiDocument)
  await database.resourceScenarioDocuments.put(records.resourceScenarioDocument ?? createEmptyResourceScenarioDocument(records.projectId ?? records.sheets?.[0]?.projectId))
}

export async function deleteProjectRevision(familyId, revisionId) {
  const target = await database.projects.get(revisionId)
  if (!target || (target.revisionFamilyId ?? target.id) !== familyId) throw new Error('That revision is not part of this project.')
  await saveCoordinator.flushProject(revisionId)
  await flushRfiProject(revisionId)
  return database.transaction('rw', database.projectFamilies, database.projects, database.deletedProjectRevisions, ...revisionOwnedTables(), async () => {
      const family = await database.projectFamilies.get(familyId)
      const revision = await database.projects.get(revisionId)
      if (!family || !revision || (revision.revisionFamilyId ?? revision.id) !== familyId) throw new Error('That revision is no longer available.')
      const remaining = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
      if (remaining.length <= 1) throw new Error('The last revision cannot be deleted. To remove this project, use Delete project on the Projects page.')
      if (await database.deletedProjectRevisions.get(revisionId)) throw new Error('This revision is already in Deleted revisions.')
      const survivors = remaining.filter((item) => item.id !== revisionId)
      const nextRevisionId = family.selectedRevisionId === revisionId
        ? [...survivors].sort((left, right) => (right.projectRevisionNumber ?? 0) - (left.projectRevisionNumber ?? 0))[0].id
        : family.selectedRevisionId
      const records = await readRevisionOwnedRecords(revisionId)
      await database.deletedProjectRevisions.add({ revisionId, familyId, revisionNumber: revision.projectRevisionNumber ?? 0,
        deletedAt: now(), wasSelected: family.selectedRevisionId === revisionId, selectedSurvivorId: nextRevisionId,
        project: revision, records })
      await deleteProjectRecords(revisionId)
      await database.projectFamilies.put({ ...family, selectedRevisionId: nextRevisionId, updatedAt: now() })
      return { deletedFamily: false, nextRevisionId }
    })
}

export async function listDeletedProjectRevisions(familyId) {
  return (await database.deletedProjectRevisions.where('familyId').equals(familyId).toArray())
    .map(({ revisionId, familyId: deletedFamilyId, revisionNumber, deletedAt, wasSelected }) => ({ revisionId, familyId: deletedFamilyId, revisionNumber, deletedAt, wasSelected }))
    .sort((left, right) => right.revisionNumber - left.revisionNumber)
}

export async function restoreDeletedProjectRevision(familyId, revisionId) {
  return database.transaction('rw', database.projectFamilies, database.projects, database.deletedProjectRevisions, ...revisionOwnedTables(), async () => {
    const family = await database.projectFamilies.get(familyId)
    const entry = await database.deletedProjectRevisions.get(revisionId)
    if (!family || !entry || entry.familyId !== familyId) throw new Error('That deleted revision is no longer available.')
    const live = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
    if (live.some((project) => project.id === revisionId || project.projectRevisionNumber === entry.revisionNumber)) {
      throw new Error('A live revision already uses this revision number or identity; restoration was cancelled.')
    }
    const liveProjects = await database.projects.toArray()
    if (liveProjects.some((project) => project.id === revisionId)) throw new Error('Another project already uses this revision ID; restoration was cancelled.')
    const occupied = new Set(liveProjects.flatMap((project) => [project.id, getProjectRouteSlug(project), ...(project.routeAliases ?? [])]))
    const restoredProject = { ...entry.project, name: family.name }
    const originalSlug = getProjectRouteSlug(restoredProject)
    if (occupied.has(originalSlug)) restoredProject.routeSlug = createUniqueProjectRouteSlug(`${family.name}-revision-${entry.revisionNumber}`, liveProjects)
    else restoredProject.routeSlug = originalSlug
    restoredProject.routeAliases = [...new Set((restoredProject.routeAliases ?? []).filter((alias) => alias !== restoredProject.routeSlug && !occupied.has(alias)))]
    if (validateProjectRouteIdentities([...liveProjects, restoredProject]).length) throw new Error('A safe project route could not be assigned; restoration was cancelled.')
    await database.projects.add(restoredProject)
    await restoreRevisionOwnedRecords(entry.records)
    const restoreSelection = entry.wasSelected && family.selectedRevisionId === entry.selectedSurvivorId
    if (restoreSelection) await database.projectFamilies.put({ ...family, selectedRevisionId: revisionId, updatedAt: now() })
    await database.deletedProjectRevisions.delete(revisionId)
    return { project: restoredProject, selected: restoreSelection, selectedRevisionId: restoreSelection ? revisionId : family.selectedRevisionId }
  })
}

export async function deleteProjectFamily(familyId) {
  const revisions = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
  for (const revision of revisions) {
    await saveCoordinator.flushProject(revision.id)
    await flushRfiProject(revision.id)
  }
  return database.transaction('rw', database.projectFamilies, database.projects, database.deletedProjectRevisions, database.sheets, database.assemblies, database.attachments,
    database.attachmentBlobs, database.rfiDocuments, database.rfiImageBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs,
    database.costRevisions, database.costRevisionAssets, database.resourceScenarioDocuments, async () => {
      const current = await database.projects.where('revisionFamilyId').equals(familyId).toArray()
      for (const revision of current) await deleteProjectRecords(revision.id)
      await database.deletedProjectRevisions.where('familyId').equals(familyId).delete()
      await database.projectFamilies.delete(familyId)
    })
}

export async function createNextProjectRevision(projectId) {
  return duplicateProject(projectId, 'New revision', { asRevision: true })
}
export async function deleteProject(projectId) {
  const project = await database.projects.get(projectId)
  if (!project) return
  return deleteProjectFamily(project.revisionFamilyId ?? project.id)
}
export async function readSettings() { let settings=await database.settings.get('app'); if(!settings){settings=createAppSettings();await database.settings.add(settings)} else if(settings.schemaVersion===1||settings.schemaVersion===2) { settings=migrateAppSettings(settings); await database.settings.put(settings) } assertValid(validateSettings(settings),'Persisted settings'); return settings }
export async function writeSettings(settings) { assertValid(validateSettings(settings),'Settings'); await database.settings.put(settings); return settings }

const LEARNED_PHRASE_LIMIT = 500
const LEARNED_WORD_LIMIT = 2000
const REMARK_WORD_BACKFILL_KEY = 'reports-remark-word-history-backfill-v1'
const RFI_REMARK_BACKFILL_KEY = 'rfi-smart-writing-history-backfill-v1'
const REMARK_WORD_GENERATION_KEY = 'reports-remark-word-generation'
const REMARK_WORD_PENDING_PREFIX = 'pending:'
// A staged event keeps a lease so another tab or a history load cannot treat an
// in-flight save as stale. The session id keeps this tab's recoverable failures
// pending even after the flush error has been reported.
const REMARK_WORD_LEASE_MS = 5 * 60 * 1000
const remarkWordSessionId = createId()
export async function listLearnedRemarkPhrases() {
  return (await database.learnedRemarkPhrases.toArray()).sort((a,b)=>b.frequency-a.frequency||b.lastUsedAt.localeCompare(a.lastUsedAt))
}
export async function saveLearnedRemarkPhrases(phrases) {
  const timestamp=now()
  await database.transaction('rw',database.learnedRemarkPhrases,async()=>{
    for(const phrase of phrases){
      const key=String(phrase).trim().toLocaleLowerCase()
      const text=String(phrase).trim()
      if(!key||key.length>160)continue
      const previous=await database.learnedRemarkPhrases.get(key)
      await database.learnedRemarkPhrases.put({key,text:previous?.text??text,frequency:(previous?.frequency??0)+1,lastUsedAt:timestamp})
    }
    const all=await database.learnedRemarkPhrases.toArray()
    if(all.length>LEARNED_PHRASE_LIMIT){
      all.sort((a,b)=>b.frequency-a.frequency||b.lastUsedAt.localeCompare(a.lastUsedAt))
      await database.learnedRemarkPhrases.bulkDelete(all.slice(LEARNED_PHRASE_LIMIT).map(item=>item.key))
    }
  })
}
export async function deleteLearnedRemarkPhrase(key) { await database.learnedRemarkPhrases.delete(String(key).toLocaleLowerCase()) }
export async function clearLearnedRemarkPhrases() { await database.learnedRemarkPhrases.clear() }

function collectRemarkWordRecordsFromSheets(sheets) {
  if (!writingPreferences().learning) return []
  const words = new Map()
  for (const sheet of sheets) {
    const remarks = [
      ...Object.values(sheet.data?.reportRemarks ?? {}),
      ...Object.values(sheet.data?.reportItemText ?? {}).map((itemText) => itemText?.remark ?? ''),
    ]
    const savedAt = Number.isFinite(Date.parse(sheet.updatedAt)) ? sheet.updatedAt : now()
    for (const remark of remarks) for (const { key, word } of extractRemarkWords(remark)) {
      const current = words.get(key) ?? { key, word, frequency: 0, lastUsedAt: savedAt }
      current.frequency += 1
      if (Date.parse(savedAt) > Date.parse(current.lastUsedAt)) current.lastUsedAt = savedAt
      if (word.length > current.word.length) current.word = word
      words.set(key, current)
    }
  }
  return [...words.values()]
}

function collectRemarkWordRecordsFromRfi(documents) {
  if (!writingPreferences().learning) return []
  const words = new Map()
  for (const document of documents) for (const row of getAllRfiRows(document)) for (const cell of Object.values(row.cells ?? {})) {
    const text = extractRfiCellPlainText(cell)
    const savedAt = row.updatedAt ?? document.updatedAt ?? now()
    for (const { key, word } of extractRemarkWords(text)) {
      const current = words.get(key) ?? { key, word, frequency: 0, lastUsedAt: savedAt }
      current.frequency += 1
      if (Date.parse(savedAt) > Date.parse(current.lastUsedAt)) current.lastUsedAt = savedAt
      if (word.length > current.word.length) current.word = word
      words.set(key, current)
    }
  }
  return [...words.values()]
}

function collectRemarkPhraseRecordsFromRfi(documents) {
  if (!writingPreferences().learning) return []
  const phrases = new Map()
  for (const document of documents) for (const row of getAllRfiRows(document)) for (const cell of Object.values(row.cells ?? {})) {
    const savedAt = row.updatedAt ?? document.updatedAt ?? now()
    for (const text of extractRemarkPhrases(extractRfiCellPlainText(cell))) {
      const key = text.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
      const record = phrases.get(key) ?? { key, text, frequency: 0, lastUsedAt: savedAt }
      record.frequency += 1
      if (Date.parse(savedAt) > Date.parse(record.lastUsedAt)) record.lastUsedAt = savedAt
      phrases.set(key, record)
    }
  }
  return [...phrases.values()]
}

async function upsertLearnedWordRecords(table, incoming) {
  if (!incoming.length) return
  const grouped = new Map()
  for (const record of incoming) {
    const current = grouped.get(record.key)
    if (!current) grouped.set(record.key, { ...record })
    else {
      current.frequency += record.frequency
      if (record.word.length > current.word.length) current.word = record.word
      if (Date.parse(record.lastUsedAt) > Date.parse(current.lastUsedAt)) current.lastUsedAt = record.lastUsedAt
    }
  }
  incoming = [...grouped.values()]
  const keys = incoming.map((record) => record.key)
  const existing = await table.bulkGet(keys)
  await table.bulkPut(incoming.map((record, index) => {
    const previous = existing[index]
    return {
      ...record,
      word: previous?.word ?? record.word,
      frequency: (previous?.frequency ?? 0) + record.frequency,
      lastUsedAt: !previous || Date.parse(record.lastUsedAt) >= Date.parse(previous.lastUsedAt) ? record.lastUsedAt : previous.lastUsedAt,
    }
  }))
  const all = await table.toArray()
  if (all.length > LEARNED_WORD_LIMIT) {
    all.sort((a, b) => b.frequency - a.frequency || b.lastUsedAt.localeCompare(a.lastUsedAt))
    await table.bulkDelete(all.slice(LEARNED_WORD_LIMIT).map((record) => record.key))
  }
}

/** Backfill once from saved Reports Remarks in every local project and sheet. */
export async function ensureRemarkWordHistoryInitialized() {
  await database.transaction('rw', database.sheets, database.learnedRemarkWords, database.remarkWordHistoryMeta, async () => {
    const marker = await database.remarkWordHistoryMeta.get(REMARK_WORD_BACKFILL_KEY)
    if (marker?.completedAt) return
    const records = collectRemarkWordRecordsFromSheets(await database.sheets.toArray())
    records.sort((a, b) => b.frequency - a.frequency || b.lastUsedAt.localeCompare(a.lastUsedAt))
    await database.learnedRemarkWords.bulkPut(records.slice(0, LEARNED_WORD_LIMIT))
    await database.remarkWordHistoryMeta.put({ key: REMARK_WORD_BACKFILL_KEY, completedAt: now() })
  })
  await ensureRfiWritingHistoryInitialized()
}

export async function ensureRfiWritingHistoryInitialized() {
  await database.transaction('rw', database.rfiDocuments, database.learnedRemarkWords, database.learnedRemarkPhrases, database.remarkWordHistoryMeta, async () => {
    const marker = await database.remarkWordHistoryMeta.get(RFI_REMARK_BACKFILL_KEY)
    if (marker?.completedAt) return
    const documents = await database.rfiDocuments.toArray()
    await upsertLearnedWordRecords(database.learnedRemarkWords, collectRemarkWordRecordsFromRfi(documents))
    for (const incoming of collectRemarkPhraseRecordsFromRfi(documents)) {
      const existing = await database.learnedRemarkPhrases.get(incoming.key)
      await database.learnedRemarkPhrases.put({ ...incoming, text: existing?.text ?? incoming.text, frequency: (existing?.frequency ?? 0) + incoming.frequency, lastUsedAt: !existing || Date.parse(incoming.lastUsedAt) >= Date.parse(existing.lastUsedAt) ? incoming.lastUsedAt : existing.lastUsedAt })
    }
    await database.remarkWordHistoryMeta.put({ key: RFI_REMARK_BACKFILL_KEY, completedAt: now() })
  })
}

export async function listLearnedRemarkWords() {
  await ensureRemarkWordHistoryInitialized()
  await retryPendingRemarkLearningEvents()
  return (await database.learnedRemarkWords.toArray()).sort((a, b) => b.frequency - a.frequency || b.lastUsedAt.localeCompare(a.lastUsedAt))
}

export async function deleteLearnedRemarkWord(key) { await database.learnedRemarkWords.delete(String(key).normalize('NFKC').toLocaleLowerCase()) }

/**
 * Clearing words deliberately retains the one-time backfill marker and learned
 * phrases, and advances the generation so events staged before the clear cannot
 * repopulate the word list. Older events are kept rather than deleted so a
 * persisted remark can still complete its phrase update exactly once.
 */
export async function clearLearnedRemarkWords() {
  await database.transaction('rw', database.learnedRemarkWords, database.remarkWordHistoryMeta, async () => {
    await database.learnedRemarkWords.clear()
    const generation = (await readRemarkWordGeneration()) + 1
    await database.remarkWordHistoryMeta.put({ key: REMARK_WORD_GENERATION_KEY, value: generation })
  })
}

async function readRemarkWordGeneration() {
  const record = await database.remarkWordHistoryMeta.get(REMARK_WORD_GENERATION_KEY)
  return Number.isInteger(record?.value) ? record.value : 0
}

/** Upsert phrases and/or words for one saved remark. Callers must own the enclosing read-write transaction. */
async function applyRemarkLearning(value, { words = true, phrases = true } = {}) {
  if (!writingPreferences().learning) return
  const timestamp = now()
  if (phrases) {
    for (const phrase of extractRemarkPhrases(value)) {
      const key = String(phrase).trim().replace(/\s+/g, ' ').toLocaleLowerCase()
      const text = String(phrase).trim()
      if (!key || key.length > 160) continue
      const previous = await database.learnedRemarkPhrases.get(key)
      await database.learnedRemarkPhrases.put({ key, text: previous?.text ?? text, frequency: (previous?.frequency ?? 0) + 1, lastUsedAt: timestamp })
    }
    const phrasesInStore = await database.learnedRemarkPhrases.toArray()
    if (phrasesInStore.length > LEARNED_PHRASE_LIMIT) {
      phrasesInStore.sort((a, b) => b.frequency - a.frequency || b.lastUsedAt.localeCompare(a.lastUsedAt))
      await database.learnedRemarkPhrases.bulkDelete(phrasesInStore.slice(LEARNED_PHRASE_LIMIT).map((record) => record.key))
    }
  }
  if (words) await upsertLearnedWordRecords(database.learnedRemarkWords, extractRemarkWords(value).map(({ key, word }) => ({ key, word, frequency: 1, lastUsedAt: timestamp })))
}

/**
 * Consume a pending learning event exactly once. The persisted-sheet check,
 * the phrase/word writes, generation evaluation, and the event removal all run
 * in one read-write transaction, so two callers cannot both apply it and a
 * crash cannot leave the event half-applied. An event staged before the most
 * recent Clear still completes its phrase update, but its word update is
 * suppressed. Returns { applied, reason, words }.
 */
async function consumePendingLearningEvent(key) {
  return database.transaction('rw', database.sheets, database.rfiDocuments, database.learnedRemarkPhrases, database.learnedRemarkWords, database.remarkWordHistoryMeta, async () => {
    const pending = await database.remarkWordHistoryMeta.get(key)
    if (!pending) return { applied: false, reason: 'missing' }
    if (pending.target === 'rfi') {
      const document = await database.rfiDocuments.get(pending.projectId)
      const row = getAllRfiRows(document).find((item) => item.id === pending.rfiRowId)
      if (!row) { await database.remarkWordHistoryMeta.delete(key); return { applied: false, reason: 'target-missing' } }
      const persisted = extractRfiCellPlainText(row.cells?.[pending.cellKey])
      if (document.revision < pending.revision || persisted !== pending.text) return { applied: false, reason: 'not-persisted' }
      const words = (pending.generation ?? 0) >= (await readRemarkWordGeneration())
      await applyRemarkLearning(pending.text, { words, phrases: true })
      await database.remarkWordHistoryMeta.delete(key)
      return { applied: true, reason: 'ok', words }
    }
    const sheet = await database.sheets.get(pending.sheetId)
    if (!sheet) {
      await database.remarkWordHistoryMeta.delete(key)
      return { applied: false, reason: 'sheet-missing' }
    }
    const persistedRemark = pending.sourceItemId
      ? sheet.data?.reportItemText?.[pending.sourceItemId]?.remark ?? ''
      : sheet.data?.reportRemarks?.[pending.boqCode] ?? ''
    const persisted = normalizeReportRemark(persistedRemark)
    if (persisted !== normalizeReportRemark(pending.text)) return { applied: false, reason: 'not-persisted' }
    const words = (pending.generation ?? 0) >= (await readRemarkWordGeneration())
    await applyRemarkLearning(pending.text, { words, phrases: true })
    await database.remarkWordHistoryMeta.delete(key)
    return { applied: true, reason: 'ok', words }
  })
}

/**
 * Stage a durable learning event before the worksheet write. The event is
 * keyed by sheet+code+text so a retry of the same draft reuses it rather than
 * creating a duplicate. Each event carries the staging generation and a lease.
 * Returns the eventId.
 */
export async function stageRemarkLearningEvent({ projectId, sheetId, boqCode, sourceItemId, previousText, text }) {
  await ensureRemarkWordHistoryInitialized()
  const code = normalizeBoqCode(boqCode)
  const normalized = normalizeReportRemark(text)
  return database.transaction('rw', database.remarkWordHistoryMeta, async () => {
    const existing = (await database.remarkWordHistoryMeta.toArray()).find((record) => String(record.key).startsWith(REMARK_WORD_PENDING_PREFIX)
      && record.sheetId === sheetId && record.boqCode === code && record.sourceItemId === sourceItemId && normalizeReportRemark(record.text) === normalized)
    if (existing) {
      await database.remarkWordHistoryMeta.put({ ...existing, activeUntil: new Date(Date.now() + REMARK_WORD_LEASE_MS).toISOString() })
      return existing.eventId
    }
    const eventId = createId()
    await database.remarkWordHistoryMeta.put({
      key: `${REMARK_WORD_PENDING_PREFIX}${eventId}`,
      eventId,
      projectId,
      sheetId,
      boqCode: code,
      ...(sourceItemId ? { sourceItemId } : {}),
      previousText: normalizeReportRemark(previousText ?? ''),
      text: normalized,
      createdAt: now(),
      generation: await readRemarkWordGeneration(),
      sessionId: remarkWordSessionId,
      activeUntil: new Date(Date.now() + REMARK_WORD_LEASE_MS).toISOString(),
    })
    return eventId
  })
}

export async function stageRfiRemarkLearningEvent({ projectId, rfiRowId, cellKey, revision, text }) {
  if (!writingPreferences().learning) return null
  await ensureRfiWritingHistoryInitialized()
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
  if (!normalized.trim()) return null
  return database.transaction('rw', database.remarkWordHistoryMeta, async () => {
    const existing = (await database.remarkWordHistoryMeta.toArray()).find((record) => record.target === 'rfi' && record.projectId === projectId
      && record.rfiRowId === rfiRowId && record.cellKey === cellKey && record.text === normalized)
    if (existing) {
      await database.remarkWordHistoryMeta.put({ ...existing, revision, activeUntil: new Date(Date.now() + REMARK_WORD_LEASE_MS).toISOString() })
      return existing.eventId
    }
    const eventId = createId()
    await database.remarkWordHistoryMeta.put({ key: `${REMARK_WORD_PENDING_PREFIX}${eventId}`, eventId, target: 'rfi', projectId, rfiRowId, cellKey, revision,
      text: normalized, createdAt: now(), generation: await readRemarkWordGeneration(), sessionId: remarkWordSessionId,
      activeUntil: new Date(Date.now() + REMARK_WORD_LEASE_MS).toISOString() })
    return eventId
  })
}

export async function settleRfiRemarkLearningEvents({ projectId, rfiRowId, cellKey, nextText }) {
  const normalized = String(nextText ?? '').replace(/\r\n?/g, '\n')
  const events = (await database.remarkWordHistoryMeta.toArray()).filter((record) => record.target === 'rfi' && record.projectId === projectId
    && record.rfiRowId === rfiRowId && record.cellKey === cellKey && record.text !== normalized)
  for (const event of events) {
    const outcome = await consumePendingLearningEvent(event.key)
    if (outcome.reason === 'not-persisted' || outcome.reason === 'target-missing') await database.remarkWordHistoryMeta.delete(event.key)
  }
}

/** Extend a staged event's lease while its worksheet write is still in flight. */
export async function renewRemarkLearningEventLease(eventId, durationMs = REMARK_WORD_LEASE_MS) {
  const key = `${REMARK_WORD_PENDING_PREFIX}${eventId}`
  const record = await database.remarkWordHistoryMeta.get(key)
  if (!record) return
  await database.remarkWordHistoryMeta.put({ ...record, activeUntil: new Date(Date.now() + durationMs).toISOString() })
}

/** Remove a staged event that must never contribute words. */
export async function discardRemarkLearningEvent(eventId) {
  await database.remarkWordHistoryMeta.delete(`${REMARK_WORD_PENDING_PREFIX}${eventId}`)
}

/**
 * Finish a staged event only when its text is the persisted Reports Remark for
 * its sheet and BQ code. Returns { applied, reason, words }.
 */
export async function finishRemarkLearningEvent(eventId) {
  return consumePendingLearningEvent(`${REMARK_WORD_PENDING_PREFIX}${eventId}`)
}

/**
 * Resolve older pending events for one target before a different text replaces
 * it. A persisted older event is finished (so its learning is not lost); an
 * older event whose text was never persisted can never match again, so it is
 * discarded. A learning failure propagates so the caller can defer the new save.
 */
export async function settleTargetRemarkLearningEvents({ sheetId, boqCode, sourceItemId, nextText }) {
  const code = normalizeBoqCode(boqCode)
  const target = normalizeReportRemark(nextText ?? '')
  const events = (await database.remarkWordHistoryMeta.toArray()).filter((record) => String(record.key).startsWith(REMARK_WORD_PENDING_PREFIX)
    && record.sheetId === sheetId && record.boqCode === code && record.sourceItemId === sourceItemId && normalizeReportRemark(record.text) !== target)
  for (const event of events) {
    const outcome = await consumePendingLearningEvent(event.key)
    if (outcome.reason === 'not-persisted' || outcome.reason === 'sheet-missing') await database.remarkWordHistoryMeta.delete(event.key)
  }
}

/** True while an event belongs to this live session or holds an unexpired lease. */
function isPendingEventActive(event, nowMs) {
  if (event.sessionId === remarkWordSessionId) return true
  const until = Date.parse(event.activeUntil)
  return Number.isFinite(until) && until > nowMs
}

/**
 * Apply pending events whose text was persisted, and discard stale events whose
 * text was never persisted and whose session/lease has ended. An event that is
 * still live in this session or leased by another tab is left untouched.
 */
export async function retryPendingRemarkLearningEvents({ nowMs = Date.now() } = {}) {
  const events = (await database.remarkWordHistoryMeta.toArray()).filter((record) => String(record.key).startsWith(REMARK_WORD_PENDING_PREFIX))
  const results = []
  for (const event of events) {
    const outcome = await consumePendingLearningEvent(event.key)
    if (outcome.reason === 'not-persisted' && !isPendingEventActive(event, nowMs)) {
      await database.remarkWordHistoryMeta.delete(event.key)
      results.push({ eventId: event.eventId, applied: false, reason: 'stale' })
    } else {
      results.push({ eventId: event.eventId, ...outcome })
    }
  }
  return results
}

/** Atomic phrase+word learning after a Reports Remark's worksheet save succeeds. */
export async function recordSavedReportsRemarkLearning(value, { previousValue } = {}) {
  if (!writingPreferences().learning) return false
  if (previousValue !== undefined && normalizeReportRemark(value) === normalizeReportRemark(previousValue)) return false
  await database.transaction('rw', database.learnedRemarkPhrases, database.learnedRemarkWords, async () => { await applyRemarkLearning(value) })
  return true
}

export const saveCoordinator=createSaveCoordinator(saveSheetAndProjectTimestamp,saveSheetsAndProjectTimestamp,combineSheetRowDeletionIntents)
if (typeof window!=='undefined') window.addEventListener('pagehide',()=>{saveCoordinator.flushAll().catch(()=>{})})

export async function exportProjectSnapshot(projectId) {
  await flushRfiProject(projectId)
  await saveCoordinator.flushProject(projectId)
  await flushResourceScenarioDocument(projectId)
  await loadResourceScenarioDocument(projectId)
  const snapshot=await database.transaction('r',database.projects,database.sheets,database.assemblies,database.attachments,database.attachmentBlobs,database.rfiDocuments,database.rfiImageBlobs,database.boqSheetWorkbooks,database.boqWorkbookBlobs,database.costRevisions,database.costRevisionAssets,database.resourceScenarioDocuments,async()=>{
    const loaded=await loadProjectWithSheets(projectId)
    if(!loaded)return null
    const metadata=await database.attachments.where('projectId').equals(projectId).toArray()
    const rfiDocuments=await database.rfiDocuments.where('projectId').equals(projectId).toArray()
    const rfiImageRecords=await database.rfiImageBlobs.where('projectId').equals(projectId).toArray()
    const boqMetadata=await database.boqSheetWorkbooks.where('projectId').equals(projectId).toArray()
    const boqBlobs=await Promise.all(boqMetadata.map((record)=>database.boqWorkbookBlobs.get(record.workbookId)))
    const boqRecords=boqMetadata.map((record,index)=>({metadata:record,blobRecord:boqBlobs[index]}))
    const costRevisions=await database.costRevisions.where('projectId').equals(projectId).toArray()
    const costRevisionAssets=await database.costRevisionAssets.where('projectId').equals(projectId).toArray()
    if (boqRecords.some((record)=>!record.blobRecord)) throw new Error('An original BOQ workbook is unavailable; project export was cancelled.')
    const resourceScenarioDocument = await database.resourceScenarioDocuments.get(projectId)
    return {...loaded,attachments:await hydrateAttachments(metadata),rfiDocuments,rfiImageRecords,boqRecords,costRevisions,costRevisionAssets,resourceScenarioDocument}
  })
  if(!snapshot)return null
  const {rfiImageRecords,boqRecords,costRevisionAssets,...rest}=snapshot
  const costRevisions=rest.costRevisions
  delete rest.costRevisions
  return {...rest,attachments:await Promise.all(snapshot.attachments.map(encodeAttachmentForBackup)),rfiImages:await Promise.all(rfiImageRecords.map(encodeRfiImageForBackup)),boqWorkbooks:await Promise.all(boqRecords.map((record)=>encodeBoqWorkbook(record.metadata,record.blobRecord))),costRevisions,costRevisionAssets:await encodeCostRevisionAssets(costRevisionAssets)}
}
export async function exportProjectFamilySnapshot(projectId) {
  const revisions = await listProjectRevisionFamily(projectId)
  if (!revisions.length) throw new Error('Project family not found.')
  const familyId = revisions[0].revisionFamilyId ?? revisions[0].id
  const family = await database.projectFamilies.get(familyId)
  const revisionBackups = await Promise.all(revisions.map(async (revision) => {
    const snapshot = await exportProjectSnapshot(revision.id)
    if (!snapshot) throw new Error(`Revision ${revision.projectRevisionNumber ?? 0} is no longer available.`)
    return { originalId: revision.id, number: revision.projectRevisionNumber ?? 0,
      backup: { backupType: 'boq-cost-load-project', schemaVersion: 11, exportedAt: now(), ...snapshot } }
  }))
  return { backupType: 'boq-cost-load-project-family', schemaVersion: 1, exportedAt: now(),
    family: { name: family?.name ?? revisions[0].name, nextRevisionNumber: family?.nextRevisionNumber ?? Math.max(...revisions.map((item) => (item.projectRevisionNumber ?? 0) + 1)), selectedRevisionId: family?.selectedRevisionId ?? revisions[0].id },
    revisions: revisionBackups }
}

export async function exportAllProjectsSnapshot() {
  await flushAllRfiProjects()
  await saveCoordinator.flushAll()
  const liveProjects = await database.projects.toArray()
  await Promise.all(liveProjects.map(async (project) => { await flushResourceScenarioDocument(project.id); await loadResourceScenarioDocument(project.id) }))
  const settings = await readSettings()
  const snapshot = await database.transaction('r', database.projects, database.projectFamilies, database.deletedProjectRevisions, database.sheets, database.assemblies, database.attachments, database.attachmentBlobs, database.settings, database.rfiDocuments, database.rfiImageBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.costRevisions, database.costRevisionAssets, database.resourceScenarioDocuments, async () => {
    const metadata = await database.attachments.toArray()
    return {
      projects: await database.projects.toArray(),
      projectFamilies: await database.projectFamilies.toArray(),
      deletedProjectRevisions: await database.deletedProjectRevisions.toArray(),
      sheets: await database.sheets.toArray(),
      assemblies: await database.assemblies.toArray(),
      attachments: await hydrateAttachments(metadata),
      rfiDocuments: await database.rfiDocuments.toArray(),
      rfiImageRecords: await database.rfiImageBlobs.toArray(),
      boqMetadataRecords: await database.boqSheetWorkbooks.toArray(),
      boqBlobRecords: await database.boqWorkbookBlobs.toArray(),
      costRevisions: await database.costRevisions.toArray(),
      costRevisionAssetRecords: await database.costRevisionAssets.toArray(),
      resourceScenarioDocuments: await database.resourceScenarioDocuments.toArray(),
      settings,
    }
  })
  const {rfiImageRecords,boqMetadataRecords,boqBlobRecords,costRevisionAssetRecords,...rest}=snapshot
  const boqBlobs=new Map(boqBlobRecords.map((record)=>[record.workbookId,record]))
  const boqWorkbooks=await Promise.all(boqMetadataRecords.map((metadata)=>encodeBoqWorkbook(metadata,boqBlobs.get(metadata.workbookId))))
  const deletedProjectRevisions = await encodeDeletedProjectRevisions(snapshot.deletedProjectRevisions)
  return { ...rest, attachments: await Promise.all(snapshot.attachments.map(encodeAttachmentForBackup)), rfiImages: await Promise.all(rfiImageRecords.map(encodeRfiImageForBackup)), boqWorkbooks, costRevisionAssets: await encodeCostRevisionAssets(costRevisionAssetRecords), deletedProjectRevisions }
}
export async function importProjectAsNew(backup, { prepareOnly = false } = {}) {
  backup = migrateBackup(backup)
  await ensureRemarkWordHistoryInitialized()
  assertValid(validateProjectBackup(backup), 'Project backup')
  const timestamp = now(), projectId = createId(), sheetIds = new Map(backup.sheets.map((s) => [s.id, createId()]))
  const sheets = backup.sheets.map((s, index) => ({ ...structuredClone(s), id: sheetIds.get(s.id), projectId, position: index, data: cloneWithNewRowIds(s.data), createdAt: timestamp, updatedAt: timestamp }))
    const decodedBoqs = (backup.boqWorkbooks ?? []).map((value) => decodeBoqWorkbook(value))
  const historicalSourceIds = (backup.costRevisions ?? []).flatMap((revision) => [
    ...(revision.snapshot?.sheets ?? []).flatMap((sheet) => (sheet.data?.rows ?? []).map((row) => row.sourceItemId).filter(Boolean)),
    ...(revision.snapshot?.project?.unassignedItems ?? []).flatMap((item) => [item.sourceItemId, ...(item.rows ?? []).map((row) => row.sourceItemId)].filter(Boolean)),
    ...(revision.snapshot?.boqWorkbooks ?? []).flatMap((item) => (item.metadata?.references ?? []).map((reference) => reference.sourceItemId)),
  ])
  const importedSourceIds = new Set([...sheets.flatMap((sheet) => sheet.data.rows.map((row) => row.sourceItemId).filter(Boolean)), ...(backup.project.unassignedItems ?? []).map((item) => item.sourceItemId).filter(Boolean), ...decodedBoqs.flatMap((boq) => boq.metadata.references.map((reference) => reference.sourceItemId)), ...historicalSourceIds])
  const sourceIdMap = new Map([...importedSourceIds].map((id) => [id, createId()]))
  for (const sheet of sheets) {
    sheet.data.rows = sheet.data.rows.map((row) => row.sourceItemId ? { ...row, sourceItemId: sourceIdMap.get(row.sourceItemId) } : row)
    if (sheet.data.reportItemText) sheet.data.reportItemText = Object.fromEntries(Object.entries(sheet.data.reportItemText).map(([id, text]) => [sourceIdMap.get(id) ?? id, text]))
  }
  const assemblies = (backup.assemblies ?? []).map((assembly) => ({ ...structuredClone(assembly), id: createId(), projectId, createdAt: timestamp, updatedAt: timestamp }))
  const sourceRfi=backup.rfiDocuments?.find((document)=>document.projectId===backup.project.id)
  const rfiImageIds=new Map((backup.rfiImages??[]).filter((image)=>image.projectId===backup.project.id).map((image)=>[image.id,createId()]))
  const remappedRfi=remapRfiDocument(sourceRfi, projectId, rfiImageIds, timestamp)
  const rfiDocuments=remappedRfi?[remappedRfi]:[]
  const rfiImages=(backup.rfiImages??[]).filter((image)=>image.projectId===backup.project.id).map((image)=>({...decodeRfiImageFromBackup(image),id:rfiImageIds.get(image.id),projectId,createdAt:timestamp}))
  await verifyRfiImageBlobs(rfiImages)
  const importedWordRecords=[...collectRemarkWordRecordsFromSheets(sheets),...collectRemarkWordRecordsFromRfi(rfiDocuments)]
  const importedPhraseRecords=collectRemarkPhraseRecordsFromRfi(rfiDocuments)
   const unassignedRowIds=new Map()
    backup.sheets.forEach((original)=>{
      const copy=sheets.find((sheet)=>sheet.id===sheetIds.get(original.id))
      original.data.rows.forEach((row,index)=>{if(copy?.data.rows[index])unassignedRowIds.set(row.id,copy.data.rows[index].id)})
    })
    const itemIdMap = new Map(), attachmentIdMap = new Map(), assemblyIdMap = new Map(), historicalSheetIds = new Map(sheetIds), historicalRowIds = unassignedRowIds
    const revisionIdMap = new Map((backup.costRevisions ?? []).map((revision) => [revision.id, createId()]))
    const assetIdMap = new Map((backup.costRevisionAssets ?? []).map((asset) => [asset.id, createId()]))
    const workbookIdMap = new Map()
    decodedBoqs.forEach((boq) => workbookIdMap.set(boq.metadata.workbookId, createId()))
    for (const revision of backup.costRevisions ?? []) {
      const snapshot = revision.snapshot ?? {}
      for (const sheet of snapshot.sheets ?? []) if (!historicalSheetIds.has(sheet.id)) historicalSheetIds.set(sheet.id, createId())
      for (const sheet of snapshot.sheets ?? []) for (const row of sheet.data?.rows ?? []) if (!historicalRowIds.has(row.id)) historicalRowIds.set(row.id, createId())
      for (const item of snapshot.project?.unassignedItems ?? []) {
        if (!itemIdMap.has(item.id)) itemIdMap.set(item.id, createId())
        for (const row of item.rows ?? []) if (!historicalRowIds.has(row.id)) historicalRowIds.set(row.id, createId())
      }
      for (const attachment of snapshot.attachments ?? []) if (!attachmentIdMap.has(attachment.id)) attachmentIdMap.set(attachment.id, createId())
      for (const assembly of snapshot.assemblies ?? []) if (!assemblyIdMap.has(assembly.id)) assemblyIdMap.set(assembly.id, createId())
      for (const item of snapshot.boqWorkbooks ?? []) if (item.metadata?.workbookId && !workbookIdMap.has(item.metadata.workbookId)) workbookIdMap.set(item.metadata.workbookId, createId())
    }
    backup.project.unassignedItems?.forEach((item)=>{ if(!itemIdMap.has(item.id))itemIdMap.set(item.id, createId()); item.rows.forEach((row)=>{ if(!unassignedRowIds.has(row.id))unassignedRowIds.set(row.id,createId()) }) })
   const project = { ...backup.project, id: projectId, revisionFamilyId: projectId, projectRevisionNumber: 0, sourceProjectId: null, sourceReleaseId: null, ...(backup.schemaVersion < 10 ? { costRevisionState: 'draft', latestCostRevisionNumber: null, legacyBaselinePending: true } : {}), boqCategoryAssignments:remapBoqCategoryAssignments(backup.project.boqCategoryAssignments,{sheetIds,sourceIds:sourceIdMap,unassignedIds:itemIdMap}), unassignedItems:(backup.project.unassignedItems??[]).map((item)=>({...structuredClone(item),id:itemIdMap.get(item.id),...(item.sourceItemId?{sourceItemId:sourceIdMap.get(item.sourceItemId)}:{}),attachmentSheetId:sheetIds.get(item.attachmentSheetId)??null,rows:item.rows.map((row)=>({...row,id:unassignedRowIds.get(row.id),...(row.sourceItemId?{sourceItemId:sourceIdMap.get(row.sourceItemId)}:{})}))})), routeSlug: createUniqueProjectRouteSlug(backup.project.name, await database.projects.toArray()), routeAliases: [], activeSheetId: sheetIds.get(backup.project.activeSheetId), createdAt: timestamp, updatedAt: timestamp }
   assertValid(validateProject(project, sheets), 'Imported project')
     const importedBoqs = decodedBoqs.map((decoded) => { const workbookId = workbookIdMap.get(decoded.metadata.workbookId); const metadata = { ...decoded.metadata, projectId, sheetId: sheetIds.get(decoded.metadata.sheetId) ?? sheetIds.get(backup.sheets[0]?.id), workbookId, references: decoded.metadata.references.map((reference) => ({ ...reference, sourceItemId: sourceIdMap.get(reference.sourceItemId), workbookId })) }; return { metadata, blob: decoded.blobRecord.blob } })
     const remapRow = (row) => ({ ...row, id: historicalRowIds.get(row.id) ?? createId(), ...(row.sourceItemId ? { sourceItemId: sourceIdMap.get(row.sourceItemId) ?? row.sourceItemId } : {}) })
     const importedCostRevisions = (backup.costRevisions ?? []).map((revision) => {
      const source = structuredClone(revision), revisionId = revisionIdMap.get(revision.id), value = source.snapshot
      const historicalActiveSheetId = value.project?.activeSheetId
      const remappedActiveSheetId = historicalSheetIds.get(historicalActiveSheetId)
      if (historicalActiveSheetId && !remappedActiveSheetId) throw new Error(`Revision ${revision.number} references an active worksheet that could not be remapped; project import was cancelled.`)
      const fallbackActiveSheetId = historicalSheetIds.get(value.sheets?.[0]?.id)
       value.project = { ...value.project, id: projectId, activeSheetId: remappedActiveSheetId ?? fallbackActiveSheetId, boqCategoryAssignments: remapBoqCategoryAssignments(value.project?.boqCategoryAssignments, { sheetIds: historicalSheetIds, sourceIds: sourceIdMap, unassignedIds: itemIdMap }), unassignedItems: (value.project?.unassignedItems ?? []).map((item) => ({ ...item, id: itemIdMap.get(item.id) ?? createId(), ...(item.sourceItemId ? { sourceItemId: sourceIdMap.get(item.sourceItemId) ?? item.sourceItemId } : {}), attachmentSheetId: historicalSheetIds.get(item.attachmentSheetId) ?? null, rows: (item.rows ?? []).map(remapRow) })) }
       value.sheets = (value.sheets ?? []).map((sheet) => ({ ...sheet, id: historicalSheetIds.get(sheet.id) ?? createId(), projectId, data: { ...sheet.data, rows: (sheet.data?.rows ?? []).map(remapRow), ...(sheet.data?.reportItemText ? { reportItemText: Object.fromEntries(Object.entries(sheet.data.reportItemText).map(([id, text]) => [sourceIdMap.get(id) ?? id, text])) } : {}) } }))
       value.assemblies = (value.assemblies ?? []).map((item) => ({ ...item, id: assemblyIdMap.get(item.id) ?? createId(), projectId }))
       value.attachments = (value.attachments ?? []).map((item) => ({ ...item, id: attachmentIdMap.get(item.id) ?? createId(), projectId, sheetId: historicalSheetIds.get(item.sheetId) ?? item.sheetId, itemRowIds: (item.itemRowIds ?? []).map((id) => historicalRowIds.get(id) ?? id), assetId: item.assetId ? assetIdMap.get(item.assetId) : null }))
       value.boqWorkbooks = (value.boqWorkbooks ?? []).map((item) => {
         const metadata = item.metadata, workbookId = workbookIdMap.get(metadata.workbookId) ?? createId()
         workbookIdMap.set(metadata.workbookId, workbookId)
         return { ...item, metadata: { ...metadata, projectId, sheetId: historicalSheetIds.get(metadata.sheetId) ?? metadata.sheetId, workbookId, references: (metadata.references ?? []).map((reference) => ({ ...reference, workbookId, sourceItemId: sourceIdMap.get(reference.sourceItemId) ?? reference.sourceItemId })) }, assetId: item.assetId ? assetIdMap.get(item.assetId) : null, issuedAssetId: item.issuedAssetId ? assetIdMap.get(item.issuedAssetId) : null }
       })
       source.id = revisionId; source.projectId = projectId; source.snapshot = value
       source.artifacts = (source.artifacts ?? []).map((item) => ({ ...item, sheetId: historicalSheetIds.get(item.sheetId) ?? item.sheetId, assetId: item.assetId ? assetIdMap.get(item.assetId) : null }))
       return source
     })
      const importedCostRevisionAssets = decodeCostRevisionAssets(backup.costRevisionAssets ?? []).map((asset) => ({ ...asset, id: assetIdMap.get(asset.id) ?? createId(), revisionId: revisionIdMap.get(asset.revisionId), projectId }))
      await verifyRevisionAssets(importedCostRevisionAssets)
     if (importedCostRevisions.length && (!importedCostRevisions.every((revision) => revision.snapshot) || importedCostRevisionAssets.some((asset) => !asset.revisionId))) throw new Error('Revision history could not be safely remapped; project import was cancelled.')
     const attachments = (backup.attachments ?? []).flatMap((attachment) => {
       const sourceSheet = backup.sheets.find((item) => item.id === attachment.sheetId)
       const targetSheet = sheets.find((item) => item.id === sheetIds.get(attachment.sheetId))
       return sourceSheet && targetSheet ? [{ ...normalizeAttachmentOwnership(decodeAttachmentFromBackup(attachment), sourceSheet, targetSheet, unassignedRowIds), id: createId(), projectId, sheetId: targetSheet.id }] : []
     })
     const split = splitAttachmentRecords(attachments)
      const sourceScenarioDocument = backup.resourceScenarioDocument ?? createEmptyResourceScenarioDocument(backup.project.id)
      const importedScenarioDocument = remapResourceScenarioDocument(sourceScenarioDocument, projectId)
      const prepared = { project, sheets, assemblies, split, rfiDocuments, rfiImages, importedBoqs, importedCostRevisions, importedScenarioDocument,
       importedCostRevisionAssets, importedWordRecords, importedPhraseRecords, originalProjectId: backup.project.id,
       originalSourceProjectId: backup.project.sourceProjectId ?? null }
     if (prepareOnly) return prepared
     await commitPreparedProjectImports([prepared])
   return { project, sheets, assemblies }
}

async function commitPreparedProjectImports(preparedProjects, familyRecord = null) {
  await database.transaction('rw', database.projects, database.projectFamilies, database.sheets, database.assemblies,
    database.attachments, database.attachmentBlobs, database.learnedRemarkWords, database.learnedRemarkPhrases,
    database.rfiDocuments, database.rfiImageBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs,
    database.costRevisions, database.costRevisionAssets, database.resourceScenarioDocuments, async () => {
      for (const prepared of preparedProjects) {
        const { project, sheets, assemblies, split, rfiDocuments, rfiImages, importedBoqs,
          importedCostRevisions, importedCostRevisionAssets, importedWordRecords, importedPhraseRecords, importedScenarioDocument } = prepared
        await database.projects.add(project)
        await database.resourceScenarioDocuments.add(importedScenarioDocument ?? createEmptyResourceScenarioDocument(project.id))
        if (!familyRecord) await database.projectFamilies.add({ id: project.id, name: project.name, selectedRevisionId: project.id,
          nextRevisionNumber: 1, createdAt: project.createdAt, updatedAt: project.updatedAt })
        if (sheets.length) await database.sheets.bulkAdd(sheets)
        if (assemblies.length) await database.assemblies.bulkAdd(assemblies)
        if (split.metadata.length) await database.attachments.bulkAdd(split.metadata)
        if (split.imageBlobs.length) await database.attachmentBlobs.bulkAdd(split.imageBlobs)
        if (rfiDocuments.length) await database.rfiDocuments.bulkAdd(rfiDocuments)
        if (rfiImages.length) await database.rfiImageBlobs.bulkAdd(rfiImages)
        if (importedBoqs.length) {
          await database.boqSheetWorkbooks.bulkAdd(importedBoqs.map((item) => item.metadata))
          await database.boqWorkbookBlobs.bulkAdd(importedBoqs.map((item) => ({ workbookId: item.metadata.workbookId, projectId: project.id, blob: item.blob })))
        }
        if (importedCostRevisions.length) await database.costRevisions.bulkAdd(importedCostRevisions)
        if (importedCostRevisionAssets.length) await database.costRevisionAssets.bulkAdd(importedCostRevisionAssets)
        await upsertLearnedWordRecords(database.learnedRemarkWords, importedWordRecords)
        for (const incoming of importedPhraseRecords) {
          const existing = await database.learnedRemarkPhrases.get(incoming.key)
          await database.learnedRemarkPhrases.put({ ...incoming, text: existing?.text ?? incoming.text,
            frequency: (existing?.frequency ?? 0) + incoming.frequency,
            lastUsedAt: !existing || Date.parse(incoming.lastUsedAt) >= Date.parse(existing.lastUsedAt) ? incoming.lastUsedAt : existing.lastUsedAt })
        }
      }
      if (familyRecord) await database.projectFamilies.add(familyRecord)
    })
}

export async function importProjectFamilyAsNew(backup) {
  if (backup?.backupType !== 'boq-cost-load-project-family' || backup.schemaVersion !== 1
    || !Array.isArray(backup.revisions) || !backup.revisions.length || typeof backup.family?.name !== 'string') {
    throw new Error('Unsupported or incomplete project-family backup.')
  }
  const numbers = backup.revisions.map((item) => item.number)
  const sourceIds = backup.revisions.map((item) => item.originalId)
  const selectedExists = sourceIds.includes(backup.family.selectedRevisionId)
  if (!backup.family.name.trim() || backup.family.name.trim().length > 100
    || numbers.some((number) => !Number.isInteger(number) || number < 0) || new Set(numbers).size !== numbers.length
    || sourceIds.some((id) => typeof id !== 'string' || !id) || new Set(sourceIds).size !== sourceIds.length
    || backup.revisions.some((item) => item.backup?.project?.id !== item.originalId)
    || !selectedExists || !Number.isInteger(backup.family.nextRevisionNumber)
    || backup.family.nextRevisionNumber <= Math.max(...numbers)) {
    throw new Error('Project-family backup has invalid or duplicate revision numbers.')
  }
  await ensureRemarkWordHistoryInitialized()
  const prepared = []
  for (const entry of backup.revisions) {
    const sourceBackup = migrateBackup(entry.backup)
    assertValid(validateProjectBackup(sourceBackup), 'Project backup')
    const item = await importProjectAsNew(sourceBackup, { prepareOnly: true })
    prepared.push({ ...item, originalId: entry.originalId, number: entry.number, originalSourceProjectId: sourceBackup.project.sourceProjectId ?? null })
  }
  const familyId = prepared[0].project.id
  const revisionIds = new Map(prepared.map((item) => [item.originalId, item.project.id]))
  const existingProjects = await database.projects.toArray()
  const reservedProjects = [...existingProjects]
  for (const item of prepared) {
    const name = normalizeText(backup.family.name)
    item.project = { ...item.project, name, revisionFamilyId: familyId, projectRevisionNumber: item.number,
      sourceProjectId: revisionIds.get(item.originalSourceProjectId) ?? null,
      routeSlug: createUniqueProjectRouteSlug(`${name}-revision-${item.number}`, reservedProjects), routeAliases: [] }
    reservedProjects.push(item.project)
  }
  const timestamp = now()
  const selectedRevisionId = revisionIds.get(backup.family.selectedRevisionId)
  const familyRecord = { id: familyId, name: normalizeText(backup.family.name), selectedRevisionId,
    nextRevisionNumber: backup.family.nextRevisionNumber, createdAt: timestamp, updatedAt: timestamp }
  await commitPreparedProjectImports(prepared, familyRecord)
  return { project: prepared.find((item) => item.project.id === selectedRevisionId).project, familyId }
}

export async function replaceAllProjects(backup) {
  backup = migrateBackup(backup)
  await flushAllRfiProjects()
  if (backup?.settings?.schemaVersion === 1 || backup?.settings?.schemaVersion === 2) backup = { ...backup, settings: migrateAppSettings(backup.settings) }
  assertValid(validateAllProjectsBackup(backup), 'All-projects backup')
  const attachments = splitAttachmentRecords((backup.attachments ?? []).map((attachment) => {
    const sheet = backup.sheets.find((item) => item.id === attachment.sheetId)
    return normalizeAttachmentOwnership(decodeAttachmentFromBackup(attachment), sheet)
  }))
  const rfiDocuments=backup.rfiDocuments??[]
  const rfiImages=(backup.rfiImages??[]).map(decodeRfiImageFromBackup)
  const restoredBoq = (backup.boqWorkbooks ?? []).map((value) => decodeBoqWorkbook(value))
  const restoredCostRevisionAssets = decodeCostRevisionAssets(backup.costRevisionAssets ?? [])
  await verifyRevisionAssets(restoredCostRevisionAssets)
  const restoredDeletedRevisions = decodeDeletedProjectRevisions(backup.deletedProjectRevisions ?? [])
  for (const entry of restoredDeletedRevisions) await verifyRevisionAssets(entry.records.costRevisionAssets ?? [])
  const restoredProjects = backup.projects.map((project) => ({
    ...project,
    revisionFamilyId: project.revisionFamilyId ?? project.id,
    projectRevisionNumber: project.projectRevisionNumber ?? 0,
    sourceProjectId: project.sourceProjectId ?? null,
    sourceReleaseId: project.sourceReleaseId ?? null,
    ...(backup.schemaVersion < 10 ? { costRevisionState: 'draft', latestCostRevisionNumber: null, legacyBaselinePending: true } : {}),
  }))
  const restoredCostRevisions = backup.costRevisions ?? []
  await verifyRfiImageBlobs(rfiImages)
  const restoredWordRecords = [...collectRemarkWordRecordsFromSheets(backup.sheets), ...collectRemarkWordRecordsFromRfi(rfiDocuments)]
  const restoredPhraseRecords = collectRemarkPhraseRecordsFromRfi(rfiDocuments)
  await database.transaction('rw', database.projects, database.projectFamilies, database.deletedProjectRevisions, database.sheets, database.assemblies, database.attachments, database.attachmentBlobs, database.settings, database.learnedRemarkWords, database.learnedRemarkPhrases, database.remarkWordHistoryMeta, database.rfiDocuments, database.rfiImageBlobs, database.boqSheetWorkbooks, database.boqWorkbookBlobs, database.costRevisions, database.costRevisionAssets, database.resourceScenarioDocuments, async () => {
    await database.projects.clear()
    await database.projectFamilies.clear()
    await database.deletedProjectRevisions.clear()
    await database.sheets.clear()
    await database.assemblies.clear()
    await database.attachments.clear()
    await database.attachmentBlobs.clear()
    await database.rfiDocuments.clear()
    await database.rfiImageBlobs.clear()
    await database.boqSheetWorkbooks.clear(); await database.boqWorkbookBlobs.clear()
    await database.costRevisions.clear(); await database.costRevisionAssets.clear(); await database.resourceScenarioDocuments.clear()
    await database.settings.clear()
    await database.learnedRemarkWords.clear()
    await database.remarkWordHistoryMeta.clear()
    await database.projects.bulkAdd(restoredProjects)
    const familyGroups = new Map()
    for (const project of restoredProjects) {
      const familyId = project.revisionFamilyId ?? project.id
      const members = familyGroups.get(familyId) ?? []
      members.push(project); familyGroups.set(familyId, members)
    }
    for (const [id, members] of familyGroups) {
      const root = members.find((item) => item.id === id)
      const selected = root ?? [...members].sort((a, b) => (b.projectRevisionNumber ?? 0) - (a.projectRevisionNumber ?? 0))[0]
      await database.projectFamilies.put({ id, name: root?.name ?? selected.name, selectedRevisionId: selected.id,
        nextRevisionNumber: Math.max(0, ...members.map((item) => item.projectRevisionNumber ?? 0)) + 1,
        createdAt: root?.createdAt ?? selected.createdAt, updatedAt: root?.updatedAt ?? selected.updatedAt })
    }
    if (backup.projectFamilies?.length) await database.projectFamilies.bulkPut(backup.projectFamilies)
    await database.sheets.bulkAdd(backup.sheets)
    if (backup.assemblies?.length) await database.assemblies.bulkAdd(backup.assemblies)
    if (attachments.metadata.length) await database.attachments.bulkAdd(attachments.metadata)
    if (attachments.imageBlobs.length) await database.attachmentBlobs.bulkAdd(attachments.imageBlobs)
    if (rfiDocuments.length) await database.rfiDocuments.bulkAdd(rfiDocuments)
    if (rfiImages.length) await database.rfiImageBlobs.bulkAdd(rfiImages)
    if (restoredBoq.length) { await database.boqSheetWorkbooks.bulkAdd(restoredBoq.map((item) => item.metadata)); await database.boqWorkbookBlobs.bulkAdd(restoredBoq.map((item) => item.blobRecord)) }
    if (restoredCostRevisions.length) await database.costRevisions.bulkAdd(restoredCostRevisions)
    if (restoredCostRevisionAssets.length) await database.costRevisionAssets.bulkAdd(restoredCostRevisionAssets)
    const scenarioDocuments = backup.resourceScenarioDocuments ?? restoredProjects.map((project) => createEmptyResourceScenarioDocument(project.id))
    if (scenarioDocuments.length) await database.resourceScenarioDocuments.bulkAdd(scenarioDocuments)
    if (restoredDeletedRevisions.length) await database.deletedProjectRevisions.bulkAdd(restoredDeletedRevisions)
    await database.settings.put(backup.settings)
    await upsertLearnedWordRecords(database.learnedRemarkWords, restoredWordRecords)
    await database.remarkWordHistoryMeta.put({ key: REMARK_WORD_BACKFILL_KEY, completedAt: now() })
    for (const incoming of restoredPhraseRecords) {
      const existing = await database.learnedRemarkPhrases.get(incoming.key)
      await database.learnedRemarkPhrases.put({ ...incoming, text: existing?.text ?? incoming.text, frequency: (existing?.frequency ?? 0) + incoming.frequency, lastUsedAt: !existing || Date.parse(incoming.lastUsedAt) >= Date.parse(existing.lastUsedAt) ? incoming.lastUsedAt : existing.lastUsedAt })
    }
    await database.remarkWordHistoryMeta.put({ key: RFI_REMARK_BACKFILL_KEY, completedAt: now() })
  })
  return { clearWorkspace: true, route: '/projects' }
}
export async function deleteAllLocalData() {
  await flushAllRfiProjects()
  await database.transaction('rw',database.projects,database.projectFamilies,database.deletedProjectRevisions,database.sheets,database.assemblies,database.attachments,database.attachmentBlobs,database.settings,database.learnedRemarkPhrases,database.learnedRemarkWords,database.remarkWordHistoryMeta,database.rfiDocuments,database.rfiImageBlobs,database.boqSheetWorkbooks,database.boqWorkbookBlobs,database.costRevisions,database.costRevisionAssets,database.resourceScenarioDocuments,async()=>{
    await database.projects.clear(); await database.projectFamilies.clear(); await database.deletedProjectRevisions.clear(); await database.sheets.clear(); await database.assemblies.clear(); await database.attachments.clear();await database.attachmentBlobs.clear();await database.rfiDocuments.clear();await database.rfiImageBlobs.clear();await database.boqSheetWorkbooks.clear();await database.boqWorkbookBlobs.clear();await database.costRevisions.clear();await database.costRevisionAssets.clear();await database.resourceScenarioDocuments.clear(); await database.settings.clear(); await database.learnedRemarkPhrases.clear(); await database.learnedRemarkWords.clear(); await database.remarkWordHistoryMeta.clear()
  })
  try {
    const storage = globalThis.localStorage
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index)
      if (key?.startsWith('resource-scenarios-v1:') || key?.startsWith('resource-scenarios-v2:') || key?.startsWith('resource-scenario-decisions-v1:')) storage.removeItem(key)
    }
  } catch { /* IndexedDB data is already deleted; inaccessible legacy keys cannot be safely enumerated. */ }
}

let legacyAttempted=false
export async function discoverLegacyCandidate() {
  if(legacyAttempted)return null;legacyAttempted=true
  try {
    if(typeof indexedDB==='undefined')return null
    const candidate=await new Promise((resolve,reject)=>{const request=indexedDB.open('boq-cost-load');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;if(!db.objectStoreNames.contains('appState')){db.close();resolve(null);return}const tx=db.transaction('appState','readonly');const get=tx.objectStore('appState').get('boq-cost-load:v1');get.onsuccess=()=>{const value=get.result;db.close();resolve(value??null)};get.onerror=()=>{db.close();reject(get.error)}}})
    if(!candidate)return null
    if(candidate.schemaVersion===4){migrateLegacyWorkbook(candidate);return {type:'legacy-workbook',data:candidate}}
    return {type:'legacy-worksheet',data:migrateLegacyWorksheet(candidate)}
  } catch { return null }
}
