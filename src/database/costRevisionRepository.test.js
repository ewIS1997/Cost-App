import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createProjectWithFirstSheet, createSheet, exportAllProjectsSnapshot, exportProjectSnapshot, importProjectAsNew, replaceAllProjects, saveProjectMetadata, saveSheetAndProjectTimestamp } from './repositories.js'
import { commitCostRevision, discardCostDraft, getCostSnapshotAssetDigests, getRevisionAsset, listCostRevisions, loadCostState, startCostRevision } from './costRevisionRepository.js'
import { compareCostSnapshots, summarizeCostSnapshot } from '../domain/costRevisions.js'
import { validateAllProjectsBackup, validateProjectBackup } from '../domain/validation.js'
import { ensureLegacyCostBaseline, prepareCostRelease } from '../features/cost-revisions/prepareCostRelease.js'

test('release is immutable history; start and discard restore the released project state', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets: firstSheets } = await createProjectWithFirstSheet('Revision repository')
    const secondSheet = await createSheet(project.id, 'Second sheet')
    const sheets = [firstSheets[0], secondSheet]
    const activeProject = await saveProjectMetadata({ ...project, activeSheetId: secondSheet.id })
    const captured = await loadCostState(activeProject.id)
    const summary = summarizeCostSnapshot(captured.snapshot)
    const released = await commitCostRevision({
      projectId: project.id,
      expectedProject: captured.project,
      expectedSnapshot: { snapshot: captured.snapshot, assets: captured.assets, summary },
      note: 'Initial estimate',
      extraAssets: [{ id: 'issued-priced-file', kind: 'priced-boq', blob: new Blob(['exact issued bytes'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) }],
      artifacts: [{ sheetId: sheets[0].id, fileName: 'boq.xlsx', assetId: 'issued-priced-file', status: 'complete' }],
    })
    assert.equal(released.revision.number, 0)
    assert.equal(released.project.costRevisionState, 'released')
    const staleProject = { ...project, activeSheetId: sheets[0].id }
    assert.equal((await saveProjectMetadata(staleProject)).costRevisionState, 'released')
    await assert.rejects(saveSheetAndProjectTimestamp({ ...sheets[0], data: { ...sheets[0].data, hiddenColumnKeys: [] } }), /released and read-only/)
    await startCostRevision(project.id)

    await database.sheets.put({ ...sheets[0], data: { ...sheets[0].data, rows: [{ id: 'draft-row', boqCode: '', resource: 'draft', cqbi: null, unit: '', cr: null, rate: null, override: null, boqQty: null, remark: '' }] } })
    assert.equal((await database.projects.get(project.id)).costRevisionState, 'draft')
    const liveBeforeDiscard = await database.projects.get(project.id)
    const legacyRevision = await database.costRevisions.get(released.revision.id)
    legacyRevision.snapshot.project.revisionFamilyId = 'legacy-wrong-family'
    legacyRevision.snapshot.project.projectRevisionNumber = 99
    legacyRevision.snapshot.project.sourceProjectId = 'deleted-project'
    legacyRevision.snapshot.project.sourceReleaseId = 'wrong-release'
    await database.costRevisions.put(legacyRevision)
    await discardCostDraft(project.id)
    const restoredProject = await database.projects.get(project.id)
    assert.equal(restoredProject.costRevisionState, 'released')
    assert.equal(restoredProject.revisionFamilyId, liveBeforeDiscard.revisionFamilyId)
    assert.equal(restoredProject.projectRevisionNumber, liveBeforeDiscard.projectRevisionNumber)
    assert.equal(restoredProject.sourceProjectId, liveBeforeDiscard.sourceProjectId)
    assert.equal(restoredProject.sourceReleaseId, liveBeforeDiscard.sourceReleaseId)
    assert.equal((await database.sheets.get(sheets[0].id)).data.rows.length, 0)
    assert.equal((await listCostRevisions(project.id)).length, 1)

    const snapshot = await exportProjectSnapshot(project.id)
    const backup = { backupType: 'boq-cost-load-project', schemaVersion: 10, exportedAt: new Date().toISOString(), ...snapshot }
    assert.deepEqual(validateProjectBackup(backup), [])
    const legacyAssetBackup = structuredClone(backup)
    for (const asset of legacyAssetBackup.costRevisionAssets) delete asset.sha256
    assert.deepEqual(validateProjectBackup(legacyAssetBackup), [])
    const invalidDigestBackup = structuredClone(backup)
    invalidDigestBackup.costRevisionAssets[0].sha256 = 'invalid'
    assert.ok(validateProjectBackup(invalidDigestBackup).some((message) => message.includes('Cost revision asset is malformed')))
    const tamperedDigestBackup = structuredClone(backup)
    tamperedDigestBackup.costRevisionAssets[0].data = btoa('tampered asset bytes')
    assert.deepEqual(validateProjectBackup(tamperedDigestBackup), [])
    await assert.rejects(importProjectAsNew(tamperedDigestBackup), /SHA-256 integrity check/)
    assert.equal(await database.projects.count(), 1)
    const imported = await importProjectAsNew(backup)
    const importedRevisions = await listCostRevisions(imported.project.id)
    assert.equal(importedRevisions.length, 1)
    assert.equal(importedRevisions[0].number, 0)
    assert.equal(importedRevisions[0].snapshot.project.id, imported.project.id)
    assert.equal(importedRevisions[0].snapshot.project.activeSheetId, importedRevisions[0].snapshot.sheets[1].id)
    assert.notEqual(importedRevisions[0].snapshot.project.activeSheetId, sheets[1].id)
    await startCostRevision(imported.project.id)
    await discardCostDraft(imported.project.id)
    assert.equal((await database.projects.get(imported.project.id)).activeSheetId, importedRevisions[0].snapshot.project.activeSheetId)
    const issued = await getRevisionAsset(importedRevisions[0].id, importedRevisions[0].artifacts[0].assetId)
    assert.equal(await issued.blob.text(), 'exact issued bytes')
    assert.match(issued.sha256, /^[a-f0-9]{64}$/)

    const damagedProjectBackup = { ...backup, costRevisionAssets: backup.costRevisionAssets.filter((asset) => asset.id !== backup.costRevisions[0].artifacts[0].assetId) }
    assert.ok(validateProjectBackup(damagedProjectBackup).some((message) => message.includes('issued priced BOQ')))
    const missingAttachmentAsset = structuredClone(backup)
    missingAttachmentAsset.costRevisions[0].snapshot.attachments.push({ id: 'historical-attachment', assetId: 'missing-image-asset' })
    assert.ok(validateProjectBackup(missingAttachmentAsset).some((message) => message.includes('attachment image')))
    const wrongKindAttachmentAsset = structuredClone(backup)
    wrongKindAttachmentAsset.costRevisions[0].snapshot.attachments.push({ id: 'historical-attachment', assetId: 'issued-priced-file' })
    assert.ok(validateProjectBackup(wrongKindAttachmentAsset).some((message) => message.includes('attachment image')))
    const missingOriginalBoqAsset = structuredClone(backup)
    missingOriginalBoqAsset.costRevisions[0].snapshot.boqWorkbooks.push({ metadata: { workbookId: 'history-book' }, assetId: 'missing-original' })
    assert.ok(validateProjectBackup(missingOriginalBoqAsset).some((message) => message.includes('original BOQ')))
    const projectCount = await database.projects.count()
    await assert.rejects(importProjectAsNew(damagedProjectBackup), /Revision .* references a missing or invalid issued priced BOQ asset/)
    assert.equal(await database.projects.count(), projectCount)

    const workspaceSnapshot = await exportAllProjectsSnapshot()
    const workspaceBackup = { backupType: 'boq-cost-load-all-projects', schemaVersion: 10, exportedAt: new Date().toISOString(), ...workspaceSnapshot }
    const damagedWorkspaceBackup = { ...workspaceBackup, costRevisionAssets: workspaceBackup.costRevisionAssets.filter((asset) => !(asset.kind === 'priced-boq' && asset.revisionId === workspaceBackup.costRevisions[0].id)) }
    assert.ok(validateAllProjectsBackup(damagedWorkspaceBackup).some((message) => message.includes('issued priced BOQ')))
    const projectIdsBeforeRestore = (await database.projects.toArray()).map((item) => item.id).sort()
    await assert.rejects(replaceAllProjects(damagedWorkspaceBackup), /issued priced BOQ/)
    assert.deepEqual((await database.projects.toArray()).map((item) => item.id).sort(), projectIdsBeforeRestore)
    const tamperedWorkspaceBackup = structuredClone(workspaceBackup)
    tamperedWorkspaceBackup.costRevisionAssets[0].data = btoa('tampered workspace asset')
    assert.deepEqual(validateAllProjectsBackup(tamperedWorkspaceBackup), [])
    await assert.rejects(replaceAllProjects(tamperedWorkspaceBackup), /SHA-256 integrity check/)
    assert.deepEqual((await database.projects.toArray()).map((item) => item.id).sort(), projectIdsBeforeRestore)
    await replaceAllProjects(workspaceBackup)
    assert.equal((await listCostRevisions(imported.project.id)).length, 1)
  } finally {
    await database.delete()
  }
})

