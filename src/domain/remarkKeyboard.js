/** Priority for the remark textarea's ghost, phrase-menu, and native keys. */
export function remarkKeyboardAction({ key, ghost = false, phraseMenu = false, phraseSelection = false, ctrl = false, meta = false, shift = false, alt = false, composing = false }) {
  if (composing) return 'native'
  if (key === 'Enter' && (ctrl || meta) && !alt) return 'save'
  if (key === 'Tab') {
    if (!ctrl && !meta && !shift && !alt && ghost) return 'accept-ghost'
    if (phraseMenu) return phraseSelection && !ctrl && !meta && !shift && !alt ? 'accept-phrase' : 'native-tab'
    return 'native'
  }
  if (key === 'Enter') {
    if (shift || alt || ctrl || meta) return phraseMenu ? 'native-enter' : 'native'
    if (phraseMenu) return phraseSelection ? 'accept-phrase' : 'native-enter'
    return 'native'
  }
  if (key === 'Escape') {
    if (ghost) return 'dismiss-ghost'
    if (phraseMenu) return 'dismiss-phrase'
    return 'close-editor'
  }
  if (key === ' ' && ghost && !ctrl && !meta && !alt) return 'dismiss-ghost-space'
  return 'native'
}
