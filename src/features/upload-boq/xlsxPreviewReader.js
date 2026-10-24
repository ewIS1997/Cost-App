import { SaxesParser } from 'saxes'
import { readXlsxEntry, XLSX_ARCHIVE_LIMITS } from './xlsxArchivePreflight.js'

const MAX_SHEETS = 32
const MAX_PREVIEW_ROWS = 100000
const MAX_PREVIEW_CELLS = 200000
const MAX_SHARED_STRINGS = 200000
const MAX_MERGES = 100000
const MAX_STYLE_RECORDS = 20000
const REQUIRED_PART_LIMIT = 16 * 1024 * 1024

function columnLetterToNumber(value) {
  let number = 0
  for (const character of value.toUpperCase()) number = number * 26 + character.charCodeAt(0) - 64
  if (!Number.isSafeInteger(number) || number < 1 || number > 16384) throw new Error('A worksheet cell has an invalid column address.')
  return number
}

function columnNumberToLetter(number) {
  let result = ''
  while (number > 0) {
    number -= 1
    result = String.fromCharCode(65 + (number % 26)) + result
    number = Math.floor(number / 26)
  }
  return result
}

function parseXml(bytes, handlers) {
  const parser = new SaxesParser()
  let parseError = null
  parser.on('error', (error) => { parseError = error })
  for (const [event, handler] of Object.entries(handlers)) parser.on(event, handler)
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  parser.close()
  if (parseError) throw new Error('A required workbook XML part is malformed.')
}

function relationshipPath(target) {
  if (!target || target.includes('\\')) throw new Error('The workbook contains an unsupported worksheet relationship.')
  const parts = target.startsWith('/') ? [] : ['xl']
  for (const part of target.replace(/^\//, '').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) throw new Error('A workbook relationship points outside the XLSX archive.')
      parts.pop()
    } else parts.push(part)
  }
  const path = parts.join('/')
  if (!path.startsWith('xl/worksheets/') || !path.endsWith('.xml')) throw new Error('A worksheet relationship points to an unsupported workbook part.')
  return path
}

function parseWorkbook(bytes) {
  const sheets = []
  parseXml(bytes, {
    opentag: (tag) => {
      if (tag.name.split(':').at(-1) !== 'sheet') return
      if (sheets.length >= MAX_SHEETS) throw new Error(`A workbook cannot preview more than ${MAX_SHEETS} worksheets.`)
      const relationId = tag.attributes['r:id'] ?? tag.attributes.id
      if (!tag.attributes.name || !relationId) throw new Error('A worksheet is missing its name or relationship.')
      sheets.push({ name: tag.attributes.name, relationId })
    },
  })
  if (!sheets.length) throw new Error('The workbook contains no worksheets.')
  return sheets
}

function parseRelationships(bytes) {
  const relationships = new Map()
  parseXml(bytes, {
    opentag: (tag) => {
      if (tag.name.split(':').at(-1) !== 'Relationship') return
      const { Id, Target, Type, TargetMode } = tag.attributes
      if (TargetMode === 'External' || !Id || !Target || !Type?.endsWith('/worksheet')) return
      if (relationships.has(Id)) throw new Error('The workbook contains duplicate worksheet relationships.')
      relationships.set(Id, relationshipPath(Target))
    },
  })
  return relationships
}

function parseSharedStrings(bytes) {
  const strings = []
  let active = false
  let inText = false
  let current = ''
  parseXml(bytes, {
    opentag: (tag) => {
      const name = tag.name.split(':').at(-1)
      if (name === 'si') { active = true; current = '' }
      else if (active && name === 't') inText = true
    },
    text: (text) => { if (active && inText) current += text },
    closetag: (name) => {
      const localName = (typeof name === 'string' ? name : name.name).split(':').at(-1)
      if (localName === 't') inText = false
      if (localName === 'si') {
        if (strings.length >= MAX_SHARED_STRINGS) throw new Error('The workbook contains too many shared strings for a safe preview.')
        strings.push(current)
        active = false
      }
    },
  })
  return strings
}

function colorValue(attributes) {
  const rgb = attributes?.rgb
  return rgb && /^[0-9A-F]{6,8}$/i.test(rgb) ? `#${rgb.slice(-6)}` : undefined
}

