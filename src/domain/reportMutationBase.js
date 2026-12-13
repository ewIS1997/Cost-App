/** Capture the worksheet content used to prepare an atomic Reports mutation. */
export function createReportMutationBase(project, sheets) {
  return {
    projectId: project.id,
    unassignedItems: structuredClone(project.unassignedItems ?? []),
    sheets: sheets.map(({ id, data }) => ({ id, data: structuredClone(data) })),
  }
}

/** Ignore array ordering and timestamps, but never accept changed worksheet content. */
export function assertReportMutationBase(project, sheets, expectedBase) {
  const expectedById = new Map((Array.isArray(expectedBase?.sheets) ? expectedBase.sheets : []).map((sheet) => [sheet.id, sheet]))
  if (!expectedBase || expectedBase.projectId !== project?.id || !Array.isArray(expectedBase.sheets)
    || JSON.stringify(project.unassignedItems ?? []) !== JSON.stringify(expectedBase.unassignedItems ?? [])
    || expectedById.size !== expectedBase.sheets.length || expectedById.size !== sheets.length
    || sheets.some((sheet) => JSON.stringify(expectedById.get(sheet.id)?.data) !== JSON.stringify(sheet.data))) {
    const error = new Error('Report data changed; close this window, refresh the project and review the latest data before trying again.')
    error.code = 'REPORT_BASE_CHANGED'
    throw error
  }
}
