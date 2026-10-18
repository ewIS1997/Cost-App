import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeDuplicatedRfiRow } from './duplicateMerge.js'

test('a cell edit arriving during duplication remains alongside the committed duplicate', () => {
  const before = { revision: 1, rows: [{ id: 'first', position: 0, value: 'old' }, { id: 'second', position: 1, value: 'other' }] }
  const latest = { ...before, rows: [{ ...before.rows[0], value: 'new' }, before.rows[1]] }
  const committed = { ...before, revision: 2, updatedAt: 'saved', rows: [before.rows[0], { id: 'copy', position: 1, value: 'old' }, { ...before.rows[1], position: 2 }] }
  assert.deepEqual(mergeDuplicatedRfiRow(before, latest, committed).rows, [
    { id: 'first', position: 0, value: 'new' },
    { id: 'copy', position: 1, value: 'old' },
    { id: 'second', position: 2, value: 'other' },
  ])
})

test('unexpected row changes during duplication retain the draft rather than overwriting it', () => {
  const before = { rows: [{ id: 'first', position: 0 }] }
  assert.throws(() => mergeDuplicatedRfiRow(before, { rows: [] }, { rows: [{ id: 'first' }, { id: 'copy' }] }), /retained for reconciliation/)
})
