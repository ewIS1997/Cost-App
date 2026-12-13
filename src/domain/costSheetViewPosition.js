const positionKey = (projectId) => `project-cost-sheet-view-v1:${projectId}`
const POSITION_FIELDS = ['pageScrollY', 'materialScrollTop', 'materialScrollLeft', 'fabricationScrollTop', 'fabricationScrollLeft']

const emptyPosition = () => Object.fromEntries(POSITION_FIELDS.map((key) => [key, 0]))

export function readCostSheetViewPosition(storage, projectId) {
  if (!storage || !projectId) return null
  try {
    const value = JSON.parse(storage.getItem(positionKey(projectId)) || 'null')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return Object.fromEntries(POSITION_FIELDS.map((key) => [key, Number.isFinite(value[key]) && value[key] >= 0 ? value[key] : 0]))
  } catch { return null }
}

export function writeCostSheetViewPosition(storage, projectId, position) {
  if (!storage || !projectId || !position || typeof position !== 'object') return
  try {
    const value = emptyPosition()
    for (const key of POSITION_FIELDS) if (Number.isFinite(position[key]) && position[key] >= 0) value[key] = position[key]
    storage.setItem(positionKey(projectId), JSON.stringify(value))
  } catch { /* Session storage is optional and must not block Cost Sheet use. */ }
}
