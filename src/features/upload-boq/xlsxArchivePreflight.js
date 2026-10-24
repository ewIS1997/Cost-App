import { SaxesParser } from 'saxes'

export const XLSX_ARCHIVE_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxTotalUncompressedBytes: 32 * 1024 * 1024,
  maxWorksheetUncompressedBytes: 16 * 1024 * 1024,
  maxWorkbookXmlUncompressedBytes: 16 * 1024 * 1024,
  maxDefinedNames: 5000,
})

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const EOCD_MIN_LENGTH = 22
const MAX_ZIP_COMMENT_LENGTH = 0xffff
const ZIP64_SENTINEL_16 = 0xffff
const ZIP64_SENTINEL_32 = 0xffffffff
const WORKSHEET_ENTRY = /^xl\/worksheets\/[^/]+\.xml$/i
const WORKBOOK_ENTRY = 'xl/workbook.xml'

function rejectArchive(reason, code = 'UNSAFE_ARCHIVE') {
  throw Object.assign(new Error(`This workbook cannot be checked safely: ${reason}`), { code })
}

function findEndRecord(bytes, view) {
  const earliestOffset = Math.max(0, bytes.byteLength - EOCD_MIN_LENGTH - MAX_ZIP_COMMENT_LENGTH)
  for (let offset = bytes.byteLength - EOCD_MIN_LENGTH; offset >= earliestOffset; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) continue
    const commentLength = view.getUint16(offset + 20, true)
    if (offset + EOCD_MIN_LENGTH + commentLength === bytes.byteLength) return offset
  }
  rejectArchive('the ZIP directory is missing or malformed.')
}

function assertEntryBounds(view, entry, centralDirectoryOffset) {
  const localOffset = entry.localHeaderOffset
  if (localOffset + 30 > centralDirectoryOffset || view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
    rejectArchive('an entry has an invalid local header.')
  }
  const localNameLength = view.getUint16(localOffset + 26, true)
  const localExtraLength = view.getUint16(localOffset + 28, true)
  const payloadOffset = localOffset + 30 + localNameLength + localExtraLength
  if (payloadOffset + entry.compressedSize > centralDirectoryOffset) rejectArchive('an entry extends beyond the ZIP data area.')
  if ((view.getUint16(localOffset + 6, true) & 0x41) !== 0) rejectArchive('encrypted workbook entries are not supported.')
  if (view.getUint16(localOffset + 8, true) !== entry.compressionMethod) rejectArchive('an entry has inconsistent compression metadata.')
}

