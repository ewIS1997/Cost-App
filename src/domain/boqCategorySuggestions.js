export function boqCategorySuggestions(definitions = [], query = '') {
  const name = query.trim()
  const normalized = name.toLocaleLowerCase()
  const matches = definitions.filter((category) => category.name.toLocaleLowerCase().includes(normalized))
  const exactMatch = definitions.find((category) => category.name.toLocaleLowerCase() === normalized)
  return { matches, name, canCreate: Boolean(name) && !exactMatch }
}
