import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { createNextProjectRevision, createProjectWithFirstSheet, listProjectRevisionSummaries, saveProjectMetadata, saveSheetAndProjectTimestamp } from './repositories.js'
import { createBlankRow } from '../domain/normalization.js'

test('revision summary reads each revision own worksheets and pricing factor', async () => {
  await database.delete()
  await database.open()
  try {
    const { project, sheets } = await createProjectWithFirstSheet('Summary family')
    const first = await createNextProjectRevision(project.id)
    const row = (id, code, rate, quantity) => ({ ...createBlankRow(), id, boqCode: code, cqbi: 1, cr: 1, rate, boqQty: quantity })
    await saveSheetAndProjectTimestamp({ ...sheets[0], data: { ...sheets[0].data, rows: [row('root-row', 'A', 20, 2)] } })
    await saveSheetAndProjectTimestamp({ ...first.sheets[0], data: { ...first.sheets[0].data, rows: [row('first-row', 'B', 10, 3)] } })
    await saveProjectMetadata({ ...first.project, pricingFactor: 0.5 })

    const summaries = await listProjectRevisionSummaries(first.project.id)
    assert.deepEqual(summaries.map(({ projectRevisionNumber, summary }) => [projectRevisionNumber, summary]), [
      [0, { totalCost: 40, totalPrice: 40, boqItemCount: 1 }],
      [1, { totalCost: 30, totalPrice: 60, boqItemCount: 1 }],
    ])

    await saveSheetAndProjectTimestamp({ ...first.sheets[0], data: { ...first.sheets[0].data, rows: [row('first-row', 'B', 20, 3)] } })
    const updated = await listProjectRevisionSummaries(first.project.id)
    assert.deepEqual(updated.map(({ summary }) => summary.totalCost), [40, 60])
    assert.deepEqual(updated.map(({ summary }) => summary.totalPrice), [40, 120])
  } finally {
    await database.delete()
  }
})