export function preflightXlsxArchive(buffer, limits = XLSX_ARCHIVE_LIMITS) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < EOCD_MIN_LENGTH) rejectArchive('the file is not a valid XLSX ZIP archive.')
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const eocdOffset = findEndRecord(bytes, view)
  if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === ZIP64_LOCATOR_SIGNATURE) {
    rejectArchive('ZIP64 workbooks are not supported by the safe upload checker.')
  }
  const diskNumber = view.getUint16(eocdOffset + 4, true)
  const centralDisk = view.getUint16(eocdOffset + 6, true)
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true)
  const entryCount = view.getUint16(eocdOffset + 10, true)
  const centralDirectorySize = view.getUint32(eocdOffset + 12, true)
  const centralDirectoryOffset = view.getUint32(eocdOffset + 16, true)

  if (entryCount === ZIP64_SENTINEL_16 || centralDirectorySize === ZIP64_SENTINEL_32 || centralDirectoryOffset === ZIP64_SENTINEL_32) {
    rejectArchive('ZIP64 workbooks are not supported by the safe upload checker.')
  }
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount) rejectArchive('multi-disk ZIP archives are not supported.')
  if (entryCount > limits.maxEntries) rejectArchive(`the archive contains more than ${limits.maxEntries.toLocaleString()} entries.`)
  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize
  if (centralDirectoryOffset > eocdOffset || centralDirectoryEnd > eocdOffset) rejectArchive('the ZIP directory points outside the file.')

  let totalUncompressedBytes = 0
  let workbookXml
  const entries = []
  let offset = centralDirectoryOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > centralDirectoryEnd || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) rejectArchive('the ZIP directory contains an invalid entry.')
    const flags = view.getUint16(offset + 8, true)
    const compressionMethod = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const uncompressedSize = view.getUint32(offset + 24, true)
    const fileNameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const diskStart = view.getUint16(offset + 34, true)
    const localHeaderOffset = view.getUint32(offset + 42, true)
    const entryEnd = offset + 46 + fileNameLength + extraLength + commentLength
    if (entryEnd > centralDirectoryEnd) rejectArchive('a ZIP directory entry is truncated.')
    if (diskStart !== 0 || compressedSize === ZIP64_SENTINEL_32 || uncompressedSize === ZIP64_SENTINEL_32 || localHeaderOffset === ZIP64_SENTINEL_32) {
      rejectArchive('ZIP64 or multi-disk entries are not supported.')
    }
    if ((flags & 0x41) !== 0) rejectArchive('encrypted workbook entries are not supported.')
    if (compressionMethod !== 0 && compressionMethod !== 8) rejectArchive('the archive uses an unsupported compression method.')

    const fileNameBytes = bytes.subarray(offset + 46, offset + 46 + fileNameLength)
    const fileName = new TextDecoder('utf-8', { fatal: true }).decode(fileNameBytes)
    const entry = { compressedSize, uncompressedSize, compressionMethod, localHeaderOffset }
    assertEntryBounds(view, entry, centralDirectoryOffset)
    const localOffset = localHeaderOffset
    const payloadOffset = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true)
    const archiveEntry = { path: fileName, compressedOffset: payloadOffset, compressedSize, uncompressedSize, compressionMethod }
    entries.push(archiveEntry)
    if (fileName === WORKBOOK_ENTRY) {
      if (workbookXml) rejectArchive('the archive contains duplicate workbook metadata.')
      if (uncompressedSize > limits.maxWorkbookXmlUncompressedBytes) {
        rejectArchive(`workbook metadata exceeds the ${Math.round(limits.maxWorkbookXmlUncompressedBytes / (1024 * 1024))} MiB safe inspection limit.`)
      }
      workbookXml = archiveEntry
    }

    totalUncompressedBytes += uncompressedSize
    if (!Number.isSafeInteger(totalUncompressedBytes) || totalUncompressedBytes > limits.maxTotalUncompressedBytes) {
      rejectArchive(`the workbook expands beyond the ${Math.round(limits.maxTotalUncompressedBytes / (1024 * 1024))} MiB safe upload limit.`)
    }
    if (WORKSHEET_ENTRY.test(fileName) && uncompressedSize > limits.maxWorksheetUncompressedBytes) {
      rejectArchive(`a worksheet exceeds the ${Math.round(limits.maxWorksheetUncompressedBytes / (1024 * 1024))} MiB safe preview limit.`)
    }

    let extraOffset = offset + 46 + fileNameLength
    const extraEnd = extraOffset + extraLength
    while (extraOffset + 4 <= extraEnd) {
      const extraId = view.getUint16(extraOffset, true)
      const extraSize = view.getUint16(extraOffset + 2, true)
      if (extraOffset + 4 + extraSize > extraEnd) rejectArchive('a ZIP extra field is malformed.')
      if (extraId === 0x0001) rejectArchive('ZIP64 workbooks are not supported by the safe upload checker.')
      extraOffset += 4 + extraSize
    }
    if (extraOffset !== extraEnd) rejectArchive('a ZIP extra field is malformed.')
    offset = entryEnd
  }
  if (offset !== centralDirectoryEnd) rejectArchive('the ZIP directory has an unexpected size.')
  return { entryCount, totalUncompressedBytes, workbookXml, entries }
}

