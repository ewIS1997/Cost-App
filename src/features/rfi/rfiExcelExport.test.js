import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import {
  createRfiWorkbook,
  drawRfiAnnotationShapes,
  exportRfiDocumentToExcel,
  extractCellTextAndImages,
  flattenRfiCellForExcel,
  layoutRfiRowPictures,
  planRfiOneRow,
  projectRfiExcelRows,
  resolveRfiImageForExport,
  safeRfiFilePart,
} from './rfiExcelExport.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTl8AAAAASUVORK5CYII=', 'base64')

const textBlock = (text) => ({
  type: 'text',
  richText: { type: 'doc', content: String(text ?? '').split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) },
})
const tableBlock = (grid) => ({
  type: 'table',
  displayWidth: 100,
  rows: grid.map((row) => row.map((text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }))),
})
const imageBlock = (imageId, annotations = []) => ({ type: 'image', imageId, displayWidth: 60, alignment: 'left', annotations })

function buildDocument() {
  return {
    projectId: 'project-1',
    schemaVersion: 5,
    revision: 7,
    updatedAt: '2026-10-15T00:00:00.000Z',
    columnWidths: [9, 55, 36],
    headers: { inquiry: 'Custom Inquiry', response: 'Custom Response' },
    rows: [
      {
        id: 'row-b', position: 1, serialOverride: 'TECH-B', createdAt: '2026-10-15T00:00:00.000Z', updatedAt: '2026-10-15T00:00:00.000Z',
        cells: {
          inquiry: { blocks: [textBlock('Second question\nwith two lines'), tableBlock([['A1', 'B1'], ['A2', 'B2']]), imageBlock('img-1')] },
          response: { blocks: [textBlock('Approved with clarification')] },
        },
      },
      {
        id: 'row-a', position: 0, serialOverride: null, createdAt: '2026-10-15T00:00:00.000Z', updatedAt: '2026-10-15T00:00:00.000Z',
        cells: {
          inquiry: { blocks: [textBlock('First question'), imageBlock('img-2')] },
          response: { blocks: [imageBlock('img-3'), textBlock('See attached')] },
        },
      },
    ],
  }
}

const imageData = {
  'img-1': { buffer: PNG, extension: 'png', width: 200, height: 100, annotated: true },
  'img-2': { buffer: PNG, extension: 'png', width: 100, height: 100, annotated: false },
  'img-3': { buffer: PNG, extension: 'png', width: 400, height: 50, annotated: false },
}

test('projects RFI rows in position order with custom serials and per-row image numbering', () => {
  const rows = projectRfiExcelRows(buildDocument())
  assert.deepEqual(rows.map((row) => row.serial), ['1', 'TECH-B'])
  assert.equal(rows[0].inquiryText, 'First question\n[Image 1 — embedded in this worksheet]')
  assert.equal(rows[0].responseText, '[Image 2 — embedded in this worksheet]\nSee attached')
  assert.deepEqual(rows[0].images.map((image) => [image.imageId, image.cellKey, image.number]), [
    ['img-2', 'inquiry', 1],
    ['img-3', 'response', 2],
  ])
  assert.ok(rows[1].inquiryText.includes('Second question\nwith two lines'))
  assert.ok(rows[1].inquiryText.includes('A1 | B1\nA2 | B2'))
  assert.ok(rows[1].inquiryText.includes('[Image 1 — embedded in this worksheet]'))
  assert.equal(rows[1].responseText, 'Approved with clarification')
})

test('flattens empty cells to empty text', () => {
  assert.deepEqual(flattenRfiCellForExcel({ blocks: [] }), { text: '', imageIds: [], nextImageNumber: 1 })
  assert.deepEqual(flattenRfiCellForExcel(undefined), { text: '', imageIds: [], nextImageNumber: 1 })
})

