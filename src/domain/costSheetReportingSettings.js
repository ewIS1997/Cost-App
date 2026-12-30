export const COST_SHEET_GROUP_NAME_LIMIT = 500
export const REPORTING_UNIT_LIMIT = 24
export const COST_SHEET_VIEW_MODES = Object.freeze({ ENGINEERING: 'engineering', MANAGEMENT: 'management' })
export const REPORTING_QUANTITY_SOURCES = Object.freeze({ ORIGINAL: 'original', BOQ: 'boq', FACTOR: 'factor', MANUAL: 'manual' })
const tables = ['material', 'fabrication']
const fields = ['rowId', 'displayName', 'displayUnit', 'quantitySource', 'conversionFactor', 'conversionOutput', 'manualQuantity']
const onlyKeys = (value, allowed) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => allowed.includes(key))
const cleanText = (text, limit) => typeof text === 'string' && text.trim() && text.length <= limit && !/\p{Cc}/u.test(text)
const positive = (value) => Number.isFinite(value) && value > 0

export function reportingConfigIssues(config) {
  if (!onlyKeys(config, fields) || typeof config.rowId !== 'string' || !/^(group|resource):\S/s.test(config.rowId)) {
    return [{ code: 'REPORTING_TARGET_MISSING', message: 'Invalid Cost Sheet reporting target or fields.' }]
  }
  const { displayName, displayUnit, quantitySource, conversionFactor, manualQuantity } = config
  const issues = []
  if (!Object.values(REPORTING_QUANTITY_SOURCES).includes(quantitySource)) issues.push({ code: 'INVALID_SOURCE', message: 'Choose a reporting quantity source.' })
  if (displayName !== null && !cleanText(displayName, COST_SHEET_GROUP_NAME_LIMIT)) issues.push({ code: 'REPORTING_NAME_INVALID', message: 'Enter a valid reporting name.' })
  if (!(quantitySource === 'original' && displayUnit === null) && !cleanText(displayUnit, REPORTING_UNIT_LIMIT)) issues.push({ code: 'REPORTING_UNIT_REQUIRED', message: 'Enter a valid reporting unit.' })
  if (quantitySource === 'factor' ? !positive(conversionFactor) : conversionFactor !== null) issues.push({ code: 'CONVERSION_FACTOR_INVALID', message: 'Enter an original quantity greater than zero.' })
  if (Object.hasOwn(config, 'conversionOutput') && (quantitySource !== 'factor' || !positive(config.conversionOutput))) issues.push({ code: 'CONVERSION_OUTPUT_INVALID', message: 'Enter a reporting quantity greater than zero.' })
  if (quantitySource === 'manual' ? !positive(manualQuantity) : manualQuantity !== null) issues.push({ code: 'MANUAL_QUANTITY_INVALID', message: 'Manual quantity must be greater than zero.' })
  return issues
}

export function validateCostSheetReporting(value) {
  if (value === undefined) return []
  if (!onlyKeys(value, ['version', ...tables]) || value.version !== 1) return ['Unsupported Cost Sheet reporting format.']
  for (const table of tables) {
    if (!Array.isArray(value[table])) return [`Missing reporting settings for ${table}.`]
    const seen = new Set()
    for (const config of value[table]) {
      const issues = reportingConfigIssues(config)
      if (issues.length) return issues.map((issue) => issue.message)
      if (seen.has(config.rowId)) return ['Duplicate Cost Sheet reporting target.']
      seen.add(config.rowId)
    }
  }
  return []
}

function cleanConfig(config) {
  return { ...config, displayName: config.displayName?.trim() ?? null, displayUnit: config.displayUnit?.trim() ?? null }
}

export function normalizeCostSheetReporting(value) {
  const [error] = validateCostSheetReporting(value)
  if (error) throw new Error(error)
  return { version: 1, material: (value?.material ?? []).map(cleanConfig), fabrication: (value?.fabrication ?? []).map(cleanConfig) }
}

export function getReportingOverride(reporting, table, rowId) {
  return reporting?.[table]?.find((config) => config.rowId === rowId) ?? null
}

export function setReportingOverride(presentation, table, config) {
  const [issue] = reportingConfigIssues(config)
  if (issue) throw new Error(issue.message)
  if (!tables.includes(table)) throw new Error('Unknown reporting table.')
  const reporting = normalizeCostSheetReporting(presentation.reporting)
  reporting[table] = [...reporting[table].filter((item) => item.rowId !== config.rowId), cleanConfig(config)]
  return { ...presentation, reporting }
}

export function removeReportingOverride(presentation, table, rowId) {
  if (!getReportingOverride(presentation.reporting, table, rowId)) return presentation
  const reporting = presentation.reporting
  return { ...presentation, reporting: { ...reporting, [table]: reporting[table].filter((item) => item.rowId !== rowId) } }
}

export function resetCostSheetReporting(presentation) {
  const next = { ...presentation }
  delete next.reporting
  return next
}
