import { displayedRfiSerial } from '../../domain/rfiDocument.js'
import { getRfiImage } from '../../database/rfiRepository.js'

const IMAGE_MARKER = (number) => `[Image ${number} — embedded in this worksheet]`

export function safeRfiFilePart(value) {
  // Control characters are explicitly stripped from downloaded filenames.
  // eslint-disable-next-line no-control-regex
  const clean = String(value ?? '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').slice(0, 80)
  return clean || 'RFI'
}

function richDocumentToText(document) {
  return (document?.content ?? [])
    .map((paragraph) => (paragraph.content ?? []).map((node) => node.text ?? '').join(''))
    .join('\n')
}

function pastedTableToText(block) {
  return (block.rows ?? [])
    .map((row) => row.map((cell) => richDocumentToText(cell)).join(' | '))
    .join('\n')
}

export function flattenRfiCellForExcel(cell, startImageNumber = 1) {
  const parts = []
  const imageIds = []
  let number = Math.max(1, Math.floor(startImageNumber) || 1)
  for (const block of cell?.blocks ?? []) {
    if (block?.type === 'image') {
      imageIds.push(block.imageId)
      parts.push(IMAGE_MARKER(number))
      number += 1
    } else if (block?.type === 'table') {
      const text = pastedTableToText(block)
      if (text) parts.push(text)
    } else if (block?.type === 'text') {
      const text = richDocumentToText(block.richText)
      if (text) parts.push(text)
    }
  }
  return { text: parts.join('\n'), imageIds, nextImageNumber: number }
}

function sortedRfiRows(document) {
  return (document?.rows ?? []).slice().sort((a, b) => a.position - b.position)
}

export function projectRfiExcelRows(document) {
  const sheets = document?.sheets ?? (document ? [{ ...document, id: 'legacy-rfi-register', name: 'RFI Register' }] : [])
  return sheets.flatMap((sheet) => sortedRfiRows(sheet).map((row) => {
    const serial = displayedRfiSerial(row)
    const inquiry = flattenRfiCellForExcel(row.cells?.inquiry, 1)
    const response = flattenRfiCellForExcel(row.cells?.response, inquiry.nextImageNumber)
    const images = [
      ...inquiry.imageIds.map((imageId, index) => ({
        imageId,
        cellKey: 'inquiry',
        number: index + 1,
        serial,
        annotations: row.cells?.inquiry?.blocks?.find((block) => block?.type === 'image' && block.imageId === imageId)?.annotations ?? [],
      })),
      ...response.imageIds.map((imageId, index) => ({
        imageId,
        cellKey: 'response',
        number: inquiry.imageIds.length + index + 1,
        serial,
        annotations: row.cells?.response?.blocks?.find((block) => block?.type === 'image' && block.imageId === imageId)?.annotations ?? [],
      })),
    ]
    return { id: row.id, sheetId: sheet.id, sheetName: sheet.name, serial, inquiryText: inquiry.text, responseText: response.text, images }
  }))
}

export function extractCellTextAndImages(cell) {
  const parts = []
  const images = []
  for (const block of cell?.blocks ?? []) {
    if (block?.type === 'image') images.push({ imageId: block.imageId, annotations: block.annotations ?? [] })
    else if (block?.type === 'table') {
      const tableText = pastedTableToText(block)
      if (tableText) parts.push({ kind: 'text', text: tableText })
    } else if (block?.type === 'text') {
      const prose = richDocumentToText(block.richText)
      if (prose) parts.push({ kind: 'text', text: prose })
    }
  }
  return { blocks: cell?.blocks ?? [], parts, images }
}

export function planRfiOneRow(document) {
  return sortedRfiRows(document).map((row) => {
    const serial = displayedRfiSerial(row)
    const inquiry = extractCellTextAndImages(row.cells?.inquiry)
    const response = extractCellTextAndImages(row.cells?.response)
    const pictures = [
      ...inquiry.images.map((image, index) => ({ ...image, cellKey: 'inquiry', number: index + 1, serial })),
      ...response.images.map((image, index) => ({ ...image, cellKey: 'response', number: inquiry.images.length + index + 1, serial })),
    ]
    return { id: row.id, serial, inquiryBlocks: inquiry.blocks, responseBlocks: response.blocks, pictures }
  })
}

