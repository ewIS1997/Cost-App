import { extractRfiCellPlainText } from '../../domain/rfiDocument.js'

// Only intercept copy at a caret. A text or image selection belongs to the editor.
export function copyWholeRfiCell(event, cell, selectionEmpty) {
  if (!selectionEmpty || !event.clipboardData || cell.blocks?.some((block) => block.type === 'image')) return false
  event.clipboardData.setData('text/plain', extractRfiCellPlainText(cell))
  event.preventDefault()
  return true
}

const escapeHtml = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const richTextHtml = (doc) => (doc?.content ?? []).map((paragraph) => `<p>${escapeHtml((paragraph.content ?? []).map((node) => node.text ?? '').join('')).replaceAll('\n', '<br>')}</p>`).join('')

export async function rfiCellClipboardHtml(cell, resolveImage, imageToDataUrl) {
  const parts = []
  for (const block of cell.blocks ?? []) {
    if (block.type === 'text') parts.push(richTextHtml(block.richText))
    if (block.type === 'table') parts.push(`<table><tbody>${block.rows.map((row) => `<tr>${row.map((value) => `<td>${richTextHtml(value)}</td>`).join('')}</tr>`).join('')}</tbody></table>`)
    if (block.type === 'image') {
      const record = await resolveImage(block.imageId)
      if (!record?.blob) throw new Error('A supporting image could not be copied.')
      parts.push(`<p><img src="${await imageToDataUrl(record.blob)}" alt="RFI supporting image"></p>`)
    }
  }
  return `<div>${parts.join('')}</div>`
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('A supporting image could not be copied.'))
    reader.readAsDataURL(blob)
  })
}

async function pngImage(blob) {
  if (blob.type === 'image/png') return blob
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width; canvas.height = bitmap.height
    canvas.getContext('2d').drawImage(bitmap, 0, 0)
    return await new Promise((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error('A supporting image could not be copied.')), 'image/png'))
  } finally { bitmap.close?.() }
}

export function writeRfiCellClipboard(cell, resolveImage) {
  const text = extractRfiCellPlainText(cell)
  const images = (cell.blocks ?? []).filter((block) => block.type === 'image')
  if (!images.length) return navigator.clipboard.writeText(text)
  if (!globalThis.ClipboardItem || !navigator.clipboard?.write) return Promise.reject(new Error('This browser cannot copy images to the clipboard.'))

  // Call write during the user gesture; the clipboard accepts promises while
  // the image blobs and HTML are being prepared asynchronously.
  const firstImage = Promise.resolve().then(() => resolveImage(images[0].imageId)).then((record) => {
    if (!record?.blob) throw new Error('A supporting image could not be copied.')
    return pngImage(record.blob)
  })
  const html = rfiCellClipboardHtml(cell, resolveImage, blobToDataUrl)
  return navigator.clipboard.write([new ClipboardItem({
    'text/plain': new Blob([text], { type: 'text/plain' }),
    'text/html': html.then((value) => new Blob([value], { type: 'text/html' })),
    'image/png': firstImage,
  })])
}
