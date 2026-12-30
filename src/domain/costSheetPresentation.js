import { createId } from './normalization.js'

import { COST_SHEET_GROUP_NAME_LIMIT, normalizeCostSheetReporting, removeReportingOverride, validateCostSheetReporting } from './costSheetReportingSettings.js'

export { COST_SHEET_GROUP_NAME_LIMIT }
export const EMPTY_COST_SHEET_PRESENTATION = Object.freeze({ materialGroups: [], materialRowOrder: [], fabricationGroups: [], fabricationRowOrder: [] })

const copyGroups = (groups) => Array.isArray(groups) ? groups.map((group) => ({
  id: group?.id,
  name: typeof group?.name === 'string' ? group.name.trim() : '',
  memberKeys: Array.isArray(group?.memberKeys) ? [...group.memberKeys] : [],
})) : []

export function normalizeCostSheetPresentation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { materialGroups: [], materialRowOrder: [], fabricationGroups: [], fabricationRowOrder: [] }
  return {
    materialGroups: copyGroups(value.materialGroups),
    ...(value.reporting === undefined ? {} : { reporting: normalizeCostSheetReporting(value.reporting) }),
    materialRowOrder: Array.isArray(value.materialRowOrder) ? [...value.materialRowOrder] : [],
    fabricationGroups: copyGroups(value.fabricationGroups),
    fabricationRowOrder: Array.isArray(value.fabricationRowOrder) ? [...value.fabricationRowOrder] : [],
  }
}

function validateGroupsAndOrder(groups, orderRows, label) {
  if (!Array.isArray(groups)) return [`Cost Sheet ${label}Groups must be an array.`]
  if (!Array.isArray(orderRows)) return [`Cost Sheet ${label}RowOrder must be an array.`]
  const ids = new Set(); const members = new Set()
  for (const [index, group] of groups.entries()) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) return [`Cost Sheet ${label} group ${index + 1} is invalid.`]
    if (Object.keys(group).some((key) => !['id', 'name', 'memberKeys'].includes(key))) return [`Cost Sheet ${label} group ${index + 1} contains an unsupported field.`]
    if (typeof group.id !== 'string' || !group.id.trim() || ids.has(group.id)) return [`Cost Sheet ${label} group ${index + 1} has an invalid or duplicate id.`]
    ids.add(group.id)
    if (typeof group.name !== 'string' || !group.name.trim() || group.name.trim().length > COST_SHEET_GROUP_NAME_LIMIT) return [`Cost Sheet ${label} group ${index + 1} name must be 1–${COST_SHEET_GROUP_NAME_LIMIT} characters.`]
    if (!Array.isArray(group.memberKeys) || group.memberKeys.length < 2 || group.memberKeys.some((key) => typeof key !== 'string' || !key)) return [`Cost Sheet ${label} group ${index + 1} must contain at least two resource keys.`]
    const local = new Set()
    for (const key of group.memberKeys) {
      if (local.has(key) || members.has(key)) return [`Cost Sheet resource ${key} belongs to more than one group.`]
      local.add(key); members.add(key)
    }
  }
  const order = new Set()
  for (const token of orderRows) {
    if (typeof token !== 'string' || !/^(group|resource):.+/.test(token) || order.has(token)) return [`Cost Sheet ${label} row order contains an invalid or duplicate entry.`]
    if (token.startsWith('group:') && !ids.has(token.slice(6))) return [`Cost Sheet ${label} row order references an unknown group.`]
    order.add(token)
  }
  return []
}

export function validateCostSheetPresentation(value) {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Cost Sheet presentation must be an object.']
  if (Object.keys(value).some((key) => !['materialGroups', 'materialRowOrder', 'fabricationGroups', 'fabricationRowOrder', 'reporting'].includes(key))) return ['Cost Sheet presentation contains an unsupported field.']
  const reportingErrors = validateCostSheetReporting(value.reporting)
  if (reportingErrors.length) return reportingErrors
  const materialErrors = validateGroupsAndOrder(value.materialGroups, value.materialRowOrder, 'material')
  if (materialErrors.length) return materialErrors
  return validateGroupsAndOrder(value.fabricationGroups ?? [], value.fabricationRowOrder ?? [], 'fabrication')
}