const RFI_EXCEL_ROW_LIMIT_PT = 400
const RFI_EXCEL_CELL_LIMIT = 32767
const RFI_EXCEL_MIN_PICTURE_PX = 1
const RFI_EXCEL_COLUMN_CHARS = Object.freeze({ inquiry: 80, response: 60 })
const RFI_EXCEL_COLUMN_PX = Object.freeze({ inquiry: 80 * 7 + 5, response: 60 * 7 + 5 })
const PX_PER_PT = 96 / 72
const EXCEL_LINE_PX = 18
const IMAGE_GAP_PX = 8
const IMAGE_PADDING_PX = 8

function wrappedTextHeightPx(text, charsPerLine) {
  const lines = String(text ?? '').split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil((line.length || 1) / charsPerLine)), 0)
  return Math.max(1, lines) * 13.5 * PX_PER_PT
}

export function layoutRfiRowPictures(entry, imageData) {
  const maxPx = RFI_EXCEL_ROW_LIMIT_PT * PX_PER_PT
  const pictureById = new Map(entry.pictures.map((picture) => [picture.imageId, picture]))
  const layouts = {}
  for (const key of ['inquiry', 'response']) {
    const blocks = key === 'inquiry' ? entry.inquiryBlocks : entry.responseBlocks
    const events = []
    for (const block of blocks ?? []) {
      if (block?.type === 'text' || block?.type === 'table') {
        const text = block.type === 'text' ? richDocumentToText(block.richText) : pastedTableToText(block)
        if (text) events.push({ kind: 'text', text })
      } else if (block?.type === 'image') {
        const data = imageData.get(block.imageId)
        if (!data) throw new Error(`RFI image for sheet “${entry.sheetName ?? 'RFI Register'}”, serial ${entry.serial} is unavailable for Excel export.`)
        const scale = Math.min(RFI_EXCEL_COLUMN_PX[key] / data.width, 1)
        events.push({ kind: 'image', imageId: block.imageId, width: Math.max(1, Math.round(data.width * scale)), height: Math.max(1, Math.round(data.height * scale)) })
      }
    }
    const textLength = events.reduce((sum, event) => sum + (event.kind === 'text' ? event.text.length : 0), 0)
    if (textLength > RFI_EXCEL_CELL_LIMIT) throw new Error(`RFI ${entry.serial} ${key} text exceeds Excel’s 32,767-character cell limit.`)

    const measure = (imageScale) => {
      let text = ''
      let cursorPx = IMAGE_PADDING_PX
      const placements = []
      for (const event of events) {
        if (event.kind === 'text') {
          if (text) { text += '\n'; cursorPx += EXCEL_LINE_PX }
          text += event.text
          cursorPx += wrappedTextHeightPx(event.text, RFI_EXCEL_COLUMN_CHARS[key])
          continue
        }
        if (text) { text += '\n'; cursorPx += EXCEL_LINE_PX }
        else { text = '\n'; cursorPx += EXCEL_LINE_PX }
        const width = Math.max(1, Math.round(event.width * imageScale))
        const height = Math.max(1, Math.round(event.height * imageScale))
        const image = pictureById.get(event.imageId)
        placements.push({ imageId: event.imageId, col: key === 'inquiry' ? 1 : 2, yOffsetPx: cursorPx - EXCEL_LINE_PX, displayWidth: width, displayHeight: height, cellKey: key, number: image?.number })
        cursorPx += height + IMAGE_GAP_PX
        text += '\n'.repeat(Math.ceil((height + IMAGE_GAP_PX) / EXCEL_LINE_PX))
      }
      const finalText = text
      return { text: finalText, placements, heightPx: Math.max(EXCEL_LINE_PX, cursorPx + IMAGE_PADDING_PX), fits: cursorPx + IMAGE_PADDING_PX <= maxPx && finalText.length <= RFI_EXCEL_CELL_LIMIT }
    }

    const natural = measure(1)
    if (!natural.fits) {
      const imageEvents = events.filter((event) => event.kind === 'image')
      const minimumScale = Math.min(1, imageEvents.reduce((minimum, event) => Math.max(minimum, RFI_EXCEL_MIN_PICTURE_PX / Math.min(event.width, event.height)), 0))
      const smallest = measure(minimumScale)
      if (!smallest.fits) throw new Error(`RFI sheet “${entry.sheetName ?? 'RFI Register'}”, serial ${entry.serial} ${key} content cannot fit in one Excel row within the 400-point row-height and 32,767-character cell limits.`)
      let low = minimumScale
      let high = 1
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const middle = (low + high) / 2
        if (measure(middle).fits) low = middle
        else high = middle
      }
      layouts[key] = measure(low)
    } else layouts[key] = natural
  }
  const heightPx = Math.max(layouts.inquiry.heightPx, layouts.response.heightPx)
  return {
    inquiryText: layouts.inquiry.text,
    responseText: layouts.response.text,
    placements: [...layouts.inquiry.placements, ...layouts.response.placements],
    rowHeightPt: Math.max(24, heightPx * (72 / 96)),
  }
}

