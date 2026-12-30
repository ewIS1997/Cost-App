import { getResourceCategory, resourceCategoryLabel } from './resourceCategories.js'
import { resourceRateStatusLabel } from '../features/filtering/resourceStatus.js'
import { serializeClipboardMatrix } from '../features/cost-grid/clipboard.js'
import { RESOURCE_CELL_COLUMNS } from './resourceCellNavigation.js'

export function resourceSelectionBounds(selection, visibleKeys) {
  if (!selection) return null
  const anchorRow = visibleKeys.indexOf(selection.anchor.key)
  const extentRow = visibleKeys.indexOf(selection.extent.key)
  const anchorColumn = RESOURCE_CELL_COLUMNS.indexOf(selection.anchor.column)
  const extentColumn = RESOURCE_CELL_COLUMNS.indexOf(selection.extent.column)
  if ([anchorRow, extentRow, anchorColumn, extentColumn].some((index) => index < 0)) return null
  return {
    top: Math.min(anchorRow, extentRow), bottom: Math.max(anchorRow, extentRow),
    left: Math.min(anchorColumn, extentColumn), right: Math.max(anchorColumn, extentColumn),
  }
}

export function resourceCellIsSelected(bounds, rowIndex, columnIndex) {
  return Boolean(bounds && rowIndex >= bounds.top && rowIndex <= bounds.bottom && columnIndex >= bounds.left && columnIndex <= bounds.right)
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const numericCell = (value, suffix = '') => finite(value) ? { text: `${value}${suffix}`, numeric: value } : { text: '', numeric: null }

export function resourceCellValue(resource, column, categories, definitions) {
  switch (column) {
    case 'resource': return { text: resource.name, numeric: null }
    case 'category': return { text: resourceCategoryLabel(getResourceCategory(categories, resource.name, resource.unit), definitions), numeric: null }
    case 'unit': return { text: resource.unit || '', numeric: null }
    case 'boqQty': return numericCell(resource.quantity)
    case 'rate': return resource.rateStatus === 'consistent' ? numericCell(resource.rate)
      : { text: resource.rateStatus === 'multiple' ? 'Multiple rates' : '', numeric: null }
    case 'resourceTotalCost': return numericCell(resource.totalCost)
    case 'costPercentage': return numericCell(resource.costPercentage, '%')
    case 'remark': {
      const labels = [resourceRateStatusLabel(resource.rateStatus)]
      if (resource.rateStatus === 'multiple' && resource.blankRateLines > 0) labels.push(`${resource.blankRateLines} missing`)
      if (resource.incompleteQuantityLines > 0) labels.push('Qty partial')
      return { text: labels.join('; '), numeric: null }
    }
    default: return { text: '', numeric: null }
  }
}

export function buildResourceTableClipboardText(visibleResources, columns, categories, definitions) {
  return serializeClipboardMatrix([
    columns.map(({ label }) => label),
    ...visibleResources.map((resource) => columns.map(({ key }) => resourceCellValue(resource, key, categories, definitions).text)),
  ])
}

export function summarizeResourceSelection(bounds, visibleResources, categories, definitions) {
  if (!bounds) return { count: 0, numericCount: 0, sum: 0, text: '' }
  const matrix = []
  let sum = 0
  let numericCount = 0
  for (let row = bounds.top; row <= bounds.bottom; row++) {
    const values = []
    for (let col = bounds.left; col <= bounds.right; col++) {
      const { text, numeric } = resourceCellValue(visibleResources[row], RESOURCE_CELL_COLUMNS[col], categories, definitions)
      values.push(text)
      if (numeric !== null) { sum += numeric; numericCount++ }
    }
    matrix.push(values)
  }
  return {
    count: (bounds.bottom - bounds.top + 1) * (bounds.right - bounds.left + 1),
    numericCount, sum, text: serializeClipboardMatrix(matrix),
  }
}