function mergeGroups(presentation, memberKeys, name, id, groupsKey, orderKey, label) {
  const current = normalizeCostSheetPresentation(presentation)
  const cleanName = String(name ?? '').trim()
  if (cleanName.length < 1 || cleanName.length > COST_SHEET_GROUP_NAME_LIMIT) throw new Error(`Group name must be 1–${COST_SHEET_GROUP_NAME_LIMIT} characters.`)
  const uniqueKeys = [...new Set(memberKeys)]
  if (uniqueKeys.length < 2 || uniqueKeys.length !== memberKeys.length) throw new Error(`Select at least two different ${label} resources to merge.`)
  const alreadyGrouped = new Set(current[groupsKey].flatMap((group) => group.memberKeys))
  if (uniqueKeys.some((key) => alreadyGrouped.has(key))) throw new Error(`Only ungrouped ${label} resources can be merged.`)
  const selected = new Set(uniqueKeys)
  const firstIndex = current[orderKey].findIndex((token) => token.startsWith('resource:') && selected.has(token.slice(9)))
  const group = { id, name: cleanName, memberKeys: uniqueKeys }
  const orderWithoutMembers = current[orderKey].filter((token) => !token.startsWith('resource:') || !selected.has(token.slice(9)))
  if (firstIndex < 0) orderWithoutMembers.push(`group:${id}`)
  else orderWithoutMembers.splice(Math.min(firstIndex, orderWithoutMembers.length), 0, `group:${id}`)
  return { ...current, [groupsKey]: [...current[groupsKey], group], [orderKey]: orderWithoutMembers }
}

export function mergeCostSheetMaterials(presentation, memberKeys, name, id = createId()) {
  return mergeGroups(presentation, memberKeys, name, id, 'materialGroups', 'materialRowOrder', 'material')
}

export function mergeCostSheetFabrications(presentation, memberKeys, name, id = createId()) {
  return mergeGroups(presentation, memberKeys, name, id, 'fabricationGroups', 'fabricationRowOrder', 'Fabrication/Installation')
}

function renameGroup(presentation, groupId, name, groupsKey) {
  const current = normalizeCostSheetPresentation(presentation)
  const cleanName = String(name ?? '').trim()
  if (cleanName.length < 1 || cleanName.length > COST_SHEET_GROUP_NAME_LIMIT) throw new Error(`Group name must be 1–${COST_SHEET_GROUP_NAME_LIMIT} characters.`)
  if (!current[groupsKey].some((group) => group.id === groupId)) throw new Error('The resource group no longer exists.')
  return { ...current, [groupsKey]: current[groupsKey].map((group) => group.id === groupId ? { ...group, name: cleanName } : group) }
}

export function renameCostSheetMaterialGroup(presentation, groupId, name) {
  return renameGroup(presentation, groupId, name, 'materialGroups')
}

export function renameCostSheetFabricationGroup(presentation, groupId, name) {
  return renameGroup(presentation, groupId, name, 'fabricationGroups')
}

function unmergeGroup(presentation, groupId, groupsKey, orderKey) {
  const current = normalizeCostSheetPresentation(presentation)
  const group = current[groupsKey].find((item) => item.id === groupId)
  if (!group) throw new Error('The resource group no longer exists.')
  const token = `group:${groupId}`
  const index = current[orderKey].indexOf(token)
  const rowOrder = current[orderKey].filter((item) => item !== token)
  const expanded = group.memberKeys.map((key) => `resource:${key}`)
  if (index < 0) rowOrder.push(...expanded)
  else rowOrder.splice(index, 0, ...expanded)
  const next = removeReportingOverride(current, groupsKey === 'materialGroups' ? 'material' : 'fabrication', token)
  return { ...next, [groupsKey]: current[groupsKey].filter((item) => item.id !== groupId), [orderKey]: rowOrder }
}

export function unmergeCostSheetMaterialGroup(presentation, groupId) {
  return unmergeGroup(presentation, groupId, 'materialGroups', 'materialRowOrder')
}

export function unmergeCostSheetFabricationGroup(presentation, groupId) {
  return unmergeGroup(presentation, groupId, 'fabricationGroups', 'fabricationRowOrder')
}

