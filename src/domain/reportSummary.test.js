import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeReportProject } from './reportSummary.js'
import { summarizeProject } from './projectSummary.js'
import { summarizeProjectResources } from './projectResources.js'
import { createProjectSummaryRows } from './reportRows.js'
import { createReportDetailRows } from './reportDetailRows.js'

const row = (id, values = {}) => ({
  id, boqCode: 'A', resource: 'Steel', unit: 'kg', cqbi: 1, cr: 1,
  rate: 100, override: null, boqQty: 2, remark: '', ...values,
})
const sheet = (id, rows) => ({ id, name: id, data: { rows } })

test('report policy excludes unnamed costs without changing default summaries or source rows', () => {
  const sheets = [sheet('s1', [row('named'), row('blank', { resource: '', rate: 50 })])]
  const before = structuredClone(sheets)
  assert.equal(summarizeReportProject(sheets).total, 200)
  assert.equal(summarizeProject(sheets).total, 300)
  assert.deepEqual(sheets, before)
})

test('report costs reconcile across resources, BOQ summaries and detail for all locations', () => {
  const sheets = [
    sheet('s1', [
      row('steel', { sourceItemId: 'first', boqCode: 'DUP' }),
      row('blank', { sourceItemId: 'first', boqCode: 'DUP', resource: '', rate: 50 }),
      row('uncoded', { boqCode: '', rate: 0.1, boqQty: 3 }),
      row('zero', { override: 0 }),
      row('incomplete', { rate: null }),
      row('imported', { sourceItemId: 'second', boqCode: 'DUP', rate: 0.2, boqQty: 3 }),
    ]),
    sheet('s2', [
      row('labour', { resource: 'Labour', boqCode: 'B', rate: 30 }),
      row('spaces', { resource: ' \t ', override: 25 }),
      row('negative', { override: -5 }),
    ]),
  ]
  const unassigned = [{ id: 'u1', boqCode: 'U', rows: [
    row('transport', { resource: 'Transport', boqCode: 'U', override: 20 }),
    row('unnamed', { resource: null, boqCode: 'U', override: 10 }),
  ] }]
  const before = structuredClone({ sheets, unassigned })
  const expected = 860.9
  const totals = [
    summarizeReportProject(sheets, unassigned).total,
    summarizeProjectResources(sheets, unassigned).reduce((sum, resource) => sum + (resource.totalCost ?? 0), 0),
    createProjectSummaryRows(sheets, unassigned).reduce((sum, item) => sum + item.totalCost, 0),
    createReportDetailRows(sheets, unassigned).reduce((sum, record) => sum + (record.derived.totalCost ?? 0), 0),
  ]
  for (const total of totals) assert.ok(Math.abs(total - expected) < 1e-9, `${total} should equal ${expected}`)
  assert.deepEqual({ sheets, unassigned }, before)
})

test('fixed acceptance fixture reconciles to 300 with three named detail rows', () => {
  const sheets = [
    sheet('A', [row('steel'), row('blank', { resource: '', rate: 50 })]),
    sheet('B', [row('labour', { boqCode: 'B', resource: 'Labour', rate: 30 }), row('spaces', { boqCode: 'B', resource: '   ', override: 25 })]),
  ]
  const unassigned = [{ id: 'u1', boqCode: 'U', rows: [row('transport', { boqCode: 'U', resource: 'Transport', rate: 20, override: 99 }), row('blank-u', { boqCode: 'U', resource: '', override: 10 })] }]
  assert.equal(summarizeReportProject(sheets, unassigned).total, 300)
  assert.equal(summarizeProjectResources(sheets, unassigned).reduce((sum, resource) => sum + resource.totalCost, 0), 300)
  const summaries = createProjectSummaryRows(sheets, unassigned)
  assert.deepEqual(summaries.map((item) => item.totalCost), [200, 60, 40])
  for (const [index, percentage] of [200 / 300 * 100, 20, 40 / 300 * 100].entries()) {
    assert.equal(summaries[index].percentage, percentage)
  }
  assert.equal(createReportDetailRows(sheets, unassigned).length, 3)
})
