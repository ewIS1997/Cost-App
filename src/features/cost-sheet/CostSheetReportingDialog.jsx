import { useMemo, useState } from 'react'
import { ArrowLeftRight, Check, Info, Link2, List, LockKeyhole, Pencil, RotateCcw } from 'lucide-react'
import { Modal } from '../../components/Modal.jsx'
import { formatNumber } from '../../domain/calculations.js'
import { linkedBoqSummary } from '../../domain/costSheetBoqIndex.js'
import { buildResourceBreakdown } from '../../domain/costSheetResourceBreakdown.js'
import { buildReportingRow, engineeringBasis } from '../../domain/costSheetReporting.js'
import { COST_SHEET_GROUP_NAME_LIMIT, REPORTING_UNIT_LIMIT } from '../../domain/costSheetReportingSettings.js'
import { reportingUnitLabels } from '../../domain/costSheetReportingUnits.js'
import { CostSheetBoqBreakdown } from './CostSheetBoqBreakdown.jsx'
import { CostSheetReportingPreview, EngineeringSummary } from './CostSheetReportingPreview.jsx'

const units = ['m²', 'm', 'LM', 'm³', 'kg', 'Ton', 'pcs', 'No.', 'Set', 'Pair', 'Lot', 'LS', 'hours', 'Day']
const methods = [
  ['original', 'Original', List], ['boq', 'Linked BOQ', Link2],
  ['factor', 'Conversion', ArrowLeftRight], ['manual', 'Manual', Pencil],
]

function initialValues(row, config) {
  const source = config?.quantitySource ?? 'original'
  const unitFor = (method) => method === source ? config?.displayUnit ?? '' : ''
  return {
    source, name: config?.displayName ?? row.name, originalUnit: unitFor('original'),
    factorUnit: unitFor('factor'), manualUnit: unitFor('manual'),
    input: String(config?.conversionFactor ?? ''), output: String(config?.conversionOutput ?? 1),
    manual: String(config?.manualQuantity ?? ''),
  }
}

function toConfig(row, values, boqUnit) {
  const { source, name, input, output, manual } = values
  const unit = source === 'boq' ? boqUnit : values[`${source}Unit`].trim()
  const cleanName = name.trim().replace(/[\r\n]+/g, ' ')
  return {
    rowId: row.rowId, displayName: name.trim() === row.name ? null : cleanName,
    displayUnit: unit || null, quantitySource: source,
    conversionFactor: source === 'factor' ? Number(input) : null,
    ...(source === 'factor' && Number(output) !== 1 ? { conversionOutput: Number(output) } : {}),
    manualQuantity: source === 'manual' ? Number(manual) : null,
  }
}

