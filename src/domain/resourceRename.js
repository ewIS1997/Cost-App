import { RESOURCE_LIMIT } from './constants.js'
import { getProjectResourceKey, summarizeProjectResources } from './projectResources.js'

const has = (object, key) => Object.prototype.hasOwnProperty.call(object ?? {}, key)
const signature = (value) => JSON.stringify(value)
const rowForReference = (project, sheets, reference) => reference.sheetId
  ? sheets.find((sheet) => sheet.id === reference.sheetId)?.data.rows.find((row) => row.id === reference.rowId)
  : project.unassignedItems?.find((item) => item.id === reference.itemId)?.rows.find((row) => row.id === reference.rowId)

export function validateResourceRenameName(name) {
  if (typeof name !== 'string' || !name.trim()) return 'Enter a resource name.'
  if (name.trim().length > RESOURCE_LIMIT) return `Resource names must be ${RESOURCE_LIMIT} characters or fewer.`
  return ''
}

export function previewResourceRename(project, sheets, document, sourceKey, requestedName) {
  const error = validateResourceRenameName(requestedName)
  if (error) throw new Error(error)
  const resources = summarizeProjectResources(sheets, project.unassignedItems ?? [])
  const source = resources.find((resource) => resource.key === sourceKey)
  if (!source) throw new Error('The resource is no longer available. Refresh the table and try again.')
  const requestedKey = getProjectResourceKey(requestedName, source.unit)
  const target = requestedKey !== sourceKey ? resources.find((resource) => resource.key === requestedKey) : null
  const targetKey = requestedKey
  if (target && Boolean(project.resourcePricing?.external?.[sourceKey]) !== Boolean(project.resourcePricing?.external?.[targetKey])) {
    throw new Error('Match the External Works classification of both resources before merging them.')
  }
  const name = target?.name ?? requestedName.trim()
  const sourceCategory = project.resourceCategories?.[sourceKey] ?? 'uncategorized'
  const targetCategory = project.resourceCategories?.[targetKey] ?? 'uncategorized'
  const categoryConflict = Boolean(target && sourceCategory !== targetCategory)
  const scenarios = (document?.scenarios ?? []).map((scenario) => {
    const sourceOverride = has(scenario.rates, sourceKey) ? { rate: scenario.rates[sourceKey], quote: scenario.quotes?.[sourceKey] ?? null } : null
    const targetOverride = has(scenario.rates, targetKey) ? { rate: scenario.rates[targetKey], quote: scenario.quotes?.[targetKey] ?? null } : null
    return { id: scenario.id, name: scenario.name, sourceOverride, targetOverride,
      conflict: Boolean(target && sourceOverride && targetOverride && signature(sourceOverride) !== signature(targetOverride)) }
  })
  const fingerprint = signature({
    rows: [...new Set([sourceKey, targetKey])].map((key) => resources.find((resource) => resource.key === key)?.references.map((reference) =>
      [reference.sheetId ?? reference.itemId, reference.rowId, rowForReference(project, sheets, reference)]) ?? []),
    sourceCategory, targetCategory, scenarios,
  })
  return { sourceKey, targetKey, sourceName: source.name, targetName: target?.name ?? null, name, unit: source.unit,
    merge: Boolean(target), rowCount: source.lineCount, sheetCount: new Set(source.references.filter((ref) => ref.sheetId).map((ref) => ref.sheetId)).size,
    unassignedCount: source.references.filter((ref) => ref.itemId).length, categoryConflict, sourceCategory, targetCategory, scenarios, fingerprint,
    unchanged: sourceKey === targetKey && source.references.every((reference) => rowForReference(project, sheets, reference)?.resource === name),
  }
}

export function applyResourceRename(project, sheets, document, preview, resolutions = {}) {
  const { sourceKey, targetKey, name } = preview
  if (preview.categoryConflict && !['source', 'target'].includes(resolutions.category)) throw new Error('Choose which resource category to keep.')
  for (const scenario of preview.scenarios) if (scenario.conflict && !['source', 'target'].includes(resolutions.scenarios?.[scenario.id])) {
    throw new Error(`Choose which override to keep in scenario “${scenario.name}”.`)
  }
  const renameRows = (rows) => rows.map((row) => getProjectResourceKey(row.resource, row.unit) === sourceKey ? { ...row, resource: name } : row)
  const changedSheets = sheets.filter((sheet) => sheet.data.rows.some((row) => getProjectResourceKey(row.resource, row.unit) === sourceKey))
    .map((sheet) => ({ ...sheet, data: { ...sheet.data, rows: renameRows(sheet.data.rows) } }))
  const categories = { ...(project.resourceCategories ?? {}) }
  if (sourceKey !== targetKey) {
    const category = preview.merge && resolutions.category === 'target' ? preview.targetCategory
      : preview.merge && !preview.categoryConflict && preview.targetCategory !== 'uncategorized' ? preview.targetCategory : preview.sourceCategory
    delete categories[sourceKey]
    if (category === 'uncategorized') delete categories[targetKey]
    else categories[targetKey] = category
  }
  const nextProject = { ...project, resourceCategories: categories,
    unassignedItems: (project.unassignedItems ?? []).map((item) => ({ ...item, rows: renameRows(item.rows ?? []) })) }
  if (sourceKey !== targetKey && project.resourcePricing) {
    const external = { ...project.resourcePricing.external }
    if (external[sourceKey]) external[targetKey] = true
    else delete external[targetKey]
    delete external[sourceKey]
    nextProject.resourcePricing = { ...project.resourcePricing, external }
  }
  const nextDocument = { ...document, scenarios: document.scenarios.map((scenario) => {
    if (sourceKey === targetKey) return scenario
    const rates = { ...scenario.rates }, quotes = { ...(scenario.quotes ?? {}) }
    const chosen = resolutions.scenarios?.[scenario.id] ?? (has(rates, targetKey) ? 'target' : 'source')
    const rate = chosen === 'source' ? rates[sourceKey] : rates[targetKey]
    const quote = chosen === 'source' ? quotes[sourceKey] : quotes[targetKey]
    delete rates[sourceKey]; delete quotes[sourceKey]
    if (rate !== undefined) rates[targetKey] = rate
    if (quote !== undefined) quotes[targetKey] = quote
    else delete quotes[targetKey]
    return { ...scenario, rates, quotes }
  }) }
  return { project: nextProject, changedSheets, document: nextDocument }
}
