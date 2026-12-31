import { boqCategoryLabel, boqSummaryItemKey, UNCATEGORIZED } from '../../domain/boqCategories.js'
import { columnLetterToNumber, parseBoqWorkbook } from '../upload-boq/boqWorkbookParse.js'

const key = name => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase()

// Only non-item rows without quantities or units can introduce a section.
export function readSourceCategories(worksheet, metadata, sources = new Map()) {
  const { columns, references } = metadata
  const refs = new Map(references.map(ref => [ref.excelRow, ref]))
  const path = []
  worksheet.eachRow((row, index) => {
    const ref = refs.get(index)
    if (ref) {
      sources.set(ref.sourceItemId, { category: path.join(' / '), order: sources.size, row: index })
      return
    }
    const cell = field => columns[field] ? row.findCell(columnLetterToNumber(columns[field]))?.master : undefined
    const heading = cell('description')?.text?.trim() ? cell('description') : cell('boqCode')
    if (!heading || heading.row !== index) return
    // A merged heading may span the mapped quantity, rate and unit cells.
    const title = heading.text.trim()
    if (/\b(?:sub\s*total|total)\b/i.test(title)) {
      path.pop()
      return
    }
    if (['boqQty', 'unit', 'rate', 'totalAmount'].some(field => {
      const value = cell(field)
      return value && value !== heading && value.text.trim()
    })) return
    if (!title || title.length > 100 || !/\p{L}/u.test(title)) return
    if (/^(?:item|description|boq code|unit|qty|quantity|bill of quantities|project|notes?|page|carried|brought|summary|incl(?:uding|usive)?|excluding|with|complete with|as per|refer|supply and|provide|specifications?|all works|to be)\b|\bcontinued\b/i.test(title)) return
    const code = cell('boqCode')
    const number = (code && code !== heading ? code.text.trim() : title).match(/^(\d+(?:\.\d+)*)(?:[.\s):–-]|$)/)?.[1]
    const styled = heading.isMerged || heading.font?.bold || heading.font?.underline
    if (!styled && !number && (title.split(/\s+/).length > 6 || /[.;,]$/.test(title))) return
    const depth = number ? number.split('.').length - 1 : Math.max(row.outlineLevel || 0, heading.alignment?.indent || 0)
    path.length = Math.min(path.length, depth)
    path.push(title)
  })
  return sources
}

export async function loadSourceCategories(project, sheets) {
  const { listBoqWorkbookMetadata, loadBoqWorkbookBlob } = await import('../../database/boqRepository.js')
  const records = await listBoqWorkbookMetadata(project.id)
  const sources = new Map()
  for (const sheet of sheets) {
    const metadata = records.find(record => record.sheetId === sheet.id)
    if (!metadata) continue
    const blob = await loadBoqWorkbookBlob(project.id, sheet.id)
    const { workbook } = await parseBoqWorkbook(new File([blob], 'original.xlsx'))
    readSourceCategories(workbook.worksheets[metadata.selectedSheetIndex], metadata, sources)
  }
  return sources
}

export function categorySections(project, items, sources, overrides = new Map()) {
  const sections = new Map()
  function section(name) {
    const id = key(name)
    if (!sections.has(id)) sections.set(id, { name, items: [] })
    return sections.get(id)
  }
  for (const source of sources.values()) if (source.category) section(source.category)
  for (const definition of project.boqCategoryDefinitions ?? []) section(definition.name)
  const unclassified = { name: UNCATEGORIZED, items: [] }
  const order = item => sources.get(item.sourceItemId)?.order ?? Infinity
  for (const item of [...items].sort((a, b) => order(a) - order(b))) {
    const id = boqSummaryItemKey({ ...item, boqCode: item.code })
    const assigned = boqCategoryLabel(project, id)
    const name = overrides.get(id) ?? (assigned !== UNCATEGORIZED ? assigned : sources.get(item.sourceItemId)?.category)
    const group = name && name !== UNCATEGORIZED ? section(name) : unclassified
    group.items.push(item)
  }
  return [...sections.values(), unclassified].filter(group => group.items.length)
}
