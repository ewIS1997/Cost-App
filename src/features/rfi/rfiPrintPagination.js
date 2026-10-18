import { displayedRfiSerial } from '../../domain/rfiDocument.js'

const PX_PER_MM = 96 / 25.4
const PAGE_MARGIN_MM = 12

export function rfiPrintPage(orientation = 'landscape') {
  const portrait = orientation === 'portrait'
  const widthMm = (portrait ? 210 : 297) - PAGE_MARGIN_MM * 2
  const heightMm = (portrait ? 297 : 210) - PAGE_MARGIN_MM * 2
  return {
    orientation: portrait ? 'portrait' : 'landscape',
    widthMm,
    heightMm,
    widthPx: widthMm * PX_PER_MM,
    heightPx: heightMm * PX_PER_MM,
  }
}

export const RFI_PRINT_MEASURE = Object.freeze({ unitGapPx: 8, rowOverheadPx: 22, pageSafetyPx: 20 })

export function printPageCapacities(page = rfiPrintPage(), titleHeightPx = 0, headingHeightPx = 0) {
  const { pageSafetyPx } = RFI_PRINT_MEASURE
  return {
    first: page.heightPx - titleHeightPx - headingHeightPx - pageSafetyPx,
    rest: page.heightPx - headingHeightPx - pageSafetyPx,
  }
}

const MAX_RICH_CHARS_PER_UNIT = 260
const TABLE_ROWS_PER_UNIT = 1

function richDocumentHasVisibleText(doc) {
  return (doc?.content ?? []).some((paragraph) => (paragraph.content ?? []).some((node) => node.type === 'text' && node.text?.trim()))
}

function splitRichDocument(doc, maxChars = MAX_RICH_CHARS_PER_UNIT) {
  const fragments = []
  let pendingEmptyParagraphs = []
  for (const paragraph of doc?.content ?? []) {
    let current = []
    let count = 0
    let paragraphHadText = false
    for (const node of paragraph.content ?? []) {
      if (node.type !== 'text' || !node.text) continue
      paragraphHadText = true
      const chars = Array.from(node.text)
      for (let offset = 0; offset < chars.length;) {
        if (count >= maxChars) {
          fragments.push({ type: 'doc', content: [{ type: 'paragraph', content: current }] })
          current = []
          count = 0
        }
        const available = Math.max(1, maxChars - count)
        let end = Math.min(chars.length, offset + available)
        if (end < chars.length) {
          const lastSpaceInChunk = chars.slice(offset, end).lastIndexOf(' ')
          if (lastSpaceInChunk > 0) {
            end = offset + lastSpaceInChunk + 1
          } else {
            const nextSpace = chars.indexOf(' ', end)
            if (nextSpace >= 0 && nextSpace - offset <= maxChars * 2) end = nextSpace + 1
          }
        }
        const slice = chars.slice(offset, end).join('')
        current.push({ ...node, text: slice })
        count += end - offset
        offset = end
      }
    }
    if (!paragraphHadText) {
      if (fragments.length) fragments.at(-1).content.push({ type: 'paragraph', content: [] })
      else pendingEmptyParagraphs.push({ type: 'paragraph', content: [] })
    } else if (current.length) {
      fragments.push({ type: 'doc', content: [...pendingEmptyParagraphs, { type: 'paragraph', content: current }] })
      pendingEmptyParagraphs = []
    }
  }
  if (pendingEmptyParagraphs.length && fragments.length) fragments.at(-1).content.push(...pendingEmptyParagraphs)
  return fragments.length ? fragments : [{ type: 'doc', content: [{ type: 'paragraph', content: [] }] }]
}

function splitTableRow(row) {
  const maxCellChars = Math.max(12, Math.floor(MAX_RICH_CHARS_PER_UNIT / Math.max(1, row.length)))
  const cellFragments = row.map((cell) => splitRichDocument(cell, maxCellChars))
  const count = Math.max(...cellFragments.map((fragments) => fragments.length), 1)
  return Array.from({ length: count }, (_, index) => cellFragments.map((fragments) => fragments[index] ?? { type: 'doc', content: [{ type: 'paragraph', content: [] }] }))
}

function unitsForCell(cell, rowId, serial, column) {
  const units = []
  const push = (unit) => units.push({ ...unit, key: `${rowId}:${column}:${units.length}` })
  for (const block of cell?.blocks ?? []) {
    if (block?.type === 'image') {
      push({ kind: 'image', block })
    } else if (block?.type === 'table') {
      const tableRows = (block.rows ?? []).flatMap(splitTableRow)
      if (!tableRows.length) continue
      for (let index = 0; index < tableRows.length; index += TABLE_ROWS_PER_UNIT) {
        push({ kind: 'table', rows: tableRows.slice(index, index + TABLE_ROWS_PER_UNIT), displayWidth: block.displayWidth })
      }
    } else if (block?.type === 'text') {
      if (!richDocumentHasVisibleText(block.richText)) continue
      for (const doc of splitRichDocument(block.richText)) push({ kind: 'rich', doc })
    }
  }
  return units
}

export function buildRfiPrintUnits(document) {
  const rows = (document?.rows ?? []).slice().sort((a, b) => a.position - b.position)
  return rows.map((row) => {
    const serial = displayedRfiSerial(row)
    return {
      id: row.id,
      serial,
      inquiry: unitsForCell(row.cells?.inquiry, row.id, serial, 'inquiry'),
      response: unitsForCell(row.cells?.response, row.id, serial, 'response'),
    }
  })
}

