import test from 'node:test'
import assert from 'node:assert/strict'
import { createOriginalBoqDefaultView, mergeOriginalBoqView, sameOriginalBoqPosition } from './originalBoqViewState.js'
import { normalizeOriginalBoqView } from './originalBoqViewStorage.js'

const emptyView = {
  filter: 'all',
  search: '',
  hiddenRanges: [],
  manualRange: null,
  hiddenColumns: [],
  headerRow: null,
  columnFilters: {},
  columnWidths: {},
  smartColumnWidths: {},
  smartWidth: false,
  smartWrap: true,
  zoom: 1,
  smartSearch: '',
  position: { row: 1, column: 1, rowOffset: 0, columnOffset: 0 },
}

test('new imported worksheet view proposes the row immediately above imported data', () => {
  const view = createOriginalBoqDefaultView({
    metadata: { selectedSheetIndex: 2, firstRow: 7 },
    worksheetIndex: '2',
    emptyView,
  })
  assert.equal(view.headerRow, 6)
  assert.equal(view.filter, 'all')
})

test('first data row and non-imported worksheets have no suggested header', () => {
  assert.equal(createOriginalBoqDefaultView({
    metadata: { selectedSheetIndex: 2, firstRow: 1 }, worksheetIndex: '2', emptyView,
  }).headerRow, null)
  assert.equal(createOriginalBoqDefaultView({
    metadata: { selectedSheetIndex: 2, firstRow: 7 }, worksheetIndex: '1', emptyView,
  }).headerRow, null)
})

test('editing a restored view changes only requested fields and successive updates compose', () => {
  const restored = {
    ...emptyView,
    filter: 'priced',
    hiddenColumns: [3],
    columnWidths: { 2: 180 },
    zoom: 1.2,
    position: { row: 24, column: 5, rowOffset: 4, columnOffset: 8 },
  }
  const edited = mergeOriginalBoqView(restored, { smartWrap: false })
  const moved = mergeOriginalBoqView(edited, { position: { row: 26, column: 5, rowOffset: 1, columnOffset: 8 } })
  assert.equal(moved.filter, 'priced')
  assert.deepEqual(moved.hiddenColumns, [3])
  assert.deepEqual(moved.columnWidths, { 2: 180 })
  assert.equal(moved.zoom, 1.2)
  assert.equal(moved.smartWrap, false)
  assert.deepEqual(moved.position, { row: 26, column: 5, rowOffset: 1, columnOffset: 8 })

  const otherWorksheet = mergeOriginalBoqView(emptyView, { filter: 'unpriced' })
  assert.equal(otherWorksheet.filter, 'unpriced')
  assert.equal(moved.filter, 'priced')
})

test('saved null header overrides a suggested header and identical positions compare equal', () => {
  const defaultView = createOriginalBoqDefaultView({
    metadata: { selectedSheetIndex: 0, firstRow: 4 }, worksheetIndex: '0', emptyView,
  })
  const savedView = normalizeOriginalBoqView({ headerRow: null }, defaultView)
  assert.equal(savedView.headerRow, null)
  assert.equal(sameOriginalBoqPosition(emptyView.position, { ...emptyView.position }), true)
  assert.equal(sameOriginalBoqPosition(emptyView.position, { ...emptyView.position, rowOffset: 1 }), false)
  assert.equal(sameOriginalBoqPosition(null, emptyView.position), false)
})
