import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Sheet as Sheets, X } from 'lucide-react'
import './worksheetSelector.css'

export function CostSheetWorksheetSelector({ sheets, scope, disabled, onChange }) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState(null)
  const [search, setSearch] = useState('')
  const root = useRef(null)
  const trigger = useRef(null)
  useEffect(() => {
    if (!open) return
    const dismiss = event => { if (!root.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])
  const close = () => { setOpen(false); trigger.current?.focus() }
  const selected = scope.ids
  const label = !selected ? `Entire project (${sheets.length})` : selected.length === 1 ? scope.sheets[0].name : `${selected.length} of ${sheets.length} worksheets`
  const matches = sheets.filter(sheet => sheet.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  return <div className={`worksheet-scope${selected ? ' is-preview' : ''}`}>
    <div ref={root} className="scope-picker" onKeyDown={event => { if (open && event.key === 'Escape') close() }}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
      <button type="button" ref={trigger} className="secondary-button" disabled={disabled} aria-expanded={open} aria-label={`Worksheets: ${label}`}
        onClick={() => { setDraft(selected); setSearch(''); setOpen(!open) }}><Sheets size={16} /> {label} <ChevronDown size={15} /></button>
      {open && <div className="scope-menu" role="group" aria-label="Choose worksheets">
        <input autoFocus type="search" aria-label="Search worksheets" placeholder="Search worksheets" value={search} onChange={event => setSearch(event.target.value)} />
        <label><input type="checkbox" checked={draft === null} onChange={() => setDraft(draft === null ? [] : null)} /> Entire project (includes unassigned)</label>
        <div className="scope-actions">
          <button type="button" className="cost-sheet-clear-filters" onClick={() => setDraft(sheets.map(sheet => sheet.id))}>Select all worksheets</button>
          <button type="button" className="cost-sheet-clear-filters" onClick={() => setDraft([])}>Clear selection</button>
        </div>
        <div className="scope-options">
          {matches.map(sheet => <label key={sheet.id}><input type="checkbox" checked={draft?.includes(sheet.id) ?? false}
            onChange={event => setDraft(event.target.checked ? [...(draft ?? []), sheet.id] : draft.filter(id => id !== sheet.id))} />{sheet.name}</label>)}
          {!matches.length && <p>No matching worksheets.</p>}
        </div>
        <div className="scope-actions"><span>{draft === null ? 'Entire project' : `${draft.length} selected`}</span>
          <button type="button" className="secondary-button" onClick={close}>Cancel</button>
          <button type="button" className="primary-button" disabled={disabled || draft?.length === 0} onClick={() => { onChange(draft); close() }}>Apply</button>
        </div>
      </div>}
    </div>
    {selected && <><strong>Read-only preview · {selected.length} of {sheets.length}</strong>
      {(expanded ? scope.sheets : scope.sheets.slice(0, 3)).map(sheet => <button type="button" className="scope-chip" key={sheet.id} disabled={disabled} aria-label={`Remove ${sheet.name}`}
        onClick={() => onChange(selected.filter(id => id !== sheet.id))}>{sheet.name} <X size={13} /></button>)}
      {selected.length > 3 && <button type="button" className="cost-sheet-clear-filters" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer' : `+${selected.length - 3} more`}</button>}
      <button type="button" className="cost-sheet-clear-filters" disabled={disabled} onClick={() => onChange(null)}>Entire project</button>
      <small>Fixed amounts are allocated proportionally. Unassigned items are excluded.</small>
    </>}
  </div>
}
