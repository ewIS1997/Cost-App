import { categories, extraRows, horizontalCostModel } from './horizontalCostExportModel.js'
import { money, number, write } from './horizontalCostExportStyles.js'
import { addPricing, dropdown } from './horizontalPricing.js'
import { safeReportFilePart } from './reportExcelExport.js'

const date = () => new Date().toISOString().slice(0, 10)
const letter = (ws, col) => ws.getColumn(col).letter

export function addGroup(ws, resource, group, index, items, bottom, exceptions, compact = false) {
  const col = group.column + index * 5
  const [cqbi, cr, quantity, cost] = [1, 2, 3, 4].map(i => letter(ws, col + i))
  const primary = letter(ws, resource.start)
  const rateCol = letter(ws, group.rateColumn ?? group.column + 2)
  const rate = `$${rateCol}$11`
  const labels = ['Unit Cost', 'CQBI', 'CR', 'Total Qty', 'Total Cost']
  const titles = ['Resource', 'Unit', 'Unit Rate', 'Line', 'Pricing class']
  labels.forEach((label, i) => {
    const column = ws.getColumn(col + i)
    column.width = [24, 13, 14, 17, 19][i]
    if (i || compact) column.outlineLevel = 1
    if (compact) column.hidden = true
    write(ws, 10, col + i, titles[i], 'navy')
    write(ws, 12, col + i, label, 'teal')
  })
  const original = col === resource.start
  const linked = (source, value) => original ? value : { formula: `${source}11` }
  write(ws, 11, col, linked(primary, resource.name), original ? 'input' : 'stripe')
  write(ws, 11, col + 1, linked(letter(ws, resource.start + 1), resource.unit), original ? 'input' : 'stripe')
  const linkedRate = index || group.rateColumn
  write(ws, 11, col + 2, linkedRate ? { formula: `IF(ISNUMBER(${rate}),${rate},"")` } : group.rate, linkedRate ? 'stripe' : 'input', number)
  if (!index) {
    write(ws, 9, col, 'Zero rate approved?', 'stripe')
    dropdown(write(ws, 9, col + 2, 'No', 'input'), ['No', 'Yes'])
  }
  write(ws, 11, col + 3, 1 + (col - resource.start) / 5, 'stripe')
  const editableClass = original && (!compact || resource.template)
  const category = write(ws, 11, col + 4, linked(letter(ws, resource.start + 4), resource.category), editableClass ? 'input' : 'stripe')
  if (editableClass) dropdown(category, categories)
  for (let r = 13; r < bottom; r++) {
    const item = items[r - 13]
    if (item?.separator) continue
    const line = item?.parts?.get(group)?.[index]
    const a = `${cqbi}${r}`, b = `${cr}${r}`
    write(ws, r, col + 1, line?.cqbi ?? null, 'input', number)
    write(ws, r, col + 2, line?.cr ?? null, 'input', number)
    // Exceptional line quantities are editable without overwriting a formula.
    let qty = `$${compact ? 'D' : 'E'}${r}`
    if (line && item.qty !== null && line.boqQty !== item.qty) {
      const offset = item.exceptionStart + (item.writtenExceptions ?? 0)
      const row = exceptions.start + offset
      exceptions.lines[offset] = { item, resource, line, address: `${quantity}${r}` }
      item.writtenExceptions = offset - item.exceptionStart + 1
      qty = `$E$${row}`
    }
    const idle = line ? 'FALSE' : `COUNTA(${a}:${b})=0`
    const required = `IF(COUNT(${a},${b},${qty})=3,${a}*${b}*${qty},"Check")`
    const amount = `IF(AND(COUNT(${quantity}${r},${rate})=2,$${primary}$11<>"",OR(${categories.map(name => `${cost}$11="${name}"`).join(',')})),${quantity}${r}*${rate},"Check")`
    const approval = `$${letter(ws, group.column + 2)}$9`
    const suspect = `OR(${a}<=0,${b}<=0,${rate}<0,AND(${rate}=0,${approval}<>"Yes"))`
    write(ws, r, col, { formula: `IF(${idle},"",IF(COUNT(${a},${b},${rate})=3,IF(${suspect},"Warning",${a}*${b}*${rate}),"Check"))` }, 'stripe', money)
    const cell = write(ws, r, col + 3, { formula: `IF(${idle},"",${required})` }, 'qty', number)
    if (qty.includes('$E$')) cell.note = `Review the source BOQ quantity in ${qty} below procurement.`
    write(ws, r, col + 4, { formula: `IF(${idle},"",${amount})` }, 'plain', money)
  }
  write(ws, bottom, col + 3, { formula: `SUM(${quantity}13:${quantity}${bottom - 1})` }, 'total', number)
  write(ws, bottom, col + 4, { formula: `SUM(${cost}13:${cost}${bottom - 1})` }, 'teal', money)
}