const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0))

function drawArrowhead(ctx, tipX, tipY, angle, size) {
  const left = angle + Math.PI - 0.45
  const right = angle + Math.PI + 0.45
  ctx.beginPath()
  ctx.moveTo(tipX, tipY)
  ctx.lineTo(tipX + size * Math.cos(left), tipY + size * Math.sin(left))
  ctx.moveTo(tipX, tipY)
  ctx.lineTo(tipX + size * Math.cos(right), tipY + size * Math.sin(right))
  ctx.stroke()
}

function traceRevisionCloud(ctx, geometry, width, height) {
  const { x, y } = geometry
  const w = geometry.width
  const h = geometry.height
  const step = Math.max(0.018, Math.min(w, h) / 3)
  const sides = [
    { from: { x, y }, to: { x: x + w, y }, count: Math.max(2, Math.ceil(w / step)), outward: { x: 0, y: -1 } },
    { from: { x: x + w, y }, to: { x: x + w, y: y + h }, count: Math.max(2, Math.ceil(h / step)), outward: { x: 1, y: 0 } },
    { from: { x: x + w, y: y + h }, to: { x, y: y + h }, count: Math.max(2, Math.ceil(w / step)), outward: { x: 0, y: 1 } },
    { from: { x, y: y + h }, to: { x, y }, count: Math.max(2, Math.ceil(h / step)), outward: { x: -1, y: 0 } },
  ]
  ctx.beginPath()
  ctx.moveTo(x * width, y * height)
  for (const side of sides) {
    for (let index = 0; index < side.count; index += 1) {
      const from = index / side.count
      const to = (index + 1) / side.count
      const ax = side.from.x + (side.to.x - side.from.x) * from
      const ay = side.from.y + (side.to.y - side.from.y) * from
      const bx = side.from.x + (side.to.x - side.from.x) * to
      const by = side.from.y + (side.to.y - side.from.y) * to
      const controlX = clamp01((ax + bx) / 2 + side.outward.x * step / 2)
      const controlY = clamp01((ay + by) / 2 + side.outward.y * step / 2)
      ctx.quadraticCurveTo(controlX * width, controlY * height, bx * width, by * height)
    }
  }
  ctx.closePath()
  ctx.stroke()
}

export function drawRfiAnnotationShapes(ctx, annotations, width, height) {
  for (const shape of annotations ?? []) {
    if (!shape || typeof shape !== 'object') continue
    const g = shape.geometry ?? {}
    ctx.save()
    ctx.strokeStyle = shape.color
    ctx.fillStyle = shape.color
    ctx.lineWidth = shape.strokeWidth
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (shape.type === 'arrow' || shape.type === 'curved-arrow') {
      const start = shape.type === 'arrow' ? g.start : g.start
      const end = g.end
      ctx.beginPath()
      ctx.moveTo(start.x * width, start.y * height)
      if (shape.type === 'curved-arrow') ctx.quadraticCurveTo(g.control.x * width, g.control.y * height, end.x * width, end.y * height)
      else ctx.lineTo(end.x * width, end.y * height)
      ctx.stroke()
      const tangent = shape.type === 'curved-arrow' ? { x: end.x - g.control.x, y: end.y - g.control.y } : { x: end.x - start.x, y: end.y - start.y }
      const angle = Math.atan2(tangent.y * height, tangent.x * width)
      drawArrowhead(ctx, end.x * width, end.y * height, angle, 6 + shape.strokeWidth * 3)
    } else if (shape.type === 'rectangle') {
      ctx.strokeRect(g.x * width, g.y * height, g.width * width, g.height * height)
    } else if (shape.type === 'highlight') {
      ctx.globalAlpha = 0.35
      ctx.fillRect(g.x * width, g.y * height, g.width * width, g.height * height)
    } else if (shape.type === 'circle') {
      ctx.beginPath()
      ctx.ellipse((g.x + g.width / 2) * width, (g.y + g.height / 2) * height, Math.abs(g.width / 2) * width, Math.abs(g.height / 2) * height, 0, 0, Math.PI * 2)
      ctx.stroke()
    } else if (shape.type === 'callout') {
      ctx.beginPath()
      ctx.moveTo(g.anchor.x * width, g.anchor.y * height)
      ctx.lineTo(g.label.x * width, g.label.y * height)
      ctx.stroke()
      ctx.font = `${Math.max(10, 0.035 * height)}px sans-serif`
      ctx.fillText(shape.text ?? '', g.label.x * width, g.label.y * height)
    } else if (shape.type === 'revision-cloud') {
      traceRevisionCloud(ctx, g, width, height)
    }
    ctx.restore()
  }
}

