import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowDownAZ, ArrowUpAZ, Check, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { DEFAULT_FILTER } from '../../domain/constants.js'
import { parseNumeric } from '../../domain/normalization.js'
import { getProjectionValue, isNumericFilterColumn, projectVisibleRowIds } from '../../domain/projection.js'
import { buildAppliedSelection, filterValuesForColumn, selectionForSearch } from './filterSelection.js'
import { useFilterMenuPosition } from './useFilterMenuPosition.js'
import { filterMenuAppearance } from './filterMenuAppearance.js'
import { focusFilterError, isFilterApplyKey } from './filterMenuEvents.js'
import { AdvancedFilterPopover } from './AdvancedFilterPopover.jsx'
import { useFilterMenuDismissal } from './useFilterMenuDismissal.js'

import { textConditions, numberConditions } from './filterConditions.js'

export function FilterMenu({ column, rows, filters = {}, currentFilter = DEFAULT_FILTER, sortDirection, hasSort, onApply, onClear, onSort, onClose, triggerElement, getValue = getProjectionValue, getAvailableRows, numeric: numericOverride, showSort = true, rangeBounds = false, validateDraft }) {
  const rootRef = useRef(null)
  const searchInputRef = useRef(null)
  const position = useFilterMenuPosition(triggerElement, rootRef)
  const fieldId = useId()
  const advancedRootRef = useRef(null)
  const advancedTriggerRef = useRef(null)
  const conditionSelectRef = useRef(null)
  const advancedDialogId = `${fieldId}-advanced`
  const numeric = numericOverride ?? isNumericFilterColumn(column.key)
  const [draft, setDraft] = useState(() => ({ ...DEFAULT_FILTER, ...currentFilter, selected: Array.isArray(currentFilter.selected) ? [...currentFilter.selected] : null }))
  const [valueSearch, setValueSearch] = useState('')
  const [searchSelection, setSearchSelection] = useState(() => new Set())
  const [addCurrentSelection, setAddCurrentSelection] = useState(false)
  const [selectedOnly, setSelectedOnly] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [validationAttempt, setValidationAttempt] = useState(0)
  const [conditionError, setConditionError] = useState('')
  const [invalidGroup, setInvalidGroup] = useState('')
  const values = useMemo(() => {
    const availableRows = getAvailableRows
      ? getAvailableRows(rows, filters, column.key)
      : filterValuesForColumn(rows, filters, column.key, projectVisibleRowIds)
    return [...new Set(availableRows.map((row) => String(getValue(row, column.key) ?? '')))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  }, [rows, filters, column.key, getAvailableRows, getValue])
  const searchedValues = useMemo(() => {
    const query = valueSearch.trim().toLocaleLowerCase()
    return values.filter((value) => !query || (value || '(Blanks)').toLocaleLowerCase().includes(query))
  }, [values, valueSearch])
  const searchMode = Boolean(valueSearch.trim())
  const selectedSet = searchMode ? searchSelection : draft.selected === null ? new Set(values) : new Set(draft.selected)
  const selectableValues = selectedOnly ? searchedValues.filter((value) => selectedSet.has(value)) : searchedValues
  const displayedValues = selectableValues.slice(0, 200)
  const allDisplayedSelected = displayedValues.length > 0 && displayedValues.every((value) => selectedSet.has(value))
  const selectedCount = values.filter((value) => selectedSet.has(value)).length

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
    return () => window.cancelAnimationFrame(frame)
  }, [])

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

  const updateDraft = (updates) => { setConditionError(''); setDraft((current) => ({ ...current, ...updates })) }
  const updateValueSearch = (query) => {
    setValueSearch(query)
    setSelectedOnly(false)
    setSearchSelection(selectionForSearch(values, query))
  }
  const toggleValue = (value) => {
    if (searchMode) {
      setSearchSelection((current) => {
        const next = new Set(current)
        if (next.has(value)) next.delete(value)
        else next.add(value)
        return next
      })
      return
    }
    const next = new Set(selectedSet)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    updateDraft({ selected: next.size === values.length ? null : [...next] })
  }
  const toggleDisplayedValues = () => {
    if (searchMode) {
      setSearchSelection((current) => {
        const next = new Set(current)
        if (allDisplayedSelected) displayedValues.forEach((value) => next.delete(value))
        else displayedValues.forEach((value) => next.add(value))
        return next
      })
      return
    }
    const next = new Set(selectedSet)
     if (allDisplayedSelected) displayedValues.forEach((value) => next.delete(value))
     else displayedValues.forEach((value) => next.add(value))
    updateDraft({ selected: next.size === values.length ? null : [...next] })
  }
  const selectAllValues = (selectAll) => {
    if (searchMode) {
      setSearchSelection(selectAll ? new Set(searchedValues) : new Set())
      return
    }
    updateDraft({ selected: selectAll ? null : [] })
  }
  const apply = useCallback(() => {
    if (!searchMode && numeric && !['', 'isBlank', 'isNotBlank'].includes(draft.condition)) {
      const first = parseNumeric(draft.conditionValue)
      const second = parseNumeric(draft.conditionValue2)
      if (first.error || first.value === null || (draft.condition === 'between' && (second.error || second.value === null))) {
        setInvalidGroup('condition')
        setAdvancedOpen(true)
        setConditionError('Enter valid numeric condition values.')
        setValidationAttempt((attempt) => attempt + 1)
        return
      }
    }
    setConditionError('')
    if (searchMode && searchedValues.length === 0) return
    const nextFilter = searchMode
      ? {
          ...draft,
          search: '',
          condition: '',
          conditionValue: '',
          conditionValue2: '',
          selected: buildAppliedSelection(searchSelection, currentFilter.selected, addCurrentSelection),
        }
      : draft
    const validation = validateDraft?.(nextFilter)
    if (validation && !validation.valid) {
      setInvalidGroup('bounds')
      setAdvancedOpen(true)
      setConditionError(validation.error)
      setValidationAttempt((attempt) => attempt + 1)
      return
    }
    onApply(validation?.value ?? nextFilter)
  }, [numeric, draft, onApply, searchMode, searchedValues.length, searchSelection, currentFilter.selected, addCurrentSelection, validateDraft])

  const appearance = filterMenuAppearance()
  return createPortal(<div className={`filter-menu${appearance.className}`} role="dialog" aria-label={`${column.label} filter`} ref={rootRef} style={{ ...position, ...appearance.style }} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      if (advancedOpen) closeAdvanced('escape')
      else { onClose(); if (triggerElement?.isConnected) triggerElement.focus({ preventScroll: true }) }
    }
    else if (isFilterApplyKey(event, rootRef.current)) { event.preventDefault(); apply() }
  }}>
    <div className="filter-menu-heading"><div className="filter-title"><strong>{column.label}</strong></div><button type="button" aria-label="Close filter" onClick={() => { onClose(); if (triggerElement?.isConnected) triggerElement.focus() }}><X /></button></div>
    <div className="filter-menu-content">
    {showSort && <div className="filter-sort-actions" aria-label="Sort values">
      <button type="button" aria-pressed={sortDirection === 'asc'} title={numeric ? 'Smallest to largest' : 'Sort A to Z'} onClick={() => onSort('asc')}><ArrowUpAZ /><span>{numeric ? 'Smallest first' : 'A to Z'}</span></button>
      <button type="button" aria-pressed={sortDirection === 'desc'} title={numeric ? 'Largest to smallest' : 'Sort Z to A'} onClick={() => onSort('desc')}><ArrowDownAZ /><span>{numeric ? 'Largest first' : 'Z to A'}</span></button>
      {hasSort && <button type="button" className="filter-sort-reset" onClick={() => onSort(null)} title="Restore original order">Reset</button>}
    </div>}
    <label className="filter-field-label filter-value-search">Search values<input ref={searchInputRef} type="search" value={valueSearch} onChange={(event) => updateValueSearch(event.target.value)} placeholder="Type to find a value…" /></label>
    <div className="filter-selection-tools">
      <label className="filter-select-visible"><input type="checkbox" checked={allDisplayedSelected} onChange={toggleDisplayedValues} /> {searchMode ? 'Select visible' : 'Select all visible'}</label>
      <div><button type="button" onClick={() => selectAllValues(true)}>{searchMode ? 'All results' : 'All'}</button><button type="button" onClick={() => selectAllValues(false)}>{searchMode ? 'No results' : 'None'}</button></div>
    </div>
    {searchMode && Array.isArray(currentFilter.selected) && <label className="filter-add-selection"><input type="checkbox" checked={addCurrentSelection} onChange={(event) => setAddCurrentSelection(event.target.checked)} /> Add current selection to filter</label>}
    <div className="filter-values-heading"><span>{searchMode ? `${searchSelection.size} search results selected · showing ${displayedValues.length} of ${selectableValues.length} (${searchedValues.length} matches)` : `${selectedCount} of ${values.length} selected · showing ${displayedValues.length} of ${selectableValues.length}`}</span><label><input type="checkbox" checked={selectedOnly} onChange={(event) => setSelectedOnly(event.target.checked)} /> Selected only</label></div>
    <div className="filter-values-list" role="group" aria-label={`${column.label} values`}>
      {displayedValues.length ? displayedValues.map((value) => <label key={value} title={value || 'Blank value'}>
        <input type="checkbox" checked={selectedSet.has(value)} onChange={() => toggleValue(value)} />
        <span>{value || '(Blanks)'}</span>
      </label>) : <p className="filter-no-values">{selectedOnly ? 'No selected values match this search.' : 'No matching values.'}</p>}
    </div>
    <div className="filter-advanced">
      <button ref={advancedTriggerRef} type="button" className="filter-advanced-toggle"
        aria-haspopup="dialog" aria-controls={advancedDialogId} aria-expanded={advancedOpen}
        onClick={() => advancedOpen ? closeAdvanced('trigger') : setAdvancedOpen(true)}>
        <span>Advanced filter</span>
        <small>{draft.condition || draft.search || draft.min !== '' && draft.min !== undefined || draft.max !== '' && draft.max !== undefined ? 'Active' : 'Optional'}</small>
        <span aria-hidden="true">›</span>
      </button>
      {advancedOpen && <AdvancedFilterPopover id={advancedDialogId} anchorRef={advancedTriggerRef} parentRef={rootRef} popupRef={advancedRootRef} initialFocusRef={conditionSelectRef} onRequestClose={closeAdvanced}>
        {rangeBounds && numeric && <div className="filter-condition-inputs cost-sheet-filter-range">
          <label>Minimum, inclusive
            <input name="min" autoComplete="off" aria-label="Minimum inclusive value"
              aria-invalid={Boolean(conditionError) && invalidGroup === 'bounds'}
              aria-describedby={conditionError ? `${fieldId}-error` : undefined}
              type="text" inputMode="decimal" value={draft.min ?? ''}
              onChange={(event) => updateDraft({ min: event.target.value })} />
          </label>
          <label>Maximum, inclusive
            <input name="max" autoComplete="off" aria-label="Maximum inclusive value"
              aria-invalid={Boolean(conditionError) && invalidGroup === 'bounds'}
              aria-describedby={conditionError ? `${fieldId}-error` : undefined}
              type="text" inputMode="decimal" value={draft.max ?? ''}
              onChange={(event) => updateDraft({ max: event.target.value })} />
          </label>
        </div>}
        <div className="filter-condition">
          <label className="filter-field-label">{numeric ? 'Number condition' : 'Text condition'}
            <select ref={conditionSelectRef} name="condition" value={draft.condition} onChange={(event) => updateDraft({ condition: event.target.value, conditionValue: '', conditionValue2: '' })}>
              <option value="">No condition</option>
              {(numeric ? numberConditions : textConditions).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </label>
          {draft.condition && !['isBlank', 'isNotBlank'].includes(draft.condition) && <div className="filter-condition-inputs">
            <label htmlFor={`${fieldId}-value`}>{draft.condition === 'between' ? 'From' : 'Value'}
              <input id={`${fieldId}-value`} name="conditionValue" autoComplete="off" aria-label="Filter condition value"
                aria-invalid={Boolean(conditionError) && invalidGroup === 'condition'}
                aria-describedby={conditionError ? `${fieldId}-error` : undefined}
                type="text" inputMode={numeric ? 'decimal' : 'text'} value={draft.conditionValue}
                onChange={(event) => updateDraft({ conditionValue: event.target.value })} />
            </label>
            {draft.condition === 'between' && <label htmlFor={`${fieldId}-upper`}>To
              <input id={`${fieldId}-upper`} name="conditionValue2" autoComplete="off" aria-label="Filter condition upper value"
                aria-invalid={Boolean(conditionError) && invalidGroup === 'condition'}
                aria-describedby={conditionError ? `${fieldId}-error` : undefined}
                type="text" inputMode="decimal" value={draft.conditionValue2}
                onChange={(event) => updateDraft({ conditionValue2: event.target.value })} />
            </label>}
          </div>}
          {conditionError && <p id={`${fieldId}-error`} className="filter-condition-error" role="alert">{conditionError}</p>}
        </div>
        <label className="filter-field-label filter-text-search">Filter rows containing
          <input name="rowSearch" autoComplete="off" type="search" value={draft.search}
            onChange={(event) => updateDraft({ search: event.target.value })} placeholder={`Text in ${column.label}…`} />
        </label>
      </AdvancedFilterPopover>}
    </div>
    </div>
    <div className="filter-menu-footer">
      <button type="button" className="filter-clear" onClick={() => { setDraft({ ...DEFAULT_FILTER }); setValueSearch(''); setSearchSelection(new Set()); setConditionError(''); onClear() }}>Clear filter</button>
      <button type="button" className="filter-apply" disabled={searchMode && searchedValues.length === 0} onClick={apply}><Check /> Apply</button>
    </div>
  </div>, document.body)
}
