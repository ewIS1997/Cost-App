/** Only the explicit group drop zone can add a resource to a group. */
export function costSheetGroupDropTarget(point, zones) {
  if (!point) return null
  return zones.find(({ rect }) => point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom)?.rowId ?? null
}

/** Resolve rows by their displayed position when the dragged row obscures the collision target. */
export function costSheetRowAtPoint(point, rows, activeId) {
  if (!point) return null
  return rows.find(({ rowId, rect }) => rowId !== activeId && point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom)?.rowId ?? null
}