function membershipKeys(table) {
  if (table === 'material') return ['materialGroups', 'materialRowOrder']
  if (table === 'fabrication') return ['fabricationGroups', 'fabricationRowOrder']
  throw new Error('Unknown Cost Sheet table.')
}

function completeRowOrder(current, orderKey, rowIds) {
  const available = new Set(rowIds)
  const saved = current[orderKey].filter((token) => available.has(token))
  const savedIds = new Set(saved)
  return [...saved, ...rowIds.filter((token) => !savedIds.has(token))]
}

export function addCostSheetGroupMember(presentation, table, groupId, resourceKey, resourceKeys, rowIds) {
  const current = normalizeCostSheetPresentation(presentation)
  const [groupsKey, orderKey] = membershipKeys(table)
  const group = current[groupsKey].find((item) => item.id === groupId)
  if (!group) throw new Error('The resource group no longer exists.')
  if (!resourceKeys.includes(resourceKey)) throw new Error('This resource is not available in this Cost Sheet table.')
  if (current[groupsKey].some((item) => item.memberKeys.includes(resourceKey))) throw new Error('Remove this resource from its current group first.')
  const token = `resource:${resourceKey}`
  if (!rowIds.includes(token)) throw new Error('The resource row is no longer available.')
  const order = completeRowOrder(current, orderKey, rowIds).filter((item) => item !== token)
  return {
    ...current,
    [groupsKey]: current[groupsKey].map((item) => item.id === groupId ? { ...item, memberKeys: [...item.memberKeys, resourceKey] } : item),
    [orderKey]: order,
  }
}

export function removeCostSheetGroupMember(presentation, table, groupId, resourceKey, rowIds) {
  const current = normalizeCostSheetPresentation(presentation)
  const [groupsKey, orderKey] = membershipKeys(table)
  const group = current[groupsKey].find((item) => item.id === groupId)
  if (!group || !group.memberKeys.includes(resourceKey)) throw new Error('This resource is no longer in the group.')
  const token = `group:${groupId}`
  const order = completeRowOrder(current, orderKey, rowIds)
  const index = order.indexOf(token)
  if (index < 0) throw new Error('The group row is no longer available.')
  if (group.memberKeys.length === 2) {
    order.splice(index, 1, ...group.memberKeys.map((key) => `resource:${key}`))
    return { ...removeReportingOverride(current, table, token), [groupsKey]: current[groupsKey].filter((item) => item.id !== groupId), [orderKey]: order }
  }
  order.splice(index + 1, 0, `resource:${resourceKey}`)
  return {
    ...current,
    [groupsKey]: current[groupsKey].map((item) => item.id === groupId ? { ...item, memberKeys: item.memberKeys.filter((key) => key !== resourceKey) } : item),
    [orderKey]: order,
  }
}

export function reorderCostSheetMaterialRows(presentation, orderedTokens) {
  const current = normalizeCostSheetPresentation(presentation)
  if (!Array.isArray(orderedTokens) || new Set(orderedTokens).size !== orderedTokens.length) throw new Error('Material row order must contain unique rows.')
  return { ...current, materialRowOrder: [...orderedTokens] }
}

export function reorderCostSheetFabricationRows(presentation, orderedTokens) {
  const current = normalizeCostSheetPresentation(presentation)
  if (!Array.isArray(orderedTokens) || new Set(orderedTokens).size !== orderedTokens.length) throw new Error('Fabrication row order must contain unique rows.')
  return { ...current, fabricationRowOrder: [...orderedTokens] }
}

/** Reorders only visible rows while preserving filtered-out rows in their original slots. */
export function reorderVisibleCostSheetRows(allTokens, visibleTokens, activeToken, overToken) {
  if (!Array.isArray(allTokens) || !Array.isArray(visibleTokens)) return [...(allTokens ?? [])]
  const visible = [...visibleTokens]
  const from = visible.indexOf(activeToken)
  const to = visible.indexOf(overToken)
  if (from < 0 || to < 0 || from === to) return [...allTokens]
  visible.splice(to, 0, visible.splice(from, 1)[0])
  const visibleSet = new Set(visibleTokens)
  let visibleIndex = 0
  return allTokens.map((token) => visibleSet.has(token) ? visible[visibleIndex++] : token)
}

