import Fuse from 'fuse.js'

const normalize = text => text.trim().replace(/\s+/gu, ' ').toLowerCase()
const historyKey = id => `cost-load:recent-resources:${id}`

function recentNames(id) {
  try {
    const names = JSON.parse(localStorage.getItem(historyKey(id)))
    return Array.isArray(names) ? names : []
  } catch { return [] }
}

export function rememberResource(id, text) {
  const name = normalize(text)
  if (!id || !name) return
  const recent = [name, ...recentNames(id).filter(value => value !== name)]
  try { localStorage.setItem(historyKey(id), JSON.stringify(recent.slice(0, 200))) }
  catch { /* Ranking still works by match and frequency without local storage. */ }
}

export function resourceIndex(project, sheets, recent = recentNames(project.id)) {
  // History only breaks ties. Deleted or renamed resources cannot supply suggestions.
  const order = new Map(recent.map((name, i) => [name, i]))
  const names = new Map()
  function collect(rows) {
    for (const row of rows) {
      const value = row.resource.trim()
      if (!value) continue
      const key = normalize(value)
      const entry = names.get(key)
      if (entry) entry.count++
      else names.set(key, { key, value, count: 1, rank: order.get(key) ?? recent.length })
    }
  }
  for (const sheet of sheets) if (sheet.projectId === project.id) collect(sheet.data.rows)
  for (const item of project.unassignedItems ?? []) collect(item.rows)
  return new Fuse([...names.values()], {
    keys: ['key'], ignoreLocation: true, ignoreFieldNorm: true, includeScore: true,
    threshold: 0.27, shouldSort: false, includeMatches: true,
  })
}

export function resourceSuggestions(index, text) {
  const query = normalize(text)
  if (!index || query.length < 2) return []
  return index.search(query).filter(({ item }) => item.key !== query)
    .map(({ item, score, matches }) => {
      const fuzzyPrefix = matches[0]?.indices[0]?.[0] === 0
      const quality = item.key.startsWith(query) ? 0 : item.key.includes(` ${query}`) ? 1
        : item.key.includes(query) ? 2 : 3 + score + (fuzzyPrefix ? 0 : 0.001)
      return { ...item, quality }
    })
    .sort((a, b) => a.quality - b.quality || b.count - a.count || a.rank - b.rank || a.value.localeCompare(b.value))
    .slice(0, 8).map(item => item.value)
}
