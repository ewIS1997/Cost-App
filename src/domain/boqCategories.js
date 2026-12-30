import { createId, normalizeBoqCode } from './normalization.js'
import { groupAssignedItems, itemKey, unassignedItemKey } from './boqItemIdentity.js'

export const UNCATEGORIZED = 'Uncategorized'

export function boqSummaryItemKey(row) {
  if (row.sourceItemId) return `import:${row.sourceItemId}`
  if (row.unassignedId) return `unassigned:${row.unassignedId}`
  return `legacy:${row.sheetId}:${normalizeBoqCode(row.boqCode)}`
}

export function availableBoqItemKeys(sheets = [], unassignedItems = []) {
  return new Set([
    ...sheets.flatMap((sheet) => (sheet.data?.rows ?? []).filter((row) => row.sourceItemId || normalizeBoqCode(row.boqCode)).map((row) => itemKey(row, sheet.id))),
    ...unassignedItems.map(unassignedItemKey),
  ])
}

export function boqCategoryLabel(project, key) {
  const id = project?.boqCategoryAssignments?.[key]
  return project?.boqCategoryDefinitions?.find((definition) => definition.id === id)?.name ?? UNCATEGORIZED
}

export function validateBoqCategories(definitions, assignments) {
  if (definitions === undefined && assignments === undefined) return []
  if (definitions !== undefined && !Array.isArray(definitions)) return ['BOQ categories must be a list.']
  const ids = new Set(), names = new Set()
  for (const definition of definitions ?? []) {
    if (!definition || typeof definition.id !== 'string' || !definition.id || typeof definition.name !== 'string'
      || definition.name !== definition.name.trim() || !definition.name || definition.name.length > 80
      || ids.has(definition.id) || names.has(definition.name.toLocaleLowerCase())) return ['Invalid or duplicate BOQ category.']
    ids.add(definition.id)
    names.add(definition.name.toLocaleLowerCase())
  }
  if (assignments !== undefined && (!assignments || typeof assignments !== 'object' || Array.isArray(assignments))) return ['BOQ category assignments must be an object.']
  for (const [key, id] of Object.entries(assignments ?? {})) {
    if (!/^(?:import:.+|legacy:.+:.+|unassigned:.+)$/.test(key) || !ids.has(id)) return ['Invalid BOQ category assignment.']
  }
  return []
}

export function normalizeBoqCategoryName(name, definitions = [], excludeId = null) {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value || value.length > 80) throw new Error('Category name must be 1–80 characters.')
  if (definitions.some((item) => item.id !== excludeId && item.name.toLocaleLowerCase() === value.toLocaleLowerCase())) throw new Error('A category with this name already exists.')
  return value
}

export function applyBoqCategoryChange(project, { type, name, categoryId, keys = [] }) {
  const definitions = [...(project.boqCategoryDefinitions ?? [])]
  const assignments = { ...(project.boqCategoryAssignments ?? {}) }
  if (type === 'create') {
    const definition = { id: createId(), name: normalizeBoqCategoryName(name, definitions) }
    definitions.push(definition)
    categoryId = definition.id
  } else if (type === 'rename') {
    const index = definitions.findIndex((item) => item.id === categoryId)
    if (index < 0) throw new Error('Category no longer exists.')
    definitions[index] = { ...definitions[index], name: normalizeBoqCategoryName(name, definitions, categoryId) }
  } else if (type === 'delete') {
    const index = definitions.findIndex((item) => item.id === categoryId)
    if (index < 0) throw new Error('Category no longer exists.')
    definitions.splice(index, 1)
    for (const key of Object.keys(assignments)) if (assignments[key] === categoryId) delete assignments[key]
  } else if (type !== 'assign') throw new Error('Unknown category operation.')
  if (type === 'create' || type === 'assign') {
    if (categoryId !== null && !definitions.some((item) => item.id === categoryId)) throw new Error('Category no longer exists.')
    for (const key of keys) {
      if (categoryId === null) delete assignments[key]
      else assignments[key] = categoryId
    }
  }
  return { boqCategoryDefinitions: definitions, boqCategoryAssignments: assignments, categoryId }
}