test('corrupt historical assets block export and discard without changing the draft', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Corrupt historical asset')
    const captured = await loadCostState(project.id)
    const released = await commitCostRevision({
      projectId: project.id,
      expectedProject: captured.project,
      expectedSnapshot: {
        snapshot: captured.snapshot,
        assets: [...captured.assets, { id: 'priced-asset', kind: 'priced-boq', blob: new Blob(['original issued bytes']) }],
        summary: summarizeCostSnapshot(captured.snapshot),
      },
      note: 'Release with asset',
      artifacts: [{ sheetId: sheets[0].id, fileName: 'priced.xlsx', assetId: 'priced-asset', status: 'complete' }],
    })
    await startCostRevision(project.id)
    const originalSheet = await database.sheets.get(sheets[0].id)
    await database.sheets.put({ ...originalSheet, data: { ...originalSheet.data, hiddenColumnKeys: ['rate'] } })
    const savedAsset = await database.costRevisionAssets.get('priced-asset')
    await database.costRevisionAssets.put({ ...savedAsset, blob: new Blob(['altered issued bytes']) })

    await assert.rejects(exportProjectSnapshot(project.id), /SHA-256 integrity check/)
    await assert.rejects(discardCostDraft(project.id), /SHA-256 integrity check/)
    assert.equal((await database.projects.get(project.id)).costRevisionState, 'draft')
    assert.deepEqual((await database.sheets.get(sheets[0].id)).data.hiddenColumnKeys, ['rate'])
    await assert.rejects(getRevisionAsset(released.revision.id, 'priced-asset'), /SHA-256 integrity check/)
  } finally { await database.delete() }
})

