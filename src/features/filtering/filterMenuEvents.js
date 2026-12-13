export function isFilterApplyKey(event, root) {
  return event.key === 'Enter' && !event.isComposing && !event.nativeEvent?.isComposing && event.keyCode !== 229
    && Boolean(root?.contains(event.target)) && !event.target.closest('button,select,summary')
}

export function focusFilterError(root, { contentSelector = '.filter-menu-content' } = {}) {
  const field = root?.querySelector('[aria-invalid="true"]')
  const content = root?.querySelector(contentSelector)
  if (!field || !content) return
  const details = field.closest('details')
  if (details) details.open = true
  field.focus({ preventScroll: true })
  const bounds = field.getBoundingClientRect()
  const viewport = content.getBoundingClientRect()
  if (bounds.bottom > viewport.bottom) content.scrollTop += bounds.bottom - viewport.bottom + 8
  else if (bounds.top < viewport.top) content.scrollTop += bounds.top - viewport.top - 8
}