function parseStyles(bytes) {
  const fonts = [], fills = [], borders = [], xfs = [], numberFormats = new Map()
  let section = '', current = null, currentFillPattern = ''
  const fontProps = new Set(['b', 'i', 'u', 'strike'])
  parseXml(bytes, {
    opentag: (tag) => {
      const name = tag.name.split(':').at(-1)
      if (['fonts', 'fills', 'borders', 'cellXfs', 'numFmts'].includes(name)) { section = name; return }
      if (section === 'numFmts' && name === 'numFmt') numberFormats.set(Number(tag.attributes.numFmtId), tag.attributes.formatCode ?? '')
      if (section === 'fonts' && name === 'font') {
        if (fonts.length >= MAX_STYLE_RECORDS) throw new Error('The workbook contains too many font styles for a safe preview.')
        current = {}; fonts.push(current); return
      }
      if (section === 'fonts' && current) {
        if (name === 'name') current.fontFamily = tag.attributes.val
        if (name === 'sz') current.fontSize = Number(tag.attributes.val)
        if (name === 'color') current.color = colorValue(tag.attributes)
        if (fontProps.has(name)) current[name] = tag.attributes.val === undefined ? true : tag.attributes.val !== '0'
      }
      if (section === 'fills' && name === 'fill') {
        if (fills.length >= MAX_STYLE_RECORDS) throw new Error('The workbook contains too many fill styles for a safe preview.')
        current = {}; fills.push(current); currentFillPattern = ''; return
      }
      if (section === 'fills' && name === 'patternFill') currentFillPattern = tag.attributes.patternType ?? ''
      if (section === 'fills' && name === 'fgColor' && currentFillPattern === 'solid') current.backgroundColor = colorValue(tag.attributes)
      if (section === 'borders' && name === 'border') {
        if (borders.length >= MAX_STYLE_RECORDS) throw new Error('The workbook contains too many border styles for a safe preview.')
        current = {}; borders.push(current); return
      }
      if (section === 'borders' && current && ['left', 'right', 'top', 'bottom'].includes(name)) {
        current.side = name
        current[`${name}Style`] = tag.attributes.style
      } else if (section === 'borders' && current && name === 'color' && current.side) current[`${current.side}Color`] = colorValue(tag.attributes)
      if (section === 'cellXfs' && name === 'xf') {
        if (xfs.length >= MAX_STYLE_RECORDS) throw new Error('The workbook contains too many cell styles for a safe preview.')
        current = { fontId: Number(tag.attributes.fontId ?? 0), fillId: Number(tag.attributes.fillId ?? 0), borderId: Number(tag.attributes.borderId ?? 0), numFmtId: Number(tag.attributes.numFmtId ?? 0) }
        xfs.push(current)
      }
      if (section === 'cellXfs' && current && name === 'alignment') {
        current.alignment = { horizontal: tag.attributes.horizontal, vertical: tag.attributes.vertical, wrapText: tag.attributes.wrapText === '1' }
      }
    },
    closetag: (tag) => {
      const name = (typeof tag === 'string' ? tag : tag.name).split(':').at(-1)
      if (['font', 'fill', 'border', 'xf'].includes(name)) current = null
      if (['fonts', 'fills', 'borders', 'cellXfs', 'numFmts'].includes(name)) section = ''
    },
  })
  return { fonts, fills, borders, xfs, numberFormats }
}

function styleFor(styleIndex, styles) {
  const xf = styles.xfs[styleIndex]
  if (!xf) return {}
  const font = styles.fonts[xf.fontId] ?? {}
  const fill = styles.fills[xf.fillId] ?? {}
  const border = styles.borders[xf.borderId] ?? {}
  return {
    fontFamily: font.fontFamily,
    fontSize: font.fontSize,
    bold: font.b,
    italic: font.i,
    underline: font.u,
    strike: font.strike,
    color: font.color,
    backgroundColor: fill.backgroundColor,
    alignment: xf.alignment ?? {},
    border,
    numberFormat: styles.numberFormats.get(xf.numFmtId) ?? (xf.numFmtId ? `builtin:${xf.numFmtId}` : ''),
  }
}

