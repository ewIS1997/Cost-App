import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { AnchoredPanel } from './AnchoredPanel.jsx'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { notify } from '../../stores/uiStore.js'
import { boqCategoryLabel, normalizeBoqCategoryName, UNCATEGORIZED } from '../../domain/boqCategories.js'
import { boqCategorySuggestions } from '../../domain/boqCategorySuggestions.js'

export function BoqCategoryPicker({ projectId, itemKeys = [], anchor, onClose, startInManageMode = false }) {
  const project = useWorkspaceStore((state) => state.project)
  const change = useWorkspaceStore((state) => state.changeBoqCategory)
  const [managing, setManaging] = useState(startInManageMode)
  const [createName, setCreateName] = useState('')
  const [renameName, setRenameName] = useState('')
  const [query, setQuery] = useState('')
  const [highlighted, setHighlighted] = useState(0)
  const [editing, setEditing] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fieldError, setFieldError] = useState('')
  const searchRef = useRef(null)
  const createRef = useRef(null)
  const renameRef = useRef(null)
  const renameTriggerRefs = useRef(new Map())
  const definitions = project?.id === projectId ? project.boqCategoryDefinitions ?? [] : []
  const keys = [...new Set(itemKeys)]
  const count = keys.length
  const itemLabel = `${count} BOQ item${count === 1 ? '' : 's'}`
  const assignments = project?.boqCategoryAssignments ?? {}
  const current = new Set(keys.map((key) => assignments[key] ?? null))
  const shared = current.size === 1 ? [...current][0] : undefined
  const currentLabel = shared === undefined ? 'Mixed categories' : shared === null ? UNCATEGORIZED : boqCategoryLabel(project, keys[0])
  const { matches, name: proposedName, canCreate } = boqCategorySuggestions(definitions, query)
  const options = [...matches.map((item) => ({ type: 'assign', item })), ...(canCreate ? [{ type: 'create' }] : [])]
  const activeIndex = Math.min(highlighted, options.length - 1)
  useEffect(() => {
    if (!managing && activeIndex >= 0) document.getElementById(`boq-category-option-${activeIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, managing, query])
  const counts = Object.values(assignments).reduce((result, id) => result.set(id, (result.get(id) ?? 0) + 1), new Map())
  const theme = [...(document.querySelector('.app-shell')?.classList ?? [])].find((name) => name.startsWith('theme-')) ?? ''
  const close = () => { if (!busy) onClose() }
  const run = async (operation, success, closeOnSuccess = true) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await change(projectId, operation)
      notify(success)
      if (closeOnSuccess) onClose()
      else { setCreateName(''); setRenameName(''); setEditing(null); setDeleting(null) }
    } catch (reason) {
      setError(`${reason.message} Review the selection and try again.`)
    } finally { setBusy(false) }
  }
  const submitName = (type, name, categoryId) => {
    try { normalizeBoqCategoryName(name, definitions, categoryId); setFieldError('') }
    catch (reason) { setFieldError(reason.message); (type === 'rename' ? renameRef : managing ? createRef : searchRef).current?.focus(); return }
    const action = type === 'create' && !managing ? { type, name, keys } : { type, name, ...(categoryId ? { categoryId } : {}) }
    void run(action, type === 'rename' ? 'Category renamed.' : managing ? 'Category created.' : `Categorized ${itemLabel}.`, type === 'create' && !managing)
  }
  const createForm = <form onSubmit={(event) => { event.preventDefault(); submitName('create', createName) }}>
    <label htmlFor="boq-category-create">{managing ? 'New category' : 'Create new category'}</label>
    <div className="boq-category-form-line"><input id="boq-category-create" ref={createRef} name="boq-category-create" autoComplete="off" value={createName} maxLength={80} aria-invalid={Boolean(fieldError && !editing)} aria-describedby={fieldError && !editing ? 'boq-category-name-error' : undefined} disabled={busy || Boolean(editing)} onChange={(event) => { setCreateName(event.target.value); setFieldError('') }} placeholder="Category name" /><button type="submit" disabled={busy || Boolean(editing) || !createName.trim()}>{busy ? 'Saving…' : managing ? 'Create' : 'Create & Assign'}</button></div>
    {fieldError && !editing && <small id="boq-category-name-error" className="form-error" role="alert">{fieldError}</small>}
  </form>
  const chooseOption = (option) => {
    if (!option || busy) return
    if (option.type === 'create') submitName('create', proposedName)
    else void run({ type: 'assign', categoryId: option.item.id, keys }, `Categorized ${itemLabel}.`)
  }
  return <>
    {managing ? <Modal title="Manage BOQ categories" onClose={close} initialFocusRef={createRef} className={theme}>
       <div className="modal-body boq-category-picker boq-category-management">
         <p className="boq-category-management-intro">Create and organize reusable categories for this project’s BOQ items.</p>
         {error && <p className="form-error" role="alert">{error}</p>}
         <section className="boq-category-create-section" aria-labelledby="boq-category-create-heading"><h3 id="boq-category-create-heading">Create category</h3>{createForm}</section>
         <section className="boq-category-existing-section" aria-labelledby="boq-category-existing-heading">
           <div className="boq-category-section-heading"><h3 id="boq-category-existing-heading">Existing categories</h3><span>{definitions.length}</span></div>
           {definitions.length ? <div className="boq-category-management-list" aria-label="Existing BOQ categories">
             {definitions.map((item) => <div className="boq-category-manage-row" key={item.id}>
               {editing === item.id ? <form onSubmit={(event) => { event.preventDefault(); submitName('rename', renameName, item.id) }}><label htmlFor="boq-category-rename">Rename {item.name}</label><div className="boq-category-form-line"><input id="boq-category-rename" ref={renameRef} name="boq-category-rename" autoComplete="off" maxLength={80} value={renameName} aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? 'boq-category-rename-error' : undefined} disabled={busy} onChange={(event) => { setRenameName(event.target.value); setFieldError('') }} /><button type="submit" disabled={busy || !renameName.trim()}>{busy ? 'Saving…' : 'Save'}</button><button type="button" disabled={busy} onClick={() => { setEditing(null); setFieldError(''); renameTriggerRefs.current.get(item.id)?.focus() }}>Cancel</button></div>{fieldError && <small id="boq-category-rename-error" className="form-error" role="alert">{fieldError}</small>}</form> : <><span title={item.name}><strong>{item.name}</strong><small>{counts.get(item.id) ?? 0} BOQ items</small></span><div className="boq-category-row-actions"><button type="button" ref={(node) => { if (node) renameTriggerRefs.current.set(item.id, node); else renameTriggerRefs.current.delete(item.id) }} disabled={busy} onClick={() => { setEditing(item.id); setRenameName(item.name); setFieldError(''); requestAnimationFrame(() => renameRef.current?.focus()) }}>Rename</button><button type="button" className="boq-category-delete-action" disabled={busy} onClick={() => setDeleting(item)}>Delete</button></div></>}
             </div>)}
           </div> : <p className="boq-category-empty" role="status">No categories yet. Create one above to organize BOQ items.</p>}
         </section>
        {!startInManageMode && <button type="button" className="secondary-button" disabled={busy} onClick={() => { setManaging(false); setError(''); requestAnimationFrame(() => searchRef.current?.focus()) }}>Back to assignment</button>}
      </div>
    </Modal> : <AnchoredPanel anchor={anchor} onClose={close} label="Assign BOQ category" initialFocusRef={searchRef} className="boq-category-picker">
      <div className="boq-category-panel-heading"><div><h2>Assign Category</h2><p>{itemLabel} selected · Current: <strong>{currentLabel}</strong></p></div><button type="button" aria-label="Close category picker" disabled={busy} onClick={close}>×</button></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <label htmlFor="boq-category-search">Category name</label><input id="boq-category-search" ref={searchRef} name="boq-category-search" autoComplete="off" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="boq-category-options" aria-activedescendant={activeIndex >= 0 ? `boq-category-option-${activeIndex}` : undefined} aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? 'boq-category-search-error' : undefined} disabled={busy} maxLength={80} value={query} onChange={(event) => { setQuery(event.target.value); setHighlighted(0); setFieldError('') }} onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setHighlighted((index) => (Math.min(index, options.length - 1) + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % (options.length || 1)) }
        else if (event.key === 'Enter' && options.length) { event.preventDefault(); chooseOption(options[activeIndex]) }
      }} placeholder="Type to find or create a category" />
      {fieldError && <small id="boq-category-search-error" className="form-error" role="alert">{fieldError}</small>}
      <div id="boq-category-options" className="boq-category-options" role="listbox" aria-label="Existing categories and create option">{options.map((option, index) => option.type === 'assign' ? <button type="button" role="option" tabIndex={-1} id={`boq-category-option-${index}`} key={option.item.id} className={`${shared === option.item.id ? 'is-current ' : ''}${activeIndex === index ? 'is-highlighted' : ''}`} aria-selected={activeIndex === index} disabled={busy} onMouseEnter={() => setHighlighted(index)} onClick={() => chooseOption(option)}><span>{option.item.name}</span>{shared === option.item.id && <small>Current</small>}</button> : <button type="button" role="option" tabIndex={-1} id={`boq-category-option-${index}`} key="create" className={`boq-category-create-option${activeIndex === index ? ' is-highlighted' : ''}`} aria-selected={activeIndex === index} disabled={busy} onMouseEnter={() => setHighlighted(index)} onClick={() => chooseOption(option)}>Create “{proposedName}” &amp; Assign</button>)}
        {!options.length && <p role="status">{definitions.length ? 'No matching categories.' : 'No categories yet. Type a name to create one.'}</p>}
      </div>
      <div className="boq-category-panel-actions"><button type="button" disabled={busy || !keys.some((key) => assignments[key])} onClick={() => void run({ type: 'assign', categoryId: null, keys }, `Removed category from ${itemLabel}.`)}>Remove Category</button><button type="button" disabled={busy} onClick={() => { setManaging(true); setError('') }}>Manage Categories…</button></div>
    </AnchoredPanel>}
    {deleting && <ConfirmDialog title="Delete BOQ category?" danger confirmLabel={busy ? 'Deleting…' : 'Delete category'} busy={busy} onClose={() => { if (!busy) setDeleting(null) }} onConfirm={() => void run({ type: 'delete', categoryId: deleting.id }, 'Category deleted; its BOQ items are now uncategorized.', false)}>
      Delete <strong>{deleting.name}</strong>? {counts.get(deleting.id) ?? 0} BOQ items will become {UNCATEGORIZED}. Their costs and rows will not change.
      {error && <p className="form-error" role="alert">{error}</p>}
    </ConfirmDialog>}
  </>
}
