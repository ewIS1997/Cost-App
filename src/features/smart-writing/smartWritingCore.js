import { getRemarkSuggestions, phraseAtCaret, insertRemarkSuggestion } from '../../domain/remarkSuggestions.js'
import { acceptRemarkWordGhost, getRemarkWordGhost } from '../../domain/remarkWords.js'
import { remarkKeyboardAction } from '../../domain/remarkKeyboard.js'

/** Headless suggestion/keyboard policy shared by the textarea and rich-text adapters. */
export function getSmartWritingState({ text, selectionStart, selectionEnd = selectionStart, wordIndex, wordCandidates, learnedPhrases = [], maxLength, suppressWhenFollowingText = true }) {
  const ghost = getRemarkWordGhost(text, selectionStart, selectionEnd, wordIndex, wordCandidates, { maxLength, suppressWhenFollowingText })
  const range = phraseAtCaret(text, selectionStart, selectionEnd)
  return { ghost, phraseRange: range, phrases: getRemarkSuggestions(range.query, learnedPhrases) }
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

export const acceptSmartWord = acceptRemarkWordGhost
export const insertSmartPhrase = insertRemarkSuggestion
