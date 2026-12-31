import { columnNumberToLetter as letter } from '../upload-boq/boqWorkbookParse.js'
import { categorySections, loadSourceCategories } from './compactCategories.js'
import { addGroup, addProcurement, addQuantityExceptions, downloadEstimate } from './horizontalCostExport.js'
import { extraRows, horizontalCostModel } from './horizontalCostExportModel.js'
import { money, number, write } from './horizontalCostExportStyles.js'
import { addCommercialSummary } from './compactSummary.js'
import { addPricing } from './horizontalPricing.js'

function layout(model) {
  const resources = model.resources.filter(resource => !resource.template)
  const blocks = []
  let next = 5
  function block(name, members, category = 'Standard', template = false) {
    const column = next++
    for (const resource of members) {
      resource.start = next
      for (const group of resource.rates.values()) {
        group.column = next
        next += group.count * 5
      }
      resource.end = next - 1
    }
    const lastColumn = next - 1
    const range = members.length ? row => `${letter(column + 1)}${row}:${letter(lastColumn)}${row}` : null
    blocks.push({ name, members, column, range, category, template })
    return column
  }
  const byClass = name => resources.filter(resource => resource.category === name)
  block('Fabrication', byClass('Fabrication'), 'Fabrication')
  const installation = block('Installation', byClass('Installation'), 'Installation')
  const standard = byClass('Standard')
  const names = new Set(), duplicates = new Set()
  for (const { name } of standard) {
    if (names.has(name.toLowerCase())) duplicates.add(name.toLowerCase())
    names.add(name.toLowerCase())
  }
  for (const resource of standard) {
    const name = resource.name || 'Unnamed resource'
    block(duplicates.has(name.toLowerCase()) ? `${name} (${resource.unit})` : name, [resource])
  }
  const start = next
  for (let i = 1; i <= 5; i++) {
    const template = { template: true, name: '', unit: '', category: 'Standard', rates: new Map([[null, { rate: null, count: 1 }]]) }
    resources.push(template)
    block(`Additional ${i}`, [template], 'Standard', true)
  }
  const lastDetail = next - 1
  const area = r => `${letter(start)}${r}:${letter(lastDetail)}${r}`
  const templateCost = (r, category) => `SUMIFS(${area(r)},${area('$12')},"Total Cost",${area('$11')},"${category}")`
  const waste = next++, transport = next++, overhead = next++
  block('External Work', byClass('External'), 'External')
  const externalRange = blocks.at(-1).range
  const internalProfit = next++, externalProfit = next++, rate = next++, total = next++
  if (next + 14 > 16384) throw new Error('This estimate exceeds Excel’s column limit.')
  const visible = [1, 2, 3, 4, ...blocks.slice(0, -1).filter(b => !b.template).map(b => b.column), waste, transport, overhead, blocks.at(-1).column, internalProfit, externalProfit, rate, total]
  return { resources, commercial: next, blocks, installation, lastDetail, externalRange, waste, transport, overhead, internalProfit, externalProfit, rate, total, visible, templateCost }
}

function arrangeRows(sections) {
  const items = [], separator = { separator: true }
  for (const section of sections) {
    section.heading = 13 + items.length
    items.push(separator, ...section.items, separator)
    section.subtotal = 12 + items.length
  }
  items.push(...Array.from({ length: extraRows }, () => ({})))
  return items
}

function writeTotals(ws, plan, row, first, label, selling, grand = false) {
  const tone = grand ? 'teal' : 'total'
  ws.mergeCells(row, 1, row, 4)
  write(ws, row, 1, label, tone)
  for (const col of [...plan.visible.slice(4), ...plan.blocks.filter(b => b.template).map(b => b.column)]) {
    const c = letter(col)
    // Section subtotals have no BOQ quantity. Only detail rows contribute to extended costs.
    const formula = col === plan.total ? `SUM(${selling}${first}:${selling}${row - 1})`
      : `SUMPRODUCT(D${first}:D${row - 1},${c}${first}:${c}${row - 1})`
    write(ws, row, col, col === plan.rate ? null : { formula }, tone, money)
  }
}

