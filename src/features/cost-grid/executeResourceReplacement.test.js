import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlankRow } from '../../domain/normalization.js'
import { executeResourceReplacement } from './executeResourceReplacement.js'

const makeStore = (overrides = {}) => {
  const sheet = {
    id: 'sheet-1', projectId: 'project-1',
    data: { rows: [
      { ...createBlankRow(), id: 'source-row', sourceItemId: 'source-a', boqCode: 'A', resource: 'Labor', cqbi: 2, boqQty: 10, rate: 100 },
      { ...createBlankRow(), id: 'destination-row', sourceItemId: 'source-b', boqCode: 'B', resource: 'Old', cqbi: 7, boqQty: 25, rate: 1 },
    ] },
  }
  const state = {
    project: { id: 'project-1' }, activeSheetId: 'sheet-1', sheets: [sheet],
    flushCalls: 0, mutationCalls: 0,
    async flushProject() { this.flushCalls += 1; await overrides.flush?.(this) },
    mutateSheet(sheetId, mutation, intent, removedRowIds) {
      this.mutationCalls += 1
      const current = this.sheets.find((item) => item.id === sheetId)
      const data = structuredClone(current.data)
      mutation(data)
      this.sheets = this.sheets.map((item) => item.id === sheetId ? { ...item, data } : item)
      this.lastDeletion = { intent, removedRowIds }
    },
    ...overrides.state,
  }
  return { getState: () => state, state }
}

const input = (store, isCurrent = () => true) => ({
  store, sheetId: 'sheet-1', projectId: 'project-1', destinationCode: 'B', isCurrent,
  sourceRows: [{ resource: 'Labor', cqbi: 2, unit: 'm', cr: 1, rate: 100, override: null, boqQty: 10, remark: '' }],
  createRowId: () => 'new-resource',
})

test('replacement cancels after a pending flush if the active worksheet changed', async () => {
  let releaseFlush
  const waiting = new Promise((resolve) => { releaseFlush = resolve })
  const store = makeStore({ flush: async (state) => { await waiting; state.activeSheetId = 'sheet-2' } })
  const pending = executeResourceReplacement(input(store))
  await Promise.resolve()
  releaseFlush()
  assert.deepEqual(await pending, { status: 'cancelled' })
  assert.equal(store.state.mutationCalls, 0)
  assert.equal(store.state.flushCalls, 1)
})

test('replacement cancels after unmount while the pending flush completes', async () => {
  let releaseFlush
  const waiting = new Promise((resolve) => { releaseFlush = resolve })
  const store = makeStore({ flush: () => waiting })
  let mounted = true
  const pending = executeResourceReplacement(input(store, () => mounted))
  await Promise.resolve()
  mounted = false
  releaseFlush()
  assert.deepEqual(await pending, { status: 'cancelled' })
  assert.equal(store.state.mutationCalls, 0)
})

test('replacement does not report saved until the replacement flush succeeds', async () => {
  let releaseReplacementFlush
  let flushCount = 0
  const waiting = new Promise((resolve) => { releaseReplacementFlush = resolve })
  const store = makeStore({ state: {
    async flushProject() {
      flushCount += 1
      if (flushCount === 2) await waiting
    },
  } })
  let settled = false
  const pending = executeResourceReplacement(input(store)).then((result) => { settled = true; return result })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(store.state.mutationCalls, 1)
  assert.equal(settled, false)
  releaseReplacementFlush()
  assert.deepEqual(await pending, { status: 'saved', copiedCount: 1 })
  assert.equal(settled, true)
})

test('replacement save failure rejects instead of reporting success', async () => {
  let flushCount = 0
  const store = makeStore({ state: {
    async flushProject() {
      flushCount += 1
      if (flushCount === 2) throw new Error('offline')
    },
  } })
  await assert.rejects(executeResourceReplacement(input(store)), /offline/)
  assert.equal(store.state.mutationCalls, 1)
  assert.equal(store.state.flushCalls, 0)
})
