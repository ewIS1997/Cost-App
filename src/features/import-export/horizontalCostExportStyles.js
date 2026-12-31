export const money = '#,##0.00;[Red]-#,##0.00;0.00'
export const number = '#,##0.00######;[Red]-#,##0.00######;0'

const colors = { navy: '17324D', teal: '17615A', input: 'FFF2AB', qty: 'DEEFFB', total: 'D8F2E5', alert: 'FFDAD6', stripe: 'F3F7FA', plain: 'FFFFFF' }

export function write(ws, row, column, value, tone = 'plain', format) {
  const cell = ws.getCell(row, column)
  const dark = tone === 'navy' || tone === 'teal'
  cell.value = value
  if (tone === 'input' || tone === 'alert') cell.protection = { locked: false }
  cell.font = { name: 'Aptos', size: 11, bold: dark || ['input', 'total'].includes(tone), color: { argb: dark ? 'FFFFFFFF' : 'FF17324D' } }
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${colors[tone]}` } }
  cell.alignment = { vertical: 'middle', wrapText: !format }
  cell.border = { right: { style: 'thin', color: { argb: 'FFC1D4DF' } } }
  if (format) cell.numFmt = format
  return cell
}
