export async function encodeAttachmentForBackup(attachment) {
  const bytes = new Uint8Array(await attachment.blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  const metadata={...attachment}
  delete metadata.blob
  return { ...metadata, data: btoa(binary) }
}

export function decodeAttachmentFromBackup(attachment) {
  if (typeof attachment?.data !== 'string') throw new Error('Backup image data is missing.')
  let binary
  try { binary = atob(attachment.data) } catch { throw new Error('Backup image data is not valid base64.') }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  const metadata={...attachment}
  delete metadata.data
  return { ...metadata, blob: new Blob([bytes], { type: attachment.mimeType }) }
}

export async function encodeRfiImageForBackup(image) {
  const bytes = new Uint8Array(await image.blob.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  const metadata = { ...image }
  delete metadata.blob
  return { ...metadata, data: btoa(binary) }
}

export function decodeRfiImageFromBackup(image) {
  if (typeof image?.data !== 'string') throw new Error('RFI backup image data is missing.')
  let binary
  try { binary = atob(image.data) } catch { throw new Error('RFI backup image data is not valid base64.') }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  const metadata = { ...image }
  delete metadata.data
  return { ...metadata, blob: new Blob([bytes], { type: image.mimeType }) }
}

async function decodeImageDimensions(blob) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    try { return { width: bitmap.width, height: bitmap.height } } finally { bitmap.close() }
  }
  if (typeof Image === 'undefined') return null // Headless database tests have no browser image decoder.
  const url = URL.createObjectURL(blob)
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image()
      const timer = setTimeout(() => reject(new Error('Image decoding timed out.')), 10000)
      image.onload = () => { clearTimeout(timer); resolve({ width: image.naturalWidth, height: image.naturalHeight }) }
      image.onerror = () => { clearTimeout(timer); reject(new Error('Image could not be decoded.')) }
      image.src = url
    })
  } finally { URL.revokeObjectURL(url) }
}

export async function verifyRfiImageBlobs(images, decode = decodeImageDimensions) {
  for (const image of images) {
    let dimensions
    try { dimensions = await decode(image.blob) }
    catch { throw new Error(`RFI backup image ${image.id} could not be decoded.`) }
    if (dimensions && (dimensions.width !== image.width || dimensions.height !== image.height)) {
      throw new Error(`RFI backup image ${image.id} does not match its recorded dimensions.`)
    }
  }
}
