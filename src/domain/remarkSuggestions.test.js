import test from 'node:test'
import assert from 'node:assert/strict'
import { extractRemarkPhrases, getRemarkSuggestions, insertRemarkSuggestion, phraseAtCaret } from './remarkSuggestions.js'

test('built-in phrase matching is relevant and returns a bounded list', () => {
  assert.ok(getRemarkSuggestions('Based').some((phrase) => phrase.toLowerCase().startsWith('based')))
  assert.ok(getRemarkSuggestions('Subject to').some((phrase) => phrase.toLowerCase().startsWith('subject to')))
  assert.ok(getRemarkSuggestions('Pending').every((phrase) => /pending/i.test(phrase)))
  assert.ok(getRemarkSuggestions('Based', [], 3).length <= 3)
  assert.deepEqual(getRemarkSuggestions(''), [])
})

test('learned frequency prioritizes its matching technical phrase', () => {
  const frequent = { text: 'Based on verified tender drawings', frequency: 50, lastUsedAt: new Date().toISOString() }
  assert.equal(getRemarkSuggestions('Based', [frequent])[0], frequent.text)
})

test('a one-character spelling slip can still find a technical phrase', () => {
  assert.ok(getRemarkSuggestions('Subjet').some((phrase) => phrase.startsWith('Subject')))
})

test('suggestion insertion replaces only the phrase before the caret and preserves trailing text', () => {
  const text = 'Please confirm subject to design after this.'
  const at = text.indexOf(' after')
  const range = phraseAtCaret(text, at)
  assert.equal(range.query, 'subject to design')
  const result = insertRemarkSuggestion(text, text.indexOf('subject') + 7, text.indexOf('subject') + 7, 'Subject to final approval')
  assert.ok(result.value.endsWith(' after this.'))
  assert.equal(result.value.slice(result.selectionStart), ' to design after this.')
})

test('phrase extraction learns clauses and skips arbitrary single words', () => {
  assert.deepEqual(extractRemarkPhrases('Subject to final design review and approval.\nPending supplier quotation!'), [
    'Subject to final design review and approval', 'Pending supplier quotation',
  ])
})