function defaultLoadBitmap(blob) {
  if (typeof globalThis.createImageBitmap === 'function') {
    return globalThis.createImageBitmap(blob).then((bitmap) => ({
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close?.(),
    }))
  }
  return new Promise((resolve, reject) => {
    if (typeof globalThis.document === 'undefined') {
      reject(new Error('RFI images with annotations or WebP format can only be exported in a browser.'))
      return
    }
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => resolve({ source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) })
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('An RFI supporting image could not be decoded for Excel export.')) }
    image.src = url
  })
}

function defaultCreateCanvas(width, height) {
  if (typeof globalThis.document === 'undefined') throw new Error('RFI images with annotations or WebP format can only be exported in a browser.')
  const canvas = globalThis.document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

const canvasToPngBytes = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (!blob) { reject(new Error('An RFI supporting image could not be converted to PNG for Excel export.')); return }
    blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject)
  }, 'image/png')
})

export async function resolveRfiImageForExport(record, { annotations = [], loadBitmap = defaultLoadBitmap, createCanvas = defaultCreateCanvas } = {}) {
  if (!record) throw new Error('An RFI supporting image is unavailable for Excel export.')
  const shaped = Array.isArray(annotations) ? annotations : []
  const passthrough = shaped.length === 0 && (record.mimeType === 'image/png' || record.mimeType === 'image/jpeg')
  if (passthrough) {
    const bytes = new Uint8Array(await record.blob.arrayBuffer())
    return { buffer: bytes, extension: record.mimeType === 'image/png' ? 'png' : 'jpeg', width: record.width, height: record.height, annotated: false }
  }
  const bitmap = await loadBitmap(record.blob)
  try {
    const canvas = createCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('An RFI supporting image could not be converted to PNG for Excel export.')
    ctx.drawImage(bitmap.source, 0, 0, bitmap.width, bitmap.height)
    drawRfiAnnotationShapes(ctx, shaped, bitmap.width, bitmap.height)
    const buffer = await canvasToPngBytes(canvas)
    return { buffer, extension: 'png', width: bitmap.width, height: bitmap.height, annotated: shaped.length > 0 }
  } finally {
    bitmap.close?.()
  }
}

const RFI_EXCEL_COLORS = {
  header: 'FF1F3A4D',
  title: 'FF1F3A4D',
  white: 'FFFFFFFF',
  rowAlt: 'FFF2F6F9',
  border: 'FF9AAAB8',
  text: 'FF1B2A33',
}

const RFI_HEADER_FONT = { name: 'Aptos', size: 11, bold: true, color: { argb: RFI_EXCEL_COLORS.white } }
const RFI_BODY_FONT = { name: 'Aptos', size: 10, color: { argb: RFI_EXCEL_COLORS.text } }
const RFI_THIN_BORDER = {
  top: { style: 'thin', color: { argb: RFI_EXCEL_COLORS.border } },
  bottom: { style: 'thin', color: { argb: RFI_EXCEL_COLORS.border } },
  left: { style: 'thin', color: { argb: RFI_EXCEL_COLORS.border } },
  right: { style: 'thin', color: { argb: RFI_EXCEL_COLORS.border } },
}

