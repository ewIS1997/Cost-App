import Fuse from 'fuse.js'
import { ESTIMATION_REMARK_PHRASES } from './remarkDictionary.js'
import { REMARK_LIMIT } from './constants.js'

const TECHNICAL_WORDS = Object.freeze([
  'Subject', 'Insufficient', 'Accordingly', 'Clarification', 'Quotation', 'Structural',
  'Estimation', 'Tender', 'Pricing', 'Specification', 'Approval', 'Verification',
  'Calculation', 'Supplier', 'Exclusion', 'Inclusion', 'Quantities', 'Drawing',
  'Discrepancy', 'Consultant', 'Clarification', 'Revision', 'Submittal', 'Interface', 'Specification', 'Coordination',
])
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'our', 'are', 'was', 'has', 'have', 'will', 'not', 'per', 'any', 'all', 'its'])
const normalize = (value) => String(value ?? '').normalize('NFKC').toLocaleLowerCase()

/** Tokenize a complete saved remark into unique, useful individual words. */
export function extractRemarkWords(value) {
  const words = new Map()
  for (const word of String(value ?? '').normalize('NFKC').match(/[\p{L}]+/gu) ?? []) {
    const key = normalize(word)
    if (word.length < 3 || word.length > 32 || STOP_WORDS.has(key) || words.has(key)) continue
    words.set(key, { key, word })
  }
  return [...words.values()]
}

export function buildRemarkWordCandidates(learnedWords = []) {
  const entries = new Map()
  const addWords = (phrase, weight = 1, recent = 0) => {
    const matches = String(phrase ?? '').match(/[\p{L}]+(?:['’][\p{L}]+)?/gu) ?? []
    for (const word of matches) {
      const key = normalize(word)
      if (word.length < 3 || word.length > 32 || STOP_WORDS.has(key)) continue
      const entry = entries.get(key) ?? { word, frequency: 0, recency: 0, technical: false }
      entry.frequency += weight
      entry.recency = Math.max(entry.recency, recent)
      entries.set(key, entry)
    }
  }

  for (const phrase of ESTIMATION_REMARK_PHRASES) addWords(phrase)
  for (const phrase of TECHNICAL_WORDS) addWords(phrase, 2)
  for (const record of learnedWords) {
    const word = typeof record.word === 'string' ? record.word : ''
    const key = normalize(word)
    if (!key || word.length < 3 || word.length > 32 || STOP_WORDS.has(key)) continue
    const ageDays = Math.max(0, (Date.now() - Date.parse(record.lastUsedAt)) / 86400000)
    const recency = Number.isFinite(ageDays) ? Math.max(0, 1 - ageDays / 90) : 0
    const entry = entries.get(key) ?? { word, frequency: 0, recency: 0, technical: false }
    entry.frequency += Math.min(20, Math.max(1, Number(record.frequency) || 1))
    entry.recency = Math.max(entry.recency, recency)
    entries.set(key, entry)
  }

  for (const technical of TECHNICAL_WORDS) {
    const entry = entries.get(normalize(technical))
    if (entry) { entry.technical = true; entry.word = technical }
  }
  // Retention is bounded in IndexedDB (LEARNED_WORD_LIMIT); do not silently
  // drop retained words here, or a stored word could never be suggested.
  return [...entries.values()].sort((a, b) => b.frequency - a.frequency || b.recency - a.recency || a.word.localeCompare(b.word))
}

/** Filter retained learned words for the management UI. */
export function filterLearnedWords(words = [], query = '', limit = 40) {
  const needle = normalize(query).trim()
  const matched = needle ? words.filter((record) => normalize(record.word).includes(needle) || normalize(record.key).includes(needle)) : words
  const bounded = Math.max(0, Number.isFinite(limit) ? limit : 40)
  return { matched, visible: matched.slice(0, bounded), total: matched.length, hasMore: matched.length > bounded }
}

export function createRemarkWordIndex(candidates) {
  return new Fuse(candidates, {
    keys: ['word'],
    includeScore: true,
    threshold: 0.45,
    ignoreLocation: true,
    minMatchCharLength: 3,
  })
}

export function getPartialWordAtCaret(text, selectionStart, selectionEnd = selectionStart, { maxLength = REMARK_LIMIT } = {}) {
  const value = String(text ?? '')
  if (selectionStart !== selectionEnd || !Number.isInteger(selectionStart)) return null
  if (selectionStart <= 0 || selectionStart > value.length || value.length >= maxLength) return null
  const before = value.slice(0, selectionStart)
  const match = before.match(/[\p{L}]+$/u)
  if (!match || match[0].length < 3) return null
  const after = value.slice(selectionStart)
  if (after && /^[\p{L}]/u.test(after)) return null
  return { start: selectionStart - match[0].length, end: selectionStart, prefix: match[0] }
}

export function suggestRemarkWord(prefix, index, candidates = []) {
  const typed = String(prefix ?? '')
  if (typed.length < 3 || !index) return null
  const matches = index.search(typed)
    .filter(({ item }) => item.word.toLocaleLowerCase().startsWith(typed.toLocaleLowerCase()) && item.word.length > typed.length)
    .map(({ item, score = 1 }) => ({ item, score: (1 - score) * 0.48 + Math.min(0.18, Math.log2(item.frequency + 1) * 0.025) + item.recency * 0.15 + (item.technical ? 0.12 : 0) }))
  matches.sort((a, b) => b.score - a.score || a.item.word.localeCompare(b.item.word))
  const winner = matches[0]?.item ?? candidates.find((item) => item.word.toLocaleLowerCase().startsWith(typed.toLocaleLowerCase()) && item.word.length > typed.length)
  if (!winner) return null
  let suffix = winner.word.slice(typed.length)
  if (typed === typed.toLocaleUpperCase()) suffix = suffix.toLocaleUpperCase()
  else if (typed === typed.toLocaleLowerCase()) suffix = suffix.toLocaleLowerCase()
  return { word: winner.word, suffix }
}

export function getRemarkWordGhost(text, selectionStart, selectionEnd, index, candidates, { maxLength = REMARK_LIMIT, suppressWhenFollowingText = true } = {}) {
  const range = getPartialWordAtCaret(text, selectionStart, selectionEnd, { maxLength })
  if (!range) return null
  // The textarea mirror inserts the preview before the remainder. If any
  // non-whitespace text follows the caret, inserting the ghost would reflow
  // that visible text, so conservatively hide the preview.
  if (suppressWhenFollowingText && String(text).slice(range.end).trim()) return null
  const suggestion = suggestRemarkWord(range.prefix, index, candidates)
  if (!suggestion || String(text).length + suggestion.suffix.length > maxLength) return null
  return { ...range, ...suggestion }
}

/** Insert only the candidate's remaining letters at the collapsed caret. */
export function acceptRemarkWordGhost(text, selectionStart, ghost) {
  if (!ghost?.suffix || !/^\p{L}+$/u.test(ghost.suffix) || selectionStart !== ghost.end) return null
  const value = String(text)
  const next = value.slice(0, selectionStart) + ghost.suffix + value.slice(selectionStart)
  const caret = selectionStart + ghost.suffix.length
  return { value: next, selectionStart: caret, selectionEnd: caret }
}
