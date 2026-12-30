import assert from 'node:assert/strict'
import test from 'node:test'
import { boqItemHeaders, imageAttachmentsByCode, lastVisibleIndexByCode, rowLayoutSignatures, selectionSummary, visibleBoqGroups } from './gridViewModel.js'
import { writeReportDescription } from '../../domain/reportDescriptions.js'
import { createProjectSummaryRows } from '../../domain/reportRows.js'

test('visible groups split noncontiguous codes and galleries appear after the last visible row', () => {
  const rows = [
    { id: 'a', boqCode: ' A ', resource: 'one', remark: 'note\ncontinued' },
    { id: 'b', boqCode: 'B', resource: 'two' },
    { id: 'c', boqCode: 'A', resource: 'three' },
    { id: 'd', boqCode: '', resource: '' },
    { id: 'e', boqCode: 'B', resource: 'four' },
  ]
  const last = lastVisibleIndexByCode(rows)
  const images = imageAttachmentsByCode([{ id: '1', boqCode: 'A' }, { id: '2', boqCode: 'A' }, { id: '3', boqCode: 'B' }])
  assert.deepEqual([...last], [['A', 2], ['B', 4]])
  assert.deepEqual([...images.values()].map((group) => group.map((item) => item.id)), [['1', '2'], ['3']])
  assert.deepEqual([...visibleBoqGroups(rows)], [
    ['a', { tone: 'a', startsGroup: true }],
    ['b', { tone: 'b', startsGroup: true }],
    ['c', { tone: 'a', startsGroup: true }],
    ['e', { tone: 'b', startsGroup: true }],
  ])
  assert.deepEqual([...rowLayoutSignatures(rows, true, last, images)], [
    ['a', '["one","note\\ncontinued",0,null]'], ['b', '["two","",0,null]'], ['c', '["three","",2,null]'], ['d', '["","",0,null]'], ['e', '["four","",1,null]'],
  ])
  assert.equal(rowLayoutSignatures(rows, false, last, images).get('c'), '["three","",0,null]')
})

test('BOQ headers follow contiguous visible groups, resetting after unassigned rows', () => {
  const rows = [
    { id: 'a', boqCode: ' A ', boqQty: 2 },
    { id: 'b', boqCode: 'A', boqQty: 4 },
    { id: 'c', boqCode: 'B', boqQty: NaN },
    { id: 'd', boqCode: 'A', boqQty: 3 },
    { id: 'blank', boqCode: '' },
    { id: 'e', boqCode: 'A', boqQty: 0 },
    { id: 'hidden', boqCode: 'A', boqQty: 9 },
  ]
  const headers = boqItemHeaders(rows.slice(0, -1), { rows, reportDescriptions: { A: 'Legacy description' } })
  assert.deepEqual([...headers.keys()], ['a', 'c', 'd', 'e'])
  assert.deepEqual(headers.get('a'), { code: 'A', description: 'Legacy description', quantity: 9, unit: '', sourceItemId: null })
  assert.equal(headers.get('c').quantity, null)
  assert.equal(headers.has('blank'), false)
  const last = lastVisibleIndexByCode(rows)
  assert.notEqual(rowLayoutSignatures(rows, false, last, new Map()).get('a'), rowLayoutSignatures(rows, false, last, new Map(), headers).get('a'))
})

test('imported headers keep same-code items separate and support items without codes', () => {
  const rows = [
    { id: 'a', boqCode: 'A', sourceItemId: 'one', boqQty: -3 },
    { id: 'b', boqCode: 'A', sourceItemId: 'two', boqQty: Infinity },
    { id: 'c', boqCode: 'A', boqQty: 100 },
    { id: 'd', boqCode: '', sourceItemId: 'blank', boqQty: 0 },
    { id: 'hidden', boqCode: 'A', sourceItemId: 'one', boqQty: -1 },
  ]
  const headers = boqItemHeaders(rows.slice(0, -1), { rows, reportItemText: { one: { description: 'Imported', unit: 'm²' } }, reportDescriptions: { A: 'Legacy' } })
  assert.deepEqual(headers.get('a'), { code: 'A', description: 'Imported', quantity: -1, unit: 'm²', sourceItemId: 'one' })
  assert.equal(headers.get('b').description, '')
  assert.equal(headers.get('b').quantity, null)
  assert.equal(headers.get('c').description, 'Legacy')
  assert.equal(headers.get('c').quantity, 100)
  assert.equal(headers.get('d').quantity, 0)
})

for (const sourceItemId of [null, 'imported']) {
  test(`BOQ headers and Reports share description writes and clearing (${sourceItemId ?? 'legacy'})`, () => {
    const row = { id: 'row', boqCode: 'A', sourceItemId, resource: 'Work', boqQty: 1, cqbi: 1, cr: 1, rate: 1 }
    const data = { rows: [row] }
    const sheet = { id: 'sheet', name: 'Sheet', data }
    for (const text of ['New text', 'Changed from Reports', '']) {
      writeReportDescription(data, 'A', text, sourceItemId)
      assert.equal(boqItemHeaders([row], data).get('row').description, text)
      assert.equal(createProjectSummaryRows([sheet])[0].description, text)
    }
    if (sourceItemId) assert.equal(data.reportItemText[sourceItemId], undefined)
    else assert.equal(data.reportDescriptions.A, undefined)
  })
}

test('selection summaries distinguish row selections, blank values and projected numbers', () => {
  const columns = [{ key: 'resource' }, { key: 'cost' }, { key: 'boqQty' }]
  const rowModel = [
    { original: { resource: 'Work', cqbi: 2, cr: 3, rate: 4, boqQty: 0, override: null } },
    { original: { resource: ' ', cqbi: null, cr: 1, rate: 2, boqQty: null, override: null } },
  ]
  const bounds = { top: 0, bottom: 1, left: 0, right: 2 }
  assert.deepEqual(selectionSummary(['a', 'b'], bounds, rowModel, columns), { kind: 'rows', rowCount: 2 })
  assert.equal(selectionSummary([], null, rowModel, columns), null)
  assert.equal(selectionSummary([], { top: 0, bottom: 0, left: 0, right: 0 }, rowModel, columns), null)
  assert.deepEqual(selectionSummary([], bounds, rowModel, columns), { kind: 'cells', count: 3, numericCount: 2, sum: 24, average: 12 })
})
