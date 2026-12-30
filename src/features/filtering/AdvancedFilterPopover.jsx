import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { filterMenuAppearance } from './filterMenuAppearance.js'
import { isFilterApplyKey } from './filterMenuEvents.js'
import { useAdvancedFilterPosition } from './useAdvancedFilterPosition.js'

export function AdvancedFilterPopover({ id, anchorRef, parentRef, popupRef, initialFocusRef, onRequestClose, children }) {
  const panelRef = useRef(null)
  const position = useAdvancedFilterPosition(anchorRef, parentRef, panelRef, onRequestClose)
  const appearance = filterMenuAppearance()
  useLayoutEffect(() => {
    const invalid = popupRef.current?.querySelector('[aria-invalid="true"]')
    const field = invalid ?? initialFocusRef.current
    field?.focus({ preventScroll: true })
  }, [popupRef, initialFocusRef])

  const onKeyDown = (event) => {
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      onRequestClose('escape')
    } else if (isFilterApplyKey(event, popupRef.current)) {
      event.preventDefault()
      onRequestClose('done')
    } else if (event.key === 'Tab') {
      const controls = [...popupRef.current.querySelectorAll('button,input,select,textarea,[tabindex]')]
        .filter((element) => !element.disabled && element.tabIndex >= 0 && !element.hidden)
      const first = controls[0]
      const last = controls.at(-1)
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
  }
  const { placement = 'overlap', ...geometry } = position ?? {}
  return createPortal(<div ref={popupRef} id={id} role="dialog" aria-labelledby={`${id}-title`}
    className={`filter-menu filter-advanced-popover${appearance.className}`} data-placement={placement}
    style={{ ...geometry, ...appearance.style, visibility: position ? 'visible' : 'hidden' }}
    onKeyDown={onKeyDown} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
    <div ref={panelRef} className="filter-advanced-popover-panel" style={{ maxHeight: geometry.maxHeight }}>
      <div className="filter-menu-heading"><strong id={`${id}-title`}>Advanced Filter</strong><button type="button" aria-label="Close advanced filter" onClick={() => onRequestClose('close-button')}><X aria-hidden="true" /></button></div>
      <div className="filter-advanced-popover-content">{children}<p className="filter-advanced-help">Changes apply when you select Apply in the filter menu.</p></div>
      <div className="filter-advanced-popover-footer"><button type="button" onClick={() => onRequestClose('done')}>Done</button></div>
    </div>
  </div>, document.body)
}
