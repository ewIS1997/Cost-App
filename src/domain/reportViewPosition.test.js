import test from 'node:test'
import assert from 'node:assert/strict'
import { readReportPosition, writeReportPosition } from './reportViewPosition.js'

test('report positions persist per project and view without leaking between sheets', () => {
  const map = new Map()
  const storage = { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) }
  writeReportPosition(storage, 'project-a', 'summary:all', { rowId: 'item', columnKey: 'category' }, { scrollTop: 300, scrollLeft: 48, pageScrollY: 120 })
  writeReportPosition(storage, 'project-a', 'detail:sheet', { rowId: 'resource', columnKey: 'rate' }, { scrollTop: 12, scrollLeft: 2 })
  assert.deepEqual(readReportPosition(storage, 'project-a', 'summary:all'), { cell: { rowId: 'item', columnKey: 'category' }, scrollTop: 300, scrollLeft: 48, pageScrollY: 120 })
  assert.equal(readReportPosition(storage, 'project-a', 'summary:sheet'), null)
  assert.equal(readReportPosition(storage, 'project-b', 'summary:all'), null)
  assert.equal(readReportPosition({ getItem: () => '{invalid' }, 'project-a', 'summary:all'), null)
})