test('creates one worksheet row per inquiry with text and pictures together', async () => {
  const workbook = await createRfiWorkbook({ projectName: 'Harbourboi', document: buildDocument(), imageData }, ExcelJS)
  const buffer = await workbook.xlsx.writeBuffer()
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(buffer)

  const register = reloaded.getWorksheet('RFI Register')
  assert.ok(register)
  assert.equal(reloaded.getWorksheet('Images'), undefined)
  assert.equal(register.getCell('A1').value, 'Harbourboi')
  assert.equal(register.getCell('A2').value, 'Request for Information')
  assert.deepEqual(register.getRow(3).values.slice(1), ['Serial', 'Custom Inquiry', 'Custom Response'])
  assert.equal(register.rowCount, 5)
  assert.equal(register.getCell('A4').value, '1')
  assert.ok(register.getCell('B4').value.startsWith('First question\n'))
  assert.ok(register.getCell('C4').value.includes('See attached'))
  assert.ok(register.getCell('B5').value.includes('Second question\nwith two lines'))
  assert.ok(register.getCell('B5').value.includes('A1 | B1'))
  assert.equal(register.getCell('C5').value, 'Approved with clarification')
  assert.ok(!String(register.getCell('B4').value).includes('Image'))
  assert.equal(register.getCell('C4').alignment.wrapText, true)
  assert.equal(register.getCell('A3').fill.fgColor.argb, 'FF1F3A4D')
  assert.equal(register.getCell('A3').font.bold, true)
  assert.equal(register.getCell('A5').fill.fgColor.argb, 'FFF2F6F9')
  assert.equal(register.getCell('A3').border.bottom.style, 'thin')
  assert.equal(register.views[0].state, 'frozen')
  assert.equal(register.views[0].ySplit, 3)
  assert.equal(register.autoFilter, 'A3:C5')
  assert.equal(register.getColumn(2).width, 80)
  assert.equal(register.getColumn(3).width, 60)
  assert.equal(register.pageSetup.orientation, 'landscape')
  assert.equal(register.pageSetup.paperSize, 9)
  assert.equal(register.pageSetup.fitToWidth, 1)
  assert.equal(register.pageSetup.printTitlesRow, '3:3')

  const embedded = register.getImages()
  assert.equal(embedded.length, 3)
  const byRow = new Map()
  for (const image of embedded) {
    const top = image.range.tl
    const key = `${top.nativeCol}:${top.nativeRow}`
    if (!byRow.has(key)) byRow.set(key, [])
    byRow.get(key).push(image)
  }
  assert.deepEqual([...byRow.keys()].sort(), ['1:3', '1:4', '2:3'])
  for (const image of embedded) {
    const top = image.range.tl
    const row = register.getRow(top.nativeRow + 1)
    const rowPx = row.height * (96 / 72)
    const rowEmu = row.height * 10000
    const yPx = (top.nativeRowOff / rowEmu) * rowPx
    assert.ok(top.nativeRowOff >= 0)
    assert.ok(yPx + image.range.ext.height <= rowPx + 1)
    assert.ok(image.range.ext.width <= (top.nativeCol === 1 ? 565 : 425))
  }
  assert.ok(register.getRow(4).height <= 400)
  assert.ok(register.getRow(5).height <= 400)
})

test('exports each RFI sheet to its own worksheet in workbook order', async () => {
  const legacy = buildDocument()
  const document = {
    projectId: legacy.projectId, schemaVersion: 6, revision: legacy.revision, updatedAt: legacy.updatedAt,
    sheets: [
      { id: 'default-sheet', name: 'RFI Register', position: 0, columnWidths: legacy.columnWidths, headers: legacy.headers, rows: legacy.rows },
      { id: 'structural-sheet', name: 'Structural', position: 1, columnWidths: [9, 55, 36], headers: { inquiry: 'Structural question', response: 'Engineer response' }, rows: [{
        id: 'structural-row', position: 0, serialOverride: null, createdAt: legacy.updatedAt, updatedAt: legacy.updatedAt,
        cells: { inquiry: { blocks: [textBlock('Beam opening detail')] }, response: { blocks: [textBlock('Revise per drawing S-12')] } },
      }] },
    ],
  }
  const workbook = await createRfiWorkbook({ projectName: 'Harbourboi', document, imageData }, ExcelJS)
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['RFI Register', 'Structural'])
  assert.equal(workbook.getWorksheet('RFI Register').rowCount, 5)
  const structural = workbook.getWorksheet('Structural')
  assert.equal(structural.rowCount, 4)
  assert.equal(structural.getCell('B3').value, 'Structural question')
  assert.equal(structural.getCell('B4').value, 'Beam opening detail')
  assert.equal(structural.getCell('C4').value, 'Revise per drawing S-12')
})

