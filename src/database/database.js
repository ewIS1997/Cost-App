import Dexie from 'dexie'
import { DATABASE_NAME } from '../domain/constants.js'
import { migrateUnitColumn, migrateWorksheetData } from './migrations.js'
import { migrateRfiDocumentV1, migrateRfiDocumentV2, migrateRfiDocumentV3, migrateRfiDocumentV4, migrateRfiDocumentV5 } from '../domain/rfiDocument.js'
import { normalizeBoqCode } from '../domain/normalization.js'
import { chooseLegacyBoqSheet } from '../domain/boqWorkbookOwnership.js'

export const database = new Dexie(DATABASE_NAME)
const stores = {
  projects: 'id, updatedAt, createdAt, name',
  sheets: 'id, projectId, [projectId+position], updatedAt',
  settings: 'id',
}
database.version(1).stores(stores)
database.version(3).stores(stores).upgrade(async (transaction) => {
  await transaction.table('sheets').toCollection().modify((sheet) => {
    sheet.data = migrateWorksheetData(migrateUnitColumn(sheet.data))
  })
})
database.version(4).stores({ ...stores, assemblies: 'id, projectId, [projectId+name]' })
const withAttachments={
  ...stores,
  assemblies: 'id, projectId, [projectId+name]',
  attachments: 'id, projectId, sheetId, [sheetId+boqCode], [projectId+sheetId]',
}
database.version(5).stores(withAttachments)
database.version(6).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
}).upgrade(async(transaction)=>{
  const metadataTable=transaction.table('attachments')
  const blobTable=transaction.table('attachmentBlobs')
  const existing=await metadataTable.toArray()
  const sheetsById=new Map((await transaction.table('sheets').toArray()).map((sheet)=>[sheet.id,sheet]))
  if(existing.length){
    await blobTable.bulkAdd(existing.filter((record)=>record.blob).map(({id,projectId,sheetId,blob})=>({id,projectId,sheetId,blob})))
    await metadataTable.bulkPut(existing.map((record)=>{
      const metadata={...record}
      delete metadata.blob
      metadata.originCode=metadata.originCode??metadata.boqCode
      metadata.itemRowIds=metadata.itemRowIds??(sheetsById.get(metadata.sheetId)?.data.rows??[]).filter((row)=>normalizeBoqCode(row.boqCode)===normalizeBoqCode(metadata.boqCode)).map((row)=>row.id)
      return metadata
    }))
  }
})
database.version(7).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
})
database.version(8).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
})
database.version(9).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
})
database.version(10).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
}).upgrade(async (transaction) => {
  await transaction.table('rfiDocuments').toCollection().modify(function (document) {
    this.value = migrateRfiDocumentV1(document)
  })
})
database.version(11).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
}).upgrade(async (transaction) => {
  await transaction.table('rfiDocuments').toCollection().modify(function (document) {
    this.value = migrateRfiDocumentV2(document)
  })
})
database.version(12).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
}).upgrade(async (transaction) => {
  await transaction.table('rfiDocuments').toCollection().modify(function (document) {
    this.value = migrateRfiDocumentV3(document)
  })
})
database.version(13).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
}).upgrade(async (transaction) => {
  await transaction.table('rfiDocuments').toCollection().modify(function (document) {
    this.value = migrateRfiDocumentV4(document)
  })
})
database.version(14).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
}).upgrade(async (transaction) => {
  await transaction.table('rfiDocuments').toCollection().modify(function (document) {
    this.value = migrateRfiDocumentV5(document)
  })
})
database.version(15).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: '&projectId, workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
})
database.version(16).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: '&projectId, workbookId',
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
}).upgrade(async (transaction) => {
  const legacyRecords = await transaction.table('boqWorkbooks').toArray()
  const sheets = await transaction.table('sheets').toArray()
  const projects = await transaction.table('projects').toArray()
  const sheetTable = transaction.table('boqSheetWorkbooks')
  for (const metadata of legacyRecords) {
    const project = projects.find((item) => item.id === metadata.projectId)
    const projectSheets = sheets.filter((item) => item.projectId === metadata.projectId)
    const sheet = chooseLegacyBoqSheet(project, projectSheets, metadata.references)
    if (!sheet) throw new Error(`Cannot find a worksheet for original BOQ workbook in project ${metadata.projectId}.`)
    const references = Array.isArray(metadata.references) ? metadata.references : []
    const referencedSheets = new Set(projectSheets.filter((item) => item.data.rows.some((row) => references.some((reference) => reference?.sourceItemId === row.sourceItemId))).map((item) => item.id))
    await sheetTable.add({ ...metadata, sheetId: sheet.id, legacySheetAssignment: referencedSheets.size > 1 || referencedSheets.size === 0 })
  }
})
database.version(17).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  'boqWorkbooks': null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
})
database.version(18).stores({
  ...withAttachments,
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
  costRevisions: '&id, projectId, [projectId+number], releasedAt',
  costRevisionAssets: '&id, revisionId, projectId, kind',
}).upgrade(async (transaction) => {
  // Existing local projects receive a baseline on first application-level open.
  // Do not do workbook parsing or release preparation in a schema transaction.
  await transaction.table('projects').toCollection().modify((project) => {
    project.costRevisionState ??= 'draft'
    project.latestCostRevisionNumber ??= null
    project.legacyBaselinePending ??= true
  })
})
database.version(19).stores({
  ...withAttachments,
  projects: 'id, updatedAt, createdAt, name, revisionFamilyId, [revisionFamilyId+projectRevisionNumber]',
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
  costRevisions: '&id, projectId, [projectId+number], releasedAt',
  costRevisionAssets: '&id, revisionId, projectId, kind',
}).upgrade(async (transaction) => {
  await transaction.table('projects').toCollection().modify((project) => {
    project.revisionFamilyId ??= project.id
    // A migrated record is one workspace; checkpoint numbers are not workspace numbers.
    project.projectRevisionNumber ??= 0
    project.sourceProjectId ??= null
    project.sourceReleaseId ??= null
  })
})
database.version(20).stores({
  ...withAttachments,
  projects: 'id, updatedAt, createdAt, name, revisionFamilyId, [revisionFamilyId+projectRevisionNumber]',
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
  costRevisions: '&id, projectId, [projectId+number], releasedAt',
  costRevisionAssets: '&id, revisionId, projectId, kind',
}).upgrade(async (transaction) => {
  // v19 briefly inferred workspace numbers from release checkpoint numbers.
  // Repair only root projects with no workspace Rev 0, preserving release history.
  const table = transaction.table('projects')
  const projects = await table.toArray()
  const families = new Map()
  for (const project of projects) {
    const familyId = project.revisionFamilyId ?? project.id
    const members = families.get(familyId) ?? []
    members.push(project)
    families.set(familyId, members)
  }
  for (const [familyId, members] of families) {
    const root = members.find((project) => project.id === familyId && (project.sourceProjectId ?? null) === null)
    if (!root || !Number.isInteger(root.projectRevisionNumber) || root.projectRevisionNumber === 0) continue
    const ordered = members.filter((project) => project !== root).sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id.localeCompare(right.id))
    await table.put({ ...root, revisionFamilyId: familyId, projectRevisionNumber: 0 })
    for (const [index, project] of ordered.entries()) await table.put({ ...project, revisionFamilyId: familyId, projectRevisionNumber: index + 1 })
  }
})
database.version(21).stores({
  ...withAttachments,
  projects: 'id, updatedAt, createdAt, name, revisionFamilyId, [revisionFamilyId+projectRevisionNumber]',
  projectFamilies: '&id, name, updatedAt',
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
  costRevisions: '&id, projectId, [projectId+number], releasedAt',
  costRevisionAssets: '&id, revisionId, projectId, kind',
}).upgrade(async (transaction) => {
  const projects = await transaction.table('projects').toArray()
  const families = new Map()
  for (const project of projects) {
    const id = project.revisionFamilyId ?? project.id
    const members = families.get(id) ?? []
    members.push(project)
    families.set(id, members)
  }
  const familyRecords = []
  for (const [id, members] of families) {
    const ordered = [...members].sort((left, right) => (left.projectRevisionNumber ?? 0) - (right.projectRevisionNumber ?? 0) || left.id.localeCompare(right.id))
    const root = members.find((project) => project.id === id)
    const selected = ordered.find((project) => project.id === root?.id) ?? ordered.at(-1)
    familyRecords.push({ id, name: root?.name ?? ordered[0].name, selectedRevisionId: selected.id,
      nextRevisionNumber: Math.max(0, ...members.map((project) => project.projectRevisionNumber ?? 0)) + 1,
      createdAt: root?.createdAt ?? ordered[0].createdAt, updatedAt: root?.updatedAt ?? ordered[0].updatedAt })
  }
  if (familyRecords.length) await transaction.table('projectFamilies').bulkAdd(familyRecords)
})
database.version(22).stores({
  ...withAttachments,
  projects: 'id, updatedAt, createdAt, name, revisionFamilyId, [revisionFamilyId+projectRevisionNumber]',
  projectFamilies: '&id, name, updatedAt',
  deletedProjectRevisions: '&revisionId, familyId, deletedAt',
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
  costRevisions: '&id, projectId, [projectId+number], releasedAt',
  costRevisionAssets: '&id, revisionId, projectId, kind',
})
database.version(23).stores({
  ...withAttachments,
  projects: 'id, updatedAt, createdAt, name, revisionFamilyId, [revisionFamilyId+projectRevisionNumber]',
  projectFamilies: '&id, name, updatedAt',
  deletedProjectRevisions: '&revisionId, familyId, deletedAt',
  attachmentBlobs: 'id, projectId, sheetId',
  learnedRemarkPhrases: 'key, frequency, lastUsedAt',
  learnedRemarkWords: 'key, frequency, lastUsedAt',
  remarkWordHistoryMeta: 'key',
  rfiDocuments: 'projectId, updatedAt',
  rfiImageBlobs: 'id, projectId',
  boqWorkbooks: null,
  boqSheetWorkbooks: '&sheetId, projectId, &workbookId',
  boqWorkbookBlobs: '&workbookId, projectId',
  costRevisions: '&id, projectId, [projectId+number], releasedAt',
  costRevisionAssets: '&id, revisionId, projectId, kind',
  resourceScenarioDocuments: '&projectId',
})
