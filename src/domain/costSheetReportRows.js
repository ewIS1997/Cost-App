import { buildCostSheetFabricationRows, buildCostSheetMaterialRows } from './costSheetPresentation.js'
import { buildCostSheetReportingRows } from './costSheetReporting.js'
import { COST_SHEET_VIEW_MODES } from './costSheetReportingSettings.js'

// Preserve cross-category groups and manual ordering, including drag-and-drop
// between categories. Otherwise show the two categories independently.
export function labourTables(rows) {
  const firstInstallation = rows.findIndex(row => row.category === 'Installation')
  if (rows.some((row, i) => !['Fabrication', 'Installation'].includes(row.category) ||
    (row.category === 'Fabrication' && firstInstallation >= 0 && i > firstInstallation))) {
    return [{ title: 'Fabrication & Installation', rows }]
  }
  return ['Fabrication', 'Installation'].map(title => ({ title, rows: rows.filter(row => row.category === title) }))
}

export function buildCostSheetReportRows({ summary, presentation, mode, boqIndex }) {
  const reportingIssues = []
  function prepare(rows, table) {
    if (summary.manualBases) rows = rows.map(row => {
      const manualBasis = summary.manualBases.get(`${table}:${row.rowId}`)
      return manualBasis ? { ...row, manualBasis } : row
    })
    if (mode !== COST_SHEET_VIEW_MODES.MANAGEMENT) return rows
    const result = buildCostSheetReportingRows({ rows, table, reporting: presentation?.reporting, boqIndex })
    for (const row of result) {
      if (row.reportingMeta?.valid === false) reportingIssues.push({ table, rowId: row.rowId, name: row.name, issues: row.reportingMeta.issues })
    }
    return result
  }
  return {
    materialRows: prepare(buildCostSheetMaterialRows(summary.materials, presentation), 'material'),
    fabricationRows: prepare(buildCostSheetFabricationRows(summary.fabrications, summary.installations, presentation), 'fabrication'),
    reportingIssues,
  }
}
