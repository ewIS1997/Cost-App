import { columnNumberToLetter as letter } from '../upload-boq/boqWorkbookParse.js'
import { money, write } from './horizontalCostExportStyles.js'

// Sum only the pricing engine's detail columns, never the displayed section subtotals.
export function addCommercialSummary(ws, plan, sections, cols, bottom, start, pricing) {
  const visible = plan.visible
  const address = (i, r) => letter(visible[i]) + r
  const title = (row, text) => {
    ws.mergeCells(row, 1, row, 4)
    write(ws, row, 1, text, 'teal')
  }
  title(start, 'Category commercial summary')
  const headers = ['Category', 'Direct cost', 'Loaded cost', 'Profit', 'Selling price', 'Margin', 'Project share', 'Rounding']
  headers.forEach((name, i) => write(ws, start + 1, visible[i], name, 'navy'))
  const groups = [...sections, { name: 'Additional items', heading: sections.at(-1).subtotal, subtotal: bottom }]
  const total = start + groups.length + 2
  const selling = address(4, total)
  const percent = '0.00%'
  groups.forEach(({ name, heading, subtotal }, i) => {
    const r = start + 2 + i
    const sum = c => `SUM(${cols[c]}${heading + 1}:${cols[c]}${subtotal - 1})`
    // Compare the sum of rounded item prices with the unrounded category price.
    const external = sum(3)
    const detailed = `(C${r}-${external})/(1-$D$7)+${external}/(1-$D$8)`
    const rounding = `IFERROR(E${r}-IF($B$2="Manual",B${r}/$D$2,${detailed}),0)`
    write(ws, r, 1, name, 'stripe')
    const formulas = [sum(4), sum(9), `E${r}-C${r}`, sum(13), `IFERROR(D${r}/E${r},0)`, `IFERROR(E${r}/${selling},0)`, rounding]
    formulas.forEach((formula, j) => write(ws, r, visible[j + 1], { formula }, j === 3 ? 'total' : 'stripe', [4, 5].includes(j) ? percent : money))
    if (subtotal !== bottom) write(ws, subtotal, 1, { formula: `A${r}&" — total extended cost  |  "&TEXT(${address(6, r)},"0.00%")&" of project"` }, 'total')
  })
  write(ws, total, 1, 'TOTAL', 'teal')
  for (let i = 1; i < headers.length; i++) {
    const sum = `SUM(${address(i, start + 2)}:${address(i, total - 1)})`
    write(ws, total, visible[i], { formula: i === 5 ? `IFERROR(D${total}/E${total},0)` : sum }, 'teal', [5, 6].includes(i) ? percent : money)
  }
  title(total + 2, 'Commercial reconciliation • Original values are the application snapshot at export')
  const labels = ['Measure', 'Application', 'Excel', 'Change']
  labels.forEach((label, i) => write(ws, total + 3, i + 1, label, 'navy'))
  const { directCost, totalCost, estimatedProfit, sellingPrice } = pricing.commercial
  const metrics = [['Direct cost', directCost, 'B'], ['Loaded cost', totalCost, 'C'], ['Profit', estimatedProfit, 'D'], ['Selling price', sellingPrice, 'E']]
  metrics.forEach(([name, original, col], i) => {
    const r = total + 4 + i
    write(ws, r, 1, name, 'stripe')
    write(ws, r, 2, original, 'stripe', money)
    write(ws, r, 3, { formula: `${col}${total}` }, 'qty', money)
    write(ws, r, 4, { formula: `ROUND(C${r}-B${r},2)` }, 'total', money)
  })
  const r = total + 8
  const breakdown = [letter(plan.internalProfit) + bottom, letter(plan.externalProfit) + bottom, address(7, total)]
  write(ws, r, 1, 'Unreconciled amount', 'navy')
  write(ws, r, 2, { formula: `ROUND(${letter(plan.total)}${bottom}-C${total}-${breakdown.join('-')},2)` }, 'total', money)
  write(ws, r, 3, { formula: `IF(AND(B${r}=0,ROUND(E${total}-${letter(plan.total)}${bottom},2)=0),"BALANCED","CHECK TOTALS")` }, 'total')
  write(ws, 1, 5, 'Vs. application', 'teal')
  write(ws, 1, plan.installation, { formula: `IF(C${r}<>"BALANCED","CHECK TOTALS",IF(COUNTIF(D${total + 4}:D${total + 7},"<>0"),"CHANGED","MATCH"))` }, 'total')
  ws.pageSetup.printArea = `A1:${letter(plan.total)}${r}`
}
