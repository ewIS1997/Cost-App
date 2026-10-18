import { displayedRfiSerial } from '../../domain/rfiDocument.js'

export function sameRfiSnapshot(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return a.revision === b.revision && a.updatedAt === b.updatedAt
}

export function rfiPrintLayoutKey(document, sheetId, orientation, replySpace) {
  return `${document?.revision ?? ''}:${document?.updatedAt ?? ''}:${sheetId ?? ''}:${orientation}:${replySpace}`
}

export function projectRfiPrintRows(document) {
  return (document?.rows ?? []).slice().sort((a, b) => a.position - b.position).map((row) => ({
    id: row.id,
    serial: displayedRfiSerial(row),
    inquiry: row.cells.inquiry,
    response: row.cells.response,
  }))
}
