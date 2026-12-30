import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlankRow } from '../../domain/normalization.js'
import { executeResourceReplacement } from './executeResourceReplacement.js'
import { ROW_LIMIT } from '../../domain/constants.js'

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

test('matching BOQ codes on another worksheet are valid PP targets; VV keeps source exceptions', async () => {
  for (const mode of ['single', 'bulk', 'VV']) {
    const store = makeStore()
    const args = input(store)
    args.sourceRows.push({ ...args.sourceRows[0], boqQty: 99 })
    const result = await executeResourceReplacement({ ...args, sourceSheetId: 'other', sourceCode: 'B',
      selectedIds: mode === 'bulk' ? ['destination-row'] : undefined, preserveDestinationCqbi: mode !== 'VV' })
    assert.equal(result.status, 'saved')
    const [, first, second] = store.state.sheets[0].data.rows
    assert.equal(first.boqQty, 25)
    assert.equal(second.boqQty, mode === 'VV' ? 99 : 25)
    assert.equal(second.cqbi, mode === 'VV' ? 2 : 7)
    assert.equal(second.sourceItemId, 'source-b')
    assert.equal(args.sourceRows[1].boqQty, 99)
  }
})

test('bulk PP skips source, deduplicates items and replaces complete groups in one mutation', async () => {
  const store = makeStore()
  const rows = store.state.sheets[0].data.rows
  const [a,b] = rows
  const c = { ...b, id: 'c', boqCode: 'C', sourceItemId: 'C', cqbi: 3.75, boqQty: 75 }
  const d = { ...c, id: 'd', boqCode: 'D', sourceItemId: 'D' }
  rows.push(c, d, { ...c, id: 'c2' }, { ...c, id: 'hidden' })
  const args = input(store)
  args.sourceRows.push({ ...args.sourceRows[0], boqQty: 999 })
  const result = await executeResourceReplacement({ ...args, sourceCode: 'A', selectedIds: [a.id,b.id,c.id,'c2'] })
  assert.deepEqual(result, { status: 'saved', itemCount: 2 })
  assert.equal(store.state.mutationCalls, 1)
  assert.equal(store.state.flushCalls, 2)
  assert.deepEqual(store.state.lastDeletion.removedRowIds, ['hidden'])
  const after = store.state.sheets[0].data.rows
  assert.deepEqual(after[0], a)
  assert.deepEqual(after.at(-1), d)
  assert.deepEqual(after.slice(1,-1).map(r => [r.id,r.sourceItemId,r.cqbi,r.boqQty]), [
    [b.id,b.sourceItemId,7,25], ['new-resource',b.sourceItemId,7,25], [c.id,'C',3.75,75], ['c2','C',3.75,75],
  ])
})

test('bulk PP rejects invalid batches before mutation', async () => {
  const store = makeStore()
  const rows = store.state.sheets[0].data.rows
  const args = { ...input(store), sourceCode: 'A', selectedIds: rows.map(r => r.id) }
  assert.deepEqual(await executeResourceReplacement({ ...args, selectedIds: [rows[0].id] }), { status: 'empty' })
  await assert.rejects(executeResourceReplacement({ ...args, selectedIds: ['gone'] }), /Selection changed/)
  await assert.rejects(executeResourceReplacement({ ...args, sourceRows: Array(ROW_LIMIT).fill(args.sourceRows[0]) }), /row limit/)
  rows.push({ ...rows[1], id: 'ambiguous', sourceItemId: 'other' })
  await assert.rejects(executeResourceReplacement(args), /multiple imported/)
  assert.equal(store.state.mutationCalls, 0)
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
