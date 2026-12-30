const storageKey = 'boq.smartWriting.v1'
export const defaults = Object.freeze({ words: true, phrases: true, inline: true, learning: true, dictionary: true, fuzzy: true, minimum: 2, wordLimit: 3, phraseLimit: 5 })

export function writingPreferences() {
  if (typeof window === 'undefined') return defaults
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(storageKey) || '{}')
    const settings = { ...defaults }
    for (const key of Object.keys(defaults)) {
      if (typeof defaults[key] === 'boolean' && typeof saved[key] === 'boolean') settings[key] = saved[key]
      if (typeof defaults[key] === 'number' && Number.isInteger(saved[key])) settings[key] = Math.max(1, Math.min(key === 'minimum' ? 5 : 10, saved[key]))
    }
    return settings
  } catch { return defaults }
}

export function saveWritingPreferences(value) {
  localStorage.setItem(storageKey, JSON.stringify(value))
}

// Keep interaction feedback in memory only. A preview is never a saved remark.
const feedback = new Map()
export const preferenceScore = text => feedback.get(text.toLocaleLowerCase()) ?? 0
export function rateSuggestion(text, accepted) {
  if (!text || !writingPreferences().learning) return
  if (feedback.size >= 500) feedback.delete(feedback.keys().next().value)
  feedback.set(text.toLocaleLowerCase(), Math.max(-20, Math.min(15, preferenceScore(text) + (accepted ? 5 : -4))))
}
export function clearFeedback() { feedback.clear() }
