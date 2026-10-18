import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { clearLearnedRemarkWords, deleteLearnedRemarkWord, ensureRemarkWordHistoryInitialized, finishRemarkLearningEvent, listLearnedRemarkPhrases, listLearnedRemarkWords, retryPendingRemarkLearningEvents, stageRemarkLearningEvent } from './repositories.js'
import { filterLearnedWords } from '../domain/remarkWords.js'
import { saveReportsRemarkWithLearning } from '../features/report-remarks/saveReportsRemark.js'

const iso = (offset = 0) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + offset).toISOString()
const getWord = (words, value) => words.find((item) => item.key === value.toLocaleLowerCase())
const pending = async () => (await database.remarkWordHistoryMeta.toArray()).filter((record) => String(record.key).startsWith('pending:'))
const putSheet = (remarks, extra = {}) => database.sheets.put({ id: 's1', projectId: 'p1', position: 0, name: 'S', updatedAt: iso(), data: { rows: [], reportRemarks: remarks, ...extra } })

async function reset() { await database.delete(); await database.open() }
async function cleanup() { database.close(); await database.delete() }

test('a staged event learns a word exactly once even across retries', async () => {
  await reset()
  try {
    await putSheet({})
    const eventId = await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: '', text: 'Zentraflex' })
    await putSheet({ A: 'Zentraflex' })

    const first = await finishRemarkLearningEvent(eventId)
    assert.equal(first.applied, true)
    assert.equal(first.words, true)
    assert.deepEqual(await finishRemarkLearningEvent(eventId), { applied: false, reason: 'missing' })
    await retryPendingRemarkLearningEvents()

    const words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1)
  } finally { await cleanup() }
})

test('a history load during an in-flight save neither learns nor deletes the event', async () => {
  await reset()
  try {
    await putSheet({})
    await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: '', text: 'Zentraflex' })

    let words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex'), undefined, 'the remark is not persisted yet')
    assert.equal((await pending()).length, 1, 'a live event must not be treated as stale')

    await putSheet({ A: 'Zentraflex' })
    words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1, 'recovery still learns exactly once')
  } finally { await cleanup() }
})

test('a nonmatching event whose session and lease ended is discarded as stale', async () => {
  await reset()
  try {
    await putSheet({})
    const eventId = await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: '', text: 'Zentraflex' })
    const key = `pending:${eventId}`
    const record = await database.remarkWordHistoryMeta.get(key)
    await database.remarkWordHistoryMeta.put({ ...record, sessionId: 'other-session', activeUntil: new Date(Date.now() - 1000).toISOString() })

    const results = await retryPendingRemarkLearningEvents()
    assert.equal(results[0].reason, 'stale')
    assert.equal(await database.remarkWordHistoryMeta.get(key), undefined)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex'), undefined)
  } finally { await cleanup() }
})

test('clearing words cancels older pending word learning but keeps phrase learning', async () => {
  await reset()
  try {
    await putSheet({})
    const remark = 'Pending confirmation of structural quantities'
    const eventId = await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: '', text: remark })
    await putSheet({ A: remark })

    await clearLearnedRemarkWords()
    const outcome = await finishRemarkLearningEvent(eventId)
    assert.equal(outcome.words, false, 'an older generation cannot recreate cleared words')
    assert.equal(getWord(await listLearnedRemarkWords(), 'structural'), undefined)

    const phrases = await listLearnedRemarkPhrases()
    assert.equal(phrases.some((entry) => entry.text === remark), true, 'the older event still completes its phrase update')

    await putSheet({ A: 'Zentraflex Newword' })
    const newEvent = await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: remark, text: 'Zentraflex Newword' })
    await finishRemarkLearningEvent(newEvent)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Newword')?.frequency, 1, 'a genuinely new save after Clear learns normally')
  } finally { await cleanup() }
})

test('a crashed save resumes learning exactly once when history next loads', async () => {
  await reset()
  try {
    await putSheet({})
    await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: '', text: 'Zentraflex' })
    await putSheet({ A: 'Zentraflex' })

    let words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1, 'opening history retries the pending event')
    words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1, 'a second load does not double count')
  } finally { await cleanup() }
})

