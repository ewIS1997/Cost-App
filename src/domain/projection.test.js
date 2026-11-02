import assert from 'node:assert/strict'
import test from 'node:test'
import { projectVisibleRowIds } from './projection.js'

test('visible row projection reflects changed rows and sort values on each call', () => {
  const filters = { resource: { search: '', condition: '', conditionValue: '', conditionValue2: '', selected: ['Door'], }, }
  const rows = [{ id: 'a', resource: 'Window', rate: 2 }, { id: 'b', resource: 'Door', rate: 1 }]
  assert.deepEqual(projectVisibleRowIds(rows, filters), ['b'])
  assert.deepEqual(projectVisibleRowIds([...rows, { id: 'c', resource: 'Door', rate: 3 }], filters), ['b', 'c'])

  const updatedRows = rows.map((row) => row.id === 'a' ? { ...row, resource: 'Door', rate: 4 } : row)
  assert.deepEqual(projectVisibleRowIds(updatedRows, filters, { key: 'rate', direction: 'asc' }), ['b', 'a'])
})
