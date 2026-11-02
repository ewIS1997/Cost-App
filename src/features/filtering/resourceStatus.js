export function resourceRateStatusLabel(rateStatus) {
  if (rateStatus === 'multiple') return 'Multiple rates'
  if (rateStatus === 'missing') return 'No rate'
  if (rateStatus === 'incomplete') return 'Partial rate'
  return 'Ready'
}
