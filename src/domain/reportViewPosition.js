const positionKey = (projectId) => `project-reports-position-v1:${projectId}`

export function readReportPosition(storage, projectId, scope) {
  if (!storage || !projectId || !scope) return null
  try {
    const value = JSON.parse(storage.getItem(positionKey(projectId)) || 'null')?.[scope]
    if (!value || typeof value !== 'object' || typeof value.cell?.rowId !== 'string' || typeof value.cell?.columnKey !== 'string') return null
    return {
      cell: { rowId: value.cell.rowId, columnKey: value.cell.columnKey },
      scrollTop: Number.isFinite(value.scrollTop) && value.scrollTop >= 0 ? value.scrollTop : 0,
      scrollLeft: Number.isFinite(value.scrollLeft) && value.scrollLeft >= 0 ? value.scrollLeft : 0,
      pageScrollY: Number.isFinite(value.pageScrollY) && value.pageScrollY >= 0 ? value.pageScrollY : 0,
    }
  } catch { return null }
}

export function writeReportPosition(storage, projectId, scope, cell, scroll = {}) {
  if (!storage || !projectId || !scope || !cell) return
  try {
    const saved = JSON.parse(storage.getItem(positionKey(projectId)) || '{}')
    const positions = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
    positions[scope] = {
      cell: { rowId: cell.rowId, columnKey: cell.columnKey },
      scrollTop: Math.max(0, scroll.scrollTop ?? 0), scrollLeft: Math.max(0, scroll.scrollLeft ?? 0),
      pageScrollY: Math.max(0, scroll.pageScrollY ?? 0),
    }
    storage.setItem(positionKey(projectId), JSON.stringify(positions))
  } catch { /* Optional session storage must never block Reports. */ }
}
