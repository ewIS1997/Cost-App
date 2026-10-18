import { ESTIMATION_REMARK_PHRASES } from './remarkDictionary.js'

const keyOf = (value) => String(value ?? '').trim().toLocaleLowerCase().replace(/\s+/g, ' ')
const MAX_SUGGESTIONS = 6

export function phraseAtCaret(value, selectionStart, selectionEnd = selectionStart) {
  const text = String(value ?? '')
  const start = Math.min(selectionStart, selectionEnd)
  const end = Math.max(selectionStart, selectionEnd)
  const before = text.slice(0, start)
  const segmentStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('.'), before.lastIndexOf(';'), before.lastIndexOf('!'), before.lastIndexOf('?')) + 1
  const segment = before.slice(segmentStart)
  const trigger = /\b(?:based|subject|pending|according|included|excluded|alternative|insufficient|missing|structural|further|considering|supplier|quantity|scope|quotation|drawings?|specifications?|rfi|inquiry|consultant|discrepancy|revision|clarification|submittal)\b/gi
  let latest = null
  for (const match of segment.matchAll(trigger)) latest = match
  const fallback = before.match(/[\p{L}\p{N}][\p{L}\p{N}'’ -]*$/u)
  const tokenStart = latest ? segmentStart + latest.index : fallback ? start - fallback[0].length : start
  const query = before.slice(tokenStart).trimStart()
  return { start: tokenStart, end, query }
}

function scorePhrase(phrase, query, learned) {
  const lower = phrase.toLocaleLowerCase()
  const q = query.toLocaleLowerCase().trim()
  if (!q) return -1
  const words = lower.split(/\s+/)
  const distanceOne = (left, right) => {
    if (Math.abs(left.length - right.length) > 1) return false
    let i = 0, j = 0, edits = 0
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) { i++; j++; continue }
      if (++edits > 1) return false
      if (left.length > right.length) i++
      else if (right.length > left.length) j++
      else { i++; j++ }
    }
    return edits + (i < left.length || j < right.length ? 1 : 0) <= 1
  }
  const fuzzy = q.length >= 4 && words.some((word) => distanceOne(q, word.slice(0, q.length)))
  const prefix = lower.startsWith(q) ? 100 : words.some((word) => word.startsWith(q)) ? 55 : lower.includes(q) ? 25 : fuzzy ? 12 : 0
  if (!prefix) return -1
  const history = learned.get(keyOf(phrase))
  return prefix + Math.min(20, Math.log2((history?.frequency ?? 0) + 1) * 5) + (history ? Math.min(5, Math.max(0, 5 - (Date.now() - Date.parse(history.lastUsedAt)) / 86400000)) : 0)
}

export function getRemarkSuggestions(query, learned = [], limit = MAX_SUGGESTIONS) {
  if (!String(query ?? '').trim()) return []
  const history = new Map(learned.map((entry) => [keyOf(entry.text), entry]))
  const candidates = new Map()
  for (const phrase of [...ESTIMATION_REMARK_PHRASES, ...learned.map((entry) => entry.text)]) {
    const key = keyOf(phrase)
    if (!key || candidates.has(key)) continue
    const score = scorePhrase(phrase, query, history)
    if (score >= 0) candidates.set(key, { text: phrase, score })
  }
  return [...candidates.values()].sort((a, b) => b.score - a.score || a.text.localeCompare(b.text)).slice(0, Math.max(1, limit)).map((entry) => entry.text)
}

export function insertRemarkSuggestion(value, selectionStart, selectionEnd, suggestion) {
  const text = String(value ?? '')
  const range = phraseAtCaret(text, selectionStart, selectionEnd)
  const next = text.slice(0, range.start) + suggestion + text.slice(range.end)
  const caret = range.start + suggestion.length
  return { value: next, selectionStart: caret, selectionEnd: caret }
}

/** Learn useful clauses/phrases rather than individual arbitrary words. */
export function extractRemarkPhrases(value) {
  const normalized = String(value ?? '').replace(/\r\n?/g, '\n')
  const phrases = new Map()
  for (const part of normalized.split(/[\n.;!?]+/)) {
    const phrase = part.trim().replace(/\s+/g, ' ').replace(/^[,–—-]+|[,–—-]+$/g, '')
    const words = phrase.split(/\s+/)
    if (phrase.length >= 12 && phrase.length <= 160 && words.length >= 2) phrases.set(keyOf(phrase), phrase)
  }
  return [...phrases.values()].slice(0, 20)
}
