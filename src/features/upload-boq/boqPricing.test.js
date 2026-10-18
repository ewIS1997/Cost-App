import test from 'node:test'
import assert from 'node:assert/strict'
import { planBoqPricing, roundCurrency, validatePricingFactor } from './boqPricing.js'

const ref = { sourceItemId: 'source-1', workbookId: 'book-1', excelRow: 2, importBoqQty: 500, originalCode: 'A' }
const row = (overrides = {}) => ({ id: 'row-1', sourceItemId: 'source-1', boqCode: 'A', boqQty: 500, cqbi: 1, cr: 1, rate: 100, override: null, ...overrides })
const plan = (rows, factor = 0.65, quantity = 500) => planBoqPricing({ project: { pricingFactor: factor }, sheets: [{ id: 'sheet', data: { rows, reportItemText: { 'source-1': { remark: 'Current report note' } } } }], metadata: { workbookId: 'book-1', references: [{ ...ref, importBoqQty: quantity }] } })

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
  assert.equal(twoLines.finalUnitCost, 14)
  const rows = Array.from({ length: 2000 }, (_, index) => ({ ...row(), id: `r${index}`, sourceItemId: `s${index}` }))
  const references = rows.map((item, index) => ({ ...ref, sourceItemId: `s${index}`, excelRow: index + 2 }))
  const result = planBoqPricing({ project: { pricingFactor: 1 }, sheets: [{ id: 'sheet', data: { rows } }], metadata: { workbookId: 'book-1', references } })
  assert.equal(result.items.length, 2000)
  assert.ok(result.items.every((item) => item.status === 'priced'))
})

test('blocks inconsistent quantities and validates factor bounds', () => {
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
