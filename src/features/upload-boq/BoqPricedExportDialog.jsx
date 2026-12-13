import { useEffect, useMemo, useState } from 'react'
import { Modal } from '../../components/Modal.jsx'
import { loadBoqExportSnapshot } from '../../database/boqRepository.js'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { displayPricingFactor, planBoqPricing } from './boqPricing.js'
import { buildBoqPricedWorkbook, haveSameBlobBytes, inspectBoqPricedExport, pricedBoqFilename } from './boqPricedExport.js'
import { EXPORT_REVIEW_FILTERS, filterExportReviewEntries, formatExportPriceForStatus, getDownloadActionLabel, getExportOutcome, getExportReviewRange, getExportStatusLabel } from './boqPricedExportPresentation.js'

const PREVIEW_LIMIT = 50
const OVERWRITE_PREVIEW_LIMIT = 4
const EMPTY_ENTRIES = Object.freeze([])
const FIELD_LABELS = Object.freeze({ rate: 'Rate', totalAmount: 'Amount', remark: 'Remark' })
const EXPORT_STATUS_CLASSES = new Set(['ready', 'unpriced', 'conflict', 'missing-reference'])

function snapshotKey(snapshot) {
  return JSON.stringify({ project: snapshot.project, sheets: snapshot.sheets, metadata: snapshot.metadata })
}

