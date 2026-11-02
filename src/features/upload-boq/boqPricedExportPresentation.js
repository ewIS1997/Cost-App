const EXPORT_STATUS_LABELS = Object.freeze({
  ready: 'Will update',
  'remark-only': 'Remark only',
  unpriced: 'Not priced',
  conflict: 'Blocked',
  'missing-reference': 'Missing reference',
})

export const EXPORT_REVIEW_FILTERS = Object.freeze([
  { value: 'all', label: 'All statuses' },
  { value: 'ready', label: 'Will update' },
  { value: 'remark-only', label: 'Remark only' },
  { value: 'unpriced', label: 'Not priced' },
  { value: 'conflict', label: 'Blocked' },
  { value: 'missing-reference', label: 'Missing reference' },
])

export function filterExportReviewEntries(entries, status) {
  return status === 'all' ? entries : entries.filter((entry) => entry.exportStatus === status)
}

export function getExportReviewRange(page, pageSize, count) {
  const start = count ? (page - 1) * pageSize + 1 : 0
  return { start, end: Math.min(page * pageSize, count), pages: Math.max(1, Math.ceil(count / pageSize)) }
}

export function getExportStatusLabel(status) {
  return EXPORT_STATUS_LABELS[status] ?? 'Not included'
}

export function formatExportPrice(value, formatter) {
  return typeof value === 'number' && Number.isFinite(value) ? formatter.format(value) : '—'
}

export function formatExportPriceForStatus(status, value, formatter) {
  return status === 'ready' ? formatExportPrice(value, formatter) : '—'
}

export function getExportOutcome(readyCount, total, remarkCount = 0) {
  if (readyCount === 0 && remarkCount > 0) return {
    title: 'Ready to download Report remarks',
    message: `${remarkCount} ${remarkCount === 1 ? 'item has' : 'items have'} a safe Report remark to export. Original Rate and Amount values will remain unchanged.`,
  }
  if (readyCount === 0) return {
    title: 'No safe updates are ready',
    message: 'Items need valid pricing or a nonempty Report remark, plus safe mapped destinations, before they can be included.',
  }
  if (readyCount === total && remarkCount === 0) return {
    title: `All ${total} ${total === 1 ? 'item is' : 'items are'} ready`,
    message: 'The mapped values will be updated in a copy of the original BOQ.',
  }
  const unchanged = total - readyCount
  if (remarkCount > 0) return {
    title: 'Ready to download a partially priced BOQ',
    message: `${readyCount} ${readyCount === 1 ? 'priced item' : 'priced items'} will have mapped prices updated; ${remarkCount} ${remarkCount === 1 ? 'additional item has' : 'additional items have'} a Report remark to export. Other original values remain unchanged.`,
  }
  return {
    title: 'Ready to download a partially priced BOQ',
    message: `${readyCount} of ${total} items will be updated. The remaining ${unchanged} ${unchanged === 1 ? 'item will' : 'items will'} keep their original workbook values.`,
  }
}

export function getDownloadActionLabel({ busy, loading, hasPlan, error, readyCount, remarkCount = 0 }) {
  if (busy) return 'Preparing download…'
  if (loading && !hasPlan) return 'Preparing preview…'
  if (!hasPlan && error) return 'Download unavailable'
  if (!hasPlan) return 'Preparing preview…'
  if (readyCount > 0) return `Download BOQ with ${readyCount} priced ${readyCount === 1 ? 'item' : 'items'}`
  if (remarkCount > 0) return `Download BOQ with ${remarkCount} ${remarkCount === 1 ? 'remark' : 'remarks'}`
  return 'No items ready to download'
}
