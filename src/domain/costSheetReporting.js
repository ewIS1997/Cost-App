import { linkedBoqSummary } from './costSheetBoqIndex.js'
import { commonReportingUnit, reportingUnitKey } from './costSheetReportingUnits.js'
import { reportingConfigIssues, REPORTING_QUANTITY_SOURCES as SOURCE } from './costSheetReportingSettings.js'

export function engineeringBasis(row, boqIndex) {
  const units = row.memberKeys.map((key) => boqIndex?.resourceUnits.get(key) ?? row.unit)
  const unit = commonReportingUnit(units)
  const mixed = row.rowId.startsWith('group:') && (!unit || unit === 'Mixed units')
  const incomplete = row.incompleteQuantityLines > 0 || row.memberKeys.some((key) => boqIndex?.incompleteKeys.has(key))
  return { mixed, unit, incomplete }
}

function invalid(code, message, quantity = null) {
  return { quantity, issues: [{ code, message }] }
}

export function resolveReportingQuantity({ row, config, boqIndex, linked, basis = engineeringBasis(row, boqIndex) }) {
  const issues = reportingConfigIssues(config)
  if (issues.length) return { quantity: null, issues }
  let quantity = config.manualQuantity
  switch (config.quantitySource) {
    case SOURCE.MANUAL: {
      const full = row.manualBasis
      if (!full) break
      if (full.invalid || !Number.isFinite(full.quantity) || full.quantity <= 0 || basis.mixed || basis.incomplete ||
          reportingUnitKey(basis.unit) !== full.unit || !(row.totalQuantity > 0)) {
        return invalid('MANUAL_ALLOCATION_UNAVAILABLE', 'Cannot divide the project manual quantity. Check for mixed units, missing or nonpositive quantities, or use Engineering view.')
      }
      quantity *= row.totalQuantity / full.quantity
      break
    }
    case SOURCE.ORIGINAL:
      if (config.displayUnit && (!basis.unit || basis.mixed || reportingUnitKey(config.displayUnit) !== reportingUnitKey(basis.unit))) return invalid('ORIGINAL_UNIT_MISMATCH', 'Choose an equivalent unit label or use a conversion ratio.')
      return { quantity: basis.mixed ? null : row.totalQuantity, issues: [] }
    case SOURCE.FACTOR:
      if (basis.mixed || !basis.unit) return invalid('MIXED_ENGINEERING_UNITS', 'Conversion requires a common original unit. Use linked BOQ or manual quantity.')
      if (basis.incomplete) return invalid('ENGINEERING_QUANTITY_INCOMPLETE', 'Original quantities are incomplete.')
      // Legacy factors describe the original quantity per one reporting unit.
      quantity = row.totalQuantity * (config.conversionOutput ?? 1) / config.conversionFactor
      break
    case SOURCE.BOQ: {
      const scope = linked ?? linkedBoqSummary(row.memberKeys, boqIndex)
      if (scope.issues.length) return { quantity: null, issues: scope.issues }
      if (reportingUnitKey(scope.unit) !== reportingUnitKey(config.displayUnit)) return invalid('BOQ_UNIT_MISMATCH', `Reporting unit must match the BOQ unit (${scope.unit}).`)
      quantity = scope.quantity
      break
    }
  }
  if (quantity === 0) return invalid('REPORTING_QUANTITY_ZERO', 'Reporting quantity is zero. Review the quantity source.', 0)
  if (!Number.isFinite(quantity) || quantity < 0) return invalid('REPORTING_QUANTITY_INVALID', 'Reporting quantity must be a positive finite number.')
  return { quantity, issues: [] }
}

export function buildReportingRow({ row, table, config, boqIndex, linked }) {
  const basis = engineeringBasis(row, boqIndex)
  const source = config?.quantitySource ?? SOURCE.ORIGINAL
  const rateKey = table === 'material' ? 'averageCost' : 'unitCost'
  const { quantity, issues } = config
    ? resolveReportingQuantity({ row, config, boqIndex, linked, basis })
    : { quantity: basis.mixed ? null : row.totalQuantity, issues: [] }
  const preserveRate = source === SOURCE.ORIGINAL && !row.rowId.startsWith('group:')
  const rate = preserveRate ? row[rateKey] : quantity ? row.totalCost / quantity : null
  if (config && rate != null && !Number.isFinite(rate)) issues.push({ code: 'REPORTING_RATE_INVALID', message: 'Reporting rate exceeds the numeric range.' })
  return {
    ...row,
    name: config?.displayName ?? row.name,
    unit: config?.displayUnit ?? (basis.mixed ? 'Mixed units' : basis.unit ?? row.unit),
    totalQuantity: Number.isFinite(quantity) ? quantity : null,
    [rateKey]: Number.isFinite(rate) ? rate : null,
    reportingMeta: { applied: Boolean(config), source, valid: !issues.length, issues, original: row },
  }
}

export function buildCostSheetReportingRows({ rows, table, reporting, boqIndex }) {
  const overrides = new Map(reporting?.[table]?.map((config) => [config.rowId, config]))
  return rows.map((row) => buildReportingRow({ row, table, config: overrides.get(row.rowId), boqIndex }))
}
