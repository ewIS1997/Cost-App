import test from 'node:test'
import assert from 'node:assert/strict'
import { applyBoqCategoryChange, boqSummaryItemKey, reconcileProjectBoqCategories, reconcileSheetBoqCategories, remapBoqCategoryAssignments, validateBoqCategories } from './boqCategories.js'

test('BOQ categories are user-defined and assignments change without modifying unrelated fields', () => {
  const initial = { id: 'project', other: 123 }
  const created = applyBoqCategoryChange(initial, { type: 'create', name: ' Doors ', keys: ['import:one', 'legacy:sheet:W-1'] })
  assert.equal(created.boqCategoryDefinitions[0].name, 'Doors')
  assert.deepEqual(Object.values(created.boqCategoryAssignments), [created.categoryId, created.categoryId])
  assert.deepEqual(validateBoqCategories(created.boqCategoryDefinitions, created.boqCategoryAssignments), [])
  assert.throws(() => applyBoqCategoryChange({ ...initial, ...created }, { type: 'create', name: 'doors' }), /already exists/)
  const renamed = applyBoqCategoryChange({ ...initial, ...created }, { type: 'rename', categoryId: created.categoryId, name: 'Windows' })
  assert.equal(renamed.boqCategoryAssignments['import:one'], created.categoryId)
  const cleared = applyBoqCategoryChange({ ...initial, ...renamed }, { type: 'assign', categoryId: null, keys: ['import:one'] })
  assert.equal(cleared.boqCategoryAssignments['import:one'], undefined)
  const deleted = applyBoqCategoryChange({ ...initial, ...cleared }, { type: 'delete', categoryId: created.categoryId })
  assert.deepEqual(deleted.boqCategoryDefinitions, [])
  assert.deepEqual(deleted.boqCategoryAssignments, {})
  assert.equal(initial.other, 123)
})

test('summary identities and project copies preserve imported, legacy and unassigned category targets', () => {
  assert.equal(boqSummaryItemKey({ sourceItemId: 'a', sheetId: 's' }), 'import:a')
  assert.equal(boqSummaryItemKey({ unassignedId: 'u' }), 'unassigned:u')
  assert.equal(boqSummaryItemKey({ sheetId: 's', boqCode: ' c-1 ' }), 'legacy:s:C-1')
  assert.deepEqual(remapBoqCategoryAssignments({ 'import:a': 'c', 'legacy:s:C-1': 'c', 'unassigned:u': 'c' }, { sheetIds: new Map([['s', 's2']]), sourceIds: new Map([['a', 'b']]), unassignedIds: new Map([['u', 'v']]) }), { 'import:b': 'c', 'legacy:s2:C-1': 'c', 'unassigned:v': 'c' })
})

test('complete legacy code renames carry category but splits and collisions do not overwrite another item', () => {
  const old = [{ id: 'one', boqCode: 'A' }, { id: 'two', boqCode: 'A' }]
  const assignments = { 'legacy:sheet:A': 'doors' }
  assert.deepEqual(reconcileSheetBoqCategories(assignments, 'sheet', old, old.map((row) => ({ ...row, boqCode: 'B' }))), { 'legacy:sheet:B': 'doors' })
  assert.deepEqual(reconcileSheetBoqCategories(assignments, 'sheet', old, [{ ...old[0], boqCode: 'B' }, { ...old[1], boqCode: 'C' }]), {})
  assert.deepEqual(reconcileSheetBoqCategories({ ...assignments, 'legacy:sheet:B': 'windows' }, 'sheet', old, old.map((row) => ({ ...row, boqCode: 'B' }))), { 'legacy:sheet:B': 'windows' })
})

test('complete cross-sheet moves transfer categories; partial moves do not infer a new category', () => {
  const rows = [{ id: 'a', boqCode: 'A' }, { id: 'b', boqCode: 'A' }]
  const sheet = (id, data) => ({ id, data: { rows: data } })
  const before = [sheet('one', rows), sheet('two', [])]
  const assignments = { 'legacy:one:A': 'doors' }
  assert.deepEqual(reconcileProjectBoqCategories(assignments, before, [], [sheet('one', []), sheet('two', rows)], []), { 'legacy:two:A': 'doors' })
  assert.deepEqual(reconcileProjectBoqCategories(assignments, before, [], [sheet('one', [rows[0]]), sheet('two', [rows[1]])], []), assignments)
  assert.deepEqual(reconcileProjectBoqCategories(assignments, before, [], [sheet('one', []), sheet('two', [])], [{ id: 'u', rows }]), { 'unassigned:u': 'doors' })
  assert.deepEqual(reconcileProjectBoqCategories({ 'import:x': 'doors' }, [sheet('one', [{ id: 'x', sourceItemId: 'x', boqCode: 'A' }])], [], [sheet('two', [{ id: 'x', sourceItemId: 'x', boqCode: 'A' }])], []), { 'import:x': 'doors' })
  assert.throws(() => reconcileProjectBoqCategories({ ...assignments, 'legacy:two:A': 'windows' }, before, [], [sheet('one', []), sheet('two', rows)], []), /different category/)
})
