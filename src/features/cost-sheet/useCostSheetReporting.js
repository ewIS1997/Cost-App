import { useMemo, useState } from 'react'
import { buildCostSheetBoqIndex } from '../../domain/costSheetBoqIndex.js'
import { buildCostSheetReportRows } from '../../domain/costSheetReportRows.js'
import { getReportingOverride, removeReportingOverride, setReportingOverride } from '../../domain/costSheetReportingSettings.js'

export function useCostSheetReporting({ sheets, unassignedItems, summary, presentation, mode }) {
  const [target, setTarget] = useState(null)
  const needsIndex = mode === 'management' || Boolean(target)
  const boqIndex = useMemo(() => needsIndex ? buildCostSheetBoqIndex({ sheets, unassignedItems }) : null, [needsIndex, sheets, unassignedItems])
  const rows = useMemo(() => buildCostSheetReportRows({ summary, presentation, mode, boqIndex }), [summary, presentation, mode, boqIndex])
  const overrides = useMemo(() => Object.fromEntries(['material', 'fabrication'].map((table) => [
    table, new Map(presentation.reporting?.[table].map((config) => [config.rowId, config])),
  ])), [presentation.reporting])
  const active = target && (target.table === 'material' ? rows.materialRows : rows.fabricationRows).find((row) => row.rowId === target.rowId)
  const dialog = active && {
    table: target.table,
    row: active.reportingMeta?.original ?? active,
    config: getReportingOverride(presentation.reporting, target.table, target.rowId),
    boqIndex,
  }
  function changeSettings(config) {
    if (!active) throw new Error('The reporting target is no longer available.')
    return config ? setReportingOverride(presentation, target.table, config) : removeReportingOverride(presentation, target.table, target.rowId)
  }
  return { ...rows, overrides, dialog, setTarget, changeSettings }
}
