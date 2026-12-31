import { adjustmentKey, factorLabels } from '../../domain/resourcePricing.js'
import { categories } from './horizontalCostExportModel.js'
import { money, write } from './horizontalCostExportStyles.js'

const percent = '0.00%'
const headings = [...categories, 'Direct Cost', 'Direct Unit Cost', 'Wastage', 'Transport', 'Overhead', 'Before Profit', 'Profit', 'Price Factor', 'Selling Rate', 'Selling Total', 'Status']

export function dropdown(cell, choices) {
  cell.dataValidation = { type: 'list', formulae: [`"${choices.join(',')}"`], showErrorMessage: true, error: 'Select a value from the list.' }
}

export function addPricing(ws, { commercial, pricing, items }, bottom, exceptionsStart, compact) {
  const qty = compact ? 'D' : 'E'
  const valueColumn = compact?.installation ?? 6
  const value = ws.getColumn(valueColumn).letter
  const last = bottom - 1
  const cols = headings.map((title, i) => {
    const column = commercial + i
    ws.getColumn(column).width = 19
    if (compact) ws.getColumn(column).hidden = true
    write(ws, 12, column, title, i >= 12 ? 'teal' : 'navy')
    const letter = ws.getColumn(column).letter
    if (![5, 11, 12, 14].includes(i)) write(ws, bottom, column, { formula: `SUM(${letter}13:${letter}${last})` }, 'teal', money)
    return letter
  })
  const end = ws.getColumn(compact?.lastDetail ?? commercial - 1).letter
  const eligible = col => `SUMIF(${qty}13:${qty}${last},">0",${col}13:${col}${last})`
  const internal = cols.slice(0, 3).map(eligible).join('+')
  const adjusted = `(${internal}+${cols[6]}${bottom})`
  const bases = [eligible(cols[0]), adjusted, adjusted, `(${adjusted}+${cols[7]}${bottom}+${cols[8]}${bottom})`, eligible(cols[3])]
  write(ws, 2, 1, 'Pricing mode', 'navy')
  dropdown(write(ws, 2, 2, 'Detailed', 'input'), ['Detailed', 'Manual'])
  write(ws, 2, 3, 'Manual divisor (0–1)', 'stripe')
  const { directCost, sellingPrice } = pricing.commercial
  const divisor = directCost / sellingPrice
  write(ws, 2, 4, divisor > 0 && divisor <= 1 ? divisor : 1, 'input', '0.000000')
  const labels = ['Pricing factors', 'Percent', 'Fixed overrides %', 'Applied']
  labels.forEach((label, i) => write(ws, 3, i + 1, label, 'navy'))
  Object.entries(factorLabels).forEach(([field, label], i) => {
    const r = 4 + i
    const { mode, value } = pricing.adjustments[adjustmentKey(field)]
    const base = bases[i]
    const denominator = i < 3 ? base : `(${base}+C${r})`
    write(ws, r, 1, label, 'stripe')
    write(ws, r, 2, mode === 'amount' ? 0 : value / 100, 'input', percent)
    write(ws, r, 3, mode === 'amount' ? value : null, 'input', money)
    const resolved = `IF(C${r}="",B${r},IF(${base}>0,C${r}/${denominator},0))`
    write(ws, r, 4, { formula: `IF(B$2="Manual",0,IFERROR(${resolved},"Check"))` }, 'qty', percent)
    ws.getCell(`C${r}`).note = 'A fixed amount overrides the percentage. An orange amount has no eligible cost and is excluded.'
  })
  const summary = [ ['Direct cost', `${cols[4]}${bottom}`], ['Before profit', `${cols[9]}${bottom}`], ['Selling total', `${cols[13]}${bottom}`],
    ['Profit', `${value}4-${value}3`], ['Margin', `IFERROR(${value}5/${value}4,0)`, percent], ['Price factor', `IFERROR(${value}2/${value}4,0)`, '0.000000'],
    ['Check items', `COUNTIF(${cols[14]}13:${cols[14]}${last},"Check*")`, '0'] ]
  summary.forEach(([label, formula, format], i) => {
    write(ws, 2 + i, 5, label, 'navy')
    write(ws, 2 + i, valueColumn, { formula }, i === 2 ? 'teal' : 'total', format ?? money)
  })
  const valid = 'IF(B2="Manual",AND(ISNUMBER(D2),D2>0,D2<=1),AND(B2="Detailed",COUNT(D4:D8)=5,MIN(D4:D8)>=0,MIN(C4:C8)>=0,MAX(D7:D8)<1,COUNT(B4:C8)=COUNTA(B4:C8)))'
  write(ws, 9, 1, { formula: `IF(${valid},"Pricing OK","Check pricing")` }, 'total')
  const unavailable = 'AND(B2="Detailed",COUNTIFS(C4:C8,">0",D4:D8,0)>0)'
  write(ws, 9, 5, 'Warnings', 'navy')
  write(ws, 9, valueColumn, { formula: `COUNTIF(${cols[14]}13:${cols[14]}${last},"Warning")+IF(${unavailable},COUNTIFS(C4:C8,">0",D4:D8,0),0)` }, 'total', '0')
  write(ws, 9, 2, { formula: `IF(OR(${value}8>0,A9<>"Pricing OK"),"INCOMPLETE",IF(${value}9>0,"WARNING","READY"))` }, 'total')
  for (let r = 13; r <= last; r++) {
    const item = items[r - 13]
    if (item?.separator) continue
    const q = qty + r
    const refs = cols.map(col => col + r)
    const [standard, fab, install, external, direct, , waste, transport, overhead, cost, profit, , price, selling] = refs
    const formula = (i, expression, format = money) => write(ws, r, commercial + i, { formula: expression }, i >= 12 ? 'total' : 'stripe', format)
    const first = compact ? 'E' : 'G'
    const range = `${first}${r}:${end}${r}`
    const externalRange = compact?.externalRange?.(r)
    const checks = [range, externalRange].filter(Boolean).map(area => `COUNTIF(${area},"Check")>0`).join(',')
    const warnings = [range, externalRange].filter(Boolean).map(area => `COUNTIF(${area},"Warning")>0`).join(',')
    const active = `OR(COUNTA(A${r}:${compact ? 'D' : 'F'}${r})>0,COUNT(${range})>0,${checks})`
    const eligibleRow = item?.unallocated ? `${compact ? 'A' : 'B'}${r}<>""` : 'TRUE'
    categories.forEach((category, i) => {
      const subtotal = compact && category === 'External'
        ? compact.templateCost(r, category) + (externalRange ? `+SUMIF(${compact.externalRange('$12')},"Total Cost",${externalRange})` : '')
        : `SUMIFS(${range},${first}$12:${end}$12,"Total Cost",${first}$11:${end}$11,"${category}")`
      formula(i, `IF(${eligibleRow},${subtotal},0)`)
    })
    formula(4, `SUM(${standard}:${external})`)
    formula(5, `IFERROR(${direct}/${q},0)`)
    const base = `(${standard}+${fab}+${install}+${waste})`
    const loading = (expression, row) => `IFERROR(IF(${q}>0,${expression}*$D$${row},0),0)`
    formula(6, loading(standard, 4))
    formula(7, loading(base, 5))
    formula(8, loading(base, 6))
    formula(9, `${direct}+${waste}+${transport}+${overhead}`)
    formula(10, `${selling}-${cost}`)
    formula(11, `IFERROR(${direct}/${selling},0)`, '0.000000')
    const detailed = `(${base}+${transport}+${overhead})/(1-$D$7)+${external}/(1-$D$8)`
    formula(12, `IF(AND($A$9="Pricing OK",${q}>0),ROUND(IF($B$2="Manual",${direct}/$D$2,${detailed})/${q},2),0)`)
    formula(13, `IFERROR(ROUND(${price}*${q},2),0)`)
    const flags = `NOT(ISNUMBER(${q})),${q}<=0,${direct}<=0,${price}<=0,${profit}<0,${checks}`
    let reviewed = '"OK"'
    if (item?.exceptionCount) {
      const start = exceptionsStart + item.exceptionStart
      const finish = start + item.exceptionCount - 1
      reviewed = `IF(COUNTIF($${value}$${start}:$${value}$${finish},"Yes")=${item.exceptionCount},"OK","Check qty")`
    }
    formula(14, `IF(${active},IF(OR(${flags}),"Check inputs",IF(${reviewed}<>"OK","Check qty",IF(OR(${warnings}),"Warning","OK"))),"")`, 'General')
  }
  const status = cols[14]
  if (compact) ws.addConditionalFormatting({ ref: `A13:D${last}`, rules: [{ type: 'expression', formulae: [`LEFT($${status}13,5)="Check"`], style: { font: { bold: true, color: { argb: 'FFAA1515' } } } }] })
  for (const [ref, expression] of [[`${status}13:${status}${last}`, `LEFT(${status}13,5)="Check"`], ['A9:B9', '$B$9="INCOMPLETE"'], [`G13:${end}${last}`, 'G13="Check"']]) {
    ws.addConditionalFormatting({ ref, rules: [{ type: 'expression', formulae: [expression], style: { font: { bold: true, color: { argb: 'FFAA1515' } } } }] })
  }
  for (const [ref, formula] of [['C4:C8', 'AND($B$2="Detailed",C4>0,D4=0)'], ['B9', 'B9="WARNING"'], [`A13:D${last}`, `$${status}13="Warning"`], [`${firstDetail(compact)}13:${status}${last}`, `${firstDetail(compact)}13="Warning"`]]) {
    ws.addConditionalFormatting({ ref, rules: [{ type: 'expression', formulae: [formula], style: { font: { bold: true, color: { argb: 'FF9C4000' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFD697' } } } }] })
  }
  return cols
}

const firstDetail = compact => compact ? 'E' : 'G'
