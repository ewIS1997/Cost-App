/** Pick a stable worksheet owner for a legacy project-scoped BOQ workbook. */
export function chooseLegacyBoqSheet(project, sheets, references = []) {
  const orderedSheets = [...(sheets ?? [])]
    .filter((sheet) => sheet.projectId === project?.id)
    .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id))
  if (!orderedSheets.length) return null

  const safeReferences = Array.isArray(references) ? references : []
  const referenceIds = new Set(safeReferences.map((reference) => reference?.sourceItemId).filter(Boolean))
  const counts = new Map(orderedSheets.map((sheet) => [sheet.id, 0]))
  for (const sheet of orderedSheets) {
    for (const row of sheet.data?.rows ?? []) {
      if (referenceIds.has(row.sourceItemId)) counts.set(sheet.id, counts.get(sheet.id) + 1)
    }
  }

  const matches = orderedSheets.filter((sheet) => counts.get(sheet.id) > 0)
  if (matches.length) return matches.sort((left, right) => counts.get(right.id) - counts.get(left.id)
    || left.position - right.position || left.id.localeCompare(right.id))[0]
  return orderedSheets.find((sheet) => sheet.id === project.activeSheetId) ?? orderedSheets[0]
}
