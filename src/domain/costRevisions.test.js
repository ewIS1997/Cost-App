import test from 'node:test'
import assert from 'node:assert/strict'
import { assertCostDraft, compareCostSnapshots, getCostRevisionState, normalizeReleaseNote } from './costRevisions.js'

function snapshot({ rate = 10, sheetId = 's1', resource = 'Labor', unassigned = [] } = {}) {
  const row = { id: 'r1', boqCode: 'A-1', resource, cqbi: 1, unit: 'hr', cr: 1, rate, override: null, boqQty: 2, remark: '' }
  const sheet = { id: sheetId, name: 'Sheet', position: 0, data: { rows: [row], reportRemarks: {}, reportDescriptions: {}, reportItemText: {} } }
  return { version: 1, project: { id: 'p1', pricingFactor: 1, unassignedItems: unassigned }, sheets: [sheet], assemblies: [], attachments: [], boqWorkbooks: [] }
}

test('cost lifecycle identifies draft/released states and blocks writes only after release', () => {
  assert.equal(getCostRevisionState({}), 'draft-before-release')
  assert.equal(getCostRevisionState({ costRevisionState: 'released', latestCostRevisionNumber: 0 }), 'released')
  assert.equal(getCostRevisionState({ costRevisionState: 'draft', latestCostRevisionNumber: 0 }), 'draft-after-release')
  assert.doesNotThrow(() => assertCostDraft({ costRevisionState: 'draft' }))
  assert.throws(() => assertCostDraft({ costRevisionState: 'released' }), /Start a new revision/)
})

test('release notes are trimmed and required', () => {
  assert.equal(normalizeReleaseNote('  Revise labor rates  '), 'Revise labor rates')
  assert.throws(() => normalizeReleaseNote('  '), /release note/)
  assert.throws(() => normalizeReleaseNote('x'.repeat(1001)), /release note/)
})

test('comparison detects resource changes and worksheet moves by stable row identity', () => {
  const before = snapshot()
  const after = snapshot({ rate: 12, sheetId: 's2' })
  const result = compareCostSnapshots(before, after)
  assert.ok(result.changes.some((change) => change.type === 'moved'))
  assert.ok(result.changes.some((change) => change.type === 'changed' && change.fields.includes('rate')))
  assert.equal(result.totalDelta, 4)
})

test('comparison reports assembly changes and attachment metadata changes by identity', () => {
  const before = snapshot()
  before.assemblies = [{ id: 'assembly-1', name: 'Base', sourceSheetName: 'Sheet', sourceBoqCode: 'A-1', rows: [{ resource: 'Labor', rate: 10 }], updatedAt: 'old' }]
  before.attachments = [{ id: 'image-1', sheetId: 's1', boqCode: 'A-1', position: 0, mimeType: 'image/png', width: 10, height: 10, assetId: 'asset-old' }]
  const after = structuredClone(before)
  after.assemblies[0].name = 'Updated'
  after.assemblies[0].updatedAt = 'new'
  after.assemblies.push({ id: 'assembly-2', name: 'Added', rows: [] })
  after.attachments[0].sheetId = 's2'
  after.attachments[0].assetId = 'asset-new'
  after.attachments.push({ id: 'image-2', sheetId: 's1', boqCode: 'B-1', position: 0 })
  const result = compareCostSnapshots(before, after)
  assert.ok(result.changes.some((change) => change.type === 'assembly-changed' && change.fields.includes('name')))
  assert.ok(result.changes.some((change) => change.type === 'assembly-added' && change.id === 'assembly-2'))
  assert.ok(result.changes.some((change) => change.type === 'attachment-changed' && change.fields.includes('sheetId')))
  assert.ok(result.changes.some((change) => change.type === 'attachment-added' && change.id === 'image-2'))
  assert.ok(!result.changes.some((change) => change.type === 'attachment-changed' && change.fields.includes('assetId')))
})

test('comparison reports worksheet reorder and still reports report edits after a rename', () => {
  const before = snapshot()
  before.sheets.push({ id: 's2', name: 'Second', position: 1, data: { rows: [], reportRemarks: {}, reportDescriptions: {}, reportItemText: {} } })
  const after = structuredClone(before)
  after.sheets[0].name = 'Renamed'
  after.sheets[0].position = 1
  after.sheets[0].data.reportRemarks = { 'A-1': 'Updated remark' }
  after.sheets[1].position = 0
  const result = compareCostSnapshots(before, after)
  assert.ok(result.changes.some((change) => change.type === 'sheet-renamed' && change.beforeName === 'Sheet' && change.afterName === 'Renamed'))
  assert.ok(result.changes.some((change) => change.type === 'sheet-reordered' && change.sheetName === 'Renamed'))
  assert.ok(result.changes.some((change) => change.type === 'report-changed' && change.fields.includes('reportRemarks')))
})