test('stacks several pictures of one column inside the same inquiry row', async () => {
  const document = {
    projectId: 'project-1', schemaVersion: 5, revision: 1, updatedAt: '2026-10-15T00:00:00.000Z',
    columnWidths: [9, 55, 36], headers: { inquiry: 'Inquiry', response: 'Response' },
    rows: [{ id: 'row-pics', position: 0, serialOverride: null, createdAt: '2026-10-15T00:00:00.000Z', updatedAt: '2026-10-15T00:00:00.000Z',
      cells: {
        inquiry: { blocks: [textBlock('Caption'), imageBlock('img-1'), imageBlock('img-2')] },
        response: { blocks: [textBlock('ok')] } } }],
  }
  const workbook = await createRfiWorkbook({ projectName: 'P', document, imageData }, ExcelJS)
  const buffer = await workbook.xlsx.writeBuffer()
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(buffer)
  const register = reloaded.getWorksheet('RFI Register')
  assert.equal(register.rowCount, 4)
  const embedded = register.getImages()
  assert.equal(embedded.length, 2)
  const row = register.getRow(4)
  const rowPx = row.height * (96 / 72)
  const rowEmu = row.height * 10000
  const columnOnes = embedded.filter((image) => image.range.tl.nativeCol === 1)
    .map((image) => ({ y: (image.range.tl.nativeRowOff / rowEmu) * rowPx, h: image.range.ext.height }))
    .sort((a, b) => a.y - b.y)
  assert.equal(columnOnes.length, 2)
  assert.ok(columnOnes[0].y > 0)
  assert.ok(columnOnes[1].y >= columnOnes[0].y + columnOnes[0].h)
  assert.ok(columnOnes[1].y + columnOnes[1].h <= rowPx + 1)
})

test('rejects text or image stacks that cannot fit in one row without downloading', async () => {
  const lines = Array.from({ length: 100 }, (_, index) => `Line ${index + 1} with enough words to wrap across the inquiry column width`)
  const longDocument = {
    projectId: 'project-1', schemaVersion: 5, revision: 1, updatedAt: '2026-10-15T00:00:00.000Z',
    columnWidths: [9, 55, 36], headers: { inquiry: 'Inquiry', response: 'Response' },
    rows: [{ id: 'row-long', position: 0, serialOverride: 'HUGE-1', createdAt: '2026-10-15T00:00:00.000Z', updatedAt: '2026-10-15T00:00:00.000Z',
      cells: { inquiry: { blocks: [textBlock(lines.join('\n'))] }, response: { blocks: [textBlock('Short reply')] } } }],
  }
  await assert.rejects(createRfiWorkbook({ projectName: 'P', document: longDocument, imageData: {} }, ExcelJS), /HUGE-1 inquiry content cannot fit in one Excel row/)
  const longDownloads = []
  await assert.rejects(exportRfiDocumentToExcel({
    projectName: 'P', projectId: 'project-1', document: longDocument,
    resolveImage: async (ref) => imageData[ref.imageId],
    ExcelJSModule: ExcelJS,
    download: async (buffer, filename) => { longDownloads.push({ buffer, filename }) },
  }), /HUGE-1 inquiry content cannot fit in one Excel row/)
  assert.equal(longDownloads.length, 0)

  const manyImages = Array.from({ length: 20 }, (_, index) => imageBlock(`big-${index}`))
  const crowdedDocument = {
    projectId: 'project-1', schemaVersion: 5, revision: 1, updatedAt: '2026-10-15T00:00:00.000Z',
    columnWidths: [9, 55, 36], headers: { inquiry: 'Inquiry', response: 'Response' },
    rows: [{ id: 'row-crowded', position: 0, serialOverride: 'CROWD-9', createdAt: '2026-10-15T00:00:00.000Z', updatedAt: '2026-10-15T00:00:00.000Z',
      cells: { inquiry: { blocks: [textBlock('See all'), ...manyImages] }, response: { blocks: [textBlock('ok')] } } }],
  }
  const bigData = Object.fromEntries(manyImages.map((block) => [block.imageId, { buffer: PNG, extension: 'png', width: 400, height: 400, annotated: false }]))
  const crowdedDownloads = []
  await assert.rejects(exportRfiDocumentToExcel({
    projectName: 'P', projectId: 'project-1', document: crowdedDocument,
    resolveImage: async (ref) => bigData[ref.imageId],
    ExcelJSModule: ExcelJS,
    download: async (buffer, filename) => { crowdedDownloads.push({ buffer, filename }) },
  }), /CROWD-9 inquiry content cannot fit in one Excel row/)
  assert.equal(crowdedDownloads.length, 0)
})

