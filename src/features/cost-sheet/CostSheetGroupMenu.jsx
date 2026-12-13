import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export function CostSheetGroupMenu({ menu, items, onChoose, onClose }) {
  const ref = useRef(null)

  useEffect(() => {
    ref.current?.querySelector('button')?.focus({ preventScroll: true })
    const dismiss = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(true) }
    }
    const outside = (event) => { if (!ref.current?.contains(event.target)) onClose(false) }
    const scroll = (event) => { if (!ref.current?.contains(event.target)) onClose(false) }
    document.addEventListener('keydown', dismiss)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('keydown', dismiss)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [onClose])

  return createPortal(<div ref={ref} className="cost-sheet-group-menu" role="menu" aria-label={menu.kind === 'add' ? 'Add to group' : 'Remove from group'} style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 268)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 330)) }}>
    <p>{menu.kind === 'add' ? 'Add to group' : 'Remove member'}</p>
    {items.map((item) => <button type="button" role="menuitem" key={item.key} onClick={() => onChoose(item.key)}>{item.label}</button>)}
  </div>, document.body)
}
