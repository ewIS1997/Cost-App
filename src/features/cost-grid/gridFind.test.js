import test from 'node:test'
import assert from 'node:assert/strict'
import { collectFindMatches, getFindPreview, replaceText } from './gridFind.js'

test('find scans only supplied visible rows and columns, honoring scope and navigation limit', () => {
  const rows = Array.from({ length: 502 }, (_, index) => ({ id: `row-${index}`, resource: 'Aa', remark: 'hidden' }))
  const columns = [{ key: 'resource', label: 'Resource' }, { key: 'remark', label: 'Remark' }]
  assert.equal(collectFindMatches(rows, columns, 'a', false, false, null, 500).length, 500)
  assert.equal(collectFindMatches(rows, columns, 'a', false, false).length, 502)
  assert.deepEqual(collectFindMatches(rows.slice(1, 3), columns, 'Aa', true, true,
    { rowIds: new Set(['row-2']), columnKeys: new Set(['resource']) }),
  [{ rowId: 'row-2', rowIndex: 1, columnKey: 'resource', columnLabel: 'Resource', value: 'Aa', editable: false }])
  assert.equal(collectFindMatches(rows, columns, 'aa', true, true).length, 0)
})

test('replace treats query literally and replacement dollars literally', () => {
  assert.equal(replaceText('A.a A.a', 'A.a', '$&'), '$& $&')
  assert.equal(replaceText('A.a A.a', 'a.a', 'X', true), 'A.a A.a')
  assert.equal(replaceText('A.a', 'A', 'X', false, true), 'X')
})

const columns = [
  { key: 'resource', label: 'Resource', editable: true },
  { key: 'rate', label: 'Rate', editable: true },
  { key: 'usedCost', label: 'Used Cost', editable: false },
  { key: 'remark', label: 'Remark', editable: false },
]
const rows = [
  { id: 'a', resource: 'Pipe work', rate: 12, remark: 'PIPE' },
  { id: 'b', resource: 'pipe', rate: 20, remark: 'أنابيب pipe' },
]

test('results include locations, original values, and editability in visible row order', () => {
  const matches = collectFindMatches(rows, columns, 'pipe', false, false)
  assert.equal(matches.length, 4)
  assert.deepEqual(matches[0], { rowId: 'a', rowIndex: 0, columnKey: 'resource', columnLabel: 'Resource', value: 'Pipe work', editable: true })
  assert.equal(matches[1].editable, false)
  assert.equal(matches[2].rowIndex, 1)
  assert.equal(collectFindMatches(rows, columns, '12', false, false)[0].value, '12')
})

test('case, entire-cell, selection scope, empty queries, and result limits remain supported', () => {
  assert.equal(collectFindMatches(rows, columns, 'pipe', true, true).length, 1)
  assert.equal(collectFindMatches(rows, columns, 'pipe', false, true).length, 2)
  assert.equal(collectFindMatches(rows, columns, 'pipe', false, false, null, 1).length, 1)
  const scope = { rowIds: new Set(['b']), columnKeys: new Set(['remark']) }
  assert.equal(collectFindMatches(rows, columns, 'pipe', false, false, scope)[0].value, 'أنابيب pipe')
  assert.deepEqual(collectFindMatches(rows, columns, '   ', false, false), [])
  const large = Array.from({ length: 550 }, (_, i) => ({ id: String(i), resource: 'pipe' }))
  assert.equal(collectFindMatches(large, columns, 'pipe', false, false, null, 500).length, 500)
  assert.equal(collectFindMatches(large, columns, 'pipe', false, false).length, 550)
})

test('previews highlight literal repeated matches, preserve case and support Arabic', () => {
  assert.deepEqual(getFindPreview('Pipe + PIPE', 'pipe').filter((part) => part.matched).map((part) => part.text), ['Pipe', 'PIPE'])
  assert.equal(getFindPreview('Pipe pipe', 'pipe', true).filter((part) => part.matched).length, 1)
  for (const query of ['[a]', 'a.b', '$5', 'a+b', '\\', '<script>']) {
    assert.equal(getFindPreview(`before ${query} after`, query).find((part) => part.matched).text, query)
  }
  assert.equal(getFindPreview('توريد أنابيب مياه', 'أنابيب').find((part) => part.matched).text, 'أنابيب')
  assert.deepEqual(getFindPreview('PIPE', 'pipe', false, true), [{ text: 'PIPE', matched: true }])
  assert.deepEqual(getFindPreview('value', ''), [{ text: 'value', matched: false }])
})

test('long previews retain the match with surrounding context and ellipses', () => {
  const parts = getFindPreview(`${'x'.repeat(400)}pipe${'z'.repeat(400)}`, 'pipe')
  assert.equal(parts[0].text, '…')
  assert.equal(parts.at(-1).text, '…')
  assert.equal(parts.find((part) => part.matched).text, 'pipe')
  assert.ok(parts.map((part) => part.text).join('').length <= 242)
  const longQuery = 'q'.repeat(300)
  assert.equal(getFindPreview(`prefix ${longQuery} suffix`, longQuery).find((part) => part.matched).text, longQuery)
})

test('replacement continues to use literal replacement text and read-only results remain findable', () => {
  assert.equal(replaceText('PIPE pipe', 'pipe', '$&'), '$& $&')
  assert.equal(replaceText('pipe', 'pipe', '', false, true), '')
  assert.equal(collectFindMatches(rows, columns, 'PIPE', true, true)[0].editable, false)
})