test('exports a long inquiry with two proportionally reduced pictures on one row before the next RFI', async () => {
  const longText = Array.from({ length: 10 }, (_, index) => `Inquiry detail ${index + 1}: verify the dimension and installation tolerance.`).join('\n')
  const continuationDocument = {
    ...buildDocument(),
    rows: [
      { id: 'four', position: 0, serialOverride: '4', cells: {
        inquiry: { blocks: [textBlock(longText), imageBlock('photo-a'), textBlock('Final inspection note.'), imageBlock('photo-b')] },
        response: { blocks: [] },
      } },
      { id: 'five', position: 1, serialOverride: '5', cells: { inquiry: { blocks: [textBlock('Next inquiry')] }, response: { blocks: [] } } },
    ],
  }
  const photos = {
    'photo-a': { buffer: PNG, extension: 'png', width: 400, height: 600, annotated: false },
    'photo-b': { buffer: PNG, extension: 'png', width: 600, height: 400, annotated: false },
  }
  const workbook = await createRfiWorkbook({ projectName: 'P', document: continuationDocument, imageData: photos }, ExcelJS)
  const buffer = await workbook.xlsx.writeBuffer()
  const reloaded = new ExcelJS.Workbook()
  await reloaded.xlsx.load(buffer)
  const register = reloaded.getWorksheet('RFI Register')
  const rfiRows = register.getRows(4, register.rowCount - 3)
  assert.equal(rfiRows.length, 2)
  assert.equal(register.getCell('A4').value, '4')
  assert.equal(rfiRows.at(-1).getCell(1).value, '5')
  assert.ok(rfiRows.every((row) => !String(row.getCell(1).value).includes('(cont.)')))
  assert.ok(rfiRows.every((row) => row.height <= 400))
  const inquiryText = String(rfiRows[0].getCell(2).value ?? '')
  assert.ok(inquiryText.includes('Inquiry detail 1:'))
  assert.ok(inquiryText.includes('Inquiry detail 10:'))
  assert.ok(inquiryText.includes('Final inspection note.'))
  const embeddedImages = register.getImages()
  assert.equal(embeddedImages.length, 2)
  assert.ok(embeddedImages.every((image) => image.range.tl.nativeRow >= 3 && image.range.tl.nativeRow < register.rowCount))
})

