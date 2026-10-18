import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { clearLearnedRemarkWords, ensureRemarkWordHistoryInitialized, listLearnedRemarkWords, recordSavedReportsRemarkLearning } from './repositories.js'

test('word history backfills every saved Reports Remark once and stays cleared after backfill', async () => {
  await database.delete()
  try {
    await database.open()
    await database.sheets.bulkPut([
      { id: 'sheet-a', projectId: 'project-a', position: 0, name: 'A', updatedAt: '2026-01-01T00:00:00.000Z', data: {
        rows: [{ id: 'r1', boqCode: 'A', remark: 'InternalOnlyWord' }],
        reportRemarks: { A: 'Zentraflex Zentraflex', B: 'Zentraflex' },
      } },
      { id: 'sheet-b', projectId: 'project-b', position: 0, name: 'B', updatedAt: '2026-01-02T00:00:00.000Z', data: {
        rows: [], reportRemarks: { C: 'SingleWordRemark' },
      } },
    ])

    await ensureRemarkWordHistoryInitialized()
    await ensureRemarkWordHistoryInitialized()
    let words = await listLearnedRemarkWords()
    const get = (word) => words.find((item) => item.key === word.toLocaleLowerCase())
    assert.equal(get('Zentraflex')?.frequency, 2)
    assert.equal(get('SingleWordRemark')?.frequency, 1)
    assert.equal(get('InternalOnlyWord'), undefined)

    await clearLearnedRemarkWords()
    words = await listLearnedRemarkWords()
    assert.deepEqual(words, [], 'the completed backfill marker prevents old remarks from immediately restoring cleared words')

    await recordSavedReportsRemarkLearning('Zentraflex')
    words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1)
    assert.equal(await recordSavedReportsRemarkLearning('Zentraflex', { previousValue: 'Zentraflex' }), false)
    words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 1, 'saving identical text must not inflate individual-word usage')
    await recordSavedReportsRemarkLearning('Zentraflex')
    words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'Zentraflex')?.frequency, 2)

    const longClause = `${'Distinctive '.repeat(20)}BeyondPhraseLengthWord`
    await recordSavedReportsRemarkLearning(longClause)
    words = await listLearnedRemarkWords()
    assert.equal(getWord(words, 'BeyondPhraseLengthWord')?.frequency, 1)
  } finally {
    database.close()
    await database.delete()
  }
})

function getWord(words, value) { return words.find((item) => item.key === value.toLocaleLowerCase()) }
