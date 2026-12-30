import { buildPhraseIndex, searchPhrases } from '../../domain/remarkSuggestions.js'
import { buildRemarkWordCandidates, createRemarkWordIndex, extractRemarkWords, matchingWords } from '../../domain/remarkWords.js'
import { writingPreferences } from '../../domain/writingPreferences.js'
import { remarkKeyboardAction } from '../../domain/remarkKeyboard.js'

export function createWritingEngine({ words = [], phrases = [], project = [], settings = writingPreferences() } = {}) {
  const index = buildPhraseIndex(phrases, project, settings.dictionary)
  const local = new Map()
  for (const text of project) for (const { key, word } of extractRemarkWords(text)) local.set(key, { word, frequency: 8 })
  const candidates = buildRemarkWordCandidates([...words, ...local.values()], settings.dictionary)
  const byWord = new Map(candidates.map(item => [item.word.toLocaleLowerCase(), item]))
  for (const entry of index.entries.values()) entry.words.forEach((word, i) => {
    const item = byWord.get(word)
    if (item && i) (item.contexts ??= new Set()).add(entry.words[i - 1])
  })
  return { index, words: createRemarkWordIndex(candidates), settings }
}

// Each option owns its replacement interval. Never replace the entire cell or
// sentence just because a shorter suffix matched a saved phrase.
export function writingOptions(engine, text, at, { manual = false, maxLength = Infinity, onlyWord = false } = {}) {
  const { settings, words, index } = engine
  const before = text.slice(0, at)
  const tail = text.slice(at)
  const prefix = before.match(/\p{L}+$/u)?.[0] ?? ''
  const end = at + (prefix ? tail.match(/^\p{L}+/u)?.[0].length ?? 0 : 0)
  const options = []
  const minimum = manual ? 1 : settings.minimum
  const fits = (start, value) => text.length - (end - start) + value.length <= maxLength
  if (settings.words && prefix.length >= minimum) {
    const start = at - prefix.length
    const context = before.slice(0, start).trimEnd().toLocaleLowerCase().match(/\p{L}+$/u)?.[0]
    for (const word of matchingWords(prefix, words, settings.wordLimit, context)) {
      const value = prefix === prefix.toUpperCase() || word === word.toUpperCase() ? word.toUpperCase() : prefix + word.slice(prefix.length).toLowerCase()
      if (fits(start, value) && text.slice(start, end) !== value) options.push({ kind: 'Words', start, end, value, query: prefix })
    }
  }
  if (settings.phrases && !onlyWord) {
    const clause = before.split(/[\n.!?;,:]/u).at(-1)
    const starts = [...clause.matchAll(/[\p{L}\p{N}]+/gu)].map(match => before.length - clause.length + match.index)
    // Don't re-suggest the same phrase by matching a shorter suffix of it.
    const completed = clause.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
    if (index.entries.has(completed) && completed.includes(' ')) return { options: [], ghost: null }
    if (!starts.length && manual) starts.push(at)
    for (const start of starts.slice(-10)) {
      const query = before.slice(start).trimEnd()
      if (!manual && query.length < minimum) continue
      if (query.includes(' ') && index.entries.has(query.toLocaleLowerCase().replace(/\s+/g, ' '))) break
      const context = before.slice(0, start)
      const results = searchPhrases(index, query, { manual, limit: settings.phraseLimit, fuzzy: settings.fuzzy, context, completing: true })
      for (const result of results) {
        const midSentence = /[^.!?\s][^\S\n]*$/u.test(context)
        const value = midSentence && /^\p{Ll}/u.test(query) && /^\p{Lu}\p{Ll}/u.test(result)
          ? result[0].toLocaleLowerCase() + result.slice(1) : result
        if (text.slice(start, end).toLowerCase() === value.toLowerCase()) continue
        if (!settings.words && !/\s/.test(value)) continue
        if (fits(start, value) && !options.some(item => item.value.toLowerCase() === value.toLowerCase())) options.push({ kind: 'Phrases', start, end, value, query })
      }
      if (results.length) break
    }
  }
  const first = options[0]
  const ghost = settings.inline && first?.kind === 'Words' && !tail.trim() && first.value.startsWith(prefix)
    ? { ...first, prefix, suffix: first.value.slice(prefix.length) } : null
  return { options, ghost }
}

export function resolveSmartWritingKey(event, state) {
  return remarkKeyboardAction({
    key: event.key,
    ghost: Boolean(state.ghost),
    phraseMenu: Boolean(state.phraseMenu),
    phraseSelection: Boolean(state.phraseSelection),
    ctrl: Boolean(event.ctrlKey), meta: Boolean(event.metaKey), shift: Boolean(event.shiftKey), alt: Boolean(event.altKey),
    composing: Boolean(event.isComposing),
  })
}

export function insertOption(text, option) {
  return { value: text.slice(0, option.start) + option.value + text.slice(option.end), caret: option.start + option.value.length }
}
