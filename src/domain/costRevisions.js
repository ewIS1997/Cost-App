import { createId } from './normalization.js'
import { summarizeProject } from './projectSummary.js'

export const REVISION_NOTE_LIMIT = 1000

export function getCostRevisionState(project) {
  if (project?.legacyBaselinePending) return 'legacy-baseline-pending'
  if (project?.costRevisionState === 'released') return 'released'
  if (Number.isInteger(project?.latestCostRevisionNumber)) return 'draft-after-release'
  return 'draft-before-release'
}

export function assertCostDraft(project) {
  if (project?.costRevisionState === 'released') throw new Error('This project is released and read-only. Start a new revision before editing costs.')
}

export function normalizeReleaseNote(value) {
  const note = String(value ?? '').trim()
  if (!note || note.length > REVISION_NOTE_LIMIT) throw new Error(`Enter a release note of 1–${REVISION_NOTE_LIMIT} characters.`)
  return note
}

export function createCostSnapshot({ project, sheets, assemblies, attachments, boqWorkbooks }) {
  const costProject = structuredClone(project)
  for (const key of ['name', 'routeSlug', 'routeAliases', 'createdAt', 'updatedAt', 'darkMode', 'costRevisionState', 'latestCostRevisionNumber', 'legacyBaselinePending', 'revisionFamilyId', 'projectRevisionNumber', 'sourceProjectId', 'sourceReleaseId']) delete costProject[key]
  return {
    version: 1,
    project: costProject,
    sheets: structuredClone(sheets).sort((a, b) => a.position - b.position),
    assemblies: structuredClone(assemblies ?? []),
    attachments: structuredClone(attachments ?? []).map((item) => ({ ...item, assetId: item.assetId ?? null })),
    boqWorkbooks: structuredClone(boqWorkbooks ?? []).map((item) => ({ metadata: item.metadata, assetId: item.assetId ?? null })),
  }
}

export function getRevisionedProjectData(project) {
  const revisioned = structuredClone(project ?? {})
  for (const key of ['name', 'routeSlug', 'routeAliases', 'createdAt', 'updatedAt', 'darkMode', 'costRevisionState', 'latestCostRevisionNumber', 'legacyBaselinePending', 'revisionFamilyId', 'projectRevisionNumber', 'sourceProjectId', 'sourceReleaseId']) delete revisioned[key]
  return revisioned
}

/** Restore checkpoint-owned project fields without replacing live workspace identity. */
export function restoreProjectFromCostSnapshot(currentProject, snapshotProject) {
  const restored = { ...currentProject, ...structuredClone(snapshotProject ?? {}) }
  for (const key of ['id', 'revisionFamilyId', 'projectRevisionNumber', 'sourceProjectId', 'sourceReleaseId', 'name', 'routeSlug', 'routeAliases', 'createdAt', 'darkMode']) {
    if (Object.hasOwn(currentProject, key)) restored[key] = currentProject[key]
    else delete restored[key]
  }
  return restored
}

export function summarizeCostSnapshot(snapshot) {
  return summarizeProject(snapshot.sheets, snapshot.project.unassignedItems ?? [])
}

function rowMap(snapshot) {
  const result = new Map()
  for (const sheet of snapshot.sheets ?? []) for (const row of sheet.data?.rows ?? []) {
    result.set(rowIdentity(row), { row, sheetId: sheet.id, sheetName: sheet.name })
  }
  for (const item of snapshot.project?.unassignedItems ?? []) for (const row of item.rows ?? []) {
    result.set(rowIdentity(row), { row, sheetId: 'unassigned', sheetName: 'Unassigned' })
  }
  return result
}

function rowIdentity(row) {
  return row.sourceItemId ? `source:${row.sourceItemId}:row:${row.id}` : `row:${row.id}`
}