export function remapBoqCategoryAssignments(assignments = {}, { sheetIds = new Map(), sourceIds = new Map(), unassignedIds = new Map() } = {}) {
  const remapped = {}
  for (const [key, categoryId] of Object.entries(assignments)) {
    let destination
    if (key.startsWith('import:')) destination = sourceIds.get(key.slice(7)) ? `import:${sourceIds.get(key.slice(7))}` : null
    else if (key.startsWith('unassigned:')) destination = unassignedIds.get(key.slice(11)) ? `unassigned:${unassignedIds.get(key.slice(11))}` : null
    else if (key.startsWith('legacy:')) {
      const rest = key.slice(7), split = rest.indexOf(':')
      const sheetId = split < 0 ? null : sheetIds.get(rest.slice(0, split))
      destination = sheetId ? `legacy:${sheetId}:${rest.slice(split + 1)}` : null
    }
    if (destination) remapped[destination] = categoryId
  }
  return remapped
}

/** Follow an entire legacy BOQ group across a code edit; never guess through a split or merge. */
export function reconcileSheetBoqCategories(assignments = {}, sheetId, beforeRows = [], afterRows = []) {
  const next = { ...assignments }
  const before = groupAssignedItems(beforeRows, sheetId)
  const after = groupAssignedItems(afterRows, sheetId)
  const oldKeys = new Set(before.map((group) => group.id))
  const nextKeys = new Set(after.map((group) => group.id))
  const nextKeyByRowId = new Map(after.flatMap((group) => group.rows.map((row) => [row.id, group.id])))
  for (const group of before) {
    if (!group.id.startsWith('legacy:') || nextKeys.has(group.id) || !next[group.id]) continue
    const destinations = new Set(group.rows.map((row) => nextKeyByRowId.get(row.id)))
    if (destinations.size === 1) {
      const [destination] = destinations
      if (destination?.startsWith('legacy:') && !oldKeys.has(destination) && !next[destination]) next[destination] = next[group.id]
    }
    delete next[group.id]
  }
  return next
}

/** Transfer only complete legacy items across worksheets/unassigned; row IDs prove ownership. */
export function reconcileProjectBoqCategories(assignments = {}, beforeSheets = [], beforeUnassigned = [], afterSheets = [], afterUnassigned = []) {
  const groups = (sheets, unassigned) => [
    ...sheets.flatMap((sheet) => groupAssignedItems(sheet.data.rows, sheet.id)),
    ...unassigned.filter((item) => !item.sourceItemId).map((item) => ({ id: unassignedItemKey(item), rows: item.rows ?? [] })),
  ]
  const before = groups(beforeSheets, beforeUnassigned)
  const after = groups(afterSheets, afterUnassigned)
  const previousKeys = new Set(before.map((group) => group.id))
  const afterKeys = new Set(after.map((group) => group.id))
  const destinationByRow = new Map(after.flatMap((group) => group.rows.map((row) => [row.id, group.id])))
  const next = { ...assignments }
  for (const group of before) {
    if (group.id.startsWith('import:') || afterKeys.has(group.id) || !next[group.id]) continue
    const destinations = new Set(group.rows.map((row) => destinationByRow.get(row.id)))
    if (destinations.size === 1) {
      const [destination] = destinations
      if (destination && !destination.startsWith('import:')) {
        const conflict = next[destination] && next[destination] !== next[group.id]
        if (conflict) throw new Error('The destination BOQ item has a different category. Resolve the category conflict before moving it.')
        // A destination containing an existing item is a merge; do not guess its category.
        if (!previousKeys.has(destination) || next[destination] === next[group.id]) next[destination] = next[group.id]
      }
    }
    delete next[group.id]
  }
  return next
}
