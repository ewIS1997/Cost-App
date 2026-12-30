import { useLayoutEffect, useState } from 'react'
import { positionAdvancedFilter } from './advancedFilterPosition.js'

export function useAdvancedFilterPosition(anchorRef, parentRef, panelRef, onAnchorRemoved) {
  const [position, setPosition] = useState(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchorElement = anchorRef.current
    const parentElement = parentRef.current
    if (!panel || !anchorElement || !parentElement) return
    let frame = null
    const update = () => {
      frame = null
      if (!anchorElement.isConnected || !parentElement.isConnected) {
        onAnchorRemoved('anchor-removed')
        return
      }
      // Layout sizes are unaffected by the inner panel's opening transform.
      const styles = window.getComputedStyle(panel)
      const sections = [...panel.children]
      const height = sections.reduce((sum, child) => sum + Math.max(child.scrollHeight, child.offsetHeight), 0)
        + (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0)
        + (parseFloat(styles.borderTopWidth) || 0) + (parseFloat(styles.borderBottomWidth) || 0)
        + Math.max(0, sections.length - 1) * (parseFloat(styles.rowGap) || 0)
      const next = positionAdvancedFilter(parentElement.getBoundingClientRect(), anchorElement.getBoundingClientRect(), window.innerWidth, window.innerHeight, height)
      setPosition((current) => current && Object.keys(next).every((key) => next[key] === current[key]) ? current : next)
    }
    const schedule = () => { if (frame === null) frame = window.requestAnimationFrame(update) }
    const resizeObserver = new ResizeObserver(schedule)
    for (const element of [panel, ...panel.children, anchorElement, parentElement]) resizeObserver.observe(element)
    const mutationObserver = new MutationObserver(schedule)
    mutationObserver.observe(panel, { childList: true, subtree: true, characterData: true })
    // Detect anchor removal even when it does not produce a resize event.
    const anchorObserver = new MutationObserver(schedule)
    anchorObserver.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    update()
    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      anchorObserver.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [anchorRef, parentRef, panelRef, onAnchorRemoved])
  return position
}