export function CostSheetReportingDialog({ row, table, config, boqIndex, currency, readOnly, onClose, onApply }) {
  const linked = useMemo(() => linkedBoqSummary(row.memberKeys, boqIndex), [row, boqIndex])
  const breakdown = useMemo(() => buildResourceBreakdown(row.memberKeys, boqIndex, linked), [row, boqIndex, linked])
  const basis = engineeringBasis(row, boqIndex)
  const originalUnit = basis.mixed ? 'Mixed units' : basis.unit ?? row.unit
  const aliases = reportingUnitLabels(originalUnit).filter((unit) => unit && unit !== originalUnit)
  const initial = initialValues(row, config)
  const [values, setValues] = useState(initial)
  const { source, input, output } = values
  const change = (key) => (event) => setValues({ ...values, [key]: event.target.value })
  const draft = toConfig(row, values, linked.unit)
  const saved = toConfig(row, initial, config?.displayUnit)
  const changed = JSON.stringify(saved) !== JSON.stringify(draft)
  const dirty = Object.keys(initial).some((key) => initial[key] !== values[key])
  const reset = source === 'original' && !draft.displayName && !draft.displayUnit
  const preview = buildReportingRow({ row, table, config: draft, boqIndex, linked })
  const issues = preview.reportingMeta.issues
  const messages = {
    boq: linked.issues[0]?.message ?? (linked.quantity > 0 ? `${linked.items.length} linked · ${formatNumber(linked.quantity)} ${linked.unit}` : 'Linked quantity is zero.'),
    original: basis.mixed ? originalUnit : `${formatNumber(row.totalQuantity)} ${originalUnit || ''}`,
    factor: basis.mixed || !basis.unit ? 'Requires a common original unit.' : basis.incomplete ? 'Original quantity is incomplete.' : 'Enter both sides of the ratio.',
    manual: 'Use a fixed quantity.',
  }
  const unavailable = { boq: !(linked.quantity > 0), factor: basis.mixed || !basis.unit || basis.incomplete }
  const fieldCodes = { name: 'REPORTING_NAME_INVALID', input: 'CONVERSION_FACTOR_INVALID', output: 'CONVERSION_OUTPUT_INVALID', manual: 'MANUAL_QUANTITY_INVALID', [`${source}Unit`]: 'REPORTING_UNIT_REQUIRED' }
  const error = (key) => issues.find((issue) => issue.code === fieldCodes[key])?.message
  const general = issues.filter((issue) => !Object.values(fieldCodes).includes(issue.code))
  const canApply = !readOnly && !issues.length && (reset ? Boolean(config) : changed)
  function close() {
    if (!dirty || window.confirm('Discard unsaved reporting changes?')) onClose()
  }
  function field(key, label, props, suffix) {
    const Control = key === 'name' ? 'textarea' : 'input'
    const message = error(key)
    return <label className={`report-field report-field-${key}`}><span>{label}</span>
      <span className="report-control"><Control {...props} name={key} autoComplete="off" value={values[key]} onChange={change(key)} aria-invalid={Boolean(message)} aria-describedby={message ? `error-${key}` : undefined} />
        {suffix && <span aria-hidden="true">{suffix}</span>}
      </span>
      {message && <span className="report-error" id={`error-${key}`}>{message}</span>}
    </label>
  }
  const numeric = { type: 'number', min: 0, step: 'any', inputMode: 'decimal', onFocus: (event) => event.target.select() }
  const title = <><ArrowLeftRight size={18} aria-hidden="true" /><span>Reporting settings<small title={row.name}>{row.name}</small></span></>
  return <Modal title={title} className="report-settings" onClose={close} portalTarget={document.querySelector('.app-shell')}>
    <form noValidate onSubmit={(event) => { event.preventDefault(); if (canApply) onApply(reset ? null : draft) }}>
      <div className="modal-body">
        <EngineeringSummary row={row} basis={basis} currency={currency} linked={linked} incompleteCost={breakdown.incompleteCost} />
        <CostSheetBoqBreakdown linked={linked} breakdown={breakdown} currency={currency}
          onUseBoq={!readOnly && !unavailable.boq && source !== 'boq' ? () => setValues({ ...values, source: 'boq' }) : null} />
        <fieldset disabled={readOnly}>
          {field('name', 'Reporting name', { rows: 1, maxLength: COST_SHEET_GROUP_NAME_LIMIT })}
          <fieldset className="report-sources"><legend>Quantity method</legend>
            {methods.map(([method, label, Icon]) => <label key={method} title={messages[method]}>
              <input type="radio" name="quantitySource" value={method} checked={source === method} disabled={unavailable[method]} onChange={change('source')} />
              <Icon size={16} aria-hidden="true" />{label}
            </label>)}
          </fieldset>
          <div className="report-method">
          {linked.quantity === 0 && <small>Linked quantity is zero. Choose a different method.</small>}
          {unavailable.factor && <small>Conversion unavailable: {messages.factor}</small>}
          {source === 'original' && <div className="report-inputs">
            <label className="report-field">Original quantity<span className="report-control"><input readOnly value={basis.mixed ? '—' : formatNumber(row.totalQuantity)} /><LockKeyhole size={15} aria-hidden="true" /></span></label>
            <label className="report-field">Reporting unit<span className="report-control">
              <select disabled={!aliases.length} value={values.originalUnit} onChange={change('originalUnit')}><option value="">{originalUnit || '—'} (original)</option>{aliases.map((unit) => <option key={unit}>{unit}</option>)}</select>
            </span></label>
          </div>}
          {source === 'boq' && !unavailable.boq && <>
            <strong>{formatNumber(linked.quantity)} {linked.unit}</strong>
            <small>Quantity and unit come from the BOQ. Each item is counted once.</small>
            {config?.quantitySource === 'boq' && config.displayUnit !== linked.unit && <strong>Saved unit: {config.displayUnit}. Review the new BOQ unit before applying.</strong>}
          </>}
          {(source === 'manual' || source === 'factor') && <>
            <div className="report-inputs">
              {source === 'factor' ? <>
                {field('input', 'Original quantity', numeric, originalUnit)}
                <b aria-hidden="true">=</b>
                {field('output', 'Reporting quantity', numeric)}
              </> : field('manual', row.manualBasis ? 'Project manual quantity' : 'Manual quantity', numeric)}
              {field(`${source}Unit`, 'Reporting unit', { list: 'report-units', maxLength: REPORTING_UNIT_LIMIT, placeholder: 'Unit…' })}
              <datalist id="report-units">{units.map((value) => <option key={value} value={value} />)}</datalist>
            </div>
            {source === 'manual' ? <small><Info size={14} aria-hidden="true" /> {row.manualBasis ? 'The preview allocates this quantity by engineering quantity.' : 'Manual quantity stays fixed when BOQ quantities change.'}</small> : !issues.length && <output>{formatNumber(row.totalQuantity)} × {output} ÷ {input} = <strong>{formatNumber(preview.totalQuantity)} {draft.displayUnit}</strong></output>}
          </>}
          </div>
        </fieldset>
        {general.length > 0 && <div className="report-error" role="alert">{general.map((issue) => issue.message).join(' ')}</div>}
        <CostSheetReportingPreview row={row} preview={preview} currency={currency} mixed={basis.mixed} />
      </div>
      <footer className="modal-actions">
        {!readOnly && <button className="secondary-button report-reset" type="button" disabled={!dirty && !config} onClick={() => setValues(dirty ? initial : initialValues(row, null))}><RotateCcw size={15} aria-hidden="true" />{dirty ? 'Undo edits' : 'Reset to original'}</button>}
        <button className="secondary-button" type="button" onClick={close}>{readOnly ? 'Close' : 'Cancel'}</button>
        {!readOnly && <button className="primary-button" type="submit" disabled={!canApply}><Check size={16} aria-hidden="true" />Apply changes</button>}
      </footer>
    </form>
  </Modal>
}
