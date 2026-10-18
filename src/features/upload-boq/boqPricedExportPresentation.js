const EXPORT_STATUS_LABELS = Object.freeze({
  ready: 'Will update',
  unpriced: 'Not priced',
  conflict: 'Blocked',
  'missing-reference': 'Missing reference',
})

export const EXPORT_REVIEW_FILTERS = Object.freeze([
  { value: 'all', label: 'All statuses' },
  { value: 'ready', label: 'Will update' },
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

export function getExportOutcome(readyCount, total) {
  if (readyCount === 0) return {
    title: 'No items are ready to export yet',
    message: 'Items need valid pricing and safe mapped destinations before they can be included. Any unfinished or blocked item will keep its original workbook values.',
  }
  if (readyCount === total) return {
    title: `All ${total} ${total === 1 ? 'item is' : 'items are'} ready`,
    message: 'The mapped values will be updated in a copy of the original BOQ.',
  }
  const unchanged = total - readyCount
  return {
    title: 'Ready to download a partially priced BOQ',
    message: `${readyCount} of ${total} items will be updated. The remaining ${unchanged} ${unchanged === 1 ? 'item will' : 'items will'} keep their original workbook values.`,
  }
}

export function getDownloadActionLabel({ busy, loading, hasPlan, error, readyCount }) {
  if (busy) return 'Preparing download…'
  if (loading && !hasPlan) return 'Preparing preview…'
  if (!hasPlan && error) return 'Download unavailable'
  if (!hasPlan) return 'Preparing preview…'
  if (readyCount > 0) return `Download BOQ with ${readyCount} priced ${readyCount === 1 ? 'item' : 'items'}`
  return 'No items ready to download'
}
