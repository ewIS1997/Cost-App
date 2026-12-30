import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

export function Modal({ title, children, onClose, size, initialFocusRef, className = '', portalTarget }) {
  const dialogRef = useRef(null)
  const restoreRef = useRef(null)
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => {
    restoreRef.current = document.activeElement
    const dialog = dialogRef.current
    const focusable = () => [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((item) => !item.disabled && item.getClientRects().length > 0 && getComputedStyle(item).visibility !== 'hidden')
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { if (event.defaultPrevented) return; onCloseRef.current() }
      if (event.key !== 'Tab') return
      const items = focusable(); if (!items.length) { event.preventDefault(); return }
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1).focus() }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus() }
    }
    dialog.addEventListener('keydown', onKeyDown); (initialFocusRef?.current ?? dialog.querySelector('[autofocus]') ?? focusable()[0])?.focus()
    return () => {
      dialog.removeEventListener('keydown', onKeyDown)
      const previous = restoreRef.current
      if (previous?.isConnected && previous !== document.body) previous.focus?.()
      else document.querySelector('.grid-spacer[role="grid"][tabindex="0"]')?.focus()
    }
  }, [initialFocusRef])
  return createPortal(<div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onCloseRef.current() }}>
     <section className={`modal${size ? ` modal-${size}` : ''} ${className}`} ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="modal-title">
       <header><h2 id="modal-title">{title}</h2><button type="button" onClick={onClose} aria-label="Close dialog">×</button></header>{children}
    </section>
  </div>, portalTarget ?? document.body)
}

export function ConfirmDialog({ title, children, confirmLabel = 'Confirm', danger = false, busy = false, onConfirm, onClose }) {
  return <Modal title={title} onClose={onClose}><div className="modal-body">{children}</div><footer className="modal-actions"><button className="secondary-button" type="button" disabled={busy} onClick={onClose}>Cancel</button><button className={danger ? 'danger-button' : 'primary-button'} type="button" disabled={busy} onClick={onConfirm}>{confirmLabel}</button></footer></Modal>
}
