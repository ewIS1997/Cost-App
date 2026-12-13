import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlankRow, createProjectRecord, createSheetRecord } from './normalization.js'
import { planUnassignedReportAssignment } from './reportAssignment.js'
import { createProjectSummaryRows } from './reportRows.js'

function fixture({ imported = false } = {}) {
  const source = createSheetRecord('project', 'Source', 0)
  const destination = createSheetRecord('project', 'Destination', 1)
  const project = { ...createProjectRecord('Project', source.id), id: 'project' }
  const row = { ...createBlankRow(), id: 'resource-row', boqCode: 'CW-1', resource: 'Concrete', rate: 4, boqQty: 2, ...(imported ? { sourceItemId: 'imported-item' } : {}) }
  const item = { id: 'unassigned-item', boqCode: 'CW-1', description: 'Work', remark: 'Note', rows: [row], attachmentSheetId: source.id, attachmentCode: 'CW-1', ...(imported ? { sourceItemId: 'imported-item' } : {}) }
  return { project, sheets: [source, destination], unassignedItems: [item], item, row, destination }
}

test('assigns all selected items and preserves rows, report text, and attachment ownership', () => {
  const state = fixture()
  const result = planUnassignedReportAssignment({ ...state, selectedItemIds: [state.item.id], destinationSheetId: state.destination.id })
  const assigned = result.sheets.find((sheet) => sheet.id === state.destination.id)
  assert.deepEqual(assigned.data.rows.map((row) => row.id), [state.row.id])
  assert.equal(assigned.data.reportDescriptions['CW-1'], 'Work')
  assert.equal(assigned.data.reportRemarks['CW-1'], 'Note')
  assert.deepEqual(result.unassignedItems, [])
  assert.deepEqual(result.attachmentMoves, [{ fromSheetId: state.sheets[0].id, fromCode: 'CW-1', toSheetId: state.destination.id, toCode: 'CW-1', rowIds: [state.row.id] }])
  assert.equal(state.sheets[1].data.rows.length, 0)
  assert.equal(state.unassignedItems.length, 1)
})

test('moving an unassigned legacy item preserves its BOQ category under the destination identity', () => {
  const state = fixture()
  state.project.boqCategoryDefinitions = [{ id: 'doors', name: 'Doors' }]
  state.project.boqCategoryAssignments = { [`unassigned:${state.item.id}`]: 'doors' }
  const result = planUnassignedReportAssignment({ ...state, selectedItemIds: [state.item.id], destinationSheetId: state.destination.id })
  assert.deepEqual(result.boqCategoryAssignments, { [`legacy:${state.destination.id}:CW-1`]: 'doors' })
  assert.equal(state.project.boqCategoryAssignments[`unassigned:${state.item.id}`], 'doors')
})

test('preserves imported identity and rejects stale, invalid, colliding, or conflicting assignments', () => {
  const state = fixture({ imported: true })
  state.item.boqUnit = 'm²'
  state.row.unit = 'hr'
  const result = planUnassignedReportAssignment({ ...state, selectedItemIds: [state.item.id], destinationSheetId: state.destination.id })
  assert.equal(result.sheets[1].data.rows[0].sourceItemId, 'imported-item')
  assert.equal(result.sheets[1].data.reportItemText['imported-item'].description, 'Work')
  assert.equal(result.sheets[1].data.reportItemText['imported-item'].unit, 'm²')
  assert.equal(createProjectSummaryRows(result.sheets).find((item) => item.sourceItemId === 'imported-item').unit, 'm²')
  assert.equal(createProjectSummaryRows([], [state.item])[0].unit, 'm²')

  assert.throws(() => planUnassignedReportAssignment({ ...state, selectedItemIds: ['missing'], destinationSheetId: state.destination.id }), /changed/)
  assert.throws(() => planUnassignedReportAssignment({ ...state, selectedItemIds: [state.item.id], destinationSheetId: 'missing' }), /no longer exists/)
  assert.throws(() => planUnassignedReportAssignment({ ...state, unassignedItems: [{ ...state.item, boqCode: '' }], selectedItemIds: [state.item.id], destinationSheetId: state.destination.id }), /BQ Code/)

  const collision = structuredClone(fixture())
  collision.destination.data.rows.push({ ...createBlankRow(), boqCode: 'CW-1' })
  assert.throws(() => planUnassignedReportAssignment({ ...collision, selectedItemIds: [collision.item.id], destinationSheetId: collision.destination.id }), /already exists/)
  const conflict = structuredClone(fixture())
  conflict.destination.data.reportDescriptions = { 'CW-1': 'Different' }
  assert.throws(() => planUnassignedReportAssignment({ ...conflict, selectedItemIds: [conflict.item.id], destinationSheetId: conflict.destination.id }), /different Description/)
})
