/** An imported item's source unit must survive clearing its description and remark. */
export function hasImportedItemText(text) {
  return Boolean(text.description || text.remark || Object.hasOwn(text, 'unit'))
}
