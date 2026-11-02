import { columnLetterToNumber, columnNumberToLetter } from './boqWorkbookParse.js'
import { previewCellText } from './xlsxPreviewReader.js'

export const BOQ_ROW_FILTERS = Object.freeze([
  { value: 'all', label: 'All rows' },
  { value: 'imported', label: 'Imported BOQ items' },
  { value: 'priced', label: 'Priced' },
  { value: 'unpriced', label: 'Unpriced' },
  { value: 'conflicts', label: 'Conflicts' },
  { value: 'remark', label: 'Has Reports remark' },
])

export function parseExcelRowRange(value, rowCount) {
  const match = /^(\d+)(?::(\d+))?$/.exec(String(value ?? '').trim())
  if (!match) throw new Error('Enter a row number or range, such as 12 or 12:20.')
  const first = Number(match[1]), last = Number(match[2] ?? match[1])
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > rowCount) throw new Error(`Enter a range between Excel rows 1 and ${rowCount.toLocaleString()}.`)
  return { first, last, label: first === last ? String(first) : `${first}:${last}` }
}

export function parseExcelColumn(value, columnCount) {
  if (columnCount < 1) throw new Error('This worksheet has no columns to jump to.')
  const column = columnLetterToNumber(String(value ?? '').trim().toUpperCase())
  if (column > columnCount) throw new Error(`This worksheet has columns A–${columnNumberToLetter(columnCount)}.`)
  return column
}

function subtractRanges(baseRanges, excludedRanges) {
  let ranges = baseRanges
  for (const excluded of [...excludedRanges].sort((a, b) => a.first - b.first)) {
    ranges = ranges.flatMap(({ first, last }) => {
      if (excluded.last < first || excluded.first > last) return [{ first, last }]
      return [
        ...(excluded.first > first ? [{ first, last: excluded.first - 1 }] : []),
        ...(excluded.last < last ? [{ first: excluded.last + 1, last }] : []),
      ]
    })
  }
  return ranges
}

function rangeModel(ranges) {
  const segments = []
  let count = 0
  for (const range of ranges) {
    const length = range.last - range.first + 1
    if (length <= 0) continue
    segments.push({ ...range, startIndex: count, endIndex: count + length })
    count += length
  }
  return {
    count,
    at(visiblePosition) {
      let low = 0, high = segments.length - 1
      while (low <= high) {
        const middle = (low + high) >> 1
        const segment = segments[middle]
        if (visiblePosition < segment.startIndex) high = middle - 1
        else if (visiblePosition >= segment.endIndex) low = middle + 1
        else return segment.first + visiblePosition - segment.startIndex
      }
      return undefined
    },
    has(sourceRow) { return segments.some((segment) => sourceRow >= segment.first && sourceRow <= segment.last) },
    indexOf(sourceRow) {
      const segment = segments.find((item) => sourceRow >= item.first && sourceRow <= item.last)
      return segment ? segment.startIndex + sourceRow - segment.first : -1
    },
  }
}

export function deriveVisibleRowModel({ rowCount, worksheetIndex, metadata, filter = 'all', search = '', hiddenRanges = [], manualRange = null, pricingItems = [], filteredRows = null, headerRow = null }) {
  const importedSheet = worksheetIndex === metadata?.selectedSheetIndex
  const selectedFilter = importedSheet ? filter : 'all'
  const hasSearch = importedSheet && Boolean(search.trim())
  const range = manualRange ? [{ first: manualRange.first, last: manualRange.last }] : [{ first: 1, last: rowCount }]
  const pricingById = new Map(pricingItems.map((item) => [item.sourceItemId, item]))
  const references = importedSheet ? (metadata?.references ?? []) : []
  const statusRows = selectedFilter === 'all' && !hasSearch ? null : references.filter((reference) => {
    const pricing = pricingById.get(reference.sourceItemId)
    if (selectedFilter === 'priced' && pricing?.status !== 'priced') return false
    if (selectedFilter === 'unpriced' && pricing?.status !== 'unpriced') return false
    if (selectedFilter === 'conflicts' && !['conflict', 'missing-reference'].includes(pricing?.status)) return false
    if (selectedFilter === 'remark' && !pricing?.remark?.trim()) return false
    if (hasSearch && ![reference.originalCode, pricing?.currentBoqCode].some((code) => String(code ?? '').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))) return false
    return Number.isSafeInteger(reference.excelRow) && reference.excelRow >= 1 && reference.excelRow <= rowCount
  }).map((reference) => reference.excelRow)
  const statusRowSet = statusRows === null ? null : new Set(statusRows)
  const explicitRows = filteredRows === null
    ? statusRows
    : statusRowSet === null
      ? filteredRows
      : filteredRows.filter((row) => statusRowSet.has(row))

  if (explicitRows) {
    const rows = [...new Set(explicitRows)].sort((left, right) => left - right).filter((row) => row !== headerRow && row >= range[0].first && row <= range[0].last && !hiddenRanges.some((hidden) => row >= hidden.first && row <= hidden.last))
    const positions = new Map(rows.map((row, index) => [row, index]))
    return { count: rows.length, at: (position) => rows[position], has: (row) => positions.has(row), indexOf: (row) => positions.get(row) ?? -1, sourceRows: rows }
  }
  const ranges = subtractRanges(range, headerRow ? [...hiddenRanges, { first: headerRow, last: headerRow }] : hiddenRanges)
  const model = rangeModel(ranges)
  return { ...model, sourceRows: null }
}

