import { ArrowRight, CircleCheck } from 'lucide-react'
import { roundCostSheetValueToHalf } from '../../domain/costSheetFormatting.js'

const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const quantity = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })

function Value({ value, unit, amount }) {
  if (!Number.isFinite(value)) return <>—</>
  const formatted = (amount ? money : quantity).format(value)
  const tiny = value !== 0 && Math.abs(value) < (amount ? 0.005 : 0.0000005)
  return <span title={`${value} ${unit || ''}`}>{tiny ? value.toString() : formatted} {unit}</span>
}

function metrics(row, currency, mixed = false) {
  return [
    { label: 'Quantity', value: mixed ? null : row.totalQuantity, unit: row.unit },
    { label: 'Unit rate', value: mixed ? null : row.averageCost ?? row.unitCost, unit: currency, amount: true },
    { label: 'Total cost', value: row.totalCost, unit: currency, amount: true },
  ]
}

export function EngineeringSummary({ row, basis, currency, linked, incompleteCost }) {
  const { mixed, incomplete, unit } = basis
  const [resource, rate, total] = metrics(row, currency, mixed)
  const missingUnitOnly = linked.items.length === 1 && linked.issues.length === 1 && linked.issues[0].code === 'BOQ_UNIT_MISSING'
  const items = [
    { ...resource, label: 'Resource qty', unit }, rate, total,
    { label: 'Unique BOQ qty', value: missingUnitOnly ? linked.items[0].quantity : linked.quantity, unit: missingUnitOnly ? '(unit missing)' : linked.unit },
    { label: 'Consumption', value: linked.quantity > 0 && unit && !mixed && !incomplete ? row.totalQuantity / linked.quantity : null, unit: `${unit}/${linked.unit}` },
    { label: 'BOQ rate', value: linked.quantity > 0 && !incompleteCost ? row.totalCost / linked.quantity : null, unit: `${currency}/${linked.unit}`, amount: true },
  ]
  return <section className="report-original" aria-label="Engineering and BOQ summary">
    <dl>{items.map((item) => <div key={item.label}>
      <dt>{item.label}</dt><dd><Value {...item} /></dd>
    </div>)}</dl>
  </section>
}

export function CostSheetReportingPreview({ row, preview, currency, mixed }) {
  const valid = preview.reportingMeta.valid
  const rounded = roundCostSheetValueToHalf(row.totalQuantity)
  const before = metrics(row, currency, mixed)
  const after = metrics(preview, currency)
  return <section className="report-preview" aria-live="polite">
    <div className="report-preview-heading">
      <span className="report-caption">Management preview</span>
      {valid && preview.totalCost === row.totalCost && <span className="report-success"><CircleCheck size={14} aria-hidden="true" />Cost unchanged</span>}
    </div>
    {preview.name !== row.name && <strong>{preview.name}</strong>}
    <table><thead><tr><th /><th>Engineering</th><th aria-hidden="true" /><th>Management</th></tr></thead>
      <tbody>{before.map((item, index) => <tr key={item.label}>
        <th scope="row">{item.label}</th><td><Value {...item} /></td>
        <td aria-hidden="true"><ArrowRight size={14} /></td>
        <td>{valid || index === 2 ? <Value {...after[index]} /> : '—'}</td>
      </tr>)}</tbody>
    </table>
    {!mixed && rounded !== row.totalQuantity && <small>Calculated quantity shown. Engineering sheet rounds to {quantity.format(rounded)}.</small>}
  </section>
}
