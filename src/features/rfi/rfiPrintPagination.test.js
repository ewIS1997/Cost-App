import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRfiPrintUnits,
  flattenPrintUnits,
  paginateRfiCards,
  printPageCapacities,
  rfiPrintPage,
} from './rfiPrintPagination.js'

const textBlock = (paragraphs) => ({
  type: 'text',
  richText: { type: 'doc', content: paragraphs.map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })) },
})
const tableBlock = (count) => ({
  type: 'table',
  displayWidth: 100,
  rows: Array.from({ length: count }, (_, index) => [{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `R${index}` }] }] }]),
})
const imageBlock = (imageId) => ({ type: 'image', imageId, displayWidth: 60, alignment: 'left', annotations: [] })

function buildDocument() {
  return {
    rows: [
      { id: 'a', position: 0, serialOverride: null, cells: {
        inquiry: { blocks: [textBlock(['p1', 'p2', 'p3', 'p4', 'p5']), imageBlock('img-1'), tableBlock(14)] },
        response: { blocks: [textBlock(['reply'])] } } },
      { id: 'b', position: 1, serialOverride: 'TECH-B', cells: {
        inquiry: { blocks: [textBlock(['q'])] },
        response: { blocks: [] } } },
    ],
  }
}

test('splits long text and tables into page-safe units while keeping images whole', () => {
  const rows = buildRfiPrintUnits(buildDocument())
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((row) => row.serial), ['1', 'TECH-B'])
  assert.deepEqual(rows[0].inquiry.map((unit) => unit.kind), ['rich', 'rich', 'rich', 'rich', 'rich', 'image', ...Array(14).fill('table')])
  assert.equal(rows[0].inquiry.slice(0, 5).every((unit) => unit.doc.content.length === 1), true)
  assert.equal(rows[0].inquiry[5].block.imageId, 'img-1')
  assert.equal(rows[0].inquiry[6].rows.length, 1)
  assert.deepEqual(rows[0].response.map((unit) => unit.kind), ['rich'])
  assert.deepEqual(rows[1].response, [])
  const flat = flattenPrintUnits(rows)
  const keys = new Set(flat.map((item) => item.unit.key))
  assert.equal(keys.size, flat.length)
  assert.ok(flat.every((item) => ['inquiry', 'response'].includes(item.column)))
})

test('packs both columns into shared chunks and continues rows across pages', () => {
  const rows = [{ id: 'a', serial: '1', inquiry: [{ key: 'q1' }, { key: 'q2' }, { key: 'q3' }], response: [{ key: 'r1' }] }]
  const heights = new Map([['q1', 100], ['q2', 100], ['q3', 100], ['r1', 100]])
  const pages = paginateRfiCards(rows, heights, { first: 250, rest: 250 }, 0)
  assert.equal(pages.length, 2)
  assert.deepEqual(pages.map((page) => page.map((card) => [card.rowId, card.continued, card.last])), [
    [['a', false, false]], [['a', true, true]],
  ])
  assert.equal(pages[0][0].inquiry.length + pages[1][0].inquiry.length, 3)
  assert.equal(pages[0][0].response.length + pages[1][0].response.length, 1)
  const placed = pages.flat().flatMap((card) => [...card.inquiry, ...card.response].map((unit) => unit.key))
  assert.equal(placed.length, heights.size)
  assert.equal(new Set(placed).size, placed.length)
})

test('reserves reply space on the final chunk and rejects an unsplit oversized unit', () => {
  const rows = [{ id: 'a', serial: '1', inquiry: [{ key: 'q1' }, { key: 'q2' }, { key: 'q3' }], response: [{ key: 'r1' }] }]
  const heights = new Map([['q1', 100], ['q2', 100], ['q3', 100], ['r1', 100]])
  const pages = paginateRfiCards(rows, heights, { first: 250, rest: 250 }, 132)
  assert.equal(pages.length, 2)
  assert.equal(pages[0][0].last, false)
  assert.equal(pages[1][0].last, true)
  assert.throws(() => paginateRfiCards(rows, new Map([['q1', 900]]), { first: 500, rest: 500 }, 0), /taller than a full page/)
})

test('splits a long paragraph and an oversized pasted-table cell before pagination', () => {
  const long = 'word '.repeat(300)
  const longTableCell = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: long }] }] }
  const longTable = { type: 'table', displayWidth: 100, rows: [[longTableCell, longTableCell]] }
  const doc = { rows: [{ id: 'long', position: 0, serialOverride: 'LONG', cells: {
    inquiry: { blocks: [textBlock([long]), longTable] }, response: { blocks: [] },
  } }] }
  const row = buildRfiPrintUnits(doc)[0]
  assert.ok(row.inquiry.length > 2)
  const proseFragments = row.inquiry.filter((unit) => unit.kind === 'rich')
  assert.ok(proseFragments.length > 1)
  assert.equal(proseFragments.map((unit) => unit.doc.content[0].content.map((node) => node.text).join('')).join(''), long)
  const tableFragments = row.inquiry.filter((unit) => unit.kind === 'table')
  assert.ok(tableFragments.length > 1)
  assert.ok(tableFragments.every((unit) => unit.rows[0].every((cell) => (cell.content[0].content[0]?.text.length ?? 0) <= 260)))
})

