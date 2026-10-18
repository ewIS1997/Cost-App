import { Mark, Node, mergeAttributes } from '@tiptap/core'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { RfiImageNodeView } from './RfiImageNodeView.jsx'
import { createRfiTableNodeView } from './RfiTableNodeView.jsx'
import { createEmptyRfiCell, validateRfiDocument, RFI_TEXT_COLOR_PALETTE, RFI_HIGHLIGHT_PALETTE, RFI_INQUIRY_TEXT_SIZES, RFI_DEFAULT_COLUMN_WIDTHS, RFI_TABLE_MAX_ROWS, RFI_TABLE_MAX_COLUMNS } from '../../domain/rfiDocument.js'

const FONT_SIZE_CSS = Object.freeze({ small: '0.88em', medium: '1em', large: '1.18em' })

export const RfiTextSize = Mark.create({
  name: 'rfiTextSize',
  addAttributes() { return { size: { default: 'medium' } } },
  parseHTML() { return [{ tag: 'span[data-rfi-text-size]', getAttrs: (element) => RFI_INQUIRY_TEXT_SIZES.includes(element.getAttribute('data-rfi-text-size')) ? { size: element.getAttribute('data-rfi-text-size') } : false }] },
  renderHTML({ HTMLAttributes, mark }) {
    const size = RFI_INQUIRY_TEXT_SIZES.includes(mark.attrs.size) ? mark.attrs.size : 'medium'
    return ['span', mergeAttributes(HTMLAttributes, { 'data-rfi-text-size': size, style: `font-size:${FONT_SIZE_CSS[size]}` }), 0]
  },
})

export const RfiImageBlock = Node.create({
  name: 'rfiImage',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() { return { imageId: { default: null }, displayWidth: { default: 60 }, alignment: { default: 'left' }, annotations: { default: [] } } },
  parseHTML() { return [{ tag: 'div[data-rfi-image]' }] },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-rfi-image': 'true' })] },
  addNodeView() { return ReactNodeViewRenderer(RfiImageNodeView) },
})

export const RfiTableBlock = Node.create({
  name: 'rfiTable',
  group: 'block',
  content: 'rfiTableRow+',
  isolating: true,
  addAttributes() { return { displayWidth: { default: 100 } } },
  parseHTML() { return [{ tag: 'table[data-rfi-pasted-table]' }] },
  renderHTML({ HTMLAttributes, node }) { return ['table', mergeAttributes(HTMLAttributes, { class: 'rfi-pasted-table', 'data-rfi-pasted-table': 'true', style: `width:${node.attrs.displayWidth}%` }), ['tbody', 0]] },
  addNodeView() { return ({ node, view, getPos }) => createRfiTableNodeView({ node, view, getPos }) },
})

export const RfiTableRow = Node.create({
  name: 'rfiTableRow',
  content: 'rfiTableCell+',
  tableRole: 'row',
  parseHTML() { return [{ tag: 'tr' }] },
  renderHTML({ HTMLAttributes }) { return ['tr', HTMLAttributes, 0] },
})

export const RfiTableCell = Node.create({
  name: 'rfiTableCell',
  content: 'paragraph+',
  isolating: true,
  tableRole: 'cell',
  parseHTML() { return [{ tag: 'td' }, { tag: 'th' }] },
  renderHTML({ HTMLAttributes }) { return ['td', HTMLAttributes, 0] },
})

function toEditorMarks(marks = []) {
  return marks.flatMap((mark) => {
    if (mark.type === 'color') return [{ type: 'textStyle', attrs: { color: mark.attrs.color } }]
    if (mark.type === 'highlight') return [{ type: 'highlight', attrs: { color: mark.attrs.color ?? mark.attrs.backgroundColor } }]
    if (mark.type === 'textSize') return [{ type: 'rfiTextSize', attrs: { size: mark.attrs.size } }]
    return ['bold', 'italic', 'underline'].includes(mark.type) ? [{ type: mark.type }] : []
  })
}

function fromEditorMarks(marks = []) {
  return marks.flatMap((mark) => {
    if (mark.type === 'textStyle') return mark.attrs?.color ? [{ type: 'color', attrs: { color: mark.attrs.color } }] : []
    if (mark.type === 'highlight') return [{ type: 'highlight', attrs: { color: mark.attrs?.color ?? '#fff59d' } }]
    if (mark.type === 'rfiTextSize') return [{ type: 'textSize', attrs: { size: mark.attrs?.size ?? 'medium' } }]
    return ['bold', 'italic', 'underline'].includes(mark.type) ? [{ type: mark.type }] : []
  })
}

