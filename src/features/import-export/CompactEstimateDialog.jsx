import { useState } from 'react'
import { Modal } from '../../components/Modal.jsx'
import { boqSummaryItemKey, UNCATEGORIZED } from '../../domain/boqCategories.js'
import { categorySections, loadSourceCategories } from './compactCategories.js'
import { horizontalCostModel } from './horizontalCostExportModel.js'
import { exportCompactEstimate } from './compactEstimate.js'

export async function prepareCompactPreview(project, sheets) {
  const sources = await loadSourceCategories(project, sheets)
  const { items, pricing } = horizontalCostModel(project, sheets)
  const sections = categorySections(project, items, sources)
  return { project, sheets, sources, sections, issues: pricing.issues }
}

const itemId = item => boqSummaryItemKey({ ...item, boqCode: item.code })

export function CompactEstimateDialog({ preview, onClose }) {
  const { project, sheets, sources, sections, issues } = preview
  const [changes, setChanges] = useState(new Map())
  const [protect, setProtect] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choices = new Set([UNCATEGORIZED, ...sections.map(s => s.name), ...(project.boqCategoryDefinitions ?? []).map(d => d.name)])
  function assign(items, name) {
    const next = new Map(changes)
    for (const item of items) next.set(itemId(item), name)
    setChanges(next)
  }
  async function download() {
    setBusy(true)
    try {
      const overrides = new Map(Array.from(changes, ([key, name]) => [key, name.trim() || UNCATEGORIZED]))
      await exportCompactEstimate(project, sheets, { sources, overrides, protect })
      onClose()
    } catch (cause) { setError(cause.message); setBusy(false) }
  }
  return <Modal title="Review compact estimate" size="wide" onClose={() => { if (!busy) onClose() }}>
    <div className="modal-body" style={{ maxHeight: '65vh', overflow: 'auto' }}>
      <p>Review original BOQ headings and assigned categories. Rename a group or expand it to move individual items. Changes apply to this Excel file only.</p>
      {issues.length > 0 && <p role="status">Pricing review: {issues.join(' · ')}</p>}
      <datalist id="compact-categories">{[...choices].map(name => <option key={name} value={name} />)}</datalist>
      {sections.map(({ name, items }) => {
        const current = changes.get(itemId(items[0])) ?? name
        const mixed = items.some(item => (changes.get(itemId(item)) ?? name) !== current)
        return <div key={name} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
          <label>{name} · {items.length} BOQ items
            <input disabled={busy} list="compact-categories" placeholder={mixed ? 'Multiple categories' : UNCATEGORIZED} value={mixed ? '' : current} onChange={e => assign(items, e.target.value)} />
          </label>
          <details><summary style={{ cursor: 'pointer', padding: '8px 0' }}>Review items</summary>
            {items.map(item => <label key={itemId(item)} style={{ gridTemplateColumns: '2fr 1fr', alignItems: 'center' }}>
              <span>{item.sheet} · {item.code} · {item.description}</span>
              <input disabled={busy} list="compact-categories" value={changes.get(itemId(item)) ?? name} onChange={e => assign([item], e.target.value)} />
            </label>)}
          </details>
        </div>
      })}
      <label style={{ display: 'flex', alignItems: 'center' }}><input style={{ width: 'auto' }} type="checkbox" disabled={busy} checked={protect} onChange={e => setProtect(e.target.checked)} />Protect formulas. In Excel, use Review → Unprotect Sheet to expand groups if needed. No password required.</label>
      {error && <p role="alert">{error}</p>}
    </div>
    <footer className="modal-actions"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="primary-button" disabled={busy} onClick={download}>{busy ? 'Exporting…' : 'Download Excel'}</button></footer>
  </Modal>
}
