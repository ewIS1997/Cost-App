export function isWorksheetRowPopulated(row) {
  return Boolean(row?.boqCode || row?.resource || row?.sourceItemId || row?.unit
    || row?.cqbi != null || row?.cr != null || row?.rate != null || row?.override != null
    || row?.boqQty != null || row?.remark)
}