function harness(initialRemarks = {}) {
  const remarks = { ...initialRemarks }
  return {
    remarks,
    options(boqCode, previousText, nextText) {
      return {
        projectId: 'p1',
        sheetId: 's1',
        boqCode,
        previousText,
        nextText,
        mutateSheet: () => { if (nextText) remarks[boqCode] = nextText; else delete remarks[boqCode] },
        flushProject: () => putSheet({ ...remarks }),
      }
    },
  }
}

test('concurrent saves of one draft commit and learn once', async () => {
  await reset()
  try {
    const h = harness()
    const [first, second] = await Promise.all([
      saveReportsRemarkWithLearning(h.options('A', '', 'Zentraflex')),
      saveReportsRemarkWithLearning(h.options('A', '', 'Zentraflex')),
    ])
    assert.equal(first.learned, true)
    assert.equal(second.learned, true)
    assert.equal((await pending()).length, 0)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex')?.frequency, 1)
  } finally { await cleanup() }
})

test('an unchanged save stages no event and learns nothing', async () => {
  await reset()
  try {
    const h = harness()
    const result = await saveReportsRemarkWithLearning(h.options('A', 'Zentraflex', 'Zentraflex'))
    assert.deepEqual(result, { changed: false, saved: false, learned: false })
    assert.equal((await pending()).length, 0)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex'), undefined)
  } finally { await cleanup() }
})

test('a canceled validation before mutation stages nothing', async () => {
  await reset()
  try {
    await putSheet({})
    const h = harness()
    const options = { ...h.options('A', '', 'Zentraflex'), validateTarget: () => { throw new Error('target changed') } }
    await assert.rejects(() => saveReportsRemarkWithLearning(options), /target changed/)
    assert.equal((await pending()).length, 0)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex'), undefined)
  } finally { await cleanup() }
})

test('a failed worksheet save retains its event and learns only after the remark persists', async () => {
  await reset()
  try {
    await putSheet({})
    const h = harness()
    const options = { ...h.options('A', '', 'Zentraflex'), flushProject: async () => { throw new Error('disk full') } }
    await assert.rejects(() => saveReportsRemarkWithLearning(options), /disk full/)
    assert.equal((await pending()).length, 1, 'the event survives for recovery')
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex'), undefined, 'nothing is learned before the remark persists')

    // The save coordinator eventually persists the retained snapshot.
    await h.options('A', '', 'Zentraflex').flushProject()
    const words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1, 'recovery after a failed flush learns exactly once')
  } finally { await cleanup() }
})

test('a later edit finishes an earlier persisted event instead of stranding it', async () => {
  await reset()
  try {
    // An earlier save persisted its remark but its learning event is still pending.
    await putSheet({})
    await ensureRemarkWordHistoryInitialized()
    await putSheet({ A: 'Zentraflex' })
    await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: '', text: 'Zentraflex' })

    const result = await saveReportsRemarkWithLearning({
      projectId: 'p1', sheetId: 's1', boqCode: 'A', previousText: 'Zentraflex', nextText: 'Aardvark Newword',
      mutateSheet: () => {}, flushProject: () => putSheet({ A: 'Aardvark Newword' }),
    })
    assert.equal(result.learned, true)
    const words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1, 'the earlier persisted remark still learns')
    assert.equal(getWord(words, 'Aardvark')?.frequency, 1)
    assert.equal(getWord(words, 'Newword')?.frequency, 1)
    assert.equal((await pending()).length, 0)
  } finally { await cleanup() }
})

test('same-code imported remarks stage and learn independently exactly once', async () => {
  await reset()
  try {
    await putSheet({}, { reportItemText: {} })
    const remarks = {}
    const options = (sourceItemId, text) => ({
      projectId: 'p1', sheetId: 's1', boqCode: 'A', sourceItemId, previousText: '', nextText: text,
      mutateSheet: () => { remarks[sourceItemId] = text },
      flushProject: () => putSheet({}, { reportItemText: Object.fromEntries(Object.entries(remarks).map(([id, remark]) => [id, { description: '', remark }])) }),
    })
    const [a, b] = await Promise.all([
      saveReportsRemarkWithLearning(options('source-a', 'Zentraflex')),
      saveReportsRemarkWithLearning(options('source-b', 'Quasiflex')),
    ])
    assert.equal(a.learned, true)
    assert.equal(b.learned, true)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex')?.frequency, 1)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Quasiflex')?.frequency, 1)
    assert.equal((await pending()).length, 0)
  } finally { await cleanup() }
})

