import { useEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'

export function RfiSheetTabs({ sheets, activeSheetId, disabled, onSelect, onCreate, onRename, onMove, onDelete }) {
  const [editing, setEditing] = useState(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [openSheetId, setOpenSheetId] = useState(null)
  const [menuPosition, setMenuPosition] = useState(null)
  const menuRef = useRef(null)
  const triggerRefs = useRef(new Map())
  const triggerForFocus = useRef(null)
  const beginEdit = (sheet, create = false) => { setEditing({ id: sheet?.id ?? null, create }); setName(create ? '' : sheet.name); setError('') }
  const closeMenu = (restoreFocus = false) => {
    const trigger = triggerForFocus.current
    setOpenSheetId(null); setMenuPosition(null)
    if (restoreFocus) requestAnimationFrame(() => trigger?.focus())
  }
  const toggleMenu = (sheetId) => {
    if (openSheetId === sheetId) { closeMenu(); return }
    triggerForFocus.current = triggerRefs.current.get(sheetId) ?? null
    setOpenSheetId(sheetId)
  }
  useEffect(() => {
    if (!openSheetId) return undefined
    const sheet = sheets.find((item) => item.id === openSheetId)
    if (!sheet) return undefined
    const trigger = triggerRefs.current.get(openSheetId)
    const rect = trigger?.getBoundingClientRect()
    if (!rect) return undefined
    const menuWidth = 164
    const menuHeight = 160
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8))
    const top = rect.bottom + menuHeight + 8 <= window.innerHeight ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4)
    setMenuPosition({ left, top })
    const onPointerDown = (event) => {
      if (!menuRef.current?.contains(event.target) && !trigger?.contains(event.target)) closeMenu()
    }
    const onKeyDown = (event) => { if (event.key === 'Escape') { event.preventDefault(); closeMenu(true) } }
    const onScroll = () => closeMenu()
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [openSheetId, sheets])
  const submit = async (event) => {
    event.preventDefault()
    try {
      if (editing.create) await onCreate(name)
      else await onRename(editing.id, name)
      setEditing(null)
    } catch (reason) { setError(reason.message) }
  }

  return <div className="rfi-sheet-area">
    <div className="rfi-sheet-tabs" role="tablist" aria-label="RFI worksheets">
      {sheets.map((sheet) => <div className={`rfi-sheet-tab${sheet.id === activeSheetId ? ' is-active' : ''}`} key={sheet.id}>
        <button type="button" role="tab" id={`rfi-tab-${sheet.id}`} aria-selected={sheet.id === activeSheetId} aria-controls={`rfi-panel-${sheet.id}`} disabled={disabled} onClick={() => onSelect(sheet.id)}>
          <span>{sheet.name}</span><small>{sheet.rows.length}</small>
        </button>
        <button type="button" className="rfi-sheet-menu-trigger" ref={(node) => node ? triggerRefs.current.set(sheet.id, node) : triggerRefs.current.delete(sheet.id)} aria-label={`Actions for ${sheet.name}`} aria-haspopup="menu" aria-expanded={openSheetId === sheet.id} aria-controls="rfi-sheet-action-menu" disabled={disabled} onClick={() => toggleMenu(sheet.id)}>•••</button>
      </div>)}
      <button type="button" className="rfi-sheet-add" disabled={disabled || sheets.length >= 20} onClick={() => beginEdit(null, true)}><Plus size={14} aria-hidden="true" /> New sheet</button>
    </div>
    {openSheetId && menuPosition && (() => {
      const sheetIndex = sheets.findIndex((sheet) => sheet.id === openSheetId)
      const sheet = sheets[sheetIndex]
      if (!sheet) return null
      const dismiss = () => { setOpenSheetId(null); setMenuPosition(null) }
      return <div ref={menuRef} id="rfi-sheet-action-menu" className="rfi-sheet-action-menu" role="menu" aria-label={`Actions for ${sheet.name}`} style={menuPosition}>
        <button type="button" role="menuitem" onClick={() => { dismiss(); beginEdit(sheet) }}>Rename</button>
        <button type="button" role="menuitem" disabled={sheetIndex === 0 || sheetIndex === 1} onClick={() => { dismiss(); onMove(sheet.id, sheetIndex - 1) }}>Move left</button>
        <button type="button" role="menuitem" disabled={sheetIndex === 0 || sheetIndex === sheets.length - 1} onClick={() => { dismiss(); onMove(sheet.id, sheetIndex + 1) }}>Move right</button>
        <button type="button" role="menuitem" className="is-danger" disabled={sheetIndex === 0} onClick={() => { dismiss(); onDelete(sheet) }}>Delete</button>
      </div>
    })()}
    {editing && <form className="rfi-sheet-name-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor="rfi-sheet-name">{editing.create ? 'New sheet name' : 'Rename sheet'}</label>
      <input id="rfi-sheet-name" autoFocus maxLength={31} value={name} onChange={(event) => { setName(event.target.value); setError('') }} aria-invalid={Boolean(error)} aria-describedby={error ? 'rfi-sheet-name-error' : undefined} />
      {error && <span id="rfi-sheet-name-error" role="alert">{error}</span>}
      <button type="submit" className="primary-button">{editing.create ? 'Create sheet' : 'Save name'}</button>
      <button type="button" className="secondary-button" onClick={() => setEditing(null)}><X size={14} aria-hidden="true" /> Cancel</button>
    </form>}
  </div>
}
