import { serializeClipboardMatrix } from '../features/cost-grid/clipboard.js'
import { roundCostSheetValueToHalf } from './costSheetFormatting.js'

const numericCell = (value) => typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
const halfCell = (value) => numericCell(roundCostSheetValueToHalf(value))
const quantityCell = (row, value) => row.reportingMeta ? numericCell(value) : halfCell(value)

function textCell(value) {
  const text = String(value ?? '')
  return /^\s*[=+\-@]/.test(text) || /^[\t\r]/.test(text) ? `'${text}` : text
}

export function buildCostSheetClipboardMatrix(report) {
  const currency = report.preferences.currencyLabel || 'SAR'
  const amountHeader = `Amount (${currency})`
  const { totals, adjustments, commercial } = report
  const amountRows = (rows) => rows.map(([label, value]) => [label, numericCell(value)])
  const matrix = [
    ['COST SHEET'],
    ['Project', textCell(report.projectName)],
    ...(report.worksheetLabel ? [['Worksheets', textCell(report.worksheetLabel)]] : []),
    ['Revision', numericCell(report.revision)],
    ['Report date', report.date.slice(0, 10)],
    ['Currency', textCell(currency)],
    [],
    ['MATERIAL'],
    ['Resource', 'Unit', 'Total Quantity', `Average Cost (${currency})`, `Total Cost (${currency})`],
    ...(report.materialRows.length ? report.materialRows.map((row) => [
      textCell(row.name), textCell(row.unit), quantityCell(row, row.totalQuantity), quantityCell(row, row.averageCost), quantityCell(row, row.totalCost),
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
      textCell(row.name), textCell(row.unit), quantityCell(row, row.totalQuantity), numericCell(row.unitCost), quantityCell(row, row.totalCost),
      textCell(row.category), row.incompleteQuantityLines > 0 ? 'Partial quantity' : '',
    ]) : [['No resources to display.']]),
    ...amountRows([
      ['Total Fabrication Cost', totals.fabricationCost],
      ['Total Installation Cost', totals.installationCost],
    ]),
    [],
    ...(commercial ? [
      ['EXTERNAL WORKS'],
      ['Resource', 'Unit', 'Total Quantity', `Unit Cost (${currency})`, `Total Cost (${currency})`],
      ...report.externalRows.map(row => [textCell(row.name), textCell(row.unit), numericCell(row.totalQuantity), numericCell(row.unitCost), numericCell(row.totalCost)]),
      ['Total External Works Cost', numericCell(totals.externalCost)], [],
      ['INTERNAL PRICING'], ['Description', 'Percentage (%)', amountHeader],
      ['Adjusted internal cost', '', numericCell(commercial.adjusted)],
      ['Transportation', numericCell(adjustments.transportation.percentage), numericCell(adjustments.transportation.amount)],
      ['Head Office / Overhead', numericCell(adjustments.overheads.percentage), numericCell(adjustments.overheads.amount)],
      ['Internal cost before profit', '', numericCell(commercial.internalCost)],
      ['Profit Margin', numericCell(adjustments.profit.percentage), numericCell(adjustments.profit.amount)],
      ['Internal selling price', '', numericCell(commercial.internalSelling)], [],
      ['EXTERNAL WORKS PRICING'], ['Description', 'Percentage (%)', amountHeader],
      ['Priced external cost', '', numericCell(commercial.externalCost)],
      ['External Works Profit Margin', numericCell(adjustments.externalProfit.percentage), numericCell(adjustments.externalProfit.amount)],
      ['External selling price', '', numericCell(commercial.externalSelling)], [],
      [report.worksheetLabel ? 'SELECTED WORKSHEETS PRICE' : 'FINAL PROJECT PRICE'], ...commercial.issues.map(issue => ['Review pricing', textCell(issue)]),
      ['Description', amountHeader], ...amountRows(commercial.rows), ['Total Selling Price', numericCell(totals.sellingPrice)],
    ] : [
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
    ]),
  ]
  return matrix.map((row) => Array.from({ length: 7 }, (_, index) => row[index] ?? ''))
}

export function buildCostSheetClipboardText(report) {
  return serializeClipboardMatrix(buildCostSheetClipboardMatrix(report))
}