export function addProcurement(ws, resources, bottom, columns = [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
  const labels = ['Resource', 'Unit', 'Net quantity', 'Avg. rate', 'Net cost', 'Physical waste %', 'Waste qty', 'Order qty', 'Order cost']
  ws.mergeCells(bottom + 2, 1, bottom + 2, columns[8])
  write(ws, bottom + 2, 1, 'Procurement • Physical waste is independent of commercial wastage and does not change selling prices.', 'teal')
  labels.forEach((name, i) => write(ws, bottom + 3, columns[i], name, 'navy'))
  resources.forEach(({ start, end }, i) => {
    const r = bottom + 4 + i
    const from = letter(ws, start), to = letter(ws, end)
    const aggregate = label => `SUMIF(${from}12:${to}12,"${label}",${from}${bottom}:${to}${bottom})`
    const field = (col, formula, fmt) => write(ws, r, columns[col - 1], { formula: `IF(${from}11="","",${formula})` }, 'stripe', fmt)
    const waste = letter(ws, columns[5]), extra = letter(ws, columns[6])
    field(1, `${from}11`)
    field(2, `IF(${letter(ws, start + 1)}11="","",${letter(ws, start + 1)}11)`)
    field(3, aggregate('Total Qty'), number)
    field(4, `IFERROR(E${r}/C${r},0)`, number)
    field(5, aggregate('Total Cost'), money)
    write(ws, r, columns[5], 0, 'input', '0.00%')
    field(7, `C${r}*${waste}${r}`, number)
    field(8, `C${r}+${extra}${r}`, number)
    field(9, `E${r}*(1+${waste}${r})`, money)
  })
}

export async function createHorizontalWorkbook(project, sheets) {
  const model = horizontalCostModel(project, sheets)
  const { items, resources, commercial } = model
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  book.calcProperties.fullCalcOnLoad = true
  const ws = book.addWorksheet('Horizontal Estimate', {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 12, zoomScale: 80, showGridLines: false }],
    properties: { defaultRowHeight: 19, outlineLevelCol: 1, outlineProperties: { summaryRight: false } },
  })
  const bottom = 13 + items.length + extraRows
  const labels = ['Sheet', 'BOQ code', 'Description', 'Unit', 'BOQ qty', 'Remarks']
  labels.forEach((name, i) => {
    ws.getColumn(i + 1).width = [32, 17, 34, 17, 19, 23][i]
    write(ws, 12, i + 1, name, 'navy')
  })
  ws.mergeCells('A1:F1')
  write(ws, 1, 1, `${project.name}  •  Horizontal Estimate  •  ${date()}`, 'navy')
  ws.mergeCells('A10:F10')
  write(ws, 10, 1, 'Yellow = input. Add items in the 10 prepared rows. Two blank resource groups follow the existing resources.', 'stripe')
  ws.mergeCells('A11:F11')
  write(ws, 11, 1, 'Standard receives wastage. Manual mode divides direct cost by D2. Check flagged rows before quoting.', 'stripe')
  ws.getRow(11).height = 36
  for (let r = 13; r < bottom; r++) {
    const item = items[r - 13]
    const values = [item?.sheet, item?.code, item?.description, item?.unit, item?.qty, item?.remark]
    values.forEach((value, i) => write(ws, r, i + 1, value ?? null, i === 4 && item?.mixed ? 'alert' : 'input', i === 4 ? number : undefined))
  }
  const exceptions = { start: bottom + resources.length + 7, lines: [] }
  for (const resource of resources) {
    for (const group of resource.rates.values()) {
      for (let index = 0; index < group.count; index++) addGroup(ws, resource, group, index, items, bottom, exceptions)
    }
  }
  write(ws, bottom, 1, 'PROJECT TOTAL', 'teal')
  ws.autoFilter = `A12:${letter(ws, commercial + 14)}${bottom - 1}`
  addPricing(ws, model, bottom, exceptions.start)
  addProcurement(ws, resources, bottom)
  addQuantityExceptions(ws, exceptions)
  return book
}

export function addQuantityExceptions(ws, exceptions, reviewColumn = 6) {
  if (exceptions.lines.length) {
    const { start, lines } = exceptions
    ws.mergeCells('C9:D9')
    write(ws, 9, 3, `Review quantities from row ${start}.`, 'alert')
    ws.mergeCells(start - 2, 1, start - 2, reviewColumn)
    write(ws, start - 2, 1, 'Quantity exceptions • These source lines use independent BOQ quantities. Review before quoting.', 'navy')
    const headers = ['Sheet', 'BOQ code', 'Resource', 'Quantity cell', 'Line BOQ qty', 'Reviewed?']
    headers.forEach((label, i) => write(ws, start - 1, i === 5 ? reviewColumn : i + 1, label, 'teal'))
    lines.forEach(({ item, resource, line, address }, i) => {
      const row = start + i
      const values = [item.sheet, item.code, resource.name, address]
      values.forEach((value, j) => write(ws, row, j + 1, value, 'stripe'))
      write(ws, row, 5, line.boqQty ?? null, 'input', number)
      dropdown(write(ws, row, reviewColumn, 'No', 'input'), ['No', 'Yes'])
    })
  }
}

export async function exportHorizontalCost(project, sheets) {
  const book = await createHorizontalWorkbook(project, sheets)
  return downloadEstimate(book, project.name, 'Horizontal_Estimate')
}

export async function downloadEstimate(book, name, suffix) {
  const buffer = await book.xlsx.writeBuffer()
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  link.download = `${safeReportFilePart(name)}_${suffix}_${date()}.xlsx`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 0)
}
