import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileHistoryVisibleIds, reconcileNewVisibleIds, resolveVisibleRows, sortVisibleRowIds } from './visibleRowSnapshot.js'

test('resolves snapshot identities to updated rows and drops deleted rows', () => {
  const rows = [{ id: 'a', value: 'Door' }, { id: 'c', value: 'Curtain Wall' }]
  assert.deepEqual(resolveVisibleRows(rows, ['a', 'b', 'c']), rows)
})

test('sorts only captured identities using current values', () => {
  const rows = [{ id: 'a', value: 'z' }, { id: 'b', value: 'a' }, { id: 'c', value: 'm' }]
  assert.deepEqual(sortVisibleRowIds(rows, ['a', 'c'], { direction: 'asc' }, (row) => row.value), ['c', 'a'])
  assert.deepEqual(sortVisibleRowIds(rows, ['a', 'c'], null, (row) => row.value), ['a', 'c'])
})

test('sorting drops deleted snapshot identities before reading their values', () => {
  const rows = [{ id: 'a', value: 'z' }]
  assert.deepEqual(sortVisibleRowIds(rows, ['a', 'deleted'], { direction: 'asc' }, (row) => row.value), ['a'])
})

test('reset sort restores source order for captured identities', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  assert.deepEqual(sortVisibleRowIds(rows, ['c', 'a'], null, () => null), ['a', 'c'])
})

test('resolves current values without reevaluating captured filter membership', () => {
  const capturedIds = ['matching-row']
  const editedRows = [
    { id: 'matching-row', unit: '3 mm' },
    { id: 'previously-hidden-row', unit: '2 mm' },
  ]

  assert.deepEqual(resolveVisibleRows(editedRows, capturedIds), [editedRows[0]])
})

test('adds only newly created matching rows and retains captured rows that no longer match', () => {
  const rows = [
    { id: 'retained', sheetId: 'one', unit: '3 mm' },
    { id: 'hidden', sheetId: 'one', unit: '2 mm' },
    { id: 'new-match', sheetId: 'one', unit: '2 mm' },
    { id: 'new-nonmatch', sheetId: 'two', unit: '3 mm' },
  ]
  assert.deepEqual(reconcileNewVisibleIds({
    rows,
    knownIds: ['retained', 'hidden'],
    visibleIds: ['retained', 'deleted'],
    filters: { unit: { selected: ['2 mm'], search: '', condition: '', conditionValue: '', conditionValue2: '' } },
    sort: { key: 'unit', direction: 'asc' },
  }), {
    knownIds: ['retained', 'hidden', 'new-match', 'new-nonmatch'],
    visibleIds: ['new-match', 'retained'],
  })
})

test('reconciles a new matching row when an old row was deleted in the same update', () => {
  const rows = [
    { id: 'retained', unit: '3 mm' },
    { id: 'new-match', unit: '2 mm' },
  ]
  const result = reconcileNewVisibleIds({
    rows,
    knownIds: ['retained', 'deleted'],
    visibleIds: ['retained', 'deleted'],
    filters: { unit: { selected: ['2 mm'], search: '', condition: '' } },
    sort: null,
  })

  assert.deepEqual(result, {
    knownIds: ['retained', 'new-match'],
    visibleIds: ['retained', 'new-match'],
  })
})

test('keeps captured filter membership for existing rows when reconciling a new row', () => {
  const rows = [
    { id: 'captured', unit: '3 mm' },
    { id: 'previously-hidden', unit: '2 mm' },
    { id: 'new-match', unit: '2 mm' },
  ]
  assert.deepEqual(reconcileNewVisibleIds({
    rows,
    knownIds: ['captured', 'previously-hidden'],
    visibleIds: ['captured'],
    filters: { unit: { selected: ['2 mm'], search: '', condition: '' } },
    sort: null,
  }).visibleIds, ['captured', 'new-match'])
})

test('history reconciliation restores only the affected row when it matches current filters', () => {
  const rows = [
    { id: 'edited', unit: '2 mm' },
    { id: 'unrelated-hidden', unit: '2 mm' },
    { id: 'unrelated-visible', unit: '3 mm' },
  ]
  const filters = { unit: { selected: ['2 mm'], search: '', condition: '' } }
  assert.deepEqual(reconcileHistoryVisibleIds({
    rows,
    visibleIds: ['unrelated-visible'],
    affectedIds: ['edited'],
    filters,
    sort: null,
  }), ['edited', 'unrelated-visible'])
})

test('history reconciliation removes only the affected row when redo no longer matches', () => {
  const rows = [{ id: 'edited', unit: '3 mm' }, { id: 'other', unit: '2 mm' }]
  const filters = { unit: { selected: ['2 mm'], search: '', condition: '' } }
  assert.deepEqual(reconcileHistoryVisibleIds({
    rows,
    visibleIds: ['edited', 'other'],
    affectedIds: ['edited'],
    filters,
    sort: null,
  }), ['other'])
})
