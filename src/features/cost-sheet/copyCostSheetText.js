export async function copyCostSheetText(text, environment = {}) {
  const navigator = environment.navigator ?? globalThis.navigator
  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }

  const document = environment.document ?? globalThis.document
  if (!document?.body || typeof document.execCommand !== 'function') {
    throw new Error('Clipboard access is unavailable in this browser.')
  }
  const previousFocus = document.activeElement
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.readOnly = true
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '0'
  try {
    document.body.append(textarea)
    textarea.focus({ preventScroll: true })
    textarea.select()
    if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable in this browser.')
  } finally {
    textarea.remove()
    if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') previousFocus.focus({ preventScroll: true })
  }
}