export async function preflightXlsxDefinedNames(buffer, workbookXml, limits = XLSX_ARCHIVE_LIMITS, { allowExcess = false } = {}) {
  if (!workbookXml) rejectArchive('the archive does not contain xl/workbook.xml.')
  const compressed = new Uint8Array(buffer, workbookXml.compressedOffset, workbookXml.compressedSize)
  let stream
  if (workbookXml.compressionMethod === 0) {
    stream = new Blob([compressed]).stream()
  } else if (workbookXml.compressionMethod === 8 && typeof DecompressionStream === 'function') {
    stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  } else {
    rejectArchive('workbook metadata uses a compression method that cannot be inspected safely in this browser.')
  }

  const reader = stream.getReader()
  const parser = new SaxesParser()
  let definedNameCount = 0
  let actualUncompressedBytes = 0
  let parseError = null
  const decoder = new TextDecoder('utf-8', { fatal: true })
  parser.on('error', (error) => { parseError = error })
  parser.on('opentag', (tag) => {
    const localName = tag.name.split(':').at(-1)
    if (localName === 'definedName') definedNameCount += 1
  })

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      actualUncompressedBytes += value.byteLength
      if (actualUncompressedBytes > limits.maxWorkbookXmlUncompressedBytes || actualUncompressedBytes > workbookXml.uncompressedSize) {
        rejectArchive('workbook metadata expands beyond its declared safe size.')
      }
      parser.write(decoder.decode(value, { stream: true }))
      if (parseError) rejectArchive('workbook metadata XML is malformed.')
      if (!allowExcess && definedNameCount > limits.maxDefinedNames) {
        rejectArchive(`the workbook contains more than ${limits.maxDefinedNames.toLocaleString()} Excel defined names.`, 'TOO_MANY_DEFINED_NAMES')
      }
    }
    parser.write(decoder.decode())
    parser.close()
    if (parseError) rejectArchive('workbook metadata XML is malformed.')
    if (actualUncompressedBytes !== workbookXml.uncompressedSize) rejectArchive('workbook metadata size does not match its ZIP directory entry.')
    return { definedNameCount, actualUncompressedBytes }
  } catch (error) {
    try { await reader.cancel(error) } catch { /* reader may already be closed */ }
    if (error instanceof TypeError || error instanceof SyntaxError) rejectArchive('workbook metadata could not be decoded safely.')
    throw error
  } finally {
    reader.releaseLock()
  }
}

export async function readXlsxEntry(buffer, entry, maxUncompressedBytes) {
  if (!entry) rejectArchive('a required workbook part is missing.')
  if (entry.uncompressedSize > maxUncompressedBytes) rejectArchive('a workbook part exceeds its safe preview limit.')
  const compressed = new Uint8Array(buffer, entry.compressedOffset, entry.compressedSize)
  let stream
  if (entry.compressionMethod === 0) stream = new Blob([compressed]).stream()
  else if (entry.compressionMethod === 8 && typeof DecompressionStream === 'function') {
    stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  } else rejectArchive('a workbook part uses a compression method unavailable for safe preview.')

  const reader = stream.getReader()
  const chunks = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxUncompressedBytes || totalBytes > entry.uncompressedSize) rejectArchive('a workbook part expands beyond its safe declared size.')
      chunks.push(value)
    }
    if (totalBytes !== entry.uncompressedSize) rejectArchive('a workbook part size does not match its ZIP directory entry.')
    const result = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength }
    return result
  } catch (error) {
    try { await reader.cancel(error) } catch { /* reader may already be closed */ }
    throw error
  } finally {
    reader.releaseLock()
  }
}

export function xlsxPreflightUserMessage(error) {
  const detail = error instanceof Error ? error.message : 'the archive metadata is invalid.'
  return `${detail} Create a new workbook containing only the required BOQ worksheet(s) and data, then try again. Your original file is unchanged.`
}
