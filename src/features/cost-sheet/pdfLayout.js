const margin = 6
const width = 198
const end = 286
const blue = '#CBD5E1'
const grey = '#E9EDF0'
const headings = '#D9D9D9'
const height = rows => rows.reduce((sum, row) => sum + row.h, 0)

// Only pair unambiguous names. Quantities, rates and amounts remain separate.
export function wageGroups(rows) {
  const groups = new Map()
  const entries = rows.map(row => {
    if (!['Fabrication', 'Installation'].includes(row.category)) return { row }
    const name = row.name.replace(new RegExp(`\\b${row.category}\\b(?:\\s+cost\\b)?`, 'i'), ' ')
      .replace(/^[\s:–—-]+|[\s:–—-]+$/g, '').replace(/\s+/g, ' ')
    if (!name) return { row }
    const key = JSON.stringify([name.toLowerCase(), row.unit?.toLowerCase()])
    if (!groups.has(key)) groups.set(key, [])
    const group = groups.get(key)
    group.push(row)
    return { name, group, row }
  })
  return entries.flatMap(({ name, group, row }) => {
    if (group?.length !== 2 || group[0].category === group[1].category) return [{ name: row.name, rows: [row] }]
    if (row !== group[0]) return []
    return [{ name, rows: row.category === 'Fabrication' ? group : [...group].reverse() }]
  })
}

// Measure using the embedded font before drawing. A block is a row or a wage pair.
function measure(doc, report, size, padding) {
  const { preferences, totals, commercial: c } = report
  const currency = preferences.currencyLabel || 'SAR'
  const formats = new Map()
  function num(value, digits = 2, minimum = 2) {
    if (!Number.isFinite(value)) return '—'
    const key = `${digits}:${minimum}`
    if (!formats.has(key)) formats.set(key, new Intl.NumberFormat('en-US', {
      minimumFractionDigits: minimum, maximumFractionDigits: digits, useGrouping: preferences.useGrouping !== false,
    }))
    return formats.get(key).format(value)
  }
  function row(values, widths, align, fill = '#FFFFFF', bold = false, pt = size, extra = 0) {
    doc.setFont('NotoSans', bold ? 'bold' : 'normal').setFontSize(pt)
    const cells = values.map((value, i) => ({ w: widths[i], align: align[i], lines: doc.splitTextToSize(String(value), widths[i] - 2.4) }))
    const leading = pt * 0.42
    const h = Math.max(1, ...cells.map(cell => cell.lines.length)) * leading + padding + extra
    return { cells, h, leading, fill, bold, pt }
  }
  const title = text => row([text], [width], 'l', grey, true, size + 0.5, 0.45)
  const total = (text, value) => row([text, num(value)], [158, 40], 'lr', grey, true, size, 0.4)
  const header = (labels, widths) => row(labels, widths, 'ccccc', headings, true)
  const amount = `Amount (${currency})`
  const qty = r => `${num(r.totalQuantity, r.reportingMeta ? 6 : Math.max(2, preferences.quantityDecimals ?? 3), 0)} ${r.unit || ''}${r.incompleteQuantityLines ? ' *' : ''}`.trim()
  const rate = (r, value) => value == null ? '—' : `${num(value, r.reportingMeta ? 6 : 4, 0)} ${currency}${r.unit ? `/${r.unit}` : ''}`
  const resource = (r, i) => row([i + 1, r.name, qty(r), rate(r, r.averageCost ?? r.unitCost), num(r.totalCost)],
    [12, 80, 30, 36, 40], 'clrrr', r.memberCount ? '#DDEBF7' : '#FFFFFF', Boolean(r.memberCount))
  const logo = preferences.companyLogo
  const left = logo ? 158 : width
  const revision = `REV-${String(report.revision).padStart(2, '0')}`
  const masthead = [
    row([report.projectName], [left], 'l', blue, true, 11, 2.2),
    row([report.worksheetLabel ? 'WORKSHEET COST SUMMARY' : 'PROJECT COST SUMMARY'], [left], 'l', grey, true, 8.5, 0.5),
    row([`${revision}     |     ${report.date.slice(0, 10)}     |     ${currency}`], [left], 'l', grey, true, 8, 0.3),
  ]
  const sections = []
  function section(head, blocks, subtotal, together = false) {
    if (!blocks.length) blocks.push([row(['No resources to display.'], [width], 'l')])
    if (subtotal) blocks.at(-1).push(subtotal)
    sections.push({ head, blocks, together, h: height(head) + blocks.reduce((sum, block) => sum + height(block), 0) })
  }
  if (report.worksheetLabel) {
    const names = row([report.worksheetLabel], [width], 'l')
    section([title('SELECTED WORKSHEETS')], names.cells[0].lines.map(line => [row([line], [width], 'l')]))
  }
  const columns = header(['No.', 'Description', 'Quantity', 'Unit price', amount], [12, 80, 30, 36, 40])
  section([title('MATERIAL COST'), columns], report.materialRows.map((r, i) => [resource(r, i)]), total('TOTAL MATERIAL COST', totals.materialCost))
  const wages = totals.fabricationCost + totals.installationCost
  const wageWidths = [50, 42, 30, 36, 40]
  const wageBlocks = wageGroups(report.fabricationRows).map(({ name, rows }) => {
    const block = rows.map((r, i) => row([i ? '' : name, `${r.category} Cost`, qty(r), rate(r, r.unitCost), num(r.totalCost)], wageWidths, 'clrrr'))
    if (block.length === 2) {
      block[0].cells[0].spanHeight = height(block)
      block[1].cells[0].skip = true
    }
    return block
  })
  section([title('WAGES'), header(['Resource', 'Description', 'Quantity', 'Rate', amount], wageWidths)], wageBlocks, total('TOTAL WAGES', wages))
  if (report.externalRows.length || totals.externalCost) {
    section([title('DIRECT PURCHASE / EXTERNAL WORKS'), columns], report.externalRows.map((r, i) => [resource(r, i)]), total('TOTAL EXTERNAL WORKS', totals.externalCost))
  }
  const detail = (label, value, percent = '') => row([label, percent, num(value)], [122, 36, 40], 'lrr')
  const factor = (label, key) => {
    const { percentage, amount } = report.adjustments[key]
    return detail(label, amount, percentage == null ? '—' : `${num(percentage, 3)}%`)
  }
  const summary = [
    detail('Total material cost', totals.materialCost), detail('Total wages', wages),
    ...(c.issues.length ? [row([`Only priced BOQ allocations enter the summary: ${c.issues.join('; ')}.`], [width], 'l', '#FFF3D8')] : []),
    total('INTERNAL DIRECT COST · PRICED', c.internalDirect), factor('Wastage on materials', 'wastage'),
    total('ADJUSTED INTERNAL COST', c.adjusted), factor('Transportation', 'transportation'), factor('Head office / overhead', 'overheads'),
    detail('Direct purchase / external works · priced', c.externalCost), total('TOTAL COST BEFORE PROFIT', c.totalCost),
    title('PROFIT'), factor('Internal profit margin', 'profit'), factor('External works profit margin', 'externalProfit'),
    detail('BOQ rounding adjustment', c.rounding), detail('Estimated profit / effective margin', c.estimatedProfit, c.margin == null ? '—' : `${num(c.margin)}%`),
    row([`TOTAL SELLING PRICE (${currency})`, num(totals.sellingPrice)], [138, 60], 'lr', blue, true, 10, 2),
  ]
  section([title(`SUMMARY   ·   ${currency}`)], [summary], null, true)
  const gap = padding * 1.5
  return { masthead, sections, gap, h: height(masthead) + sections.reduce((sum, s) => sum + s.h + gap, 0) }
}

