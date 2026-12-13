import { useLayoutEffect, useState } from 'react'
import { positionFilterMenu } from './filterMenuPosition.js'

export function useFilterMenuPosition(triggerElement, popupRef) {
  const [position, setPosition] = useState(() => positionFilterMenu(
    triggerElement?.getBoundingClientRect() ?? { left: 8, top: 8, bottom: 8 },
    window.innerWidth, window.innerHeight,
  ))
  useLayoutEffect(() => {
    let frame = null
    const update = () => {
      frame = null
      if (!triggerElement?.isConnected || !popupRef.current) return
      const popup = popupRef.current
      // Use intrinsic content height so expanding Advanced can grow a constrained popup.
      const sections = [...popup.children]
      const contentHeight = sections.reduce((total, child) => total + Math.max(child.scrollHeight, child.getBoundingClientRect().height), 0)
      const styles = window.getComputedStyle(popup)
      const measuredHeight = contentHeight + (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0) + (parseFloat(styles.borderTopWidth) || 0) + (parseFloat(styles.borderBottomWidth) || 0) + Math.max(0, sections.length - 1) * (parseFloat(styles.rowGap) || 0)
      const next = positionFilterMenu(triggerElement.getBoundingClientRect(), window.innerWidth, window.innerHeight, { measuredHeight })
      setPosition((current) => Object.keys(next).every((key) => current[key] === next[key]) ? current : next)
    }
    const schedule = () => { if (frame === null) frame = window.requestAnimationFrame(update) }
    const observer = new ResizeObserver(schedule)
    observer.observe(popupRef.current)
    for (const child of popupRef.current.children) observer.observe(child)
    const mutationObserver = new MutationObserver(schedule)
    mutationObserver.observe(popupRef.current, { childList: true, subtree: true, characterData: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    update()
    return () => {
      observer.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [triggerElement, popupRef])
  return position
}
