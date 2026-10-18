export function mergeDuplicatedRfiRow(before, latest, committed, sheetId = before.sheets?.[0]?.id) {
  const beforeSheet = before.sheets?.find((sheet) => sheet.id === sheetId) ?? before
  const latestSheet = latest.sheets?.find((sheet) => sheet.id === sheetId) ?? latest
  const committedSheet = committed.sheets?.find((sheet) => sheet.id === sheetId) ?? committed
  if (!latestSheet || !committedSheet) throw new Error('The RFI sheet structure changed during duplication. Your current draft has been retained for reconciliation.')
  const originalIds = beforeSheet.rows.map((row) => row.id)
  if (latestSheet.rows.length !== originalIds.length || latestSheet.rows.some((row, index) => row.id !== originalIds[index])) {
    throw new Error('The inquiry order changed during duplication. Your current draft has been retained for reconciliation.')
  }
  const original = new Set(originalIds)
  const inserted = committedSheet.rows.filter((row) => !original.has(row.id))
  if (inserted.length !== 1) throw new Error('The duplicated inquiry could not be reconciled with your current draft.')
  const rows = [...latestSheet.rows]
  rows.splice(inserted[0].position, 0, inserted[0])
  const merged = { ...latestSheet, rows: rows.map((row, position) => ({ ...row, position })) }
  return latest.sheets ? { ...latest, revision: committed.revision, updatedAt: committed.updatedAt, sheets: latest.sheets.map((sheet) => sheet.id === sheetId ? merged : sheet) } : { ...latest, revision: committed.revision, updatedAt: committed.updatedAt, ...merged }
}
