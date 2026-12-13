export const ADVANCED_FILTER_WIDTH = 280
export const ADVANCED_FILTER_MAX_HEIGHT = 420
export const ADVANCED_FILTER_MARGIN = 8
export const ADVANCED_FILTER_GAP = 6

const clamp = (value, min, max) => Math.max(min, Math.min(value, max))

export function positionAdvancedFilter(parent, anchor, viewportWidth, viewportHeight, measuredHeight = ADVANCED_FILTER_MAX_HEIGHT) {
  const margin = Math.min(ADVANCED_FILTER_MARGIN, viewportWidth / 2, viewportHeight / 2)
  const width = Math.max(0, Math.min(ADVANCED_FILTER_WIDTH, viewportWidth - 2 * margin))
  const maxHeight = Math.max(0, Math.min(ADVANCED_FILTER_MAX_HEIGHT, viewportHeight - 2 * margin))
  const height = Math.min(Math.max(0, measuredHeight), maxHeight)
  let placement = 'overlap'
  let left = anchor.left
  if (parent.right + ADVANCED_FILTER_GAP + width <= viewportWidth - margin) {
    placement = 'right'
    left = parent.right + ADVANCED_FILTER_GAP
  } else if (parent.left - ADVANCED_FILTER_GAP - width >= margin) {
    placement = 'left'
    left = parent.left - ADVANCED_FILTER_GAP - width
  }
  return {
    left: clamp(left, margin, viewportWidth - margin - width),
    top: clamp(anchor.top, margin, viewportHeight - margin - height),
    width,
    maxHeight,
    placement,
  }
}
