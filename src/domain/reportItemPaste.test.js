import test from 'node:test'
import assert from 'node:assert/strict'
import { parseReportItemPaste } from './reportItemPaste.js'

const makeSheet = (id, name, rows = []) => ({ id, name, data: { rows } })
const row = (boqCode) => ({ id: `id-${boqCode}`, boqCode })

test('parses reordered Excel headers, optional Unit, and quoted multiline descriptions', () => {
  const result = parseReportItemPaste('BQ Quantity\tUnit\tSheet\tDescription\tBQ Code\r\n0\t m2 \tBuilding Works\t"First line\nSecond line"\t cw-1 ', [makeSheet('s1', 'Building Works')])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.items, [{ sheetId: 's1', sheetName: 'Building Works', boqCode: 'CW-1', description: 'First line\nSecond line', boqQty: 0, unit: 'm2', excelRow: 2 }])
})

test('accepts omitted trailing Unit values', () => {
  const result = parseReportItemPaste('Sheet\tBQ Code\tDescription\tBQ Quantity\tUnit\r\nA\tX-1\tWork\t2', [makeSheet('a', 'A')])
  assert.deepEqual(result.errors, [])
  assert.equal(result.items[0].unit, '')
})

test('allows blank Sheet Number values so new items can stay unassigned', () => {
  const result = parseReportItemPaste('Sheet Number\tBQ Code\tDescription\tBQ Qty\n\tNEW-1\tUnassigned work\t3', [makeSheet('a', 'A')])
  assert.deepEqual(result.errors, [])
  assert.equal(result.items[0].sheetId, null)
  assert.equal(result.items[0].sheetName, '')
})

test('accepts the Report Page Sheet Number and BOQ Qty labels when pasting copied report cells', () => {
  const result = parseReportItemPaste('Sheet Number\tBOQ Code\tDescription\tBOQ Qty\tUnit\tUnit Cost\r\nA\tX-1\tWork\t2\tm²\t12.5', [makeSheet('a', 'A')])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.items.map(({ sheetId, boqCode, boqQty, unit }) => ({ sheetId, boqCode, boqQty, unit })), [{ sheetId: 'a', boqCode: 'X-1', boqQty: 2, unit: 'm²' }])
})

test('rejects unknown sheets, missing or invalid fields, and overlong values with Excel row numbers', () => {
  const result = parseReportItemPaste('Sheet\tBQ Code\tDescription\tBQ Quantity\tUnit\r\nMissing\t\tWork\tnope\t'.concat('x'.repeat(101)), [makeSheet('a', 'A')])
  assert.ok(result.errors.some((message) => message.includes('Excel row 2: sheet "Missing"')))
  assert.ok(result.errors.some((message) => message.includes('Excel row 2: BQ Code is required')))
  assert.ok(result.errors.some((message) => message.includes('Excel row 2: BQ Quantity')))
  assert.ok(result.errors.some((message) => message.includes('Unit exceeds')))
})

test('rejects duplicate BQ codes on the same sheet but permits reuse on another sheet', () => {
  const sheets = [makeSheet('a', 'A', [row('X-1')]), makeSheet('b', 'B')]
  const existing = parseReportItemPaste('Sheet\tBQ Code\tDescription\tBQ Quantity\nA\tX-1\tWork\t2', sheets)
  assert.ok(existing.errors.some((message) => message.includes('already exists on sheet "A"')))
  const repeated = parseReportItemPaste('Sheet\tBQ Code\tDescription\tBQ Quantity\nB\tX-1\tWork\t2\nB\tx-1\tOther\t3', sheets)
  assert.ok(repeated.errors.some((message) => message.includes('is duplicated on sheet "B"')))
  const acrossSheets = parseReportItemPaste('Sheet\tBQ Code\tDescription\tBQ Quantity\nA\tX-2\tWork\t2\nB\tX-2\tWork\t3', sheets)
  assert.deepEqual(acrossSheets.errors, [])
})

test('does not return a valid plan if any row exceeds its worksheet row limit', () => {
  const sheet = makeSheet('a', 'A', Array.from({ length: 9999 }, (_, index) => row(`EXIST-${index}`)))
  const result = parseReportItemPaste('Sheet\tBQ Code\tDescription\tBQ Quantity\nA\tNEW-1\tWork\t1\nA\tNEW-2\tWork\t2', [sheet])
  assert.ok(result.errors.some((message) => message.includes('would exceed the 10,000-row limit')))
})