export function deriveVisibleColumns(columnCount, hiddenColumns = []) {
  const hidden = new Set(hiddenColumns)
  const columns = []
  for (let sourceColumn = 1; sourceColumn <= columnCount; sourceColumn += 1) if (!hidden.has(sourceColumn)) columns.push(sourceColumn)
  return columns
}

export function getColumnLabel(column, mapping = {}) {
  const letter = columnNumberToLetter(column)
  const field = Object.entries(mapping).find(([, mappedColumn]) => mappedColumn === letter)?.[0]
  const labels = { rate: 'Rate', remark: 'Remark', boqCode: 'BOQ Code', boqQty: 'BOQ Quantity', description: 'Description', unit: 'Unit', totalAmount: 'Amount' }
  return field ? `${letter} · ${labels[field] ?? field}` : letter
}

export function getWorksheetCellText(worksheet, liveCells, row, column) {
  const overlay = liveCells?.get(`${row}:${column}`)
  if (overlay) return String(overlay.value ?? '')
  return previewCellText(worksheet?.rows.get(row)?.cells.get(column))
}

export function deriveWorksheetMatches({ worksheet, liveCells, query, visibleRows, visibleColumns, headerRow = null }) {
  const normalizedQuery = String(query ?? '').trim().toLocaleLowerCase()
  if (!normalizedQuery || !worksheet) return []
  const visibleColumnSet = new Set(visibleColumns)
  const matches = []
  const candidateRows = new Set()
  for (const [rowNumber, row] of worksheet.rows) {
    if (!visibleRows.has(rowNumber) && rowNumber !== headerRow) continue
    candidateRows.add(rowNumber)
    for (const [column] of row.cells) {
      if (!visibleColumnSet.has(column)) continue
      const text = getWorksheetCellText(worksheet, liveCells, rowNumber, column)
      if (text.toLocaleLowerCase().includes(normalizedQuery)) matches.push({ row: rowNumber, column, text })
    }
  }
  for (const [address, overlay] of liveCells ?? []) {
    const [row, column] = address.split(':').map(Number)
    if ((!visibleRows.has(row) && row !== headerRow) || !visibleColumnSet.has(column) || candidateRows.has(row) && worksheet.rows.get(row)?.cells.has(column)) continue
    const text = String(overlay.value ?? '')
    if (text.toLocaleLowerCase().includes(normalizedQuery)) matches.push({ row, column, text })
  }
  return matches.sort((left, right) => left.row - right.row || left.column - right.column)
}

export function rowMatchesColumnFilters(worksheet, liveCells, rowNumber, filters) {
  for (const [columnText, filter] of Object.entries(filters ?? {})) {
    if (!filter || filter.selected === null && !filter.condition && !filter.search) continue
    const text = getWorksheetCellText(worksheet, liveCells, rowNumber, Number(columnText))
    const folded = text.toLocaleLowerCase()
    if (Array.isArray(filter.selected) && !filter.selected.includes(text)) return false
    if (filter.search && !folded.includes(filter.search.toLocaleLowerCase())) return false
    if (!filter.condition) continue
    const condition = filter.condition
    if (condition === 'isBlank' && text.trim() !== '') return false
    if (condition === 'isNotBlank' && text.trim() === '') return false
    if (condition === 'contains' && !folded.includes(String(filter.conditionValue ?? '').toLocaleLowerCase())) return false
    if (condition === 'notContains' && folded.includes(String(filter.conditionValue ?? '').toLocaleLowerCase())) return false
    if (condition === 'equals' && folded !== String(filter.conditionValue ?? '').toLocaleLowerCase()) return false
    if (condition === 'notEquals' && folded === String(filter.conditionValue ?? '').toLocaleLowerCase()) return false
    if (condition === 'startsWith' && !folded.startsWith(String(filter.conditionValue ?? '').toLocaleLowerCase())) return false
    if (condition === 'endsWith' && !folded.endsWith(String(filter.conditionValue ?? '').toLocaleLowerCase())) return false
    if (['gt', 'gte', 'lt', 'lte', 'between'].includes(condition)) {
      const value = Number(text.replace(/,/g, '')), first = Number(String(filter.conditionValue).replace(/,/g, '')), second = Number(String(filter.conditionValue2).replace(/,/g, ''))
      if (!text.trim() || !Number.isFinite(value) || !Number.isFinite(first) || condition === 'between' && !Number.isFinite(second)) return false
      const lower = Math.min(first, second), upper = Math.max(first, second)
      if (condition === 'gt' && !(value > first) || condition === 'gte' && !(value >= first) || condition === 'lt' && !(value < first) || condition === 'lte' && !(value <= first) || condition === 'between' && !(value >= lower && value <= upper)) return false
    }
  }
  return true
}

export function deriveFilteredRows({ worksheet, liveCells, rowCount, headerRow, filters }) {
  const activeFilters = Object.values(filters ?? {}).some((filter) => filter && (Array.isArray(filter.selected) || filter.condition || filter.search))
  if (!activeFilters || !headerRow) return null
  const rows = []
  for (let row = 1; row <= rowCount; row += 1) {
    if (row !== headerRow && rowMatchesColumnFilters(worksheet, liveCells, row, filters)) rows.push(row)
  }
  return rows
}

export function getColumnFilterValues({ worksheet, liveCells, column, headerRow, rows, filters = {} }) {
  const excluded = { ...filters }
  delete excluded[column]
  const values = new Set()
  for (let row = 1; row <= (worksheet?.rowCount ?? 0); row += 1) {
    if (row === headerRow || rows && !rows.has(row)) continue
    if (!rowMatchesColumnFilters(worksheet, liveCells, row, excluded)) continue
    values.add(getWorksheetCellText(worksheet, liveCells, row, column))
  }
  return [...values].sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }))
}
