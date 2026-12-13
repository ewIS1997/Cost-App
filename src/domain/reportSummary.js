import { summarizeProject } from './projectSummary.js'
import { hasNamedResource } from './resourceEligibility.js'

export function summarizeReportProject(sheets = [], unassignedItems = []) {
  return summarizeProject(sheets, unassignedItems, { includeCostRow: hasNamedResource })
}