export function compareCostSnapshots(before, after, { beforeAssetDigests = new Map(), afterAssetDigests = new Map() } = {}) {
  const left = rowMap(before), right = rowMap(after)
  const changes = []
  for (const [key, oldValue] of left) {
    const next = right.get(key)
    if (!next) { changes.push({ type: 'removed', key, before: oldValue }); continue }
    if (oldValue.sheetId !== next.sheetId) changes.push({ type: 'moved', key, before: oldValue, after: next })
    const fields = ['boqCode', 'resource', 'unit', 'cqbi', 'cr', 'rate', 'override', 'boqQty', 'remark']
    const changedFields = fields.filter((field) => oldValue.row[field] !== next.row[field] || oldValue.row.expressions?.[field] !== next.row.expressions?.[field])
    if (changedFields.length) changes.push({ type: 'changed', key, fields: changedFields, before: oldValue, after: next })
  }
  for (const [key, value] of right) if (!left.has(key)) changes.push({ type: 'added', key, after: value })
  const projectFields = [...new Set([...Object.keys(before.project ?? {}), ...Object.keys(after.project ?? {})])]
    .filter((field) => field !== 'id')
  const changedProjectFields = projectFields.filter((field) => !deepEqual(before.project?.[field] ?? null, after.project?.[field] ?? null))
  if (changedProjectFields.length) changes.push({ type: 'project-changed', fields: changedProjectFields })
  const beforeSheetIds = new Map((before.sheets ?? []).map((sheet) => [sheet.id, sheet]))
  const afterSheetIds = new Map((after.sheets ?? []).map((sheet) => [sheet.id, sheet]))
  for (const [id, sheet] of beforeSheetIds) {
    const next = afterSheetIds.get(id)
    if (!next) { changes.push({ type: 'sheet-removed', sheetName: sheet.name }); continue }
    if (sheet.name !== next.name) changes.push({ type: 'sheet-renamed', beforeName: sheet.name, afterName: next.name })
    if (sheet.position !== next.position) changes.push({ type: 'sheet-reordered', sheetName: next.name, beforePosition: sheet.position, afterPosition: next.position })
    const beforeOrder = (sheet.data?.rows ?? []).map(rowIdentity)
      .filter((identity) => left.get(identity)?.sheetId === id && right.get(identity)?.sheetId === id)
    const afterOrder = (next.data?.rows ?? []).map(rowIdentity)
      .filter((identity) => left.get(identity)?.sheetId === id && right.get(identity)?.sheetId === id)
    if (beforeOrder.length === afterOrder.length && beforeOrder.some((identity, index) => identity !== afterOrder[index])) {
      changes.push({ type: 'row-reordered', sheetId: id, sheetName: next.name })
    }
    const reportFields = ['reportRemarks', 'reportDescriptions', 'reportItemText']
    const changedReportFields = reportFields.filter((field) => !deepEqual(sheet.data?.[field] ?? {}, next.data?.[field] ?? {}))
    if (changedReportFields.length) changes.push({ type: 'report-changed', sheetName: next.name, fields: changedReportFields })
    const dedicatedDataFields = new Set(['rows', ...reportFields])
    const changedDataFields = [...new Set([...Object.keys(sheet.data ?? {}), ...Object.keys(next.data ?? {})])]
      .filter((field) => !dedicatedDataFields.has(field))
      .filter((field) => !deepEqual(sheet.data?.[field], next.data?.[field]))
    if (changedDataFields.length) changes.push({ type: 'sheet-data-changed', sheetName: next.name, fields: changedDataFields })
  }
  for (const [id, sheet] of afterSheetIds) if (!beforeSheetIds.has(id)) changes.push({ type: 'sheet-added', sheetName: sheet.name })
  compareRecords(changes, before.assemblies, after.assemblies, 'assembly', (record) => record.id, ['name', 'sourceSheetName', 'sourceBoqCode', 'rows'])
  compareRecords(changes, before.attachments, after.attachments, 'attachment', (record) => record.id, ['sheetId', 'boqCode', 'position', 'mimeType', 'width', 'height', 'originCode', 'itemRowIds'])
  const sheetNames = new Map([...(before.sheets ?? []), ...(after.sheets ?? [])].map((sheet) => [sheet.id, sheet.name]))
  const beforeBoqs = new Map((before.boqWorkbooks ?? []).map((item) => [item.metadata.sheetId, item.metadata]))
  const afterBoqs = new Map((after.boqWorkbooks ?? []).map((item) => [item.metadata.sheetId, item.metadata]))
  const changedBoqSheets = new Set([...beforeBoqs.keys(), ...afterBoqs.keys()])
  for (const sheetId of changedBoqSheets) if (!deepEqual(beforeBoqs.get(sheetId) ?? null, afterBoqs.get(sheetId) ?? null)) changes.push({ type: 'boq-changed', sheetId })
  compareAssetDigests(changes, before.attachments, after.attachments, beforeAssetDigests, afterAssetDigests, 'attachment-image-changed', (item) => item.id)
  compareAssetDigests(changes, before.boqWorkbooks, after.boqWorkbooks, beforeAssetDigests, afterAssetDigests, 'boq-content-changed', (item) => item.metadata.sheetId)
  for (const change of changes) {
    if (change.type === 'attachment-image-changed') change.sheetName = sheetNames.get(change.after.sheetId) ?? sheetNames.get(change.before.sheetId) ?? 'Unknown worksheet'
    if (change.type === 'boq-content-changed') change.sheetName = sheetNames.get(change.id) ?? 'Unknown worksheet'
  }
  return {
    changes,
    beforeSummary: summarizeCostSnapshot(before),
    afterSummary: summarizeCostSnapshot(after),
    totalDelta: summarizeCostSnapshot(after).total - summarizeCostSnapshot(before).total,
  }
}