function saveFile(buffer, mimeType, fileName) {
  const blob = new Blob([buffer], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function getStatusClass(item) {
  return EXPORT_STATUS_CLASSES.has(item.exportStatus) ? item.exportStatus : 'other'
}

function getItemDetails(item) {
  const details = [...new Set([item.reason, ...(item.exportIssues ?? []), ...(item.overwriteWarnings ?? [])].filter(Boolean))]
  const remarkOnly = item.exportStatus === 'remark-only' || item.remarkReady
  const summary = item.exportStatus === 'ready' ? 'Mapped prices and any saved Report remark will be updated.' : remarkOnly ? 'Only the saved Report remark will be updated; original Rate and Amount remain unchanged.' : 'This item will remain unchanged in the downloaded workbook.'
  return [summary, ...details].join(' ')
}

function OverwriteWarning({ warnings }) {
  if (!warnings.length) return null
  const visible = warnings.slice(0, OVERWRITE_PREVIEW_LIMIT)
  const remaining = warnings.slice(OVERWRITE_PREVIEW_LIMIT)
  return <aside className="priced-boq-warning" aria-labelledby="priced-boq-overwrite-title">
    <div className="priced-boq-warning-icon" aria-hidden="true">!</div>
    <div className="priced-boq-warning-content">
      <h3 id="priced-boq-overwrite-title">Existing values will be replaced</h3>
      <p>Review these mapped cells before downloading:</p>
      <ul>{visible.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      {remaining.length > 0 && <details className="priced-boq-more-warnings">
        <summary>Show {remaining.length} more {remaining.length === 1 ? 'warning' : 'warnings'}</summary>
        <ul>{remaining.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      </details>}
    </div>
  </aside>
}

export function BoqPricedExportDialog({ projectId, sheetId, onClose }) {
  const [snapshot, setSnapshot] = useState(null)
  const [safePlan, setSafePlan] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [reviewFilter, setReviewFilter] = useState('all')
  const [reviewPage, setReviewPage] = useState(1)

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        await useWorkspaceStore.getState().guardNavigation()
        await useWorkspaceStore.getState().flushProject(projectId)
        const result = await loadBoqExportSnapshot(projectId, sheetId)
        const plan = planBoqPricing(result)
        const checked = await inspectBoqPricedExport(result.blob, result.metadata, plan)
        if (active) { setSnapshot(result); setSafePlan(checked) }
      } catch (cause) { if (active) setError(cause.message) }
      finally { if (active) setLoading(false) }
    })()
    return () => { active = false }
  }, [projectId, sheetId])

  const pricing = useMemo(() => snapshot ? planBoqPricing(snapshot) : null, [snapshot])
  const priceFormatter = useMemo(() => new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), [])
  const entries = safePlan?.entries ?? EMPTY_ENTRIES
  const total = entries.length
  const filteredEntries = useMemo(() => filterExportReviewEntries(entries, reviewFilter), [entries, reviewFilter])
  const reviewRange = getExportReviewRange(reviewPage, PREVIEW_LIMIT, filteredEntries.length)
  const reviewEntries = filteredEntries.slice((reviewPage - 1) * PREVIEW_LIMIT, reviewPage * PREVIEW_LIMIT)
  const readyCount = safePlan?.readyCount ?? 0
  const remarkCount = safePlan?.remarkCount ?? 0
  const unpricedCount = entries.filter((item) => item.status === 'unpriced').length
  const outcome = safePlan ? getExportOutcome(readyCount, total, safePlan.remarkOnlyCount ?? 0) : null
  const canDownload = Boolean(snapshot && safePlan?.targetCount > 0 && !busy && !loading)

  async function download() {
    if (!snapshot || !safePlan?.targetCount || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      await useWorkspaceStore.getState().guardNavigation()
      await useWorkspaceStore.getState().flushProject(projectId)
      const latest = await loadBoqExportSnapshot(projectId, sheetId)
      if (snapshotKey(latest) !== snapshotKey(snapshot) || !await haveSameBlobBytes(latest.blob, snapshot.blob)) {
        const freshPricing = planBoqPricing(latest)
        const freshSafePlan = await inspectBoqPricedExport(latest.blob, latest.metadata, freshPricing)
        setSnapshot(latest); setSafePlan(freshSafePlan)
        setReviewPage(1)
        setNotice('Project or pricing changed since this preview. Review the refreshed results and confirm again.')
        return
      }
      const result = await buildBoqPricedWorkbook(latest.blob, latest.metadata, planBoqPricing(latest))
      saveFile(result.buffer, result.mimeType, pricedBoqFilename(latest.metadata.fileName))
      onClose()
    } catch (cause) { setError(cause.message) }
    finally { setBusy(false) }
  }

  const actionLabel = getDownloadActionLabel({ busy, loading, hasPlan: Boolean(safePlan), error, readyCount, remarkCount: safePlan?.remarkOnlyCount ?? 0 })

  return <Modal title="Download Priced BOQ" onClose={onClose} size="wide">
    <div className="modal-body priced-boq-export">
      {loading && <p className="priced-boq-message" role="status">Preparing a current pricing preview…</p>}
      {error && <p className="priced-boq-error" role="alert">{error}</p>}
      {notice && <p className="priced-boq-notice" role="status">{notice}</p>}

      {safePlan && pricing && snapshot && <>
        <section className={`priced-boq-outcome${safePlan.targetCount === 0 ? ' is-empty' : ''}`} aria-labelledby="priced-boq-outcome-title">
          <span className="priced-boq-outcome-mark" aria-hidden="true">{readyCount > 0 ? '✓' : 'i'}</span>
          <div>
            <h3 id="priced-boq-outcome-title" aria-live="polite">{outcome.title}</h3>
            <p>{outcome.message}</p>
          </div>
        </section>

        <section className="priced-boq-summary" aria-label="Export summary">
          <div className="priced-boq-stat is-ready"><span>Priced updates</span><strong>{readyCount}</strong></div>
          <div className="priced-boq-stat"><span>Remark updates</span><strong>{remarkCount}</strong></div>
          <div className="priced-boq-stat"><span>Unpriced</span><strong>{unpricedCount}</strong></div>
          <div className="priced-boq-stat is-blocked"><span>Conflicts</span><strong>{safePlan.conflictCount}</strong></div>
          <div className="priced-boq-stat"><span>Missing</span><strong>{safePlan.missingReferenceCount}</strong></div>
        </section>

        <OverwriteWarning warnings={safePlan.overwrites} />

        {safePlan.unmapped.length > 0 && <p className="priced-boq-unmapped">
          <strong>Unmapped fields will not be changed:</strong> {safePlan.unmapped.map((field) => FIELD_LABELS[field] ?? field).join(', ')}.
        </p>}

        <p className="priced-boq-assurance">Safe mapped prices are updated only for priced items. Nonempty Report remarks may also update for unpriced items; their original Rate and Amount remain unchanged. The saved original BOQ is not modified.</p>

        <details className="priced-boq-workbook-details">
          <summary>What happens to my workbook?</summary>
          <p>The download is made from a copy of the original workbook. Existing formatting is retained. Safe mapped prices are changed for priced items, and nonempty saved Report remarks may be written for priced or unpriced items. Unpriced Rate and Amount cells are preserved. Any literal values to be replaced are listed above. Formulas are not recalculated, so cached results elsewhere may remain unchanged. Protected worksheets or unsafe or unsupported workbook structures can prevent export.</p>
        </details>

        <details className="priced-boq-pricing-details">
          <summary>Pricing details</summary>
           <p><strong>Pricing Factor:</strong> {displayPricingFactor(pricing.pricingFactor)}</p>
          <p>When resource rows for an item have different BOQ quantities, Unit Cost is calculated as the sum of the resource row total costs divided by the largest resource BOQ quantity. The exported Amount uses the original BOQ quantity.</p>
          <p>{pricing.roundingPolicy}</p>
        </details>

        <section className="priced-boq-review" aria-labelledby="priced-boq-review-title">
          <div className="priced-boq-review-heading">
            <h3 id="priced-boq-review-title">Review source items</h3>
            <span>{reviewRange.start ? `Showing ${reviewRange.start}–${reviewRange.end} of ${filteredEntries.length} filtered · ${total} total` : `0 of ${filteredEntries.length} filtered · ${total} total`}</span>
          </div>
          <div className="priced-boq-review-controls">
            <label>Status <select value={reviewFilter} onChange={(event) => { setReviewFilter(event.target.value); setReviewPage(1) }}>{EXPORT_REVIEW_FILTERS.map((filter) => <option key={filter.value} value={filter.value}>{filter.label}</option>)}</select></label>
            <button type="button" className="secondary-button" disabled={reviewPage <= 1} onClick={() => setReviewPage((page) => Math.max(1, page - 1))}>Previous</button>
            <span>Page {Math.min(reviewPage, reviewRange.pages)} of {reviewRange.pages}</span>
            <button type="button" className="secondary-button" disabled={reviewPage >= reviewRange.pages} onClick={() => setReviewPage((page) => Math.min(reviewRange.pages, page + 1))}>Next</button>
          </div>
          <div className="priced-boq-table-scroll" tabIndex="0" role="region" aria-label="Source item export review table; scroll horizontally to see all columns">
            <table className="data-table priced-boq-table">
              <thead><tr><th scope="col">Excel row</th><th scope="col">BOQ code</th><th scope="col">Status</th><th scope="col">Selling unit</th><th scope="col">Selling total</th><th scope="col">Reason / warning</th></tr></thead>
              <tbody>{reviewEntries.map((item) => <tr key={item.sourceItemId}>
                <td>{snapshot.metadata.selectedSheetName}!{item.excelRow}</td>
                <td>{item.originalCode || '—'}</td>
                <td><span className={`priced-boq-status is-${getStatusClass(item)}`}>{getExportStatusLabel(item.exportStatus)}</span></td>
                <td className="priced-boq-number">{formatExportPriceForStatus(item.exportStatus, item.sellingUnitPrice, priceFormatter)}</td>
                <td className="priced-boq-number">{formatExportPriceForStatus(item.exportStatus, item.sellingTotalAmount, priceFormatter)}</td>
                <td>{getItemDetails(item)}</td>
              </tr>)}</tbody>
            </table>
            {!reviewEntries.length && <p className="priced-boq-message">No source items match this status.</p>}
          </div>
        </section>
      </>}
    </div>
    <footer className="modal-actions priced-boq-actions">
      <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
      <button type="button" className="primary-button" onClick={download} disabled={!canDownload}>{actionLabel}</button>
    </footer>
  </Modal>
}
