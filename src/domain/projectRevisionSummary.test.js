import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlankRow } from './normalization.js'
import { summarizeProjectRevision } from './projectRevisionSummary.js'
import { planBoqPricing } from '../features/upload-boq/boqPricing.js'

const row = (overrides = {}) => ({ ...createBlankRow(), ...overrides })
const sheet = (id, rows) => ({ id, name: id, position: 0, data: { rows } })

test('revision summary uses calculated costs, the revision pricing factor, and existing BoQ counting', () => {
  const project = { pricingFactor: 0.5, unassignedItems: [{ id: 'u', boqCode: 'C', rows: [row({ id: 'u1', boqCode: 'C', cqbi: 1, cr: 1, rate: 10, boqQty: 2 })] }] }
  const sheets = [
    sheet('one', [row({ id: 'a', boqCode: 'A', cqbi: 1, cr: 1, rate: 10, boqQty: 2 }), row({ id: 'b', boqCode: 'B', cqbi: 1, cr: 1, rate: 10, boqQty: 1 })]),
    sheet('two', [row({ id: 'c', boqCode: 'A', cqbi: 1, cr: 1, rate: 10, boqQty: 1 })]),
  ]
  assert.deepEqual(summarizeProjectRevision(project, sheets), { totalCost: 60, totalPrice: 120, boqItemCount: 4 })
})

test('revision summary includes items without a workbook and excludes incomplete costs consistently', () => {
  const project = { unassignedItems: [] }
  const sheets = [sheet('one', [row({ id: 'a', boqCode: 'A', cqbi: 2, cr: 1, rate: 10, boqQty: 3 }), row({ id: 'b', boqCode: 'B', cqbi: 1 })])]
  assert.deepEqual(summarizeProjectRevision(project, sheets), { totalCost: 60, totalPrice: 60, boqItemCount: 2 })
})

test('empty revision is zero and invalid pricing factors fail instead of fabricating metrics', () => {
  assert.deepEqual(summarizeProjectRevision({}), { totalCost: 0, totalPrice: 0, boqItemCount: 0 })
  assert.throws(() => summarizeProjectRevision({ pricingFactor: 0 }), /Pricing Factor/)
})

test('revision total is an indicative project estimate distinct from item-rounded priced BOQ totals', () => {
  const costRow = row({ id: 'small-cost', boqCode: 'A', sourceItemId: 'source-a', cqbi: 1, cr: 1, rate: 0.004, boqQty: 1000 })
  const project = { pricingFactor: 1 }
  assert.equal(summarizeProjectRevision(project, [sheet('s', [costRow])]).totalPrice, 4)
  const priced = planBoqPricing({
    project,
    sheets: [{ id: 's', data: { rows: [costRow] } }],
    metadata: { workbookId: 'book', references: [{ sourceItemId: 'source-a', workbookId: 'book', importBoqQty: 1000 }] },
  })
  assert.equal(priced.items[0].sellingTotalAmount, 0)
})
