import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { createColumnWidthIndex, getVisibleColumnWindow, getVisibleMergeCells, normalizePreviewColumnWidth, normalizePreviewRowHeight, parseMergeRanges, sumColumnWidths } from './boqPreviewLayout.js'

test('column virtualization binary-searches widths and exactly covers the horizontal extent', () => {
  const widths = Array.from({ length: 16384 }, (_, index) => index === 0 ? 80 : index === 26 ? 160 : 80)
  const prefix = createColumnWidthIndex(widths)
  for (const scrollLeft of [0, 79, 80, 21000, prefix.at(-1) - 1, prefix.at(-1)]) {
    const window = getVisibleColumnWindow(prefix, scrollLeft, 640, 3)
    assert.ok(window.firstColumn >= 0)
    assert.ok(window.lastColumn < widths.length)
    assert.equal(window.leftWidth + window.visibleWidth + window.rightWidth, prefix.at(-1))
    assert.ok(window.lastColumn - window.firstColumn <= 20)
  }
  const atAA = getVisibleColumnWindow(prefix, 26 * 80, 640, 0)
  assert.equal(atAA.firstColumn, 26)
  assert.equal(normalizePreviewColumnWidth(Infinity), 64)
  assert.equal(normalizePreviewColumnWidth(1000), 800)
  assert.equal(normalizePreviewRowHeight(15), 20)
  assert.equal(sumColumnWidths(createColumnWidthIndex([40, 90, 30]), 2, 3), 120)
  const withGutter = getVisibleColumnWindow(createColumnWidthIndex([40, 90, 30]), 64, 164, 0, 64)
  assert.equal(withGutter.firstColumn, 1)
  assert.equal(withGutter.lastColumn, 2)
})

test('only visible merged coordinates are represented and clipped owners retain their source address', () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Sparse')
  sheet.mergeCells('B2:D3')
  sheet.getCell('B2').value = 'Merged content'
  const merges = parseMergeRanges(sheet)
  const visible = getVisibleMergeCells(merges, [3, 4], 3, 4)
  assert.deepEqual(visible.get('3:3'), { ownerAddress: 'B2', sourceRow: 2, sourceColumn: 2, columnSpan: 2 })
  assert.equal(visible.get('3:4'), null)
  assert.equal(visible.size, 2)
  const mergeStartsAfterViewportTop = getVisibleMergeCells(merges, [1, 2, 3, 4], 1, 4, { includeRowSpan: true })
  assert.deepEqual(mergeStartsAfterViewportTop.get('2:2'), { ownerAddress: 'B2', sourceRow: 2, sourceColumn: 2, columnSpan: 3, rowSpan: 2 })
})