export function flattenPrintUnits(rows) {
  const flat = []
  for (const row of rows) {
    for (const unit of row.inquiry) flat.push({ rowId: row.id, serial: row.serial, column: 'inquiry', unit })
    for (const unit of row.response) flat.push({ rowId: row.id, serial: row.serial, column: 'response', unit })
  }
  return flat
}

export const RFI_PRINT_REPLY_RESERVE_PX = Object.freeze({ compact: 91, normal: 132, generous: 181 })

export function paginateRfiCards(rows, heightsByKey, capacities = printPageCapacities(), replyReservePx = RFI_PRINT_REPLY_RESERVE_PX.normal) {
  const gap = RFI_PRINT_MEASURE.unitGapPx
  const overhead = RFI_PRINT_MEASURE.rowOverheadPx
  const heightOf = (unit) => Math.max(0, heightsByKey.get(unit.key) ?? 0)
  const pages = []
  let page = []
  let pageIndex = 0
  let remaining = capacities.first
  const placedRows = new Set()
  const newPage = () => {
    if (page.length) pages.push(page)
    page = []
    pageIndex += 1
    remaining = pageIndex === 0 ? capacities.first : capacities.rest
  }
  for (const row of rows) {
    const inquiry = row.inquiry ?? []
    const response = row.response ?? []
    if (!inquiry.length && !response.length) {
      const card = { rowId: row.id, serial: row.serial, continued: placedRows.has(row.id), last: true, replyReservePx: Math.max(replyReservePx, gap), inquiry: [], response: [] }
      const height = Math.max(replyReservePx, gap) + overhead
      if (page.length && height > remaining) newPage()
      if (height > remaining) throw new Error(`RFI ${row.serial} cannot fit its response space on a print page.`)
      page.push(card)
      remaining -= height
      placedRows.add(row.id)
      continue
    }
    let takenInquiry = 0
    let takenResponse = 0
    while (takenInquiry < inquiry.length || takenResponse < response.length) {
      let countInquiry = 0
      let countResponse = 0
      let usedInquiry = 0
      let usedResponse = 0
      for (;;) {
        let progressed = false
        if (takenInquiry + countInquiry < inquiry.length) {
          const next = heightOf(inquiry[takenInquiry + countInquiry]) + gap
          const finalAfter = takenInquiry + countInquiry + 1 === inquiry.length && takenResponse + countResponse === response.length
          const effectiveResponse = finalAfter ? Math.max(usedResponse, response.length ? replyReservePx : 0) : usedResponse
          if (Math.max(usedInquiry + next, effectiveResponse) + overhead <= remaining) {
            usedInquiry += next
            countInquiry += 1
            progressed = true
          }
        }
        if (takenResponse + countResponse < response.length) {
          const next = heightOf(response[takenResponse + countResponse]) + gap
          const finalAfter = takenInquiry + countInquiry === inquiry.length && takenResponse + countResponse + 1 === response.length
          const effectiveResponse = finalAfter ? Math.max(usedResponse + next, replyReservePx) : usedResponse + next
          if (Math.max(usedInquiry, effectiveResponse) + overhead <= remaining) {
            usedResponse += next
            countResponse += 1
            progressed = true
          }
        }
        if (!progressed) break
      }
      if (!countInquiry && !countResponse) {
        if (page.length) {
          newPage()
          continue
        }
        if (takenInquiry < inquiry.length) {
          countInquiry = 1
          usedInquiry = heightOf(inquiry[takenInquiry]) + gap
        } else {
          countResponse = 1
          usedResponse = heightOf(response[takenResponse]) + gap
        }
        const unitHeight = takenInquiry < inquiry.length ? usedInquiry : usedResponse
        if (unitHeight + overhead > remaining) {
          const firstPageOnly = pageIndex === 0 && page.length === 0 && unitHeight + overhead <= capacities.rest
          const detail = firstPageOnly ? ' cannot fit below the first-page title. Split the text or reduce the image size.' : ' has a print block taller than a full page. Split the text or reduce the image size.'
          throw new Error(`RFI ${row.serial}${detail}`)
        }
        const finishing = takenInquiry + countInquiry === inquiry.length && takenResponse + countResponse === response.length
        const requiredReplySpace = response.length ? replyReservePx : 0
        if (finishing && Math.max(usedInquiry, usedResponse, requiredReplySpace) + overhead > remaining) {
          throw new Error(`RFI ${row.serial} cannot fit its response space on this print page. Choose a smaller response space or a different orientation.`)
        }
      }
      const finalChunk = takenInquiry + countInquiry === inquiry.length && takenResponse + countResponse === response.length
      const contentHeight = Math.max(usedInquiry, usedResponse)
      const cardReplyReservePx = finalChunk
        ? (response.length ? replyReservePx : Math.max(0, Math.min(replyReservePx, remaining - contentHeight - overhead)))
        : 0
      const card = {
        rowId: row.id,
        serial: row.serial,
        continued: placedRows.has(row.id),
        last: finalChunk,
        replyReservePx: cardReplyReservePx,
        inquiry: inquiry.slice(takenInquiry, takenInquiry + countInquiry),
        response: response.slice(takenResponse, takenResponse + countResponse),
      }
      page.push(card)
      remaining -= Math.max(usedInquiry, finalChunk ? Math.max(usedResponse, cardReplyReservePx) : usedResponse) + overhead
      placedRows.add(row.id)
      takenInquiry += countInquiry
      takenResponse += countResponse
    }
  }
  if (page.length) pages.push(page)
  return pages
}
