import { normalizeBoqCode } from './normalization.js'

// Resolve a paste as one edit. A whole-item rename keeps its workbook link;
// a resource leaving an item with other rows needs its own destination.
export function resourceCodeMoves(before, after) {
  const previous = new Map(before.map(row => [row.id, row]))
  const retained = new Set()
  const owners = new Map()
  const edits = []
  for (const row of after) {
    const old = previous.get(row.id)
    if (!old) continue
    const code = normalizeBoqCode(row.boqCode)
    if (normalizeBoqCode(old.boqCode) !== code) {
      edits.push({ old, code })
      continue
    }
    if (old.sourceItemId !== row.sourceItemId) continue
    if (old.sourceItemId) retained.add(old.sourceItemId)
    // Duplicate imported codes or a mix of manual and imported rows are ambiguous.
    if (!owners.has(code)) owners.set(code, old.sourceItemId)
    else if (owners.get(code) !== old.sourceItemId) owners.set(code, null)
  }
  const moves = new Map()
  for (const { old, code } of edits) {
    if (old.sourceItemId && !retained.has(old.sourceItemId)) continue
    const target = code ? owners.get(code) : undefined
    if (old.sourceItemId || target) moves.set(old.id, target || undefined)
  }
  return moves
}
