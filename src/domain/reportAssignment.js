import { ROW_LIMIT } from './constants.js'
import { normalizeBoqCode } from './normalization.js'
import { validateProject, validateWorksheet } from './validation.js'
import { itemKey, unassignedItemKey } from './boqItemIdentity.js'
import { hasImportedItemText } from './importedItemTextContent.js'

/** Plan an all-or-nothing move of selected Summary items from Unassigned to a sheet. */
export function planUnassignedReportAssignment({ project, sheets = [], unassignedItems = [], selectedItemIds = [], destinationSheetId }) {
  const ids = [...new Set(selectedItemIds)]
  if (!ids.length) throw new Error('Select at least one BOQ item to assign.')
  if (ids.length !== selectedItemIds.length) throw new Error('A BOQ item was selected more than once. Refresh the selection and try again.')

  const destination = sheets.find((sheet) => sheet.id === destinationSheetId)
  if (!destination) throw new Error('The destination worksheet no longer exists. Choose a worksheet and try again.')
  const itemsById = new Map(unassignedItems.map((item) => [item.id, item]))
  const selectedItems = ids.map((id) => itemsById.get(id))
  if (selectedItems.some((item) => !item)) throw new Error('One or more selected BOQ items changed. Refresh the selection and try again.')

  const nextSheets = sheets.map((sheet) => structuredClone(sheet))
  const nextDestination = nextSheets.find((sheet) => sheet.id === destinationSheetId)
  const selectedIdSet = new Set(ids)
  const nextUnassignedItems = unassignedItems.filter((item) => !selectedIdSet.has(item.id)).map((item) => structuredClone(item))
  const destinationRows = nextDestination.data.rows
  const attachmentMoves = []
  const assignedCodes = new Set()
  const occupiedRowIds = new Set(sheets.flatMap((sheet) => sheet.data.rows.map((row) => row.id)))

  for (const item of selectedItems) {
    const code = normalizeBoqCode(item.boqCode)
    if (!code) throw new Error('Enter a BQ Code before assigning an item to a worksheet.')
    if (!Array.isArray(item.rows) || !item.rows.length) throw new Error(`BOQ item ${code} has no resource rows to assign.`)
    if (item.rows.some((row) => occupiedRowIds.has(row.id))) throw new Error(`One or more resource rows for BOQ item ${code} already exist on a worksheet.`)
    for (const row of item.rows) occupiedRowIds.add(row.id)
    if (!item.sourceItemId && assignedCodes.has(code)) throw new Error(`Selected items share BQ Code ${code}; they cannot be assigned together.`)
    if (!item.sourceItemId) assignedCodes.add(code)

    const collisions = destinationRows.filter((row) => normalizeBoqCode(row.boqCode) === code)
    if (item.sourceItemId) {
      if (destinationRows.some((row) => row.sourceItemId === item.sourceItemId)) throw new Error(`Imported BOQ item ${code} already exists on ${destination.name}.`)
    } else if (collisions.length) {
      throw new Error(`BQ Code ${code} already exists on worksheet "${destination.name}".`)
    }

    const descriptionMap = item.sourceItemId
      ? (nextDestination.data.reportItemText ?? {})
      : (nextDestination.data.reportDescriptions ?? {})
    const remarkMap = item.sourceItemId
      ? (nextDestination.data.reportItemText ?? {})
      : (nextDestination.data.reportRemarks ?? {})
    const existingDescription = item.sourceItemId ? descriptionMap[item.sourceItemId]?.description : descriptionMap[code]
    const existingRemark = item.sourceItemId ? remarkMap[item.sourceItemId]?.remark : remarkMap[code]
    const existingUnit = item.sourceItemId ? descriptionMap[item.sourceItemId]?.unit : undefined
    if (existingDescription && item.description && existingDescription !== item.description) throw new Error(`BOQ item ${code} has a different Description on worksheet "${destination.name}".`)
    if (existingRemark && item.remark && existingRemark !== item.remark) throw new Error(`BOQ item ${code} has a different Reports Remark on worksheet "${destination.name}".`)
    if (existingUnit !== undefined && item.boqUnit !== undefined && existingUnit !== item.boqUnit) throw new Error(`BOQ item ${code} has a different BOQ Unit on worksheet "${destination.name}".`)

    const movedRows = structuredClone(item.rows).map((row) => ({ ...row, boqCode: code }))
    if (destinationRows.length + movedRows.length > ROW_LIMIT) throw new Error(`Worksheet "${destination.name}" would exceed ${ROW_LIMIT.toLocaleString()} resource rows.`)
    destinationRows.push(...movedRows)
    if (item.sourceItemId) {
      nextDestination.data.reportItemText ??= {}
      const current = nextDestination.data.reportItemText[item.sourceItemId] ?? { description: '', remark: '' }
      const next = { ...current, description: item.description || current.description, remark: item.remark || current.remark, ...(item.boqUnit !== undefined ? { unit: item.boqUnit } : {}) }
      if (hasImportedItemText(next)) nextDestination.data.reportItemText[item.sourceItemId] = next
    } else {
      nextDestination.data.reportDescriptions ??= {}
      nextDestination.data.reportRemarks ??= {}
      if (item.description) nextDestination.data.reportDescriptions[code] = item.description
      if (item.remark) nextDestination.data.reportRemarks[code] = item.remark
    }
    if (item.attachmentSheetId && item.attachmentCode) attachmentMoves.push({
      fromSheetId: item.attachmentSheetId,
      fromCode: normalizeBoqCode(item.attachmentCode),
      toSheetId: destinationSheetId,
      toCode: code,
      rowIds: movedRows.map((row) => row.id),
    })
  }

  for (const sheet of nextSheets) {
    const errors = validateWorksheet(sheet.data)
    if (errors.length) throw new Error(errors[0])
  }
  const boqCategoryAssignments = { ...(project.boqCategoryAssignments ?? {}) }
  for (const item of selectedItems) {
    const sourceKey = unassignedItemKey(item)
    const destinationKey = itemKey(item.rows[0], destinationSheetId)
    if (sourceKey === destinationKey) continue
    if (boqCategoryAssignments[sourceKey]) boqCategoryAssignments[destinationKey] = boqCategoryAssignments[sourceKey]
    delete boqCategoryAssignments[sourceKey]
  }
  const nextProject = { ...project, unassignedItems: nextUnassignedItems, boqCategoryAssignments }
  const projectErrors = validateProject(nextProject, nextSheets)
  if (projectErrors.length) throw new Error(projectErrors[0])

  return { sheets: nextSheets, unassignedItems: nextUnassignedItems, boqCategoryAssignments, attachmentMoves, assignedCount: selectedItems.length }
}
