import test from 'node:test'
import assert from 'node:assert/strict'
import { displayPricingFactor, planBoqPricing, roundCurrency, validatePricingFactor } from './boqPricing.js'
import { buildBoqLivePreview } from './boqLivePreview.js'

const ref = { sourceItemId: 'source-1', workbookId: 'book-1', excelRow: 2, importBoqQty: 500, originalCode: 'A' }
const row = (overrides = {}) => ({ id: 'row-1', sourceItemId: 'source-1', boqCode: 'A', boqQty: 500, cqbi: 1, cr: 1, rate: 100, override: null, ...overrides })
const plan = (rows, factor = 0.65, quantity = 500) => planBoqPricing({ project: { pricingFactor: factor }, sheets: [{ id: 'sheet', data: { rows, reportItemText: { 'source-1': { remark: 'Current report note' } } } }], metadata: { workbookId: 'book-1', references: [{ ...ref, importBoqQty: quantity }] } })

test('pricing factor display retains the precision used for the exported rate', () => {
  for (const value of [0.654, 0.65, 1, 0.000001]) assert.equal(Number(displayPricingFactor(value)), value)
  assert.equal(displayPricingFactor(0.654), '0.654')
  assert.equal(plan([row({ boqQty: 1 })], 0.654, 1).items[0].sellingUnitPrice, 152.91)
})

test('projects 100 at factor .65 and rounds total from rounded unit', () => {
  const result = plan([row()]).items[0]
  assert.equal(result.sellingUnitPrice, 153.85)
  assert.equal(result.sellingTotalAmount, 76925)
  assert.equal(result.remark, 'Current report note')
})

test('distinguishes explicit zero cost from missing cost and supports zero quantity', () => {
  assert.equal(plan([row({ override: 0 })]).items[0].status, 'priced')
  assert.equal(plan([row({ override: 0, boqQty: 0 })], 1, 0).items[0].sellingTotalAmount, 0)
  assert.equal(plan([row({ rate: null })]).items[0].status, 'unpriced')
})

test('aggregates all resource rows under one identity and indexes 2,000 items', () => {
  const twoLines = plan([row({ rate: 10 }), row({ id: 'row-2', rate: 15, override: 4 })]).items[0]
  assert.equal(twoLines.finalUnitCost, 25)
  const rows = Array.from({ length: 2000 }, (_, index) => ({ ...row(), id: `r${index}`, sourceItemId: `s${index}` }))
  const references = rows.map((item, index) => ({ ...ref, sourceItemId: `s${index}`, excelRow: index + 2 }))
  const result = planBoqPricing({ project: { pricingFactor: 1 }, sheets: [{ id: 'sheet', data: { rows } }], metadata: { workbookId: 'book-1', references } })
  assert.equal(result.items.length, 2000)
  assert.ok(result.items.every((item) => item.status === 'priced'))
})

test('calculates Unit Cost from resource totals when resource quantities differ', () => {
  const result = plan([
    row({ boqQty: 5, rate: 10 }),
    row({ id: 'row-2', boqQty: 8, rate: 20 }),
  ], 0.5, 8).items[0]

  assert.equal(result.status, 'priced')
  assert.equal(result.finalUnitCost, 26.25)
  assert.equal(result.sellingUnitPrice, 52.5)
  assert.equal(result.sellingTotalAmount, 420)
})

test('different quantities use the largest resource quantity, while exported amount uses imported quantity', () => {
  const result = plan([
    row({ boqQty: 5, rate: 10 }),
    row({ id: 'row-2', boqQty: 10, rate: 20 }),
  ], 1, 6).items[0]

  assert.equal(result.status, 'priced')
  assert.equal(result.finalUnitCost, 25)
  assert.equal(result.sellingTotalAmount, 150)
})

