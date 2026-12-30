const aliases = new Map([
  ['psc', 'no'], ['pcs', 'no'], ['pc', 'no'], ['piece', 'no'], ['pieces', 'no'],
  ['m2', 'm²'], ['m3', 'm³'], ['no.', 'no'], ['nos', 'no'], ['nos.', 'no'],
])

export function reportingUnitLabels(unit) {
  const key = reportingUnitKey(unit)
  const alternatives = { no: ['pcs', 'No.', 'Nos'], 'm²': ['m²', 'm2'], 'm³': ['m³', 'm3'] }
  return [...new Set([unit, ...(alternatives[key] ?? [])])]
}

export function reportingUnitKey(unit) {
  const key = String(unit ?? '').trim().toLowerCase()
  return aliases.get(key) ?? key
}

export function commonReportingUnit(units) {
  const keys = new Set(units.map(reportingUnitKey))
  return keys.size === 1 && !keys.has('') ? String(units[0]).trim() : null
}