test('revision asset comparison hashes historical and draft bytes and supports assets without stored digests', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Compare historical assets')
    const sheet = sheets[0]
    await database.attachments.add({ id: 'compare-image', projectId: project.id, sheetId: sheet.id, boqCode: 'A-1', position: 0 })
    await database.attachmentBlobs.add({ id: 'compare-image', projectId: project.id, sheetId: sheet.id, blob: new Blob(['first image']) })
    const metadata = {
      projectId: project.id, sheetId: sheet.id, workbookId: 'compare-book', fileName: 'source.xlsx',
      sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2,
      columns: { boqCode: 'A', description: null, boqQty: 'B', unit: null, rate: null, totalAmount: null, remark: null }, references: [],
    }
    await database.boqSheetWorkbooks.add(metadata)
    await database.boqWorkbookBlobs.add({ workbookId: metadata.workbookId, projectId: project.id, blob: new Blob(['first workbook']) })

    const captured = await loadCostState(project.id)
    const released = await commitCostRevision({
      projectId: project.id,
      expectedProject: captured.project,
      expectedSnapshot: { snapshot: captured.snapshot, assets: captured.assets, summary: summarizeCostSnapshot(captured.snapshot) },
      note: 'Initial asset revision',
    })
    const historicalDigests = await getCostSnapshotAssetDigests(released.revision.snapshot, { revisionId: released.revision.id })
    const assetRecords = await database.costRevisionAssets.where('revisionId').equals(released.revision.id).toArray()
    for (const record of assetRecords) {
      const legacyRecord = { ...record }
      delete legacyRecord.sha256
      await database.costRevisionAssets.put(legacyRecord)
    }
    const legacyDigests = await getCostSnapshotAssetDigests(released.revision.snapshot, { revisionId: released.revision.id })
    assert.deepEqual(legacyDigests, historicalDigests)

    await startCostRevision(project.id)
    await database.attachmentBlobs.put({ id: 'compare-image', projectId: project.id, sheetId: sheet.id, blob: new Blob(['replacement image']) })
    await database.boqWorkbookBlobs.put({ workbookId: metadata.workbookId, projectId: project.id, blob: new Blob(['replacement workbook']) })
    const draft = await loadCostState(project.id)
    const draftDigests = await getCostSnapshotAssetDigests(draft.snapshot, { assets: draft.assets })
    const comparison = compareCostSnapshots(released.revision.snapshot, draft.snapshot, {
      beforeAssetDigests: legacyDigests,
      afterAssetDigests: draftDigests,
    })
    assert.ok(comparison.changes.some((change) => change.type === 'attachment-image-changed' && change.id === 'compare-image'))
    assert.ok(comparison.changes.some((change) => change.type === 'boq-content-changed' && change.id === sheet.id))
    assert.equal(comparison.totalDelta, 0)

    const missingAssetSnapshot = structuredClone(released.revision.snapshot)
    missingAssetSnapshot.attachments[0].assetId = 'missing-image'
    await assert.rejects(getCostSnapshotAssetDigests(missingAssetSnapshot, { revisionId: released.revision.id }), /unavailable or corrupt/)
  } finally { await database.delete() }
})

