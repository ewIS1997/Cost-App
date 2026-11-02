const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/

export function isSha256Digest(value) {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value)
}

export async function getBlobSha256(blob) {
  if (!(blob instanceof Blob)) throw new Error('Cannot calculate a revision asset digest without a Blob.')
  if (!globalThis.crypto?.subtle) throw new Error('SHA-256 is unavailable in this browser; revision assets cannot be compared safely.')
  const digest = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function verifyRevisionAssetDigest(asset) {
  if (!(asset?.blob instanceof Blob)) throw new Error(`Revision asset ${asset?.id ?? 'unknown'} is missing its file data.`)
  if (asset.sha256 !== undefined && !isSha256Digest(asset.sha256)) {
    throw new Error(`Revision asset ${asset.id} has an invalid SHA-256 digest.`)
  }
  const actualDigest = await getBlobSha256(asset.blob)
  if (asset.sha256 !== undefined && asset.sha256 !== actualDigest) {
    throw new Error(`Revision asset ${asset.id} failed its SHA-256 integrity check.`)
  }
  return actualDigest
}

export async function verifyRevisionAssets(records = []) {
  await Promise.all(records.map(verifyRevisionAssetDigest))
}
