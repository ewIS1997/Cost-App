import { useState } from 'react'
import { Info } from 'lucide-react'
import { Modal } from '../../components/Modal.jsx'
import { adjustmentKey, factorLabels, validFactor } from '../../domain/resourcePricing.js'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { notify, useUiStore } from '../../stores/uiStore.js'
import { moneyText, usePricing } from './pricingContext.js'
import './pricing.css'

function FactorInput({ project, field, label, value, amount }) {
  const [draft, setDraft] = useState(null)
  const changePricing = useWorkspaceStore(state => state.changePricing)
  const valid = draft === null || (/^(?:\d+\.?\d*|\.\d+)$/.test(draft) && validFactor(field, Number(draft)))
  const error = field === 'profit' || field === 'externalProfit' ? 'Enter 0 to less than 100%.' : 'Enter a nonnegative percentage.'
  return <label>{label} (%)
    <input inputMode="decimal" autoComplete="off" readOnly={project.costRevisionState === 'released'}
      value={draft ?? String(value)} aria-label={`${label} (%)`} aria-invalid={!valid}
      onFocus={event => event.target.select()} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
      onBlur={() => { if (!valid) notify(`${label}: ${error} Restored the last valid value.`, 'warning'); setDraft(null) }}
      onChange={event => {
        const text = event.target.value
        setDraft(text)
        if (/^(?:\d+\.?\d*|\.\d+)$/.test(text) && validFactor(field, Number(text))) {
          changePricing(project.id, { field, value: Number(text) }).catch(error => { setDraft(null); notify(error.message, 'error') })
        }
      }} />
    {valid ? <span>{moneyText(amount)}</span> : <span role="alert">{error}</span>}
  </label>
}

export function PricingFactors({ project }) {
  const { settings, amounts, issues, adjustments } = usePricing()
  const fixed = Object.keys(factorLabels).filter(field => adjustments[adjustmentKey(field)].mode === 'amount')
  return <section className="pricing-factors" aria-label="Resources Pricing Factors">
    <h2>Resources Pricing Factors</h2>
    {Object.entries(factorLabels).map(([field, label]) => <FactorInput key={field} {...{ field, label, project }} value={fixed.includes(field) ? Number(settings[field].toFixed(6)) : settings[field]} amount={amounts[field]} />)}
    {!!fixed.length && <small>Fixed in Cost Sheet: {fixed.map(field => factorLabels[field]).join(', ')}. Editing a rate switches that factor to percentage pricing.</small>}
    {!!issues.length && <small>Review pricing: {issues.join(' · ')}. Incomplete lines are excluded.</small>}
  </section>
}

const percent = value => Number.isFinite(value) ? `${moneyText(value)}%` : '—'

function FactorRow({ label, rate, amount, formula }) {
  const [open, setOpen] = useState(false)
  return <tr>
    <th scope="row">
      <button type="button" className="price-formula" aria-expanded={open}
        onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
        onClick={event => setOpen(event.detail === 0 ? !open : true)} onBlur={() => setOpen(false)}
        onKeyDown={event => { if (open && event.key === 'Escape') { event.preventDefault(); setOpen(false) } }}>
        {label} <Info size={14} aria-hidden="true" />
      </button>
      {open && <span className="price-tip" role="tooltip">{formula} = {moneyText(amount)}</span>}
    </th>
    <td>{percent(rate)}</td><td>{moneyText(amount)}</td>
  </tr>
}

export function SellingBreakdown({ row, onClose }) {
  const { items, settings } = usePricing()
  const item = items.get(row.id)
  const currency = useUiStore(state => state.preferences?.currencyLabel)
  const internal = item && item.standard + item.fabrication + item.installation + item.wastage
  const cost = item && internal + item.transportation + item.overhead
  const marginFormula = (base, rate) => `${moneyText(base)} × ${percent(rate)} ÷ (1 − ${percent(rate)})`
  return <Modal className="price-dialog" portalTarget={document.querySelector('.app-shell')}
    title="Selling Price Breakdown" onClose={onClose}>
    <div className="selling-breakdown" tabIndex={0} role="region" aria-label="BOQ pricing details">
      <div className="price-identity"><strong>{row.boqCode || 'Unassigned'}</strong><span>Quantity: <b>{item?.quantity ?? '—'} {row.unit}</b></span>
        {row.description?.trim() && <p>{row.description}</p>}</div>
      {item?.total == null && <p>Pricing requires an allocated resource and a positive BOQ quantity.</p>}
      {!!item?.incomplete && <p>{item.incomplete} incomplete allocations excluded.</p>}
      {item && <>
        <table className="price-table" aria-label="Direct costs">
          <thead><tr><th scope="col">Direct costs</th><th scope="col">Share</th><th scope="col">Amount</th></tr></thead>
          <tbody>{[['Materials & other resources', item.standard], ['Fabrication', item.fabrication], ['Installation', item.installation], ['External works', item.external]].map(([label, value]) =>
            <tr key={label}><th scope="row">{label}</th><td>{item.direct ? percent(value / item.direct * 100) : '—'}</td><td>{moneyText(value)}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row" colSpan={2}>Total direct cost</th><td>{moneyText(item.direct)}</td></tr></tfoot>
        </table>
        <table className="price-table" aria-label="Pricing factors">
          <thead><tr><th scope="col">Pricing factors</th><th scope="col">Rate</th><th scope="col">Amount</th></tr></thead>
          <tbody>
            <FactorRow label="Wastage" rate={settings.wastage} amount={item.wastage} formula={`${moneyText(item.standard)} × ${percent(settings.wastage)}`} />
            <FactorRow label="Transportation" rate={settings.transportation} amount={item.transportation} formula={`${moneyText(internal)} × ${percent(settings.transportation)}`} />
            <FactorRow label="Head Office / Overhead" rate={settings.overhead} amount={item.overhead} formula={`${moneyText(internal)} × ${percent(settings.overhead)}`} />
            <tr className="price-subtotal"><th scope="row" colSpan={2}>Total cost before profit</th><td>{moneyText(cost + item.external)}</td></tr>
            <FactorRow label="Internal profit margin" rate={settings.profit} amount={item.profit} formula={marginFormula(cost, settings.profit)} />
            <FactorRow label="External profit margin" rate={settings.externalProfit} amount={item.externalProfit} formula={marginFormula(item.external, settings.externalProfit)} />
            {Math.abs(item.adjustment) >= 0.005 && <tr><th scope="row" colSpan={2}>Rounding adjustment</th><td>{moneyText(item.adjustment)}</td></tr>}
          </tbody>
          <tfoot><tr><th scope="row" colSpan={2}>Estimated profit <span className="price-margin">({percent(item.margin)} effective margin)</span></th><td>{moneyText(item.estimatedProfit)}</td></tr></tfoot>
        </table>
      </>}
    </div>
    <dl className="price-final"><div><dt>Unit selling price {currency}</dt><dd>{moneyText(item?.rate)}</dd></div>
      <div><dt>Total selling price {currency}</dt><dd>{moneyText(item?.total)}</dd></div></dl>
  </Modal>
}