test('release capture refuses attachment metadata without its image blob', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Missing image')
    await database.attachments.add({ id: 'missing-image', projectId: project.id, sheetId: sheets[0].id, boqCode: 'A-1', position: 0 })
    await assert.rejects(loadCostState(project.id), /Attachment missing-image is missing its image data/)
    assert.equal(await database.costRevisions.where('projectId').equals(project.id).count(), 0)
  } finally { await database.delete() }
})

test('release confirmation rejects changed revisioned project data without writing history', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Stale project data')
    const preview = await prepareCostRelease(project.id)
    const current = await database.projects.get(project.id)
    await database.projects.put({ ...current, pricingFactor: 0.9 })
    await assert.rejects(preview.confirm({ note: 'Stale preview' }), /changed while preparing/)
    assert.equal(await database.costRevisions.where('projectId').equals(project.id).count(), 0)
    assert.equal((await database.projects.get(project.id)).costRevisionState, 'draft')
  } finally { await database.delete() }
})

test('release confirmation rejects changed captured attachment and original BOQ bytes', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Stale release assets')
    const sheet = sheets[0]
    await database.attachments.add({ id: 'revision-image', projectId: project.id, sheetId: sheet.id, boqCode: 'A-1', position: 0, mimeType: 'image/png', width: 1, height: 1 })
    await database.attachmentBlobs.add({ id: 'revision-image', projectId: project.id, sheetId: sheet.id, blob: new Blob(['original image'], { type: 'image/png' }) })
    const metadata = {
      projectId: project.id, sheetId: sheet.id, workbookId: 'revision-book', fileName: 'source.xlsx',
      sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2,
      columns: { boqCode: 'A', description: null, boqQty: 'B', unit: null, rate: null, totalAmount: null, remark: null }, references: [],
    }
    await database.boqSheetWorkbooks.add(metadata)
    await database.boqWorkbookBlobs.add({ workbookId: metadata.workbookId, projectId: project.id, blob: new Blob(['original workbook']) })

    const imagePreview = await prepareCostRelease(project.id)
    await database.attachmentBlobs.put({ id: 'revision-image', projectId: project.id, sheetId: sheet.id, blob: new Blob(['replacement image'], { type: 'image/png' }) })
    await assert.rejects(imagePreview.confirm({ note: 'Stale image', acknowledgeWarnings: true }), /changed while preparing/)
    assert.equal(await database.costRevisions.where('projectId').equals(project.id).count(), 0)

    await database.attachmentBlobs.put({ id: 'revision-image', projectId: project.id, sheetId: sheet.id, blob: new Blob(['original image'], { type: 'image/png' }) })
    const workbookPreview = await prepareCostRelease(project.id)
    await database.boqWorkbookBlobs.put({ workbookId: metadata.workbookId, projectId: project.id, blob: new Blob(['replacement workbook']) })
    await assert.rejects(workbookPreview.confirm({ note: 'Stale workbook', acknowledgeWarnings: true }), /changed while preparing/)
    assert.equal(await database.costRevisions.where('projectId').equals(project.id).count(), 0)
    assert.equal((await database.projects.get(project.id)).costRevisionState, 'draft')
  } finally { await database.delete() }
})