test('comparison reports assembly and attachment removals and unchanged snapshots cleanly', () => {
  const before = snapshot()
  before.assemblies = [{ id: 'assembly-1', name: 'Base', rows: [] }]
  before.attachments = [{ id: 'image-1', sheetId: 's1', boqCode: 'A-1', position: 0 }]
  const after = structuredClone(before)
  after.assemblies = []
  after.attachments = []
  assert.deepEqual(compareCostSnapshots(before, before).changes, [])
  const result = compareCostSnapshots(before, after)
  assert.ok(result.changes.some((change) => change.type === 'assembly-removed' && change.id === 'assembly-1'))
  assert.ok(result.changes.some((change) => change.type === 'attachment-removed' && change.id === 'image-1'))
})

test('comparison reports worksheet settings changes independent of object key order', () => {
  const before = snapshot()
  before.sheets[0].data.hiddenColumnKeys = ['remark']
  before.sheets[0].data.columnWidths = { rate: 120, resource: 240 }
  const after = structuredClone(before)
  after.sheets[0].data.hiddenColumnKeys = ['rate']
  after.sheets[0].data.columnWidths = { resource: 240, rate: 120 }
  const result = compareCostSnapshots(before, after)
  assert.ok(result.changes.some((change) => change.type === 'sheet-data-changed'
    && change.sheetName === 'Sheet' && change.fields.includes('hiddenColumnKeys')))
  assert.ok(!result.changes.some((change) => change.fields?.includes('columnWidths')))

  const settingAdded = structuredClone(after)
  settingAdded.sheets[0].data.newSetting = true
  assert.ok(compareCostSnapshots(after, settingAdded).changes.some((change) => change.type === 'sheet-data-changed' && change.fields.includes('newSetting')))
  const settingRemoved = structuredClone(settingAdded)
  delete settingRemoved.sheets[0].data.newSetting
  assert.ok(compareCostSnapshots(settingAdded, settingRemoved).changes.some((change) => change.type === 'sheet-data-changed' && change.fields.includes('newSetting')))
})

test('comparison reports renamed sheet settings and changed asset bytes, not asset IDs', () => {
  const before = snapshot()
  before.sheets[0].data.hiddenColumnKeys = []
  before.attachments = [{ id: 'image-1', assetId: 'image-old', sheetId: 's1', boqCode: 'A-1' }]
  before.boqWorkbooks = [{ metadata: { sheetId: 's1', workbookId: 'book-1', fileName: 'source.xlsx' }, assetId: 'boq-old' }]
  const after = structuredClone(before)
  after.sheets[0].name = 'Renamed sheet'
  after.sheets[0].data.hiddenColumnKeys = ['rate']
  after.attachments[0].assetId = 'image-new'
  after.boqWorkbooks[0].assetId = 'boq-new'
  const result = compareCostSnapshots(before, after, {
    beforeAssetDigests: new Map([['image-old', 'a'.repeat(64)], ['boq-old', 'c'.repeat(64)]]),
    afterAssetDigests: new Map([['image-new', 'b'.repeat(64)], ['boq-new', 'd'.repeat(64)]]),
  })
  assert.ok(result.changes.some((change) => change.type === 'sheet-renamed'))
  assert.ok(result.changes.some((change) => change.type === 'sheet-data-changed' && change.fields.includes('hiddenColumnKeys')))
  assert.ok(result.changes.some((change) => change.type === 'attachment-image-changed' && change.id === 'image-1'))
  assert.ok(result.changes.some((change) => change.type === 'boq-content-changed' && change.id === 's1'))
  assert.equal(result.totalDelta, 0)

  const sameBytes = compareCostSnapshots(before, after, {
    beforeAssetDigests: new Map([['image-old', 'a'.repeat(64)], ['boq-old', 'c'.repeat(64)]]),
    afterAssetDigests: new Map([['image-new', 'a'.repeat(64)], ['boq-new', 'c'.repeat(64)]]),
  })
  assert.ok(!sameBytes.changes.some((change) => ['attachment-image-changed', 'boq-content-changed'].includes(change.type)))
})