function displayRawValue(value, numberFormat) {
  if (value === '' || !numberFormat || numberFormat.startsWith('builtin:')) return value
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || !/[0#]/.test(numberFormat)) return value
  const percent = numberFormat.includes('%')
  const decimalPattern = numberFormat.split('.')[1]?.match(/^[0#]+/)?.[0] ?? ''
  const display = new Intl.NumberFormat('en-US', {
    useGrouping: numberFormat.includes(','),
    minimumFractionDigits: (decimalPattern.match(/0/g) ?? []).length,
    maximumFractionDigits: decimalPattern.length,
  }).format(percent ? numeric * 100 : numeric)
  const currency = numberFormat.match(/[$€£¥]/)?.[0] ?? ''
  return `${currency}${display}${percent ? '%' : ''}`
}

function parseCellAddress(address) {
  const match = /^([A-Z]+)([1-9]\d*)$/i.exec(address ?? '')
  if (!match) throw new Error('A worksheet cell has an invalid address.')
  return { row: Number(match[2]), column: columnLetterToNumber(match[1]) }
}

function parseWorksheet(bytes, sharedStrings, styles) {
  const rows = new Map(), columns = [], merges = []
  let currentCell = null, capture = ''
  let cellCount = 0, rowCount = 0
  let dimension = null
  let defaultRowHeight, defaultColumnWidth
  parseXml(bytes, {
    opentag: (tag) => {
      const name = tag.name.split(':').at(-1)
      if (name === 'dimension') dimension = tag.attributes.ref
      if (name === 'col') {
        const min = Number(tag.attributes.min), max = Number(tag.attributes.max), width = Number(tag.attributes.width)
        if (min > 0 && max >= min && max <= 16384 && Number.isFinite(width)) for (let col = min; col <= max; col += 1) columns[col] = width
      }
      if (name === 'sheetFormatPr') {
        defaultRowHeight = Number(tag.attributes.defaultRowHeight) || undefined
        defaultColumnWidth = Number(tag.attributes.defaultColWidth) || undefined
      }
      if (name === 'row') {
        const number = Number(tag.attributes.r)
        if (!Number.isSafeInteger(number) || number < 1 || number > MAX_PREVIEW_ROWS) throw new Error(`This worksheet exceeds the ${MAX_PREVIEW_ROWS.toLocaleString()}-row safe preview limit.`)
        rows.set(number, { number, height: tag.attributes.ht ? Number(tag.attributes.ht) : undefined, cells: new Map() })
        rowCount = Math.max(rowCount, number)
      }
      if (name === 'c') {
        const coordinate = parseCellAddress(tag.attributes.r)
        if (coordinate.row > MAX_PREVIEW_ROWS || coordinate.column > 16384) throw new Error('This worksheet exceeds safe Excel preview dimensions.')
        currentCell = { ...coordinate, type: tag.attributes.t ?? '', styleIndex: Number(tag.attributes.s ?? 0), value: '', formula: '', inlineText: '' }
        capture = ''
        cellCount += 1
        if (cellCount > MAX_PREVIEW_CELLS) throw new Error(`This worksheet contains more than ${MAX_PREVIEW_CELLS.toLocaleString()} populated cells; preview was stopped to protect browser memory.`)
      }
      if (currentCell && ['v', 'f', 't'].includes(name)) capture = name
      if (name === 'mergeCell') {
        if (merges.length >= MAX_MERGES) throw new Error('This worksheet contains too many merged cells for a safe preview.')
        const [start, end = start] = tag.attributes.ref.split(':')
        const first = parseCellAddress(start), last = parseCellAddress(end)
        merges.push({ firstRow: first.row, firstColumn: first.column, lastRow: last.row, lastColumn: last.column, ownerAddress: start })
      }
    },
    text: (text) => {
      if (!currentCell || !capture) return
      if (capture === 'v') currentCell.value += text
      else if (capture === 'f') currentCell.formula += text
      else currentCell.inlineText += text
    },
    closetag: (tag) => {
      const name = (typeof tag === 'string' ? tag : tag.name).split(':').at(-1)
      if (['v', 'f', 't'].includes(name)) capture = ''
      if (name === 'c' && currentCell) {
        const cell = currentCell
        let value
        if (cell.type === 's') value = sharedStrings[Number(cell.value)] ?? ''
        else if (cell.type === 'inlineStr') value = cell.inlineText
        else if (cell.type === 'b') value = cell.value === '1' ? 'TRUE' : 'FALSE'
        else value = cell.value
        const style = styleFor(cell.styleIndex, styles)
        const display = displayRawValue(value, style.numberFormat)
        const row = rows.get(cell.row) ?? { number: cell.row, cells: new Map() }
        row.cells.set(cell.column, { value, formula: cell.formula, display, style })
        rows.set(cell.row, row)
        currentCell = null
      }
    },
  })
  let maxColumn = 0
  for (const row of rows.values()) for (const col of row.cells.keys()) maxColumn = Math.max(maxColumn, col)
  if (dimension) {
    const last = dimension.split(':').at(-1)
    try {
      const { row, column } = parseCellAddress(last)
      if (row > MAX_PREVIEW_ROWS) throw new Error(`This worksheet exceeds the ${MAX_PREVIEW_ROWS.toLocaleString()}-row safe preview limit.`)
      rowCount = Math.max(rowCount, row)
      maxColumn = Math.max(maxColumn, column)
    } catch (error) {
      if (error.message.includes('safe preview limit')) throw error
      /* Populated cell addresses still provide safe bounds when dimension metadata is malformed. */
    }
  }
  return { rows, rowCount, columnCount: maxColumn, columns, merges, defaultRowHeight, defaultColumnWidth }
}

export async function parseXlsxPreviewOnly(buffer, archive) {
  const entryMap = new Map(archive.entries.map((entry) => [entry.path, entry]))
  const workbookEntry = archive.workbookXml
  const relationshipEntry = entryMap.get('xl/_rels/workbook.xml.rels')
  if (!relationshipEntry) throw new Error('The workbook worksheet relationships are missing.')
  const workbookSheets = parseWorkbook(await readXlsxEntry(buffer, workbookEntry, REQUIRED_PART_LIMIT))
  const relationships = parseRelationships(await readXlsxEntry(buffer, relationshipEntry, REQUIRED_PART_LIMIT))
  const sharedEntry = entryMap.get('xl/sharedStrings.xml')
  const styleEntry = entryMap.get('xl/styles.xml')
  const sharedStrings = sharedEntry ? parseSharedStrings(await readXlsxEntry(buffer, sharedEntry, REQUIRED_PART_LIMIT)) : []
  const styles = styleEntry ? parseStyles(await readXlsxEntry(buffer, styleEntry, REQUIRED_PART_LIMIT)) : { fonts: [], fills: [], borders: [], xfs: [], numberFormats: new Map() }
  const sheets = workbookSheets.map((sheet) => {
    const path = relationships.get(sheet.relationId)
    if (!path || !entryMap.has(path)) throw new Error(`Worksheet "${sheet.name}" references a missing worksheet part.`)
    return { name: sheet.name, entry: entryMap.get(path) }
  })
  return {
    names: sheets.map((sheet) => sheet.name),
    loadWorksheet: async (index) => {
      const selected = sheets[index]
      if (!selected) throw new Error('Choose a worksheet from the workbook.')
      return { name: selected.name, ...parseWorksheet(await readXlsxEntry(buffer, selected.entry, XLSX_ARCHIVE_LIMITS.maxWorksheetUncompressedBytes), sharedStrings, styles) }
    },
  }
}

function adaptExcelJsCell(cell) {
  const font = cell.font ?? {}, fill = cell.fill?.fgColor?.argb
  return {
    value: cell.value,
    formula: cell.value && typeof cell.value === 'object' ? cell.value.formula ?? '' : '',
    display: cell.value && typeof cell.value === 'object' && 'formula' in cell.value
      ? (cell.value.result === undefined || cell.value.result === null ? '' : cell.text ?? String(cell.value.result))
      : cell.text ?? '',
    style: {
      fontFamily: font.name,
      fontSize: font.size,
      bold: font.bold,
      italic: font.italic,
      underline: font.underline,
      strike: font.strike,
      color: font.color?.argb ? `#${font.color.argb.slice(-6)}` : undefined,
      backgroundColor: fill ? `#${fill.slice(-6)}` : undefined,
      alignment: { horizontal: cell.alignment?.horizontal, vertical: cell.alignment?.vertical, wrapText: cell.alignment?.wrapText },
      border: cell.border ?? {},
      numberFormat: cell.numFmt ?? '',
    },
  }
}

function adaptExcelJsMerges(worksheet) {
  const mergeRanges = worksheet.model.merges ?? []
  if (mergeRanges.length > MAX_MERGES) throw new Error('This worksheet contains too many merged cells for a safe preview.')
  return mergeRanges.map((range) => {
    const [start, end] = range.split(':')
    const first = worksheet.getCell(start), last = worksheet.getCell(end)
    return { firstRow: first.row, firstColumn: first.col, lastRow: last.row, lastColumn: last.col, ownerAddress: start }
  })
}

function worksheetPreviewBase(worksheet, rows, columnCount, merges) {
  const columns = []
  for (let col = 1; col <= columnCount; col += 1) columns[col] = worksheet.getColumn(col).width ?? 10
  return {
    name: worksheet.name,
    rows,
    rowCount: worksheet.rowCount ?? 0,
    columnCount,
    columns,
    merges,
    defaultRowHeight: worksheet.properties?.defaultRowHeight,
    defaultColumnWidth: worksheet.properties?.defaultColWidth,
  }
}

export function adaptExcelJsWorksheet(worksheet, { startRow = 1, windowSize = 250, maxColumn = 16384 } = {}) {
  const rows = new Map()
  let columnCount = Math.min(worksheet.columnCount ?? 0, maxColumn), cellCount = 0
  const rowCount = worksheet.rowCount ?? 0
  const safeStartRow = Number.isSafeInteger(startRow) ? Math.max(1, startRow) : 1
  const endRow = Math.min(rowCount, safeStartRow + Math.max(1, windowSize) - 1)
  for (let rowNumber = safeStartRow; rowNumber <= endRow; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber)
    const cells = new Map()
    row.eachCell({ includeEmpty: false }, (cell, column) => {
      if (column > maxColumn) return
      cellCount += 1
      if (cellCount > MAX_PREVIEW_CELLS) throw new Error(`This 250-row preview window contains more than ${MAX_PREVIEW_CELLS.toLocaleString()} populated cells; choose a narrower column range or a different worksheet.`)
      cells.set(column, adaptExcelJsCell(cell))
      columnCount = Math.max(columnCount, column)
    })
    rows.set(rowNumber, { number: rowNumber, height: row.height ?? undefined, cells })
  }
  const merges = adaptExcelJsMerges(worksheet).filter((merge) => merge.firstRow >= safeStartRow && merge.lastRow <= endRow && merge.lastColumn <= maxColumn)
  const allMerges = worksheet.model.merges ?? []
  const hasClippedMerges = allMerges.some((range) => {
    const [start, end] = range.split(':')
    const first = worksheet.getCell(start), last = worksheet.getCell(end)
    return first.row <= endRow && last.row >= safeStartRow && (first.row < safeStartRow || last.row > endRow || last.col > maxColumn)
  })
  return {
    ...worksheetPreviewBase(worksheet, rows, columnCount, merges),
    previewStartRow: safeStartRow,
    previewEndRow: endRow,
    hasClippedMerges,
  }
}

export function adaptExcelJsWorksheetForOriginal(worksheet) {
  const rowCount = worksheet.rowCount ?? 0
  if (rowCount > MAX_PREVIEW_ROWS) throw new Error(`This worksheet exceeds the ${MAX_PREVIEW_ROWS.toLocaleString()}-row safe preview limit; it is too large to preview safely.`)
  const columnCount = worksheet.columnCount ?? 0
  if (columnCount > 16384) throw new Error('This worksheet exceeds Excel’s 16,384-column limit and is too large to preview safely.')
  const rows = new Map()
  let cellCount = 0
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells = new Map()
    row.eachCell({ includeEmpty: false }, (cell, column) => {
      if (column > 16384) throw new Error('This worksheet exceeds Excel’s 16,384-column limit and is too large to preview safely.')
      cellCount += 1
      if (cellCount > MAX_PREVIEW_CELLS) throw new Error(`This worksheet exceeds the ${MAX_PREVIEW_CELLS.toLocaleString()}-cell safe preview limit; it is too large to preview safely.`)
      cells.set(column, adaptExcelJsCell(cell))
    })
    rows.set(rowNumber, { number: rowNumber, height: row.height ?? undefined, cells })
  })
  return worksheetPreviewBase(worksheet, rows, columnCount, adaptExcelJsMerges(worksheet))
}

export function previewCellText(cell) {
  if (cell?.formula && (cell.value === '' || cell.value === null || cell.value === undefined || (typeof cell.value === 'object' && !Object.hasOwn(cell.value, 'result')))) return ''
  const value = cell?.display ?? cell?.value
  if (value && typeof value === 'object' && 'result' in value) return String(value.result ?? '')
  if (value && typeof value === 'object' && Array.isArray(value.richText)) return value.richText.map((part) => part.text ?? '').join('')
  return value == null ? '' : String(value)
}

export function previewColumnLetter(number) { return columnNumberToLetter(number) }
