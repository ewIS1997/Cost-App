import { verifyRevisionAssetDigest, verifyRevisionAssets } from './costRevisionAssets.js'

export async function encodeCostRevisionAssets(records = []) {
  return Promise.all(records.map(async ({ blob, ...metadata }) => {
    if (!(blob instanceof Blob)) throw new Error(`Revision asset ${metadata.id} is missing.`)
    await verifyRevisionAssetDigest({ ...metadata, blob })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
    return { ...metadata, mimeType: blob.type, data: btoa(binary) }
  }))
}

export { verifyRevisionAssets }

export function decodeCostRevisionAssets(records = []) {
  if (!Array.isArray(records)) throw new Error('Revision assets must be an array.')
  return records.map((record) => {
    if (!record || typeof record.data !== 'string' || typeof record.id !== 'string') throw new Error('Revision asset backup is malformed.')
    let binary
    try { binary = atob(record.data) } catch { throw new Error(`Revision asset ${record.id} is not valid base64.`) }
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    const metadata = { ...record }
    const mimeType = metadata.mimeType
    delete metadata.data
    delete metadata.mimeType
    return { ...metadata, blob: new Blob([bytes], { type: mimeType || 'application/octet-stream' }) }
  })
}
