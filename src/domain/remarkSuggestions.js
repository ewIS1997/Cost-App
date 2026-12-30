import { ESTIMATION_REMARK_PHRASES } from './remarkDictionary.js'
import { isFragment } from './remarkWords.js'
import { preferenceScore } from './writingPreferences.js'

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

function distanceOne(left, right) {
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

const tokens = text => keyOf(text).match(/[\p{L}\p{N}]+/gu) ?? []
const endsInFragment = text => isFragment(text.match(/[\p{L}\p{N}]+(?=[^\p{L}\p{N}]*$)/u)?.[0] ?? '')
export function buildPhraseIndex(learned = [], project = [], dictionary = true) {
  const entries = new Map()
  function add(text, frequency = 0, lastUsedAt, local = false) {
    const key = keyOf(text)
    if (!key || key.length > 1000) return
    const previous = entries.get(key)
    if (previous && local) { previous.local = true; return }
    const words = tokens(text)
    if (!words.length || endsInFragment(text)) return
    const days = (Date.now() - Date.parse(lastUsedAt)) / 86400000
    const recency = Number.isFinite(days) ? Math.max(0, Math.min(10, 10 - days / 9)) : 0
    entries.set(key, { key, text, words, local, weight: Math.min(15, Math.log2(frequency + 1) * 3) + recency })
  }
  if (dictionary) for (const text of ESTIMATION_REMARK_PHRASES) add(text)
  for (const record of learned) add(record.text, record.frequency, record.lastUsedAt)
  for (const text of project) add(text, 0, undefined, true)
  const buckets = new Map()
  for (const item of entries.values()) {
    const prefixes = new Set()
    for (const word of item.words) {
      prefixes.add(word[0])
      if (word.length > 1) prefixes.add(word.slice(0, 2))
    }
    for (const prefix of prefixes) {
      if (!buckets.has(prefix)) buckets.set(prefix, [])
      buckets.get(prefix).push(item)
    }
  }
  return { entries, buckets }
}

const aliases = { qty: 'quantity', dwg: 'drawing' }
export function searchPhrases(index, query, { limit = MAX_SUGGESTIONS, fuzzy = true, context = '', manual = false, completing = false } = {}) {
  const parts = tokens(query).map(word => Object.hasOwn(aliases, word) ? aliases[word] : word)
  if (!parts.length && !manual) return []
  const q = parts.join(' ')
  const raw = keyOf(query)
  const nearby = tokens(context).slice(-6).filter(word => word.length > 3)
  const matches = []
  const prefix = parts[0]?.slice(0, fuzzy && parts[0].length >= 5 ? 1 : 2)
  const pool = parts.length ? index.buckets.get(prefix) ?? [] : index.entries.values()
  for (const item of pool) {
    if (item.key === raw) continue
    let cursor = 0, typo = false, valid = true, first = 0
    for (const [j, part] of parts.entries()) {
      // A finished word in a sentence must match literally: "confirm" is
      // not a request to replace it with "confirmation of".
      const finished = completing && j < parts.length - 1
      let pos = item.words.findIndex((word, i) => i >= cursor && (finished ? word === part : word.startsWith(part)))
      if (pos < 0 && !finished && fuzzy && !typo && part.length >= 5) {
        pos = item.words.findIndex((word, i) => i >= cursor && word[0] === part[0] && distanceOne(part, word.slice(0, part.length)))
        typo = true
      }
      if (pos < 0 || (completing && j > 0 && pos !== cursor)) { valid = false; break }
      if (!j) first = pos
      cursor = pos + 1
    }
    if (!valid) continue
    const fit = typo ? 0 : item.key.startsWith(q) ? 35 : item.key.includes(q) ? 24 : 15
    const relevance = Math.min(25, nearby.filter(word => item.words.includes(word)).length * 10)
    const score = fit + relevance + item.weight + (item.local ? 15 : 0) + preferenceScore(item.text)
    let text = item.text
    if (completing && first && context.trim()) {
      const start = [...text.matchAll(/[\p{L}\p{N}]+/gu)][first].index
      text = text.slice(start)
    }
    if (keyOf(text) !== raw) matches.push({ text, score, typo })
  }
  const exact = matches.filter(item => !item.typo)
  const ranked = (exact.length ? exact : matches).sort((a, b) => b.score - a.score)
  const unique = new Map()
  for (const item of ranked) {
    const key = keyOf(item.text)
    if (!unique.has(key)) unique.set(key, item.text)
    if (unique.size >= limit) break
  }
  return [...unique.values()]
}

export function getRemarkSuggestions(query, learned = [], limit = MAX_SUGGESTIONS) {
  return searchPhrases(buildPhraseIndex(learned), query, { limit })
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
    if (phrase.length >= 12 && phrase.length <= 160 && words.length >= 2 && !endsInFragment(phrase)) phrases.set(keyOf(phrase), phrase)
  }
  return [...phrases.values()].slice(0, 20)
}