test('row reordering reports one worksheet change and preserves the cost delta', () => {
  const before = snapshot()
  const second = { ...structuredClone(before.sheets[0].data.rows[0]), id: 'r2', resource: 'Equipment', cqbi: 2, rate: 5 }
  before.sheets[0].data.rows.push(second)
  const after = structuredClone(before)
  after.sheets[0].data.rows.reverse()
  after.sheets[0].name = 'Renamed estimate'
  const result = compareCostSnapshots(before, after)
  assert.equal(result.changes.filter((change) => change.type === 'row-reordered').length, 1)
  assert.equal(result.changes.find((change) => change.type === 'row-reordered').sheetName, 'Renamed estimate')
  assert.ok(result.changes.some((change) => change.type === 'sheet-renamed'))
  assert.equal(result.totalDelta, 0)
})

test('adding, removing, and moving rows do not create spurious reorder changes', () => {
  const before = snapshot()
  const second = { ...structuredClone(before.sheets[0].data.rows[0]), id: 'r2', resource: 'Equipment' }
  before.sheets[0].data.rows.push(second)

  const added = structuredClone(before)
  added.sheets[0].data.rows.push({ ...second, id: 'r3', resource: 'Materials' })
  assert.ok(!compareCostSnapshots(before, added).changes.some((change) => change.type === 'row-reordered'))

  const removed = structuredClone(before)
  removed.sheets[0].data.rows.splice(1, 1)
  assert.ok(!compareCostSnapshots(before, removed).changes.some((change) => change.type === 'row-reordered'))

  const movedBefore = structuredClone(before)
  movedBefore.sheets.push({ id: 's2', name: 'Second', position: 1, data: { rows: [], reportRemarks: {}, reportDescriptions: {}, reportItemText: {} } })
  const movedAfter = structuredClone(movedBefore)
  movedAfter.sheets[0].data.rows = movedAfter.sheets[0].data.rows.filter((row) => row.id !== 'r2')
  movedAfter.sheets[1].data.rows.push(second)
  assert.ok(compareCostSnapshots(movedBefore, movedAfter).changes.some((change) => change.type === 'moved'))
  assert.ok(!compareCostSnapshots(movedBefore, movedAfter).changes.some((change) => change.type === 'row-reordered'))
})

test('comparison ignores object key order in project, report, BOQ, assembly, and attachment values', () => {
  const before = snapshot({ unassigned: [{ id: 'u1', boqCode: 'U-1', rows: [], metadata: { first: 1, second: 2 } }] })
  before.sheets[0].data.reportRemarks = { 'A-1': 'Note', 'B-1': 'Other' }
  before.assemblies = [{ id: 'assembly', name: 'Base', sourceSheetName: 'Sheet', sourceBoqCode: 'A-1', rows: [{ resource: 'Labor', rate: 10, unit: 'hr' }] }]
  before.attachments = [{ id: 'image', assetId: 'image-asset', sheetId: 's1', boqCode: 'A-1', position: 0, itemRowIds: ['r1'] }]
  before.boqWorkbooks = [{ metadata: { sheetId: 's1', workbookId: 'book', fileName: 'source.xlsx', columns: { boqCode: 'A', quantity: 'B' } }, assetId: 'book-asset' }]
  const after = structuredClone(before)
  after.project.unassignedItems[0].metadata = { second: 2, first: 1 }
  after.sheets[0].data.reportRemarks = { 'B-1': 'Other', 'A-1': 'Note' }
  after.assemblies[0].rows[0] = { unit: 'hr', rate: 10, resource: 'Labor' }
  after.attachments[0].itemRowIds.reverse() // a single-element array remains identical
  after.boqWorkbooks[0].metadata.columns = { quantity: 'B', boqCode: 'A' }
  assert.deepEqual(compareCostSnapshots(before, after).changes, [])

  after.assemblies[0].rows[0].rate = 11
  after.attachments[0].position = 1
  after.boqWorkbooks[0].metadata.fileName = 'changed.xlsx'
  after.project.unassignedItems[0].metadata.second = 3
  after.sheets[0].data.reportRemarks['A-1'] = 'Changed'
  const changes = compareCostSnapshots(before, after).changes
  assert.ok(changes.some((change) => change.type === 'assembly-changed' && change.fields.includes('rows')))
  assert.ok(changes.some((change) => change.type === 'attachment-changed' && change.fields.includes('position')))
  assert.ok(changes.some((change) => change.type === 'boq-changed'))
  assert.ok(changes.some((change) => change.type === 'project-changed' && change.fields.includes('unassignedItems')))
  assert.ok(changes.some((change) => change.type === 'report-changed' && change.fields.includes('reportRemarks')))
})
