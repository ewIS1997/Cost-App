import { useState } from 'react'
import { Copy, Maximize2, Minimize2 } from 'lucide-react'
import { formatNumber } from '../../domain/calculations.js'
import { breakdownColumns, copyResourceBreakdownText } from '../../domain/costSheetResourceBreakdown.js'
import { copyCostSheetText } from './copyCostSheetText.js'

export function CostSheetBoqBreakdown({ linked, breakdown, currency, onUseBoq }) {
  const [expanded, setExpanded] = useState(false)
  const [message, setMessage] = useState('')
  const { rows, subtotals, incompleteCost } = breakdown
  const ExpandIcon = expanded ? Minimize2 : Maximize2
  async function copy() {
    try {
      await copyCostSheetText(copyResourceBreakdownText(rows))
      setMessage('Copied to clipboard.')
    } catch (error) {
      setMessage(error.message || 'Could not copy resource rows.')
    }
  }
  return <section className="report-breakdown">
    <div className="report-row-tools">
      <strong>BOQ resource rows ({rows.length})</strong>
      <span>{linked.items.length} unique BOQ {linked.items.length === 1 ? 'item' : 'items'} · {currency}</span>
      <span role="status">{message}</span>
      {onUseBoq && <button type="button" onClick={onUseBoq}>Use BOQ quantity</button>}
      <button type="button" disabled={!rows.length} onClick={copy}><Copy size={14} aria-hidden="true" />Copy to Excel</button>
      <button type="button" aria-expanded={expanded} aria-controls="report-resource-lines" onClick={() => setExpanded(!expanded)}><ExpandIcon size={14} aria-hidden="true" />{expanded ? 'Collapse' : 'Expand'}</button>
    </div>
    <div id="report-resource-lines" className="report-boq-list" role="region" aria-label="Original Cost Load rows" tabIndex={0}>
      <table aria-label="BOQ resource rows">
        <thead><tr>{breakdownColumns.map(([key, title, numeric]) => <th key={key} scope="col" data-number={numeric}>{title}</th>)}</tr></thead>
        <tbody>{rows.map((line, i) => <tr key={i} className={i > 0 && line.itemId !== rows[i - 1].itemId ? 'report-item-start' : ''}>
          {breakdownColumns.map(([key, , numeric]) => <td key={key} data-number={numeric} title={numeric ? String(line[key] ?? '') : undefined}>
            {numeric ? formatNumber(line[key]) || '—' : line[key] || (key === 'boqUnit' ? 'Missing' : '—')}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {linked.issues.length > 0 && <details>
      <summary>BOQ reporting unavailable · {linked.issues[0].message} View details</summary>
      {linked.issues.slice(1).map((issue, index) => <p key={index}>{issue.message}</p>)}
      <p>Use a conversion ratio or manual quantity until the BOQ data is complete.</p>
    </details>}
    {linked.issues.length > 0 && subtotals.length > 0 && <small>Verified items only: {subtotals.map(({ quantity, unit }) => `${formatNumber(quantity)} ${unit}`).join(' · ')}</small>}
    {incompleteCost && <small>Some lines have incomplete costs. The total includes known costs only.</small>}
  </section>
}
