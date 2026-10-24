const encoder = new TextEncoder()

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function writeXlsxZip(entries) {
  const centralParts = []
  const prepared = entries.map(({ path, data }) => ({ path, data, name: encoder.encode(path), checksum: crc32(data) }))
  const localSize = prepared.reduce((sum, entry) => sum + 30 + entry.name.length + entry.data.length, 0)
  let localOffset = 0
  const output = new Uint8Array(localSize + prepared.reduce((sum, entry) => sum + 46 + entry.name.length, 0) + 22)
  for (const { data, name, checksum } of prepared) {
    const localView = new DataView(output.buffer, localOffset, 30)
    localView.setUint32(0, 0x04034b50, true); localView.setUint16(4, 20, true); localView.setUint16(6, 0x0800, true)
    localView.setUint16(8, 0, true); localView.setUint32(14, checksum, true); localView.setUint32(18, data.length, true); localView.setUint32(22, data.length, true)
    localView.setUint16(26, name.length, true); output.set(name, localOffset + 30); output.set(data, localOffset + 30 + name.length)
    const central = new Uint8Array(46 + name.length)
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true); centralView.setUint16(4, 20, true); centralView.setUint16(6, 20, true)
    centralView.setUint16(8, 0x0800, true); centralView.setUint16(10, 0, true); centralView.setUint32(16, checksum, true)
    centralView.setUint32(20, data.length, true); centralView.setUint32(24, data.length, true); centralView.setUint16(28, name.length, true)
    centralView.setUint32(42, localOffset, true); central.set(name, 46); centralParts.push(central)
    localOffset += 30 + name.length + data.length
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22), endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true); endView.setUint16(8, entries.length, true); endView.setUint16(10, entries.length, true)
  endView.setUint32(12, centralSize, true); endView.setUint32(16, localOffset, true)
  let offset = localOffset
  for (const part of [...centralParts, end]) { output.set(part, offset); offset += part.length }
  return output.buffer
}