test('live original BOQ preview shows the same selling rate for differing resource quantities', () => {
  const rows = [row({ boqQty: 5, rate: 10 }), row({ id: 'row-2', boqQty: 8, rate: 20 })]
  const project = { pricingFactor: 0.5 }
  const sheets = [{ id: 'sheet', data: { rows } }]
  const metadata = {
    workbookId: 'book-1', selectedSheetIndex: 0, firstRow: 2, lastRow: 2,
    columns: { rate: 'E', remark: null }, references: [{ ...ref, worksheetIndex: 0, importBoqQty: 8 }],
  }
  const pricing = planBoqPricing({ project, sheets, metadata })
  const preview = buildBoqLivePreview({ project, sheets, metadata, worksheetIndex: 0, pricingItems: pricing.items })

  assert.equal(preview.summary.priced, 1)
  assert.equal(preview.cells.get('2:5').value, pricing.items[0].sellingUnitPrice)
  assert.equal(preview.cells.get('2:5').value, 52.5)
})

test('keeps same-code imported item identities priced independently', () => {
  const rows = [
    row({ sourceItemId: 'source-1', boqCode: 'SHARED', boqQty: 5, rate: 10 }),
    row({ id: 'other', sourceItemId: 'source-2', boqCode: 'SHARED', boqQty: 5, rate: 30 }),
  ]
  const references = [
    { ...ref, sourceItemId: 'source-1', importBoqQty: 5 },
    { ...ref, sourceItemId: 'source-2', excelRow: 3, importBoqQty: 5 },
  ]
  const result = planBoqPricing({ project: { pricingFactor: 1 }, sheets: [{ id: 'sheet', data: { rows } }], metadata: { workbookId: 'book-1', references } })

  assert.deepEqual(result.items.map(({ status, finalUnitCost }) => [status, finalUnitCost]), [['priced', 10], ['priced', 30]])
})

test('conflicts for differing quantities with a zero largest quantity or invalid quantities', () => {
  assert.equal(plan([row({ boqQty: 0 }), row({ id: 'row-2', boqQty: -1 })], 1, 0).items[0].status, 'conflict')
  assert.equal(plan([row({ boqQty: Number.NaN })]).items[0].status, 'conflict')
  assert.equal(plan([row({ boqQty: 5 }), row({ id: 'row-2', boqQty: 8, rate: null })], 1, 8).items[0].status, 'unpriced')
})

test('blocks equal quantities that differ from the imported quantity and validates factor bounds', () => {
  assert.equal(plan([row({ boqQty: 499 })]).items[0].status, 'conflict')
  for (const value of [null, '', 0, -1, 1.01, Infinity, NaN]) assert.throws(() => validatePricingFactor(value))
  assert.equal(roundCurrency(1.005), 1.01)
  assert.equal(roundCurrency(-1.005), -1.01)
})

test('overflow conflicts are item-scoped and preserve unrelated priced items', () => {
  const rows = [row({ sourceItemId: 'overflow-sum', rate: Number.MAX_VALUE }), { ...row({ sourceItemId: 'overflow-sum', rate: Number.MAX_VALUE }), id: 'second' }]
  const references = [
    { ...ref, sourceItemId: 'overflow-sum', excelRow: 2 },
    { ...ref, sourceItemId: 'safe', excelRow: 3 },
  ]
  rows.push(row({ sourceItemId: 'safe', rate: 1 }))
  const result = planBoqPricing({ project: { pricingFactor: 0.5 }, sheets: [{ id: 'sheet', data: { rows } }], metadata: { workbookId: 'book-1', references } })
  assert.equal(result.items[0].status, 'conflict')
  assert.equal(result.items[1].status, 'priced')
})

test('overflow in sale multiplication conflicts only that item', () => {
  const rows = [row({ sourceItemId: 'large-total', rate: Number.MAX_VALUE, boqQty: 500 }), row({ sourceItemId: 'safe', rate: 1 })]
  const references = [{ ...ref, sourceItemId: 'large-total', excelRow: 2 }, { ...ref, sourceItemId: 'safe', excelRow: 3 }]
  const result = planBoqPricing({ project: { pricingFactor: 1 }, sheets: [{ id: 'sheet', data: { rows } }], metadata: { workbookId: 'book-1', references } })
  assert.equal(result.items[0].status, 'conflict')
  assert.equal(result.items[1].status, 'priced')
})