test('plans exactly one record per inquiry with original ordered blocks and pictures', () => {
  const planned = planRfiOneRow(buildDocument())
  assert.equal(planned.length, 2)
  assert.deepEqual(planned.map((entry) => entry.serial), ['1', 'TECH-B'])
  assert.deepEqual(planned[0].inquiryBlocks.map((block) => block.type), ['text', 'image'])
  assert.deepEqual(planned[0].responseBlocks.map((block) => block.type), ['image', 'text'])
  assert.deepEqual(planned[0].pictures.map((picture) => [picture.imageId, picture.cellKey, picture.number]), [
    ['img-2', 'inquiry', 1],
    ['img-3', 'response', 2],
  ])
  assert.ok(planned[1].inquiryBlocks.length > 0)
  assert.deepEqual(planned[1].pictures.map((picture) => picture.imageId), ['img-1'])
})

test('extracts cell blocks in original text/table/image order', () => {
  const { blocks, parts, images } = extractCellTextAndImages({ blocks: [textBlock('Intro'), imageBlock('a'), tableBlock([['x']]), imageBlock('b'), textBlock('Outro')] })
  assert.deepEqual(blocks.map((block) => block.type), ['text', 'image', 'table', 'image', 'text'])
  assert.deepEqual(parts.map((part) => part.text), ['Intro', 'x', 'Outro'])
  assert.deepEqual(images.map((image) => image.imageId), ['a', 'b'])
})

test('lays pictures at their block-order position inside the inquiry row', () => {
  const entry = { serial: '7', inquiryBlocks: [textBlock('Before'), imageBlock('p1'), textBlock('After')], responseBlocks: [textBlock('World'), imageBlock('p2')], pictures: [
    { imageId: 'p1', cellKey: 'inquiry', number: 1, serial: '7', annotations: [] },
    { imageId: 'p2', cellKey: 'response', number: 2, serial: '7', annotations: [] },
  ] }
  const data = new Map([
    ['p1', { buffer: PNG, extension: 'png', width: 200, height: 100, annotated: false }],
    ['p2', { buffer: PNG, extension: 'png', width: 400, height: 50, annotated: false }],
  ])
  const layout = layoutRfiRowPictures(entry, data)
  assert.equal(layout.placements.length, 2)
  assert.ok(layout.rowHeightPt <= 400)
  assert.ok(layout.inquiryText.startsWith('Before\n'))
  assert.ok(layout.inquiryText.endsWith('After'))
  assert.ok(layout.responseText.includes('World'))
  const rowPx = layout.rowHeightPt * (96 / 72)
  for (const placement of layout.placements) {
    assert.ok(placement.yOffsetPx > 0)
    assert.ok(placement.yOffsetPx + placement.displayHeight <= rowPx + 1)
  }
  assert.deepEqual(layout.placements.map((placement) => placement.col), [1, 2])
  assert.ok(layout.placements.every((placement) => placement.yOffsetPx > 0))
})

test('resizes a tall picture to fit the one-row height limit when it remains readable', () => {
  const entry = {
    serial: 'TALL-1',
    inquiryBlocks: [imageBlock('tall')],
    responseBlocks: [],
    pictures: [{ imageId: 'tall', cellKey: 'inquiry', number: 1, serial: 'TALL-1', annotations: [] }],
  }
  const layout = layoutRfiRowPictures(entry, new Map([
    ['tall', { buffer: PNG, extension: 'png', width: 400, height: 2400, annotated: false }],
  ]))
  assert.ok(layout.rowHeightPt <= 400)
  assert.equal(layout.placements.length, 1)
  assert.ok(layout.placements[0].displayHeight < 2400)
  assert.ok(layout.placements[0].displayHeight >= 40)
})

