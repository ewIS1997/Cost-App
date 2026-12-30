import { FILL_CELL_LIMIT } from './constants.js'
import { RESOURCE_CELL_COLUMNS } from './resourceCellNavigation.js'

/** Build a vertical rate fill from a snapshot of the visible resource order. */
export function buildResourceRateFill(visibleKeys, resourceByKey, bounds, targetRow, limit = FILL_CELL_LIMIT) {
  const rateColumn = RESOURCE_CELL_COLUMNS.indexOf('rate')
  if (!bounds || bounds.left !== rateColumn || bounds.right !== rateColumn) throw new Error('Select only Rate cells to fill.')
  if (!Number.isInteger(targetRow) || targetRow < 0 || targetRow >= visibleKeys.length) return null
  const sources = visibleKeys.slice(bounds.top, bounds.bottom + 1).map((key) => resourceByKey.get(key))
  if (!sources.length || sources.some((resource) => resource?.rateStatus !== 'consistent' || !Number.isFinite(resource.rate))) {
    throw new Error('Fill requires a single, complete rate in every selected source cell.')
  }
  if (targetRow >= bounds.top && targetRow <= bounds.bottom) return null
  const first = targetRow < bounds.top ? targetRow : bounds.bottom + 1
  const last = targetRow < bounds.top ? bounds.top - 1 : targetRow
  if (last - first + 1 > limit) throw new Error(`A fill operation cannot exceed ${limit.toLocaleString()} cells.`)
  const changes = []
  for (let index = first; index <= last; index++) {
    const sourceIndex = ((index - bounds.top) % sources.length + sources.length) % sources.length
    const source = sources[sourceIndex]
    changes.push({ key: visibleKeys[index], rate: source.rate, expression: source.rateExpression ?? null })
  }
  return { changes, first, last }
}
