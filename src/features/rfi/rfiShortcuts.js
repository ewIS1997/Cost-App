export function getRfiRowShortcutAction(event) {
  if (!event?.ctrlKey || event.metaKey || event.altKey || event.repeat) return null
  const target = event.target
  if (target?.closest?.('input,textarea,select,[role="combobox"]')) return null
  if (target?.isContentEditable && !target.closest?.('.rfi-rich-content')) return null
  if (target?.closest?.('[contenteditable="true"]') && !target.closest?.('.rfi-rich-content')) return null
  if (event.key === '+' || (event.key === '=' && event.shiftKey) || event.code === 'NumpadAdd') return 'add'
  if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') return 'remove'
  return null
}

export function findActiveRfiRow(rows, activeCell) {
  if (!activeCell) return null
  return rows.find((row) => activeCell.startsWith(`${row.id}:`)) ?? null
}

export function findShortcutRfiRow(rows, activeCell, target) {
  if (!target?.closest?.('.rfi-rich-content, .rfi-cell-read')) return null
  if (target.closest('[data-cell-key]')?.dataset.cellKey !== activeCell) return null
  return findActiveRfiRow(rows, activeCell)
}
