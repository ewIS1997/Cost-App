import { serializeClipboardMatrix } from '../features/cost-grid/clipboard.js'
import { roundCostSheetValueToHalf } from './costSheetFormatting.js'

const numericCell = (value) => typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
const halfCell = (value) => numericCell(roundCostSheetValueToHalf(value))

function textCell(value) {
  const text = String(value ?? '')
  return /^\s*[=+\-@]/.test(text) || /^[\t\r]/.test(text) ? `'${text}` : text
}

export function buildCostSheetClipboardMatrix(report) {
  const currency = report.preferences.currencyLabel || 'SAR'
  const amountHeader = `Amount (${currency})`
  const { totals, adjustments } = report
  const amountRows = (rows) => rows.map(([label, value]) => [label, numericCell(value)])
  const matrix = [
    ['COST SHEET'],
    ['Project', textCell(report.projectName)],
    ['Revision', numericCell(report.revision)],
    ['Report date', report.date.slice(0, 10)],
    ['Currency', textCell(currency)],
    [],
    ['MATERIAL'],
    ['Resource', 'Unit', 'Total Quantity', `Average Cost (${currency})`, `Total Cost (${currency})`],
    ...(report.materialRows.length ? report.materialRows.map((row) => [
      textCell(row.name), textCell(row.unit), halfCell(row.totalQuantity), halfCell(row.averageCost), halfCell(row.totalCost),
    ]) : [['No resources to display.']]),
    ['Total Material Cost', numericCell(totals.materialCost)],
    [],
    ['MATERIAL WASTAGE'],
    ['Description', 'Percentage (%)', amountHeader],
    ['Material Wastage', numericCell(adjustments.wastage.percentage), numericCell(adjustments.wastage.amount)],
    ['Total Material Including Wastage', '', numericCell(totals.materialIncludingWastage)],
    [],
    ['FABRICATION & INSTALLATION'],
    ['Resource', 'Unit', 'Total Quantity', `Unit Cost (${currency})`, `Total Cost (${currency})`, 'Category', 'Notes'],
    ...(report.fabricationRows.length ? report.fabricationRows.map((row) => [
      textCell(row.name), textCell(row.unit), halfCell(row.totalQuantity), numericCell(row.unitCost), halfCell(row.totalCost),
      textCell(row.category), row.incompleteQuantityLines > 0 ? 'Partial quantity' : '',
    ]) : [['No resources to display.']]),
    ...amountRows([
      ['Total Fabrication Cost', totals.fabricationCost],
      ['Total Installation Cost', totals.installationCost],
    ]),
    [],
    ['TOTAL DIRECT COST'],
    ['Description', amountHeader],
    ...amountRows([
      ['Total Material Cost', totals.materialCost],
      ['Material Wastage', adjustments.wastage.amount],
      ['Total Material Including Wastage', totals.materialIncludingWastage],
      ['Total Fabrication Cost', totals.fabricationCost],
      ['Total Installation Cost', totals.installationCost],
      ['Total Direct Cost', totals.directCost],
    ]),
    [],
    ['TRANSPORTATION, OVERHEADS & PROFIT'],
    ['Description', 'Percentage (%)', amountHeader],
    ...[['transportation', 'Transportation'], ['overheads', 'Overheads'], ['profit', 'Profit']].map(([key, label]) => [
      label, numericCell(adjustments[key].percentage), numericCell(adjustments[key].amount),
    ]),
    [],
    ['FINAL PROJECT PRICE'],
    ['Description', amountHeader],
    ...amountRows([
      ['Total Direct Cost', totals.directCost],
      ['Transportation', adjustments.transportation.amount],
      ['Overheads', adjustments.overheads.amount],
      ['Profit', adjustments.profit.amount],
      ['Total Selling Price', totals.sellingPrice],
    ]),
  ]
  return matrix.map((row) => Array.from({ length: 7 }, (_, index) => row[index] ?? ''))
}

export function buildCostSheetClipboardText(report) {
  return serializeClipboardMatrix(buildCostSheetClipboardMatrix(report))
}
