import test from 'node:test'
import assert from 'node:assert/strict'
import { extractRfiCellPlainText } from '../../domain/rfiDocument.js'
import { projectRfiPrintRows, rfiPrintLayoutKey, sameRfiSnapshot } from './rfiPrintProjection.js'

test('print projection has serial, inquiry and the saved client response', () => {
  const textCell = (text) => ({ blocks: [{ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] } }] })
  const document = { rows: [
    { id: 'b', position: 1, serialOverride: 'TECH-B', cells: { inquiry: textCell('Question'), response: textCell('Approved with clarification') } },
    { id: 'a', position: 0, serialOverride: null, cells: { inquiry: { blocks: [] }, response: textCell('') } },
  ] }
  const rows = projectRfiPrintRows(document)
  assert.deepEqual(rows.map((row) => row.serial), ['1', 'TECH-B'])
  assert.deepEqual(rows.map((row) => extractRfiCellPlainText(row.response)), ['', 'Approved with clarification'])
  assert.deepEqual(rows.map((row) => row.inquiry.blocks.length), [0, 1])
  assert.equal(JSON.stringify(document).includes('response'), true)
})

test('snapshot comparison accepts identical saves and rejects changed documents', () => {
  const base = { revision: 3, updatedAt: '2026-10-15T00:00:00.000Z' }
  assert.equal(sameRfiSnapshot(base, base), true)
  assert.equal(sameRfiSnapshot({ ...base }, { ...base }), true)
  assert.equal(sameRfiSnapshot({ ...base, revision: 4 }, base), false)
  assert.equal(sameRfiSnapshot({ ...base, updatedAt: '2026-10-16T00:00:00.000Z' }, base), false)
  assert.equal(sameRfiSnapshot(null, base), false)
  assert.equal(sameRfiSnapshot(base, null), false)
})

test('print layout identity matches across page and preview inputs and invalidates every changed setting', () => {
  const saved = { revision: 7, updatedAt: '2026-10-15T00:00:00.000Z' }
  const pageKey = rfiPrintLayoutKey(saved, 'sheet-a', 'landscape', 'normal')
  const previewDocument = { ...saved, sheets: [{ id: 'sheet-a' }] }
  const previewKey = rfiPrintLayoutKey(previewDocument, previewDocument.sheets[0].id, 'landscape', 'normal')
  assert.equal(pageKey, previewKey)
  assert.notEqual(pageKey, rfiPrintLayoutKey(saved, 'sheet-b', 'landscape', 'normal'))
  assert.notEqual(pageKey, rfiPrintLayoutKey({ ...saved, revision: 8 }, 'sheet-a', 'landscape', 'normal'))
  assert.notEqual(pageKey, rfiPrintLayoutKey(saved, 'sheet-a', 'portrait', 'normal'))
  assert.notEqual(pageKey, rfiPrintLayoutKey(saved, 'sheet-a', 'landscape', 'generous'))
})
