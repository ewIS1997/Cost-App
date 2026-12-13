import { buildCostSheetFabricationRows, buildCostSheetMaterialRows } from './costSheetPresentation.js'
import { costSheetDisplayRows } from './costSheetSessionView.js'

export function buildCostSheetPdfReport({ project, summary, calculated, presentation, hideZeroCost = false, preferences = {}, date = new Date().toISOString() }) {
  const materialRows = buildCostSheetMaterialRows(summary.materials, presentation)
  const fabricationRows = buildCostSheetFabricationRows(summary.fabrications, summary.installations, presentation)
  return {
    projectName: project.name,
    revision: project.projectRevisionNumber ?? 0,
    date,
    preferences: { ...preferences },
    hideZeroCost,
    materialRows: costSheetDisplayRows(materialRows, {}, hideZeroCost),
    fabricationRows: costSheetDisplayRows(fabricationRows, {}, hideZeroCost),
    totals: {
      materialCost: summary.materialCost,
      fabricationCost: summary.fabricationCost,
      installationCost: summary.installationCost,
      materialIncludingWastage: calculated.materialIncludingWastage,
      directCost: calculated.directCost,
      sellingPrice: calculated.sellingPrice,
    },
    adjustments: Object.fromEntries(['wastage', 'transportation', 'overheads', 'profit'].map((key) => [key, {
      percentage: calculated[key].percentage,
      amount: calculated[key].amount,
    }])),
  }
}
