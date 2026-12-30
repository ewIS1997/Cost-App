import { classifyClipboardPaste, parseClipboardText } from '../cost-grid/clipboard.js'

/** Use the existing Excel TSV parser, but reject incomplete quoted cells before parsing. */
export function readBoqEntryClipboard(clipboardData) {
  const paste = classifyClipboardPaste(clipboardData)
  if (paste.type !== 'text' || !paste.text) throw new Error('Paste Excel content cells, not an image or an empty clipboard.')
  let quoted = false
  let cellStart = true
  let closedQuote = false
  for (let index = 0; index < paste.text.length; index++) {
    const char = paste.text[index]
    if (quoted) {
      if (char === '"' && paste.text[index + 1] === '"') index++
      else if (char === '"') { quoted = false; closedQuote = true }
    } else if (char === '\t' || char === '\n' || char === '\r') {
      cellStart = true
      closedQuote = false
    } else if (char === '"' && cellStart) {
      quoted = true
      cellStart = false
    } else {
      if (closedQuote) throw new Error('The pasted Excel range has an invalid quoted cell. Copy the content cells again.')
      cellStart = false
    }
  }
  if (quoted) throw new Error('The pasted Excel range has an unfinished quoted cell. Copy the content cells again.')
  return parseClipboardText(paste.text)
}
