import { Fragment, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

function Highlight({ value, query }) {
  const parts = query.match(/[\p{L}\p{N}]+/gu) ?? []
  if (!parts.length) return value
  return value.split(new RegExp(`(${parts.join('|')})`, 'giu')).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)
}

export function WritingMenu({ id, items, active, onPick, anchor, ghost, previewRef }) {
  const menu = useRef(null)
  useLayoutEffect(() => {
    const element = menu.current
    const position = () => {
      const rect = anchor()
      if (!rect) return
      let bottom = rect.bottom
      const preview = previewRef?.current
      if (preview) {
        const { fieldRect, lineStart, lineEnd } = rect
        Object.assign(preview.style, { font: rect.font, width: 'max-content', left: `${rect.left}px`, top: `${rect.top}px` })
        if (preview.offsetWidth > lineEnd - rect.left) {
          // Continue on the next line only if the entire suffix fits in the editor.
          Object.assign(preview.style, { left: `${lineStart}px`, top: `${rect.bottom}px`, width: `${Math.max(0, lineEnd - lineStart)}px` })
        }
        const box = preview.getBoundingClientRect()
        const visible = box.width > 0 && box.height > 0 && box.top >= Math.max(0, fieldRect.top)
          && box.left >= Math.max(0, fieldRect.left) && box.right <= Math.min(window.innerWidth, fieldRect.right)
          && box.bottom <= Math.min(window.innerHeight, fieldRect.bottom)
        preview.style.visibility = visible ? 'visible' : 'hidden'
        element.querySelector('kbd').hidden = !visible
        if (visible) bottom = Math.max(bottom, box.bottom)
      }
      const below = window.innerHeight - bottom - 10
      const above = rect.top - 10
      const flip = below < 270 && above > below
      Object.assign(element.style, {
        left: `${Math.max(6, Math.min(rect.left, window.innerWidth - element.offsetWidth - 6))}px`,
        maxHeight: `${Math.max(0, Math.min(310, flip ? above : below))}px`,
        bottom: flip ? `${window.innerHeight - rect.top + 4}px` : 'auto',
        top: flip ? 'auto' : `${bottom + 4}px`,
      })
    }
    const scroll = event => { if (!element.contains(event.target)) position() }
    position()
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', position)
    return () => { window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', position) }
  }, [anchor, previewRef])
  useLayoutEffect(() => {
    const selected = menu.current.querySelector('[aria-selected="true"]')
    if (selected) selected.scrollIntoView({ block: 'nearest' })
  }, [active])
  return createPortal(<>
    {ghost && <span aria-hidden="true" className="writing-preview" ref={previewRef}>{ghost.suffix}</span>}
    <div id={id} className="writing-menu" role="listbox" ref={menu} aria-label="Writing suggestions" onPointerDown={event => { event.preventDefault(); event.stopPropagation() }} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      {items.map((item, i) => <Fragment key={`${item.kind}-${item.value}`}>
        {item.kind !== items[i - 1]?.kind && <div role="presentation" className="writing-group">{item.kind}</div>}
        <div id={`${id}-option-${i}`} role="option" aria-selected={active === i} onClick={event => { event.stopPropagation(); onPick(i) }}>
          <span><Highlight {...item} /></span>{!i && ghost && <kbd>Tab</kbd>}
        </div>
      </Fragment>)}
      <div className="writing-help">↑ ↓ Navigate · Enter Accept · Esc Dismiss</div>
    </div>
  </>, document.body)
}
