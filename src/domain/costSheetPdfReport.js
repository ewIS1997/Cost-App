import { buildCostSheetReportRows } from './costSheetReportRows.js'
import { costSheetDisplayRows } from './costSheetSessionView.js'

export function buildCostSheetPdfReport({ project, summary, calculated, presentation, mode, boqIndex, worksheetLabel = '', hideZeroCost = false, preferences = {}, date = new Date().toISOString() }) {
  const { materialRows, fabricationRows, reportingIssues } = buildCostSheetReportRows({ summary, presentation, mode, boqIndex })
  if (reportingIssues.length) throw new Error(`Review reporting settings before export: ${reportingIssues.map((item) => item.name).join(', ')}.`)
  return {
    projectName: project.name,
    worksheetLabel,
    revision: project.projectRevisionNumber ?? 0,
    date,
    preferences: { ...preferences },
    hideZeroCost,
    materialRows: costSheetDisplayRows(materialRows, {}, hideZeroCost),
    fabricationRows: costSheetDisplayRows(fabricationRows, {}, hideZeroCost),
    externalRows: (summary.externals ?? []).filter(row => !hideZeroCost || row.totalCost !== 0),
    commercial: calculated.rows ? calculated : null,
    totals: {
      materialCost: summary.materialCost,
      fabricationCost: summary.fabricationCost,
      installationCost: summary.installationCost,
      externalCost: summary.externalCost ?? 0,
      materialIncludingWastage: calculated.materialIncludingWastage,
      directCost: calculated.directCost,
      sellingPrice: calculated.sellingPrice,
    },
    adjustments: Object.fromEntries(['wastage', 'transportation', 'overheads', 'profit', 'externalProfit'].filter(key => calculated[key]).map((key) => [key, {
      percentage: calculated[key].percentage,
      amount: calculated[key].amount,
    }])),
  }
}