export async function createRfiWorkbook({ projectName, document, imageData }, ExcelJSModule) {
  if (!document) throw new Error('The RFI document has not loaded yet.')
  const imported = ExcelJSModule ?? await import('exceljs')
  const ExcelJS = imported.default ?? imported
  const images = new Map(Object.entries(imageData ?? {}))

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'BOQ Cost Load'
  workbook.title = `${projectName} — Request for Information`
  workbook.calcProperties = { calcMode: 'auto', fullCalcOnLoad: true, forceFullCalc: true }

  for (const sheet of document.sheets ?? [{ ...document, id: 'legacy-rfi-register', name: 'RFI Register' }]) {
  const planned = planRfiOneRow(sheet).map((entry) => ({ ...entry, sheetName: sheet.name }))
  const inquiryHeader = sheet.headers?.inquiry ?? 'Technical Discrepancy / Inquiry'
  const responseHeader = sheet.headers?.response ?? 'Client Response'

  const register = workbook.addWorksheet(sheet.name, {
    views: [{ state: 'frozen', ySplit: 3 }],
    properties: { defaultRowHeight: 24 },
  })
  const columnChars = [14, 80, 60]
  register.columns = columnChars.map((width) => ({ width }))
  const exportDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(new Date())
  register.addRow([projectName, '', ''])
  register.addRow(['Request for Information', `Exported ${exportDate}`, ''])
  register.mergeCells('A1:C1')
  register.mergeCells('A2:C2')
  register.getCell('A1').font = { name: 'Aptos', size: 15, bold: true, color: { argb: RFI_EXCEL_COLORS.title } }
  register.getCell('A2').font = { name: 'Aptos', size: 11, italic: true, color: { argb: RFI_EXCEL_COLORS.title } }
  register.getRow(1).height = 26
  register.getRow(2).height = 20
  register.addRow(['Serial', inquiryHeader, responseHeader])
  register.getRow(3).height = 28
  register.getRow(3).eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: RFI_EXCEL_COLORS.header } }
    cell.font = RFI_HEADER_FONT
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
    cell.border = RFI_THIN_BORDER
  })
  for (const [rfiIndex, entry] of planned.entries()) {
    const layout = layoutRfiRowPictures(entry, images)
    const excelRow = register.addRow([entry.serial, layout.inquiryText, layout.responseText])
    excelRow.height = layout.rowHeightPt
    const rowPx = layout.rowHeightPt * PX_PER_PT
    const zeroBasedRow = excelRow.number - 1
    for (const placement of layout.placements) {
      const data = images.get(placement.imageId)
      const imageId = workbook.addImage({ buffer: data.buffer, extension: data.extension === 'jpeg' ? 'jpeg' : 'png' })
      register.addImage(imageId, { tl: { col: placement.col, row: zeroBasedRow + placement.yOffsetPx / rowPx }, ext: { width: placement.displayWidth, height: placement.displayHeight }, editAs: 'oneCell' })
    }
    excelRow.eachCell((cell, column) => {
      cell.font = RFI_BODY_FONT
      cell.alignment = { vertical: 'top', horizontal: column === 1 ? 'center' : 'left', wrapText: true }
      cell.border = RFI_THIN_BORDER
      if (rfiIndex % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: RFI_EXCEL_COLORS.rowAlt } }
    })
  }
  const lastRegisterRow = Math.max(3, register.rowCount)
  register.autoFilter = { from: { row: 3, column: 1 }, to: { row: lastRegisterRow, column: 3 } }
  register.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '3:3' }
  }

  return workbook
}

function defaultDownload(buffer, filename) {
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export async function exportRfiDocumentToExcel({ projectName, projectId, document, resolveImage, ExcelJSModule, download = defaultDownload }) {
  if (!document) throw new Error('The RFI document has not loaded yet.')
  const rows = projectRfiExcelRows(document)
  const resolve = resolveImage ?? (async (ref) => {
    const record = await getRfiImage(ref.imageId, projectId)
      if (!record) throw new Error(`RFI image for sheet “${ref.sheetName}”, serial ${ref.serial} is unavailable for Excel export.`)
    return resolveRfiImageForExport(record, { annotations: ref.annotations })
  })
  const imageData = {}
  for (const row of rows) {
    for (const image of row.images) {
      if (imageData[image.imageId]) continue
      imageData[image.imageId] = await resolve(image)
    }
  }
  const workbook = await createRfiWorkbook({ projectName, document, imageData }, ExcelJSModule)
  const buffer = await workbook.xlsx.writeBuffer()
  const filename = `${safeRfiFilePart(projectName)}-RFI.xlsx`
  await download(buffer, filename)
  return { filename, serialCount: rows.length, imageCount: Object.keys(imageData).length, sheetCount: document.sheets?.length ?? 1 }
}