test('a failed imported remark write remains pending and learns only after its item text is saved', async () => {
  await reset()
  try {
    await putSheet({}, { reportItemText: {} })
    const options = {
      projectId: 'p1', sheetId: 's1', boqCode: 'A', sourceItemId: 'source-a', previousText: '', nextText: 'Zentraflex',
      mutateSheet: () => {}, flushProject: async () => { throw new Error('disk full') },
    }
    await assert.rejects(() => saveReportsRemarkWithLearning(options), /disk full/)
    assert.equal((await pending()).length, 1)
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex'), undefined)

    await putSheet({}, { reportItemText: { 'source-a': { description: '', remark: 'Zentraflex' } } })
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex')?.frequency, 1)
    assert.equal((await pending()).length, 0)
  } finally { await cleanup() }
})

test('an imported pending save recovers by source ID and cannot learn from a same-code sibling', async () => {
  await reset()
  try {
    await putSheet({}, { reportItemText: { sibling: { description: '', remark: 'Zentraflex' } } })
    const eventId = await stageRemarkLearningEvent({ projectId: 'p1', sheetId: 's1', boqCode: 'A', sourceItemId: 'deleted-item', previousText: '', text: 'Zentraflex' })
    const firstRecovery = await retryPendingRemarkLearningEvents()
    assert.equal(firstRecovery.find((result) => result.eventId === eventId).reason, 'not-persisted')
    assert.equal(getWord(await listLearnedRemarkWords(), 'Zentraflex')?.frequency, 1, 'only the sibling note is present in backfill; pending event did not consume it')

    await putSheet({}, { reportItemText: { 'deleted-item': { description: '', remark: 'Zentraflex' } } })
    database.close()
    await database.open()
    const restartedRepository = await import('./repositories.js?imported-learning-restart')
    await restartedRepository.retryPendingRemarkLearningEvents()
    const recoveredWords = await listLearnedRemarkWords()
    assert.equal(getWord(recoveredWords, 'Zentraflex')?.frequency, 2, 'the item event learns once after its own text persists')
    assert.equal((await pending()).length, 0)
  } finally { await cleanup() }
})

test('imported remarks participate in legacy word-history backfill and backup collection', async () => {
  await reset()
  try {
    await putSheet({}, { reportItemText: { 'source-a': { description: '', remark: 'ZentraflexImported' } } })
    const words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'ZentraflexImported')?.frequency, 1)
  } finally { await cleanup() }
})

test('a retained word below the first management page can be found, removed, and stays removed', async () => {
  await reset()
  try {
    await putSheet({})
    const records = Array.from({ length: 60 }, (_, index) => ({ key: `retained${index}`, word: `Retained${index}`, frequency: 1, lastUsedAt: iso(index) }))
    // Older recency keeps this low-frequency word below the first management page.
    records[55] = { key: 'beyondpageword', word: 'BeyondPageWord', frequency: 1, lastUsedAt: '2020-01-01T00:00:00.000Z' }
    await database.learnedRemarkWords.bulkPut(records)

    const words = await listLearnedRemarkWords()
    const firstPage = filterLearnedWords(words, '', 40)
    assert.equal(firstPage.visible.some((entry) => entry.key === 'beyondpageword'), false, 'the target starts beyond the first page')

    const searched = filterLearnedWords(words, 'beyond', 40)
    assert.equal(searched.total, 1)
    assert.equal(searched.visible[0].key, 'beyondpageword')

    await deleteLearnedRemarkWord('beyondpageword')
    const reloaded = await listLearnedRemarkWords()
    assert.equal(reloaded.some((entry) => entry.key === 'beyondpageword'), false)
  } finally { await cleanup() }
})
