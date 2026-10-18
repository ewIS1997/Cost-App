import test from 'node:test'
import assert from 'node:assert/strict'
import { acceptRemarkWordGhost, buildRemarkWordCandidates, createRemarkWordIndex, extractRemarkWords, filterLearnedWords, getPartialWordAtCaret, getRemarkWordGhost, suggestRemarkWord } from './remarkWords.js'

const wordIndex = (learnedWords = []) => {
  const candidates = buildRemarkWordCandidates(learnedWords)
  return { candidates, index: createRemarkWordIndex(candidates) }
}

test('ghost candidates complete only the examples requested', () => {
  const { candidates, index } = wordIndex()
  for (const [prefix, word] of [['Subj', 'Subject'], ['Insuff', 'Insufficient'], ['Accor', 'Accordingly'], ['Clarif', 'Clarification'], ['Quot', 'Quotation'], ['Struct', 'Structural']]) {
    const ghost = suggestRemarkWord(prefix, index, candidates)
    assert.equal(ghost?.word, word)
    assert.equal(ghost.suffix, word.slice(prefix.length))
    assert.doesNotMatch(ghost.suffix, /\s/)
  }
})

test('all-uppercase prefixes receive a matching uppercase suffix', () => {
  const { candidates, index } = wordIndex()
  assert.deepEqual(suggestRemarkWord('SUBJ', index, candidates), { word: 'Subject', suffix: 'ECT' })
})

test('individual word extraction learns single words and long clauses independently of phrase limits', () => {
  assert.deepEqual(extractRemarkWords('Zentraflex'), [{ key: 'zentraflex', word: 'Zentraflex' }])
  const longClause = `${'Extraordinary '.repeat(18)}Zentraflex.`
  const words = extractRemarkWords(longClause)
  assert.ok(words.some((item) => item.key === 'zentraflex'))
  assert.equal(new Set(words.map((item) => item.key)).size, words.length)
})

test('partial word detection requires a collapsed selection at the end of the word', () => {
  assert.deepEqual(getPartialWordAtCaret('Subj', 4, 4), { start: 0, end: 4, prefix: 'Subj' })
  assert.equal(getPartialWordAtCaret('Subject', 3, 3), null)
  assert.equal(getPartialWordAtCaret('Subjectx', 3, 3), null)
  assert.equal(getPartialWordAtCaret('Subj', 2, 4), null)
  assert.equal(getPartialWordAtCaret('x Subj.', 6, 6)?.prefix, 'Subj')
  assert.equal(getPartialWordAtCaret('x\nSubj', 6, 6)?.prefix, 'Subj')
})

test('ghost is hidden when visible text follows the caret and cannot reflow it', () => {
  const { candidates, index } = wordIndex()
  assert.equal(getRemarkWordGhost('Subj, next clause', 4, 4, index, candidates), null)
  assert.equal(getRemarkWordGhost('Subj\nSecond paragraph', 4, 4, index, candidates), null)
  assert.equal(getRemarkWordGhost('Subj   \n', 4, 4, index, candidates)?.word, 'Subject')
})

test('ghost insertion changes only the remainder at the caret and adds no whitespace', () => {
  const { candidates, index } = wordIndex()
  const text = 'Subj'
  const ghost = getRemarkWordGhost(text, 4, 4, index, candidates)
  const accepted = acceptRemarkWordGhost(text, 4, ghost)
  assert.deepEqual(accepted, { value: 'Subject', selectionStart: 7, selectionEnd: 7 })
  assert.equal(acceptRemarkWordGhost('Subj!', 4, ghost)?.value, 'Subject!')
  assert.equal(acceptRemarkWordGhost(text, 2, ghost), null)
})

test('saved individual-word frequency and recency are represented in word candidates', () => {
  const learnedWords = [{ key: 'subject', word: 'Subject', frequency: 30, lastUsedAt: new Date().toISOString() }]
  const { candidates, index } = wordIndex(learnedWords)
  const subject = candidates.find((item) => item.word.toLowerCase() === 'subject')
  assert.ok(subject.frequency >= 20)
  assert.ok(subject.recency > 0.9)
  assert.equal(suggestRemarkWord('Subj', index, candidates).word, 'Subject')
})

test('word ghost is disabled for full-length remarks and never returns an appended space', () => {
  const { candidates, index } = wordIndex()
  const text = `x${' '.repeat(995)}Subj`
  assert.equal(getRemarkWordGhost(text, text.length, text.length, index, candidates), null)
  const ghost = getRemarkWordGhost('Struct', 6, 6, index, candidates)
  assert.match(ghost.suffix, /^\p{L}+$/u)
})

test('a retained word beyond the former 1,200-candidate cutoff is still suggested', () => {
  // Distinct alphabetic words: digit suffixes would collapse during tokenization.
  const alpha = (value) => {
    let suffix = ''
    for (let remaining = value + 1; remaining > 0;) {
      const digit = (remaining - 1) % 26
      suffix = String.fromCharCode(97 + digit) + suffix
      remaining = Math.floor((remaining - 1) / 26)
    }
    return suffix
  }
  const learnedWords = Array.from({ length: 1300 }, (_, index) => ({
    key: `common${alpha(index)}`,
    word: `Common${alpha(index)}`,
    frequency: 100 - (index % 50),
    lastUsedAt: new Date().toISOString(),
  }))
  learnedWords.push({ key: 'zetadistinctive', word: 'ZetaDistinctive', frequency: 1, lastUsedAt: new Date().toISOString() })
  const { candidates, index } = wordIndex(learnedWords)
  assert.ok(candidates.length > 1200, `expected more than 1200 candidates, got ${candidates.length}`)
  assert.equal(candidates.some((item) => item.word === 'ZetaDistinctive'), true, 'word retention in IndexedDB must not be silently capped in memory')
  assert.equal(suggestRemarkWord('ZetaDist', index, candidates)?.word, 'ZetaDistinctive')
})

test('management filter finds and pages words past the first page', () => {
  const words = Array.from({ length: 100 }, (_, index) => ({ key: `word${index}`, word: `Word${index}`, frequency: 1, lastUsedAt: '2026-01-01T00:00:00.000Z' }))
  const first = filterLearnedWords(words, '', 40)
  assert.equal(first.total, 100)
  assert.equal(first.visible.length, 40)
  assert.equal(first.hasMore, true)
  const target = filterLearnedWords(words, 'word75', 40)
  assert.equal(target.total, 1)
  assert.equal(target.visible[0].key, 'word75')
  assert.equal(filterLearnedWords(words, 'WORD75', 40).total, 1, 'search is case-insensitive')
  assert.equal(filterLearnedWords(words, 'Word9', 40).total, 11)
})
