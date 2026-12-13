import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useFilterMenuPosition } from '../filtering/useFilterMenuPosition.js'
import { filterMenuAppearance } from '../filtering/filterMenuAppearance.js'
import { focusFilterError, isFilterApplyKey } from '../filtering/filterMenuEvents.js'
import { textConditions, numberConditions } from '../filtering/filterConditions.js'
import { AdvancedFilterPopover } from '../filtering/AdvancedFilterPopover.jsx'
import { useFilterMenuDismissal } from '../filtering/useFilterMenuDismissal.js'

export function ColumnValueFilter({ label, values, current, triggerElement, onClose, onApply, onClear }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => current?.selected === null || current?.selected === undefined ? null : new Set(current.selected))
  const [condition, setCondition] = useState(current?.condition ?? '')
  const [conditionValue, setConditionValue] = useState(current?.conditionValue ?? '')
  const [conditionValue2, setConditionValue2] = useState(current?.conditionValue2 ?? '')
  const [rowSearch, setRowSearch] = useState(current?.search ?? '')
  const [conditionError, setConditionError] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [validationAttempt, setValidationAttempt] = useState(0)
  const inputRef = useRef(null)
  const rootRef = useRef(null)
  const advancedRootRef = useRef(null)
  const advancedTriggerRef = useRef(null)
  const conditionSelectRef = useRef(null)
  const fieldId = useId()
  const advancedDialogId = `${fieldId}-advanced`
  const position = useFilterMenuPosition(triggerElement, rootRef)
  const appearance = filterMenuAppearance()
  const numeric = values.filter(Boolean).length > 0 && values.filter(Boolean).every((value) => Number.isFinite(Number(String(value).replace(/,/g, ''))))
  const visibleValues = values.filter((value) => !query || (value || '(Blanks)').toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (conditionError && advancedOpen) focusFilterError(advancedRootRef.current, { contentSelector: '.filter-advanced-popover-content' })
  }, [conditionError, advancedOpen, validationAttempt])
  const closeAdvanced = useCallback((reason) => {
    setAdvancedOpen(false)
    if (['done', 'close-button', 'escape', 'trigger'].includes(reason) && advancedTriggerRef.current?.isConnected) {
      advancedTriggerRef.current.focus({ preventScroll: true })
    }
  }, [])
  useFilterMenuDismissal({ rootRef, triggerElement, advancedRootRef, advancedTriggerRef, advancedOpen, onClose, onAdvancedClose: closeAdvanced })
  const allSelected = selected === null || values.every((value) => selected.has(value))
  const toggle = (value) => setSelected((currentSet) => {
    const next = new Set(currentSet ?? values)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    return next.size === values.length ? null : next
  })
  const apply = () => {
    let error = ''
    if (condition && !['isBlank', 'isNotBlank'].includes(condition)) {
      if (numeric) {
        const firstInvalid = !conditionValue.trim() || !Number.isFinite(Number(conditionValue.replace(/,/g, '')))
        const secondInvalid = condition === 'between' && (!conditionValue2.trim() || !Number.isFinite(Number(conditionValue2.replace(/,/g, ''))))
        if (firstInvalid || secondInvalid) error = 'Enter valid numeric condition values.'
      } else if (!conditionValue.trim()) error = 'Enter a text condition value.'
    }
    if (error) {
      setConditionError(error)
      setAdvancedOpen(true)
      setValidationAttempt((attempt) => attempt + 1)
      return
    }
    setConditionError('')
    onApply({ selected: selected === null || allSelected ? null : [...selected], condition, conditionValue, conditionValue2, search: rowSearch })
  }
  const updateAdvanced = (setter, value) => { setConditionError(''); setter(value) }
  return createPortal(<div ref={rootRef} className={`filter-menu boq-column-filter-menu${appearance.className}`} role="dialog" aria-label={`${label} filter`} style={{ ...position, ...appearance.style }} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      if (advancedOpen) closeAdvanced('escape')
      else onClose()
    } else if (isFilterApplyKey(event, rootRef.current)) { event.preventDefault(); apply() }
  }}>
    <div className="boq-column-filter-title"><strong>Filter {label}</strong><button type="button" aria-label="Close filter" onClick={onClose}><X aria-hidden="true" /></button></div>
    <div className="filter-menu-content">
      <label className="boq-column-filter-search">Search values<input ref={inputRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Type to find a value…" /></label>
      <div className="boq-column-filter-actions"><button type="button" onClick={() => setSelected(null)}>All</button><button type="button" onClick={() => setSelected(new Set())}>None</button><span>{selected === null ? values.length : selected.size} of {values.length}</span></div>
      <div className="boq-column-filter-values">{visibleValues.slice(0, 200).map((value) => <label key={value} title={value || 'Blank value'}><input type="checkbox" checked={selected === null || selected.has(value)} onChange={() => toggle(value)} /><span>{value || '(Blanks)'}</span></label>)}{!visibleValues.length && <p>No matching values.</p>}{visibleValues.length > 200 && <small>Showing 200 values. Search to narrow the list.</small>}</div>
      <div className="filter-advanced">
        <button ref={advancedTriggerRef} type="button" className="filter-advanced-toggle" aria-haspopup="dialog" aria-controls={advancedDialogId} aria-expanded={advancedOpen} onClick={() => advancedOpen ? closeAdvanced('trigger') : setAdvancedOpen(true)}><span>Advanced filter</span><small>{condition || rowSearch ? 'Active' : 'Optional'}</small><span aria-hidden="true">›</span></button>
      </div>
      {advancedOpen && <AdvancedFilterPopover id={advancedDialogId} anchorRef={advancedTriggerRef} parentRef={rootRef} popupRef={advancedRootRef} initialFocusRef={conditionSelectRef} onRequestClose={closeAdvanced}>
        <label className="filter-field-label">{numeric ? 'Number condition' : 'Text condition'}
          <select ref={conditionSelectRef} name="condition" value={condition} onChange={(event) => updateAdvanced(setCondition, event.target.value)}>
            <option value="">No condition</option>{(numeric ? numberConditions : textConditions).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
        {condition && !['isBlank', 'isNotBlank'].includes(condition) && <div className="filter-condition-inputs">
          <label htmlFor={`${fieldId}-value`}>{condition === 'between' ? 'From' : 'Value'}<input id={`${fieldId}-value`} name="conditionValue" autoComplete="off" aria-label="Filter condition value" aria-invalid={Boolean(conditionError)} aria-describedby={conditionError ? `${fieldId}-error` : undefined} value={conditionValue} inputMode={numeric ? 'decimal' : 'text'} onChange={(event) => updateAdvanced(setConditionValue, event.target.value)} /></label>
          {condition === 'between' && <label htmlFor={`${fieldId}-upper`}>To<input id={`${fieldId}-upper`} name="conditionValue2" autoComplete="off" aria-label="Upper filter condition value" aria-invalid={Boolean(conditionError)} aria-describedby={conditionError ? `${fieldId}-error` : undefined} value={conditionValue2} inputMode="decimal" onChange={(event) => updateAdvanced(setConditionValue2, event.target.value)} /></label>}
        </div>}
        {conditionError && <p id={`${fieldId}-error`} className="filter-condition-error" role="alert">{conditionError}</p>}
        <label className="filter-field-label">Filter rows containing<input name="rowSearch" autoComplete="off" type="search" value={rowSearch} onChange={(event) => updateAdvanced(setRowSearch, event.target.value)} placeholder={`Text in ${label}…`} /></label>
      </AdvancedFilterPopover>}
    </div>
    <div className="boq-column-filter-footer"><button type="button" onClick={onClear}>Clear filter</button><button type="button" onClick={apply}>Apply</button></div>
  </div>, document.body)
}
