import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export function AnchoredPanel({ anchor, onClose, label, children, initialFocusRef, className = '' }) {
  const panelRef = useRef(null)
  const closeRef = useRef(onClose)
  useLayoutEffect(() => { closeRef.current = onClose }, [onClose])
  const lastRect = useRef(null)
  const [position, setPosition] = useState({ top: 8, left: 8 })
  const [compact, setCompact] = useState(() => window.innerWidth <= 640)
  useLayoutEffect(() => {
    const update = () => {
      setCompact(window.innerWidth <= 640)
      if (anchor?.isConnected) lastRect.current = anchor.getBoundingClientRect()
      const rect = lastRect.current
      const panel = panelRef.current
      if (!rect || !panel) return
      const margin = 8
      const width = panel.offsetWidth
      const height = panel.offsetHeight
      const next = {
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin)),
        top: rect.bottom + height + margin <= window.innerHeight ? rect.bottom + 4
          : rect.top - height - 4 >= margin ? rect.top - height - 4
            : Math.max(margin, window.innerHeight - height - margin),
      }
      setPosition((previous) => previous.left === next.left && previous.top === next.top ? previous : next)
    }
    update()
    const observer = new ResizeObserver(update)
    if (panelRef.current) observer.observe(panelRef.current)
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    return () => { observer.disconnect(); window.removeEventListener('resize', update); document.removeEventListener('scroll', update, true) }
  }, [anchor])
  useEffect(() => {
    const previous = anchor?.isConnected ? anchor : document.activeElement
    const frame = requestAnimationFrame(() => initialFocusRef?.current?.focus())
    const keydown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); return }
      if (event.key !== 'Tab' || window.innerWidth > 640) return
      const items = [...(panelRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? [])]
        .filter((element) => element.getClientRects().length)
      if (!items.length) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1).focus() }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus() }
    }
    const outside = (event) => { if (!panelRef.current?.contains(event.target) && !anchor?.contains(event.target)) closeRef.current() }
    document.addEventListener('keydown', keydown, true)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('pointerdown', outside, true)
      if (previous?.isConnected) previous.focus?.()
      else document.querySelector('.grid-spacer[role="grid"], .report-summary-table')?.focus?.()
    }
  }, [anchor, initialFocusRef])
  const theme = [...(document.querySelector('.app-shell')?.classList ?? [])].find((name) => name.startsWith('theme-')) ?? ''
  return createPortal(<div ref={panelRef} role="dialog" aria-label={label} aria-modal={compact ? 'true' : undefined}
    className={`boq-anchored-panel ${className} ${theme}${compact ? ' is-compact' : ''}`}
    style={compact ? undefined : position}>{children}</div>, document.body)
}