export async function createCompactWorkbook(project, sheets, sources = new Map(), options = {}) {
  const model = horizontalCostModel(project, sheets)
  const plan = layout(model)
  const sections = categorySections(project, model.items, sources, options.overrides)
  const items = arrangeRows(sections)
  const bottom = 13 + items.length
  const exceptions = { start: bottom + plan.resources.length + 7, lines: [] }
  if (exceptions.start + model.items.reduce((sum, item) => sum + item.exceptionCount, 0) + sections.length + 24 > 1048576) throw new Error('This estimate exceeds Excel’s row limit.')
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  book.calcProperties.fullCalcOnLoad = true
  const ws = book.addWorksheet('Compact Estimate', {
    views: [{ state: 'frozen', xSplit: 4, ySplit: 12, zoomScale: 75, showGridLines: false }],
    properties: { defaultRowHeight: 20, outlineLevelCol: 2, outlineLevelRow: 1, outlineProperties: { summaryRight: false, summaryBelow: true } },
    // ExcelJS writes pageSetUpPr ahead of outlinePr with fitToPage; Excel rejects that order.
    pageSetup: { orientation: 'landscape', paperSize: 8, fitToPage: false, scale: 65, printTitlesRow: '10:12' },
  })
  const titles = ['BOQ Code', 'Description', 'Unit', 'BOQ Quantity']
  const headings = [...titles.map((name, i) => [i + 1, name]), ...plan.blocks.map(b => [b.column, b.name]),
    [plan.waste, 'Wastage'], [plan.transport, 'Transportation'], [plan.overhead, 'Overhead'],
    [plan.internalProfit, 'Internal Profit'], [plan.externalProfit, 'External Profit'], [plan.rate, 'Total Unit Price'], [plan.total, 'Total Price']]
  for (const [col, name] of headings) {
    ws.getColumn(col).width = [31, 42, 21, 18][col - 1] ?? Math.max(19, Math.min(35, name.length + 3))
    write(ws, 12, col, name, col >= plan.rate ? 'teal' : 'navy')
  }
  ws.getRow(12).height = 38
  ws.mergeCells('A1:D1')
  const revision = project.latestCostRevisionNumber
  const title = [project.name, 'Compact estimate', revision != null && `Rev ${revision}`, project.costRevisionState, project.currency, new Date().toISOString().slice(0, 10)]
  write(ws, 1, 1, title.filter(Boolean).join('   •   '), 'navy')
  ws.mergeCells('A10:D10')
  write(ws, 10, 1, 'Yellow: input • Orange: warning • Red: incomplete. Expand columns for CQBI, CR and five additional resources.', 'stripe')
  ws.mergeCells('A11:D11')
  write(ws, 11, 1, 'Item rows show unit costs. Subtotals show extended amounts. Manual pricing divides direct cost by D2.', 'stripe')
  ws.getRow(11).height = 34
  for (const block of plan.blocks) {
    const { members, column, template } = block
    if (template) {
      ws.getColumn(column).hidden = true
      ws.getColumn(column).outlineLevel = 1
    }
    if (members.length === 1 && members[0].rates.size === 1) {
      const resource = members[0]
      const group = resource.rates.values().next().value
      group.rateColumn = column
      const unit = `${letter(resource.start + 1)}11`
      write(ws, 10, column, { formula: `IF(${unit}="","Unit rate","Rate / "&${unit})` }, 'teal')
      write(ws, 11, column, group.rate, 'input', number)
      if (template) {
        const name = `${letter(resource.start)}11`
        write(ws, 12, column, { formula: `IF(${name}="","${block.name}",${name})` }, 'navy')
      }
    } else if (members.length) write(ws, 11, column, 'Multiple rates (+)', 'stripe')
    for (const resource of block.members) {
      for (const group of resource.rates.values()) {
        for (let i = 0; i < group.count; i++) addGroup(ws, resource, group, i, items, bottom, exceptions, true)
      }
      if (template) for (let c = resource.start; c <= resource.end; c++) ws.getColumn(c).outlineLevel = 2
    }
  }
  const cols = addPricing(ws, { ...model, items, commercial: plan.commercial }, bottom, exceptions.start, plan)
  items.forEach((item, index) => {
    if (item.separator) return
    const r = index + 13
    const original = Boolean(item.parts)
    if (original) ws.getRow(r).outlineLevel = 1
    const lines = String(item.description ?? '').split('\n').reduce((n, text) => n + Math.max(1, Math.ceil(text.length / 37)), 0)
    ws.getRow(r).height = Math.min(400, lines * 17 + 5)
    const values = [item.code, item.description, item.unit, item.qty]
    values.forEach((v, i) => write(ws, r, i + 1, v ?? null, 'input', i === 3 ? number : undefined))
    if (original) ws.getCell(r, 1).note = [item.sheet, item.remark].filter(Boolean).join('\n')
    for (const { column, range, template, category } of plan.blocks) {
      let sum = range ? `SUMIF(${range('$12')},"Total Cost",${range(r)})` : '0'
      if (template) sum = `IF(${letter(column + 5)}$11="Standard",${sum},0)`
      if (category !== 'Standard') sum = `(${sum}+${plan.templateCost(r, category)})`
      const formula = `IFERROR(IF(${sum}=0,"",${sum}/D${r}),"")`
      write(ws, r, column, { formula }, index % 2 ? 'stripe' : 'plain', money)
    }
    const amount = (col, expression) => write(ws, r, col, { formula: `IFERROR(IF(D${r}>0,(${expression})/D${r},""),"")` }, 'qty', money)
    amount(plan.waste, cols[6] + r)
    amount(plan.transport, cols[7] + r)
    amount(plan.overhead, cols[8] + r)
    const external = `${cols[3]}${r}`
    const internal = `(${cols[9]}${r}-${external})`
    const profit = (base, margin) => `${base}*(1/IF($B$2="Manual",$D$2,1-$D$${margin})-1)`
    amount(plan.internalProfit, profit(internal, 7))
    amount(plan.externalProfit, profit(external, 8))
    for (const [col, source] of [[plan.rate, cols[12]], [plan.total, cols[13]]]) {
      write(ws, r, col, { formula: `IF(D${r}="","",${source}${r})` }, 'total', money)
    }
  })
  for (const { heading, subtotal, name } of sections) {
    ws.mergeCells(heading, 1, heading, 4)
    write(ws, heading, 1, name, 'navy')
    for (const col of plan.visible.slice(4)) write(ws, heading, col, null, 'navy')
    writeTotals(ws, plan, subtotal, heading + 1, `${name} — total extended cost`, cols[13])
  }
  writeTotals(ws, plan, bottom, 13, 'PROJECT GRAND TOTAL', cols[13], true)
  addProcurement(ws, plan.resources, bottom, plan.visible)
  addQuantityExceptions(ws, exceptions, plan.installation)
  addCommercialSummary(ws, plan, sections, cols, bottom, exceptions.start + exceptions.lines.length + 1, model.pricing)
  if (options.protect) await ws.protect('', { formatColumns: true, formatRows: true, selectUnlockedCells: true })
  return book
}

export async function exportCompactEstimate(project, sheets, options = {}) {
  const sources = options.sources ?? await loadSourceCategories(project, sheets)
  const book = await createCompactWorkbook(project, sheets, sources, options)
  await downloadEstimate(book, project.name, 'Compact_Horizontal_Estimate')
}