test('keeps an empty inquiry visible with its serial', () => {
  const rows = [{ id: 'empty', serial: '3', inquiry: [], response: [] }]
  const pages = paginateRfiCards(rows, new Map(), { first: 500, rest: 500 }, 132)
  assert.equal(pages.length, 1)
  assert.deepEqual([pages[0][0].rowId, pages[0][0].continued, pages[0][0].last], ['empty', false, true])
})

test('uses distinct A4 printable areas and measured headings for both orientations', () => {
  const landscape = rfiPrintPage()
  const portrait = rfiPrintPage('portrait')
  assert.deepEqual([landscape.widthMm, landscape.heightMm], [273, 186])
  assert.deepEqual([portrait.widthMm, portrait.heightMm], [186, 273])
  assert.ok(landscape.widthPx > portrait.widthPx)
  assert.ok(portrait.heightPx > landscape.heightPx)
  for (const page of [landscape, portrait]) {
    const capacities = printPageCapacities(page, 70, 40)
    assert.equal(capacities.rest - capacities.first, 70)
    assert.ok(capacities.first < page.heightPx - 110)
  }
})

test('rejects a first-page fragment that fits only if the title is omitted', () => {
  const rows = [{ id: 'a', serial: '7', inquiry: [{ key: 'long' }], response: [] }]
  assert.throws(() => paginateRfiCards(rows, new Map([['long', 180]]), { first: 150, rest: 300 }, 0), /cannot fit below the first-page title/)
})

test('splits prose at word boundaries and preserves all whitespace and marks', () => {
  const source = 'Survey the opening and verify each dimension. '.repeat(12)
  const richText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: source, marks: [{ type: 'bold' }] }] }] }
  const row = buildRfiPrintUnits({ rows: [{ id: 'words', position: 0, cells: { inquiry: { blocks: [{ type: 'text', richText }] }, response: { blocks: [] } } }] })[0]
  const fragments = row.inquiry.map((unit) => unit.doc.content[0].content)
  assert.equal(fragments.map((nodes) => nodes.map((node) => node.text).join('')).join(''), source)
  assert.ok(fragments.flat().every((node) => node.marks?.some((mark) => mark.type === 'bold')))
  assert.ok(fragments.slice(0, -1).every((nodes) => /\s$/.test(nodes.map((node) => node.text).join(''))))
})

test('omits empty and whitespace-only rich-text blocks from print units', () => {
  const blank = (text = '') => ({ type: 'text', richText: { type: 'doc', content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }] } })
  const document = { rows: [{ id: '2', position: 0, cells: {
    inquiry: { blocks: [blank(), blank(' \t\n')] }, response: { blocks: [blank('   ')] },
  } }] }
  const [row] = buildRfiPrintUnits(document)
  assert.deepEqual(row.inquiry, [])
  assert.deepEqual(row.response, [])
  const cards = paginateRfiCards([{ ...row, inquiry: [], response: [] }], new Map(), { first: 500, rest: 500 }, 0)
  assert.equal(cards.flat().filter((card) => card.rowId === '2').length, 1)
  assert.equal(cards.flat().some((card) => card.continued), false)
})

test('does not create an empty continuation just to reserve blank reply space', () => {
  const rows = [
    { id: '2', serial: '2', inquiry: [{ key: 'last-inquiry-fragment' }], response: [] },
    { id: '3', serial: '3', inquiry: [{ key: 'next-inquiry' }], response: [] },
  ]
  const heights = new Map([['last-inquiry-fragment', 100], ['next-inquiry', 20]])
  const pages = paginateRfiCards(rows, heights, { first: 150, rest: 300 }, 132)
  const serialTwo = pages.flat().filter((card) => card.rowId === '2')
  assert.equal(serialTwo.length, 1)
  assert.equal(serialTwo[0].continued, false)
  assert.equal(serialTwo[0].inquiry[0].key, 'last-inquiry-fragment')
  assert.equal(serialTwo[0].replyReservePx, 20)
  assert.equal(pages.flat().find((card) => card.rowId === '3').serial, '3')
})

test('keeps actual response content in continuation cards and preserves blank table cells', () => {
  const emptyCell = { type: 'doc', content: [{ type: 'paragraph', content: [] }] }
  const textCell = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'retained table value' }] }] }
  const document = { rows: [{ id: '2', position: 0, cells: {
    inquiry: { blocks: [{ type: 'table', displayWidth: 100, rows: [[emptyCell, textCell]] }] },
    response: { blocks: [textBlock(['client response '.repeat(80)])] },
  } }] }
  const [row] = buildRfiPrintUnits(document)
  assert.ok(row.inquiry.length > 0)
  assert.equal(row.inquiry[0].rows[0][0].content[0].content.length, 0)
  assert.ok(row.response.length > 1)
  const pages = paginateRfiCards([row], new Map([...row.inquiry, ...row.response].map((unit) => [unit.key, 100])), { first: 220, rest: 220 }, 0)
  const continued = pages.flat().filter((card) => card.continued)
  assert.ok(continued.length > 0)
  assert.ok(continued.some((card) => card.response.length > 0))
  const output = pages.flat().flatMap((card) => [...card.inquiry, ...card.response].map((unit) => unit.key))
  const expected = [...row.inquiry, ...row.response].map((unit) => unit.key)
  assert.deepEqual(output.sort(), expected.sort())
})
