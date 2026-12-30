export const FILTER_MENU_WIDTH = 280
export const FILTER_MENU_MAX_HEIGHT = 480
export const FILTER_MENU_VIEWPORT_MARGIN = 8
export const FILTER_MENU_TRIGGER_GAP = 4

const clamp = (value, min, max) => Math.max(min, Math.min(value, max))

export function positionFilterMenu(rect, viewportWidth, viewportHeight, { measuredHeight = FILTER_MENU_MAX_HEIGHT } = {}) {
  const margin = Math.min(FILTER_MENU_VIEWPORT_MARGIN, viewportWidth / 2, viewportHeight / 2)
  const width = Math.max(0, Math.min(FILTER_MENU_WIDTH, viewportWidth - 2 * margin))
  const left = clamp(rect.left, margin, viewportWidth - width - margin)
  const anchorTop = clamp(rect.top, margin, viewportHeight - margin)
  const anchorBottom = clamp(rect.bottom, margin - FILTER_MENU_TRIGGER_GAP, viewportHeight - margin)
  const below = Math.max(0, viewportHeight - margin - anchorBottom - FILTER_MENU_TRIGGER_GAP)
  const above = Math.max(0, anchorTop - margin - FILTER_MENU_TRIGGER_GAP)
  const desiredHeight = Math.min(FILTER_MENU_MAX_HEIGHT, Math.max(0, measuredHeight))
  const placeAbove = below < desiredHeight && above > below
  const maxHeight = Math.min(FILTER_MENU_MAX_HEIGHT, placeAbove ? above : below)
  const height = Math.min(desiredHeight, maxHeight)
  const top = clamp(placeAbove ? anchorTop - FILTER_MENU_TRIGGER_GAP - height : anchorBottom + FILTER_MENU_TRIGGER_GAP, margin, viewportHeight - height - margin)
  return { left, top, width, maxHeight }
}