export function cellBlocksToEditorDocument(cell) {
  const content = []
  for (const block of cell?.blocks ?? createEmptyRfiCell().blocks) {
    if (block.type === 'text') content.push(...block.richText.content.map(editorParagraph))
    else if (block.type === 'table') content.push({ type: 'rfiTable', attrs: { displayWidth: block.displayWidth ?? 100 }, content: block.rows.map((row) => ({ type: 'rfiTableRow', content: row.map((cellValue) => ({ type: 'rfiTableCell', content: cellValue.content.map(editorParagraph) })) })) })
    else content.push({ type: 'rfiImage', attrs: { imageId: block.imageId, displayWidth: block.displayWidth, alignment: block.alignment ?? 'left', annotations: block.annotations } })
  }
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

function editorParagraph(paragraph) {
  return { ...paragraph, content: (paragraph.content ?? []).map((node) => ({ ...node, ...(node.marks ? { marks: toEditorMarks(node.marks) } : {}) })) }
}

function persistedParagraph(paragraph) {
  return { type: 'paragraph', content: (paragraph.content ?? []).filter((item) => item.type === 'text').map((item) => ({ type: 'text', text: item.text ?? '', ...(item.marks?.length ? { marks: fromEditorMarks(item.marks) } : {}) })) }
}

export function editorDocumentToCellBlocks(editorDocument) {
  const blocks = []
  for (const node of editorDocument?.content ?? []) {
    if (node.type === 'rfiImage') {
      blocks.push({ type: 'image', imageId: node.attrs.imageId, displayWidth: node.attrs.displayWidth, alignment: node.attrs.alignment ?? 'left', annotations: node.attrs.annotations ?? [] })
      continue
    }
    if (node.type === 'rfiTable') {
      blocks.push({ type: 'table', displayWidth: node.attrs.displayWidth ?? 100, rows: node.content.map((row) => row.content.map((cell) => ({ type: 'doc', content: cell.content.map(persistedParagraph) }))) })
      continue
    }
    if (node.type !== 'paragraph') continue
    const paragraph = persistedParagraph(node)
    const last = blocks.at(-1)
    if (last?.type === 'text') last.richText.content.push(paragraph)
    else blocks.push({ type: 'text', richText: { type: 'doc', content: [paragraph] } })
  }
  return { blocks: blocks.length ? blocks : createEmptyRfiCell().blocks }
}

const COLOR_MARKS = new Set(RFI_TEXT_COLOR_PALETTE)
const HIGHLIGHT_MARKS = new Set(RFI_HIGHLIGHT_PALETTE)

function collectInline(node, marks = [], output = []) {
  if (node.nodeType === globalThis.Node.TEXT_NODE) {
    if (node.nodeValue) output.push({ type: 'text', text: node.nodeValue, ...(marks.length ? { marks: marks.map((mark) => ({ ...mark })) } : {}) })
    return output
  }
  if (node.nodeType !== globalThis.Node.ELEMENT_NODE) return output
  const next = [...marks]
  const tag = node.tagName
  if (tag === 'B' || tag === 'STRONG') next.push({ type: 'bold' })
  if (tag === 'I' || tag === 'EM') next.push({ type: 'italic' })
  if (tag === 'U') next.push({ type: 'underline' })
  const textSize = node.getAttribute('data-rfi-text-size')
  if (RFI_INQUIRY_TEXT_SIZES.includes(textSize)) next.push({ type: 'rfiTextSize', attrs: { size: textSize } })
  const color = node.style?.color?.toLowerCase()
  const background = node.style?.backgroundColor?.toLowerCase()
  if (COLOR_MARKS.has(color)) next.push({ type: 'textStyle', attrs: { color } })
  if (HIGHLIGHT_MARKS.has(background)) next.push({ type: 'highlight', attrs: { color: background } })
  if (tag === 'BR') { output.push({ type: 'text', text: '\n', ...(next.length ? { marks: next } : {}) }); return output }
  for (const child of node.childNodes) collectInline(child, next, output)
  return output
}

function tableRowsFromDom(table) {
  const htmlRows = [...table.querySelectorAll('tr')]
  if (!htmlRows.length || htmlRows.length > RFI_TABLE_MAX_ROWS) throw new Error(`An Excel paste can include up to ${RFI_TABLE_MAX_ROWS} rows.`)
  const parsedRows = htmlRows.map((row) => [...row.querySelectorAll(':scope > th, :scope > td')].map((cell) => ({
    type: 'rfiTableCell',
    content: [{ type: 'paragraph', content: [...cell.childNodes].flatMap((node) => collectInline(node)) }],
  })))
  const columnCount = Math.max(...parsedRows.map((row) => row.length))
  if (columnCount < 1 || columnCount > RFI_TABLE_MAX_COLUMNS) throw new Error(`An Excel paste can include up to ${RFI_TABLE_MAX_COLUMNS} columns.`)
  return parsedRows.map((row) => Array.from({ length: columnCount }, (_, index) => row[index] ?? ({ type: 'rfiTableCell', content: [{ type: 'paragraph', content: [] }] })))
}

export function tablePasteFromClipboard(html, plainText = '') {
  const parsed = new DOMParser().parseFromString(String(html ?? ''), 'text/html')
  const htmlTable = parsed.querySelector('table')
  if (htmlTable) return { type: 'rfiTable', attrs: { displayWidth: 100 }, content: tableRowsFromDom(htmlTable).map((row) => ({ type: 'rfiTableRow', content: row })) }
  const lines = String(plainText ?? '').replace(/\r/g, '').split('\n')
  if (!plainText.includes('\t')) return null
  while (lines.length && lines.at(-1) === '') lines.pop()
  if (lines.length > RFI_TABLE_MAX_ROWS) throw new Error(`An Excel paste can include up to ${RFI_TABLE_MAX_ROWS} rows.`)
  const matrix = lines.map((line) => line.split('\t'))
  const columns = Math.max(...matrix.map((row) => row.length))
  if (columns > RFI_TABLE_MAX_COLUMNS) throw new Error(`An Excel paste can include up to ${RFI_TABLE_MAX_COLUMNS} columns.`)
  return { type: 'rfiTable', attrs: { displayWidth: 100 }, content: matrix.map((row) => ({ type: 'rfiTableRow', content: Array.from({ length: columns }, (_, index) => ({ type: 'rfiTableCell', content: [{ type: 'paragraph', content: row[index] ? [{ type: 'text', text: row[index] }] : [] }] })) })) }
}

export function sanitizePastedHtml(html) {
  const parsed = new DOMParser().parseFromString(String(html ?? ''), 'text/html')
  parsed.querySelectorAll('script,style,iframe,object,embed,img,svg,video,audio').forEach((node) => node.remove())
  const allowed = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'SPAN', 'DIV'])
  const visit = (node) => {
    for (const child of [...node.children]) {
      visit(child)
      if (!allowed.has(child.tagName)) child.replaceWith(...child.childNodes)
      else {
        const pastedSize = child.getAttribute('data-rfi-text-size')
        for (const attr of [...child.attributes]) if (attr.name !== 'style' && attr.name !== 'data-rfi-text-size') child.removeAttribute(attr.name)
        if (!RFI_INQUIRY_TEXT_SIZES.includes(pastedSize)) child.removeAttribute('data-rfi-text-size')
        const color = child.style.color, background = child.style.backgroundColor
        child.removeAttribute('style')
        if (COLOR_MARKS.has(color.toLowerCase())) child.style.color = color
        if (HIGHLIGHT_MARKS.has(background.toLowerCase())) child.style.backgroundColor = background
      }
    }
  }
  visit(parsed.body)
  return parsed.body.innerHTML
}

export function assertCellBlocksValid(blocks, projectId = 'rfi') {
  const emptyCell = createEmptyRfiCell()
  const empty = { projectId, schemaVersion: 6, revision: 0, sheets: [{ id: 'validation-sheet', name: 'RFI Register', position: 0, columnWidths: [...RFI_DEFAULT_COLUMN_WIDTHS], headers: { inquiry: 'Technical Discrepancy / Inquiry', response: 'Client Response' }, rows: [{ id: 'validation-row', serialOverride: null, position: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cells: { inquiry: { blocks }, response: emptyCell } }] }], updatedAt: new Date().toISOString() }
  const errors = validateRfiDocument(empty, projectId)
  if (errors.length) throw new Error(errors[0])
  return blocks
}
