import test from 'node:test'
import assert from 'node:assert/strict'
import { filterExportReviewEntries, formatExportPrice, formatExportPriceForStatus, getDownloadActionLabel, getExportOutcome, getExportReviewRange, getExportStatusLabel } from './boqPricedExportPresentation.js'

test('action copy distinguishes loading, unavailable, no-ready, partial, and busy states', () => {
  assert.equal(getDownloadActionLabel({ busy: false, loading: true, hasPlan: false, error: '', readyCount: 0 }), 'Preparing preview…')
  assert.equal(getDownloadActionLabel({ busy: false, loading: false, hasPlan: false, error: 'failed', readyCount: 0 }), 'Download unavailable')
  assert.equal(getDownloadActionLabel({ busy: false, loading: false, hasPlan: true, error: '', readyCount: 0 }), 'No items ready to download')
  assert.equal(getDownloadActionLabel({ busy: false, loading: false, hasPlan: true, error: '', readyCount: 0, remarkCount: 2 }), 'Download BOQ with 2 remarks')
  assert.equal(getDownloadActionLabel({ busy: false, loading: false, hasPlan: true, error: '', readyCount: 1 }), 'Download BOQ with 1 priced item')
  assert.equal(getDownloadActionLabel({ busy: false, loading: false, hasPlan: true, error: '', readyCount: 3 }), 'Download BOQ with 3 priced items')
  assert.equal(getDownloadActionLabel({ busy: true, loading: false, hasPlan: true, error: '', readyCount: 1 }), 'Preparing download…')
})

test('remarks-only outcome explains that original prices remain unchanged', () => {
  assert.deepEqual(getExportOutcome(0, 4, 2), {
    title: 'Ready to download Report remarks',
    message: '2 items have a safe Report remark to export. Original Rate and Amount values will remain unchanged.',
  })
})

test('outcome explains partial items remain untouched and does not promise specific unmapped fields', () => {
  assert.deepEqual(getExportOutcome(1, 8), {
    title: 'Ready to download a partially priced BOQ',
    message: '1 of 8 items will be updated. The remaining 7 items will keep their original workbook values.',
  })
  assert.match(getExportOutcome(2, 2).message, /mapped values/)
  assert.doesNotMatch(getExportOutcome(2, 2).message, /Remark/)
})

test('status labels come from export eligibility, and prices can be formatted by caller locale', () => {
  assert.equal(getExportStatusLabel('conflict'), 'Blocked')
  assert.equal(getExportStatusLabel('ready'), 'Will update')
  assert.equal(getExportStatusLabel('unpriced'), 'Not priced')
  assert.equal(getExportStatusLabel('missing-reference'), 'Missing reference')
  assert.equal(getExportStatusLabel('unknown'), 'Not included')
  const formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  assert.equal(formatExportPrice(6892307.69, formatter), '6,892,307.69')
  assert.equal(formatExportPrice(null, formatter), '—')
  assert.equal(formatExportPriceForStatus('ready', 6892307.69, formatter), '6,892,307.69')
  assert.equal(formatExportPriceForStatus('conflict', 6892307.69, formatter), '—')
})

test('export review filtering and paging retain later conflicts and report empty ranges', () => {
  const entries = Array.from({ length: 60 }, (_, index) => ({ sourceItemId: String(index), exportStatus: index === 50 ? 'conflict' : 'ready' }))
  const blocked = filterExportReviewEntries(entries, 'conflict')
  assert.equal(blocked.length, 1)
  assert.equal(blocked[0].sourceItemId, '50')
  assert.deepEqual(getExportReviewRange(2, 50, entries.length), { start: 51, end: 60, pages: 2 })
  assert.deepEqual(getExportReviewRange(1, 50, 0), { start: 0, end: 0, pages: 1 })
  assert.equal(filterExportReviewEntries(entries, 'all'), entries)
})
