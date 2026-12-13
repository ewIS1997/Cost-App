import { getProjectionValue } from '../../domain/projection.js'

// Keep long cell previews centered on a match, rather than hiding it after an ellipsis.
export function getFindPreview(value, query, matchCase = false, entireCell = false) {
  if (!query.trim()) return [{ text: value, matched: false }]
  if (entireCell) return [{ text: value, matched: true }]
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const expression = new RegExp(escaped, matchCase ? 'g' : 'gi')
  const first = expression.exec(value)
  if (!first) return [{ text: value, matched: false }]
  const start = Math.max(0, first.index - 60)
  const end = Math.min(value.length, Math.max(start + 240, first.index + first[0].length + 60))
  const preview = value.slice(start, end)
  const parts = start ? [{ text: '…', matched: false }] : []
  expression.lastIndex = 0
  let cursor = 0
  for (const match of preview.matchAll(expression)) {
    if (match.index > cursor) parts.push({ text: preview.slice(cursor, match.index), matched: false })
    parts.push({ text: match[0], matched: true })
    cursor = match.index + match[0].length
  }
  if (cursor < preview.length) parts.push({ text: preview.slice(cursor), matched: false })
  if (end < value.length) parts.push({ text: '…', matched: false })
  return parts
}

export function replaceText(text, query, replacement, matchCase = false, entireCell = false) {
  if (entireCell) return replacement
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(escaped, matchCase ? 'g' : 'gi'), () => replacement)
}

export function collectFindMatches(rows, columns, query, matchCase, entireCell, scope = null, limit = Infinity) {
  if (!query.trim()) return []
  const target = matchCase ? query : query.toLocaleLowerCase()
  const matches = []
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    if (scope && !scope.rowIds.has(row.id)) continue
    for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
      const column = columns[columnIndex]
      if (scope && !scope.columnKeys.has(column.key)) continue
      const raw = getProjectionValue(row, column.key)
      const value = raw === null || raw === undefined ? '' : String(raw)
      const candidate = matchCase ? value : value.toLocaleLowerCase()
      if (entireCell ? candidate === target : candidate.includes(target)) {
        matches.push({ rowId: row.id, rowIndex, columnKey: column.key, columnLabel: column.label, value, editable: Boolean(column.editable) })
        if (matches.length >= limit) return matches
      }
    }
  }
  return matches
}
