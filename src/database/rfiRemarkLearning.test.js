import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './database.js'
import { commitRfiDocument } from './rfiRepository.js'
import { clearLearnedRemarkWords, finishRemarkLearningEvent, listLearnedRemarkPhrases, listLearnedRemarkWords, retryPendingRemarkLearningEvents, settleRfiRemarkLearningEvents, stageRfiRemarkLearningEvent } from './repositories.js'
import { createEmptyRfiDocument, createRfiRow } from '../domain/rfiDocument.js'

async function reset() { await database.delete(); await database.open(); await database.projects.put({ id: 'p1', name: 'Project' }) }
async function cleanup() { database.close(); await database.delete() }
function textDraft(text) {
  const { document, row } = createRfiRow(createEmptyRfiDocument('p1'))
  row.cells.inquiry.blocks[0].richText.content[0].content = [{ type: 'text', text }]
  return { ...document, sheets: document.sheets.map((sheet) => ({ ...sheet, rows: [row] })) }
}

test('first committed RFI text learns a new word and phrase exactly once', async () => {
  await reset()
  try {
    const text = 'Zentraflex structural clarification is required'
    const eventId = await stageRfiRemarkLearningEvent({ projectId: 'p1', rfiRowId: 'row-1', cellKey: 'inquiry', revision: 1, text })
    const draft = textDraft(text); draft.sheets[0].rows[0].id = 'row-1'
    await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft })
    assert.equal((await finishRemarkLearningEvent(eventId)).applied, true)
    assert.equal((await finishRemarkLearningEvent(eventId)).reason, 'missing')
    await retryPendingRemarkLearningEvents()
    assert.equal((await listLearnedRemarkWords()).find((item) => item.key === 'zentraflex')?.frequency, 1)
    assert.equal((await listLearnedRemarkPhrases()).some((item) => item.text === text), true)
  } finally { await cleanup() }
})

test('clearing learned words suppresses older RFI events but retains phrase learning', async () => {
  await reset()
  try {
    const text = 'Zentraflex pending structural confirmation'
    const draft = textDraft(text)
    const eventId = await stageRfiRemarkLearningEvent({ projectId: 'p1', rfiRowId: draft.sheets[0].rows[0].id, cellKey: 'inquiry', revision: 1, text })
    await commitRfiDocument({ projectId: 'p1', expectedRevision: 0, document: draft })
    await clearLearnedRemarkWords()
    const outcome = await finishRemarkLearningEvent(eventId)
    assert.equal(outcome.words, false)
    assert.equal((await listLearnedRemarkWords()).some((item) => item.key === 'zentraflex'), false)
    assert.equal((await listLearnedRemarkPhrases()).some((item) => item.text === text), true)
  } finally { await cleanup() }
})

test('an uncommitted RFI learning event is discarded when the cell is replaced or deleted', async () => {
  await reset()
  try {
    const draft = textDraft('Zentraflex design review pending')
    await stageRfiRemarkLearningEvent({ projectId: 'p1', rfiRowId: draft.sheets[0].rows[0].id, cellKey: 'inquiry', revision: 1, text: 'Zentraflex design review pending' })
    await settleRfiRemarkLearningEvents({ projectId: 'p1', rfiRowId: draft.sheets[0].rows[0].id, cellKey: 'inquiry', nextText: '' })
    assert.equal((await database.remarkWordHistoryMeta.toArray()).filter((item) => item.target === 'rfi').length, 0)
    assert.equal((await listLearnedRemarkWords()).some((item) => item.key === 'zentraflex'), false)
  } finally { await cleanup() }
})