test('release stays active across delayed attachment blob reads before indexed revision queries', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Delayed release asset read')
    await database.attachments.add({ id: 'delayed-image', projectId: project.id, sheetId: sheets[0].id, boqCode: 'A-1', position: 0 })
    await database.attachmentBlobs.add({ id: 'delayed-image', projectId: project.id, sheetId: sheets[0].id, blob: new Blob(['same image bytes']) })

    const preview = await prepareCostRelease(project.id)
    const delayArrayBuffer = (blob) => {
      const read = blob.arrayBuffer.bind(blob)
      blob.arrayBuffer = () => new Promise((resolve, reject) => {
        setTimeout(() => read().then(resolve, reject), 25)
      })
      return blob
    }
    const staged = preview.assets.find((asset) => asset.kind === 'attachment-image')
    staged.blob = delayArrayBuffer(staged.blob)
    const live = await database.attachmentBlobs.get('delayed-image')
    live.blob = delayArrayBuffer(live.blob)
    await database.attachmentBlobs.put(live)

    const released = await preview.confirm({ note: 'Delayed asset verification', acknowledgeWarnings: true })
    assert.equal(released.revision.number, 0)
    assert.equal((await database.costRevisions.where('projectId').equals(project.id).toArray()).length, 1)
    assert.equal((await database.projects.get(project.id)).costRevisionState, 'released')
  } finally { await database.delete() }
})

test('uninspectable original BOQ is retained and releasable only with warning acknowledgement', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Unsafe original workbook')
    const metadata = {
      projectId: project.id, sheetId: sheets[0].id, workbookId: 'broken-book', fileName: 'broken.xlsx',
      sheetNames: ['BOQ'], selectedSheetName: 'BOQ', selectedSheetIndex: 0, firstRow: 2, lastRow: 2,
      columns: { boqCode: 'A', description: null, boqQty: 'B', unit: null, rate: null, totalAmount: null, remark: null }, references: [],
    }
    await database.boqSheetWorkbooks.add(metadata)
    await database.boqWorkbookBlobs.add({ workbookId: metadata.workbookId, projectId: project.id, blob: new Blob(['not an xlsx']) })

    const preview = await prepareCostRelease(project.id)
    assert.equal(preview.artifacts.length, 1)
    assert.equal(preview.artifacts[0].status, 'unavailable')
    assert.equal(preview.artifacts[0].assetId, null)
    assert.match(preview.artifacts[0].reason, /could not be safely prepared/)
    assert.ok(preview.warnings.some((warning) => warning.code === 'no-priced-boq'))
    await assert.rejects(preview.confirm({ note: 'Release with warning' }), /acknowledge/)
    const result = await preview.confirm({ note: 'Release with warning', acknowledgeWarnings: true })
    assert.equal(result.revision.number, 0)
    assert.equal((await database.costRevisionAssets.where('revisionId').equals(result.revision.id).toArray()).filter((asset) => asset.kind === 'original-boq').length, 1)
    assert.equal((await database.costRevisionAssets.where('revisionId').equals(result.revision.id).toArray()).filter((asset) => asset.kind === 'priced-boq').length, 0)
  } finally { await database.delete() }
})

test('legacy baseline records Rev 0 as an existing-project baseline', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Legacy project')
    await database.projects.put({ ...project, costRevisionState: 'draft', latestCostRevisionNumber: null, legacyBaselinePending: true })
    const result = await ensureLegacyCostBaseline(project.id)
    assert.equal(result.revision.number, 0)
    assert.equal(result.revision.origin, 'existing-project-baseline')
    assert.equal((await database.projects.get(project.id)).legacyBaselinePending, false)
  } finally { await database.delete() }
})