test('shrinks pictures to fit one bounded row', async () => {
  const imageIds = Array.from({ length: 5 }, (_, index) => `small-${index}`)
  const entry = {
    serial: 'MANY-IMAGES',
    inquiryBlocks: imageIds.map((imageId) => imageBlock(imageId)),
    responseBlocks: [],
    pictures: imageIds.map((imageId, index) => ({ imageId, cellKey: 'inquiry', number: index + 1, serial: 'MANY-IMAGES', annotations: [] })),
  }
  const imageData = new Map(imageIds.map((imageId) => [imageId, { buffer: PNG, extension: 'png', width: 800, height: 1200, annotated: false }]))
  const layout = layoutRfiRowPictures(entry, imageData)
  assert.equal(layout.placements.length, imageIds.length)
  assert.ok(layout.rowHeightPt <= 400)
  assert.ok(layout.placements.every((placement) => placement.displayWidth >= 1 && placement.displayHeight >= 1))
  const document = {
    projectId: 'project-1', schemaVersion: 5, revision: 1, updatedAt: '2026-10-15T00:00:00.000Z',
    columnWidths: [9, 55, 36], headers: { inquiry: 'Inquiry', response: 'Response' },
    rows: [{ id: 'many', position: 0, serialOverride: null, createdAt: '2026-10-15T00:00:00.000Z', updatedAt: '2026-10-15T00:00:00.000Z',
      cells: { inquiry: { blocks: imageIds.map((imageId) => imageBlock(imageId)) }, response: { blocks: [] } } }],
  }
  const workbook = await createRfiWorkbook({ projectName: 'P', document, imageData: Object.fromEntries(imageData) }, ExcelJS)
  assert.equal(workbook.getWorksheet('RFI Register').rowCount, 4)
  assert.equal(workbook.getWorksheet('RFI Register').getImages().length, imageIds.length)
})

test('fails workbook creation when a referenced image is missing', async () => {
  const partial = { 'img-1': imageData['img-1'], 'img-2': imageData['img-2'] }
  await assert.rejects(createRfiWorkbook({ projectName: 'P', document: buildDocument(), imageData: partial }, ExcelJS), /serial 1 is unavailable/)
})

test('exports through the orchestrator with a safe filename and no partial download on failure', async () => {
  const downloads = []
  const result = await exportRfiDocumentToExcel({
    projectName: 'Harbour / Front: Tower',
    projectId: 'project-1',
    document: buildDocument(),
    resolveImage: async (ref) => imageData[ref.imageId],
    ExcelJSModule: ExcelJS,
    download: async (buffer, filename) => { downloads.push({ buffer, filename }) },
  })
  assert.equal(result.filename, 'Harbour - Front- Tower-RFI.xlsx')
  assert.equal(result.serialCount, 2)
  assert.equal(result.imageCount, 3)
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].filename, result.filename)
  assert.ok(downloads[0].buffer.byteLength > 0)

  const failed = []
  await assert.rejects(exportRfiDocumentToExcel({
    projectName: 'P',
    projectId: 'project-1',
    document: buildDocument(),
    resolveImage: async (ref) => {
      if (ref.imageId === 'img-3') throw new Error('RFI image for serial 1 is unavailable for Excel export.')
      return imageData[ref.imageId]
    },
    ExcelJSModule: ExcelJS,
    download: async (buffer, filename) => { failed.push({ buffer, filename }) },
  }), /serial 1 is unavailable/)
  assert.equal(failed.length, 0)
})

test('sanitizes workbook filenames', () => {
  assert.equal(safeRfiFilePart('Harbour / Front: Tower'), 'Harbour - Front- Tower')
  assert.equal(safeRfiFilePart(''), 'RFI')
  assert.equal(safeRfiFilePart('  trailing. '), 'trailing')
})

test('passes PNG and JPEG images through without canvas work', async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const record = { blob: new Blob([bytes], { type: 'image/png' }), mimeType: 'image/png', width: 12, height: 6 }
  const resolved = await resolveRfiImageForExport(record, { annotations: [] })
  assert.deepEqual(resolved, { buffer: bytes, extension: 'png', width: 12, height: 6, annotated: false })
})

