const MAX_EXCEL_ROW = 1048576

export function createOriginalBoqDefaultView({ metadata, worksheetIndex, emptyView }) {
  const isImportedWorksheet = Number(worksheetIndex) === metadata?.selectedSheetIndex
  const proposedHeader = isImportedWorksheet ? Number(metadata?.firstRow) - 1 : null
  const headerRow = Number.isSafeInteger(proposedHeader) && proposedHeader >= 1 && proposedHeader <= MAX_EXCEL_ROW
    ? proposedHeader
    : null
  return { ...emptyView, headerRow }
}

export function mergeOriginalBoqView(currentView, update) {
  return { ...currentView, ...update }
}

export function sameOriginalBoqPosition(left, right) {
  return Boolean(left && right)
    && left.row === right.row
    && left.column === right.column
    && left.rowOffset === right.rowOffset
    && left.columnOffset === right.columnOffset
}
