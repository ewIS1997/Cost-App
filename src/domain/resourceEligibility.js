export function hasNamedResource(row) {
  return String(row.resource ?? '').trim().length > 0
}
