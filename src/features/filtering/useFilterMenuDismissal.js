import { useEffect } from 'react'

export function useFilterMenuDismissal({ rootRef, triggerElement, advancedRootRef, advancedTriggerRef, advancedOpen, onClose, onAdvancedClose }) {
  useEffect(() => {
    const onPointerDown = (event) => {
      if (advancedRootRef.current?.contains(event.target) || advancedTriggerRef.current?.contains(event.target)) return
      if (rootRef.current?.contains(event.target)) {
        if (advancedOpen) onAdvancedClose('parent-interaction')
        return
      }
      if (!triggerElement?.contains(event.target)) onClose()
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (advancedOpen) onAdvancedClose('escape')
      else {
        onClose()
        if (triggerElement?.isConnected) triggerElement.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [rootRef, triggerElement, advancedRootRef, advancedTriggerRef, advancedOpen, onClose, onAdvancedClose])
}
