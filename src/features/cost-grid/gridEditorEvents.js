// Text editors own their selection and clipboard, even when a grid range is selected.
export function isGridEditorTarget(target) {
  return Boolean(target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'))
}

export function cellEditorAction(event, multiline = false) {
  if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return null
  if (event.key === 'Escape') return 'cancel'
  if (event.key === 'Tab') return 'tab'
  if (event.key === 'Enter' && !(multiline && event.altKey)) return 'commit'
  // Arrows (including Shift/Ctrl combinations), Home/End and text shortcuts
  // deliberately fall through to the browser instead of moving between cells.
  return null
}