function compareAssetDigests(changes, beforeItems = [], afterItems = [], beforeDigests, afterDigests, type, getKey) {
  const afterByKey = new Map((afterItems ?? []).map((item) => [getKey(item), item]))
  for (const beforeItem of beforeItems ?? []) {
    const key = getKey(beforeItem)
    const afterItem = afterByKey.get(key)
    if (!afterItem) continue
    const beforeDigest = beforeDigests.get(beforeItem.assetId)
    const afterDigest = afterDigests.get(afterItem.assetId)
    if (beforeDigest && afterDigest && beforeDigest !== afterDigest) {
      changes.push({ type, id: key, before: beforeItem, after: afterItem })
    }
  }
}

function deepEqual(left, right) {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => deepEqual(value, right[index]))
  }
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  return leftKeys.length === rightKeys.length && leftKeys.every((key, index) => key === rightKeys[index] && deepEqual(left[key], right[key]))
}

function compareRecords(changes, beforeRecords = [], afterRecords = [], type, getId, fields) {
  const beforeById = new Map((beforeRecords ?? []).map((record) => [getId(record), record]))
  const afterById = new Map((afterRecords ?? []).map((record) => [getId(record), record]))
  for (const [id, before] of beforeById) {
    const after = afterById.get(id)
    if (!after) { changes.push({ type: `${type}-removed`, id, before }); continue }
    const changedFields = fields.filter((field) => !deepEqual(before[field] ?? null, after[field] ?? null))
    if (changedFields.length) changes.push({ type: `${type}-changed`, id, fields: changedFields, before, after })
  }
  for (const [id, after] of afterById) if (!beforeById.has(id)) changes.push({ type: `${type}-added`, id, after })
}

export function createRevisionRecord({ id = createId(), projectId, number, note, origin = 'user', snapshot, summary, warnings = [], artifacts = [], releasedAt = new Date().toISOString() }) {
  return { id, projectId, number, releasedAt, note: normalizeReleaseNote(note), origin, snapshotVersion: 1, snapshot, summary, warnings, artifacts }
}
