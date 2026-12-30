import { normalizeBoqCode, parseNumeric } from '../../domain/normalization.js'
import { getProjectionValue } from '../../domain/projection.js'

export function addCellRange(base, rows, columns, bounds, toggle = false) {
  const result = new Map(base)
  if (!bounds) return result
  for (let i = bounds.top; i <= bounds.bottom; i++) {
    const id = rows[i].id
    const keys = new Set(result.get(id))
    for (let j = bounds.left; j <= bounds.right; j++) {
      const key = columns[j].key
      if (toggle && keys.has(key)) keys.delete(key)
      else keys.add(key)
    }
    if (keys.size) result.set(id, keys)
    else result.delete(id)
  }
  return result
}

export function selectionSummary(selectedRowIds, selectionBounds, rowModel, columns, cells = null) {
  if (selectedRowIds.length) return { kind: 'rows', rowCount: selectedRowIds.length }
  if (!selectionBounds && !cells) return null
  const bounds = selectionBounds ?? { top: 0, bottom: rowModel.length - 1, left: 0, right: columns.length - 1 }
  let cellCount = 0
  let count = 0
  let numericCount = 0
  let sum = 0
  for (let rowIndex = bounds.top; rowIndex <= bounds.bottom; rowIndex++) {
    const keys = cells?.get(rowModel[rowIndex]?.id)
    if (cells && !keys) continue
    const row = rowModel[rowIndex]?.original
    if (!row) continue
    for (let columnIndex = bounds.left; columnIndex <= bounds.right; columnIndex++) {
      if (keys && !keys.has(columns[columnIndex].key)) continue
      cellCount++
      const value = getProjectionValue(row, columns[columnIndex].key)
      if (value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '')) count++
      const parsed = parseNumeric(value)
      if (!parsed.error && parsed.value !== null) { sum += parsed.value; numericCount++ }
    }
  }
  if (cellCount <= 1) return null
  return { kind: 'cells', count, numericCount, sum, average: numericCount ? sum / numericCount : null }
}

export function lastVisibleIndexByCode(visibleRows) {
  const result = new Map()
  visibleRows.forEach((row, index) => {
    const code = normalizeBoqCode(row.boqCode)
    if (code) result.set(code, index)
  })
  return result
}

export function imageAttachmentsByCode(imageAttachments) {
  const result = new Map()
  for (const attachment of imageAttachments) {
    const group = result.get(attachment.boqCode) ?? []
    group.push(attachment)
    result.set(attachment.boqCode, group)
  }
  return result
}

export function boqItemHeaders(visibleRows, sheetData) {
  const quantities = new Map()
  const keyFor = (row, code) => row.sourceItemId ? `import:${row.sourceItemId}` : `legacy:${code}`
  for (const row of sheetData.rows) {
    const code = normalizeBoqCode(row.boqCode)
    if ((!code && !row.sourceItemId) || !Number.isFinite(row.boqQty)) continue
    const key = keyFor(row, code)
    quantities.set(key, Math.max(quantities.get(key) ?? -Infinity, row.boqQty))
  }
  const result = new Map()
  let previousKey = null
  for (const row of visibleRows) {
    const code = normalizeBoqCode(row.boqCode)
    if (!code && !row.sourceItemId) { previousKey = null; continue }
    const key = keyFor(row, code)
    if (key !== previousKey) result.set(row.id, {
      code,
      description: row.sourceItemId ? sheetData.reportItemText?.[row.sourceItemId]?.description ?? '' : sheetData.reportDescriptions?.[code] ?? '',
      quantity: quantities.get(key) ?? null,
      unit: row.sourceItemId ? sheetData.reportItemText?.[row.sourceItemId]?.unit ?? '' : '',
      sourceItemId: row.sourceItemId ?? null,
    })
    previousKey = key
  }
  return result
}

export function rowLayoutSignatures(visibleRows, showImages, lastVisibleIndexes, attachmentsByCode, headers = null) {
  const signatures = new Map()
  visibleRows.forEach((row, index) => {
    const code = normalizeBoqCode(row.boqCode)
    const galleryCount = showImages && lastVisibleIndexes.get(code) === index
      ? attachmentsByCode.get(code)?.length ?? 0
      : 0
    signatures.set(row.id, JSON.stringify([row.resource ?? '', row.remark ?? '', galleryCount, headers?.get(row.id) ?? null]))
  })
  return signatures
}

export function visibleBoqGroups(visibleRows) {
  const groups = new Map()
  let previousKey = null
  let groupIndex = -1
  visibleRows.forEach((row) => {
    const code = normalizeBoqCode(row.boqCode)
    if (!code && !row.sourceItemId) { previousKey = null; return }
    const key = row.sourceItemId ? `import:${row.sourceItemId}` : `legacy:${code}`
    const startsGroup = key !== previousKey
    if (startsGroup) groupIndex += 1
    groups.set(row.id, { tone: groupIndex % 2 === 0 ? 'a' : 'b', startsGroup })
    previousKey = key
  })
  return groups
}