export function buildCostSheetMaterialRows(materials, presentation) {
  const current = normalizeCostSheetPresentation(presentation)
  const byKey = new Map(materials.map((item) => [item.key, item]))
  const groupByMember = new Map()
  for (const group of current.materialGroups) for (const key of group.memberKeys) groupByMember.set(key, group)
  const rows = []
  const emittedGroups = new Set()
  for (const item of materials) {
    const group = groupByMember.get(item.key)
    if (!group) { rows.push({ ...item, rowId: `resource:${item.key}`, memberKeys: [item.key] }); continue }
    if (emittedGroups.has(group.id)) continue
    emittedGroups.add(group.id)
    const members = group.memberKeys.map((key) => byKey.get(key)).filter(Boolean)
    if (!members.length) continue
    const availableAverages = members.map((member) => member.averageCost).filter((value) => Number.isFinite(value))
    const units = new Set(members.map((member) => String(member.unit ?? '').trim().toLocaleLowerCase()))
    const commonUnit = members.find((member) => String(member.unit ?? '').trim())?.unit ?? ''
    rows.push({
      key: `group:${group.id}`, rowId: `group:${group.id}`, name: group.name, unit: units.size === 1 ? commonUnit : 'Mixed units',
      totalQuantity: members.reduce((total, member) => total + member.totalQuantity, 0),
      totalCost: members.reduce((total, member) => total + member.totalCost, 0),
      averageCost: availableAverages.length ? availableAverages.reduce((total, value) => total + value, 0) / availableAverages.length : null,
      memberKeys: members.map((member) => member.key), memberCount: members.length,
    })
  }
  return orderCostSheetRows(rows, current.materialRowOrder)
}

function orderCostSheetRows(rows, rowOrder) {
  const rank = new Map(rowOrder.map((token, index) => [token, index]))
  const saved = rows.filter((row) => rank.has(row.rowId)).sort((a, b) => rank.get(a.rowId) - rank.get(b.rowId))
  const savedIds = new Set(saved.map((row) => row.rowId))
  const newRows = rows.filter((row) => !savedIds.has(row.rowId)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || String(a.unit).localeCompare(String(b.unit), undefined, { sensitivity: 'base' }))
  return [...saved, ...newRows]
}

export function buildCostSheetFabricationRows(fabrications, installations, presentation) {
  const current = normalizeCostSheetPresentation(presentation)
  const sources = [
    ...fabrications.map((resource) => ({ ...resource, category: 'Fabrication' })),
    ...installations.map((resource) => ({ ...resource, category: 'Installation' })),
  ]
  const byKey = new Map(sources.map((resource) => [resource.key, resource]))
  const groupByMember = new Map(current.fabricationGroups.flatMap((group) => group.memberKeys.map((key) => [key, group])))
  const emitted = new Set()
  const rows = []
  for (const resource of sources) {
    const group = groupByMember.get(resource.key)
    if (!group) { rows.push({ ...resource, rowId: `resource:${resource.key}`, memberKeys: [resource.key] }); continue }
    if (emitted.has(group.id)) continue
    emitted.add(group.id)
    const members = group.memberKeys.map((key) => byKey.get(key)).filter(Boolean)
    if (!members.length) continue
    const categories = new Set(members.map((member) => member.category))
    const units = new Set(members.map((member) => String(member.unit ?? '').trim().toLocaleLowerCase()))
    const totalQuantity = members.reduce((total, member) => total + member.totalQuantity, 0)
    const totalCost = members.reduce((total, member) => total + member.totalCost, 0)
    const unitCost = totalQuantity !== 0 && Number.isFinite(totalCost / totalQuantity) ? totalCost / totalQuantity : null
    rows.push({
      key: `group:${group.id}`, rowId: `group:${group.id}`, name: group.name,
      unit: units.size === 1 ? members[0].unit : 'Mixed units',
      category: categories.size === 1 ? members[0].category : 'Mixed: Fabrication + Installation',
      totalQuantity, totalCost, unitCost,
      incompleteQuantityLines: members.reduce((total, member) => total + member.incompleteQuantityLines, 0),
      memberKeys: members.map((member) => member.key), memberCount: members.length,
    })
  }
  return orderCostSheetRows(rows, current.fabricationRowOrder)
}