test('composites annotations onto the exported image with injected canvas', async () => {
  const calls = []
  const stubCtx = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'),
    closePath: () => calls.push('closePath'),
    moveTo: (...args) => calls.push(['moveTo', ...args]),
    lineTo: (...args) => calls.push(['lineTo', ...args]),
    quadraticCurveTo: (...args) => calls.push(['quadraticCurveTo', ...args]),
    stroke: () => calls.push('stroke'),
    strokeRect: (...args) => calls.push(['strokeRect', ...args]),
    fillRect: (...args) => calls.push(['fillRect', ...args]),
    ellipse: (...args) => calls.push(['ellipse', ...args]),
    fillText: (...args) => calls.push(['fillText', ...args]),
    drawImage: (...args) => calls.push(['drawImage', ...args]),
  }
  const canvas = { width: 0, height: 0, getContext: () => stubCtx, toBlob: (callback) => callback(new Blob([PNG], { type: 'image/png' })) }
  let closed = false
  const record = { blob: new Blob([PNG], { type: 'image/png' }), mimeType: 'image/png', width: 200, height: 100 }
  const annotations = [{ id: 'a', type: 'rectangle', geometry: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, color: '#d62828', strokeWidth: 2 }]
  const resolved = await resolveRfiImageForExport(record, {
    annotations,
    loadBitmap: async () => ({ source: {}, width: 200, height: 100, close: () => { closed = true } }),
    createCanvas: (width, height) => { canvas.width = width; canvas.height = height; return canvas },
  })
  assert.equal(resolved.extension, 'png')
  assert.equal(resolved.annotated, true)
  assert.equal(resolved.width, 200)
  assert.ok(closed)
  assert.ok(calls.includes('save'))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'strokeRect' && call[1] === 20 && call[2] === 20 && call[3] === 60 && call[4] === 40))
})

test('maps every annotation shape from normalized coordinates to pixels', () => {
  const calls = []
  const stub = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'),
    closePath: () => calls.push('closePath'),
    moveTo: (...args) => calls.push(['moveTo', ...args]),
    lineTo: (...args) => calls.push(['lineTo', ...args]),
    quadraticCurveTo: (...args) => calls.push(['quadraticCurveTo', ...args]),
    stroke: () => calls.push(['stroke']),
    strokeRect: (...args) => calls.push(['strokeRect', ...args]),
    fillRect: (...args) => calls.push(['fillRect', ...args]),
    ellipse: (...args) => calls.push(['ellipse', ...args]),
    fillText: (...args) => calls.push(['fillText', ...args]),
  }
  drawRfiAnnotationShapes(stub, [
    { id: 'arrow', type: 'arrow', geometry: { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }, color: '#d62828', strokeWidth: 2 },
    { id: 'curve', type: 'curved-arrow', geometry: { start: { x: 0, y: 1 }, end: { x: 1, y: 0 }, control: { x: 0.5, y: 0.5 } }, color: '#d62828', strokeWidth: 2 },
    { id: 'rect', type: 'rectangle', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, color: '#d62828', strokeWidth: 2 },
    { id: 'hi', type: 'highlight', geometry: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 }, color: '#fcbf49', strokeWidth: 2 },
    { id: 'circle', type: 'circle', geometry: { x: 0.3, y: 0.3, width: 0.2, height: 0.2 }, color: '#d62828', strokeWidth: 2 },
    { id: 'callout', type: 'callout', geometry: { anchor: { x: 0.1, y: 0.1 }, label: { x: 0.8, y: 0.2 } }, color: '#d62828', strokeWidth: 2, text: 'Check this' },
    { id: 'cloud', type: 'revision-cloud', geometry: { x: 0.1, y: 0.1, width: 0.4, height: 0.3 }, color: '#d62828', strokeWidth: 2 },
  ], 200, 100)
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'moveTo' && call[1] === 0 && call[2] === 0))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'lineTo' && call[1] === 200 && call[2] === 100))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'quadraticCurveTo'))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'strokeRect'))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'fillRect'))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'ellipse' && call[1] === 80 && call[2] === 40))
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'fillText' && call[1] === 'Check this' && call[2] === 160 && call[3] === 20))
})

test('rejects WebP conversion outside a browser with a clear error', async () => {
  const record = { blob: new Blob([PNG], { type: 'image/webp' }), mimeType: 'image/webp', width: 10, height: 10 }
  await assert.rejects(resolveRfiImageForExport(record, { annotations: [] }), /only be exported in a browser/)
})