export function drawCostSheet(doc, report) {
  const available = end - margin
  let layout = measure(doc, report, 8.5, 1.55)
  if (layout.h > available) layout = measure(doc, report, 8, 0.95)
  if (layout.h > available) {
    const compact = measure(doc, report, 7.5, 0.55)
    if (compact.h <= available) layout = compact
  }
  const { masthead, sections, gap } = layout
  const logo = report.preferences.companyLogo
  let y = margin
  function draw(rows) {
    for (const r of rows) {
      doc.setFont('NotoSans', r.bold ? 'bold' : 'normal').setFontSize(r.pt)
      doc.setLineWidth(r.bold ? 0.19 : 0.1).setDrawColor(r.bold ? 25 : 110)
      let x = margin
      for (const cell of r.cells) {
        const h = cell.spanHeight ?? r.h
        if (!cell.skip) {
          // Text and filled rectangles share the PDF's non-stroking color.
          doc.setFillColor(r.fill).rect(x, y, cell.w, h, 'FD')
          const align = { l: 'left', c: 'center', r: 'right' }[cell.align]
          const tx = x + (align === 'left' ? 1.2 : align === 'right' ? cell.w - 1.2 : cell.w / 2)
          const baseline = y + h / 2 + r.pt * 0.12 - (cell.lines.length - 1) * r.leading / 2
          cell.lines.forEach((text, i) => doc.text(text, tx, baseline + i * r.leading, { align }))
        }
        x += cell.w
      }
      y += r.h
    }
  }
  function finishPage() {
    doc.setDrawColor(0).setLineWidth(0.38).rect(margin, margin, width, y - margin)
  }
  function startPage() {
    if (y > margin) { finishPage(); doc.addPage() }
    y = margin
    draw(masthead)
    if (logo) {
      const { width: w, height: h } = doc.getImageProperties(logo)
      const scale = Math.min(36 / w, (y - margin - 3) / h)
      doc.addImage(logo, 'JPEG', margin + 178 - w * scale / 2, (margin + y - h * scale) / 2, w * scale, h * scale, 'company')
    }
  }
  startPage()
  for (const section of sections) {
    const { head, blocks } = section
    const needed = section.together ? section.h : height(head) + height(blocks[0])
    if (y + gap + needed > end) startPage()
    else y += gap
    draw(head)
    for (const block of blocks) {
      if (y + height(block) > end + 0.001) { startPage(); draw(head) }
      draw(block)
    }
  }
  finishPage()
  const pages = doc.getNumberOfPages()
  const incomplete = [...report.fabricationRows, ...report.externalRows].some(r => r.incompleteQuantityLines)
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page).setFont('NotoSans', 'normal').setFontSize(7)
    if (incomplete) doc.text('* Incomplete quantities: rates use available quantities.', margin, 291)
    doc.text(`Page ${page} of ${pages}`, margin + width, 291, { align: 'right' })
  }
}
