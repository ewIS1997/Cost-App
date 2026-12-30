import { groupAssignedItems } from '../../domain/boqItemIdentity.js'
import { getTotalCost } from '../../domain/calculations.js'

export function summarizeGroups(rows, sheetId) {
  const groups = new Map(), byRow = new Map()
  for (const group of groupAssignedItems(rows, sheetId)) {
    let total = 0, qty = null, named = false, missing = false, nonzeroRate = false
    const units = new Map()
    for (const row of group.rows) {
      byRow.set(row.id, group.id)
      const unit = row.unit?.trim()
      if (unit) units.set(unit.toLowerCase(), unit)
      if (Number.isFinite(row.boqQty)) qty = Math.max(qty ?? -Infinity, row.boqQty)
      const cost = getTotalCost(row)
      total += cost ?? 0
      if (!row.resource?.trim()) continue
      named = true
      if (cost === null || !row.boqQty) missing = true
      if (row.rate) nonzeroRate = true
    }
    groups.set(group.id, {
      total, unitCost: qty ? total / qty : null, unit: units.size === 1 ? [...units.values()][0] : '',
      incomplete: !named || missing || !qty || (total === 0 && nonzeroRate),
    })
  }
  return { groups, byRow }
}

export function changeGroups(command, collapsed, groups, selected) {
  if (command === 'all') return new Set()
  if (command === 'none') return new Set(groups.keys())
  if (command === 'focus') return new Set([...groups.keys()].filter(key => key !== selected[0]))
  if (command === 'incomplete') return new Set([...groups.keys()].filter(key => !groups.get(key).incomplete))
  const next = new Set(collapsed)
  for (const key of selected) {
    if (command === 'collapse') next.add(key)
    else next.delete(key)
  }
  return next
}

// Virtual positions include collapsed headers. Editing, paste, fill and selection
// use only the resource positions, never a hidden representative resource.
export function projectGroups(rows, byRow, collapsed, matches = []) {
  const revealed = new Set(matches.map(match => byRow.get(match.rowId)))
  const display = [], editable = [], positions = [], order = new Set(), seen = new Set()
  for (const row of rows) {
    const key = byRow.get(row.id)
    if (key) order.add(key)
    const hidden = key && collapsed.has(key) && !revealed.has(key)
    if (hidden && seen.has(key)) continue
    if (hidden) seen.add(key)
    else {
      positions.push(display.length)
      editable.push(row)
    }
    display.push({ row, key, index: hidden ? -1 : editable.length - 1 })
  }
  return { display, editable, positions, order: [...order] }
}

export function selectHeaders(order, selected, anchor, key, shift, toggle) {
  if (shift && order.includes(anchor)) {
    const a = order.indexOf(anchor), b = order.indexOf(key)
    const range = order.slice(Math.min(a, b), Math.max(a, b) + 1)
    return toggle ? [...new Set([...selected, ...range])] : range
  }
  if (!toggle) return [key]
  return selected.includes(key) ? selected.filter(id => id !== key) : [...selected, key]
}
