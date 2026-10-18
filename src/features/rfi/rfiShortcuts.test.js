import test from 'node:test'
import assert from 'node:assert/strict'
import { findActiveRfiRow, findShortcutRfiRow, getRfiRowShortcutAction } from './rfiShortcuts.js'

const shortcut = (key, extra = {}) => ({ key, ctrlKey: true, metaKey: false, altKey: false, target: null, ...extra })

test('RFI row shortcuts support keyboard plus, equals, and numpad keys', () => {
  assert.equal(getRfiRowShortcutAction(shortcut('+')), 'add')
  assert.equal(getRfiRowShortcutAction(shortcut('=', { shiftKey: true })), 'add')
  assert.equal(getRfiRowShortcutAction(shortcut('Add', { code: 'NumpadAdd' })), 'add')
  assert.equal(getRfiRowShortcutAction(shortcut('-')), 'remove')
  assert.equal(getRfiRowShortcutAction(shortcut('Subtract', { code: 'NumpadSubtract' })), 'remove')
})

test('RFI shortcuts ignore text inputs and unrelated editors or modifiers', () => {
  assert.equal(getRfiRowShortcutAction(shortcut('+', { target: { closest: () => ({}) } })), null)
  assert.equal(getRfiRowShortcutAction(shortcut('-', { metaKey: true })), null)
  assert.equal(getRfiRowShortcutAction({ ...shortcut('+'), ctrlKey: false }), null)
  const editable = { isContentEditable: true, closest: (selector) => selector === '.rfi-rich-content' ? null : ({}) }
  assert.equal(getRfiRowShortcutAction(shortcut('-', { target: editable })), null)
})

test('shortcut target is the row containing the active cell; no active row means no action', () => {
  const rows = [{ id: 'one' }, { id: 'two' }]
  assert.equal(findActiveRfiRow(rows, 'two:response'), rows[1])
  assert.equal(findActiveRfiRow(rows, null), null)
})

test('destructive shortcut requires focus inside the active RFI cell and ignores repeated keys', () => {
  const rows = [{ id: 'one' }, { id: 'two' }]
  const target = (cell, inEditor = true) => ({ closest: (selector) => selector === '[data-cell-key]' ? { dataset: { cellKey: cell } } : inEditor ? {} : null })
  assert.equal(findShortcutRfiRow(rows, 'two:response', target('two:response')), rows[1])
  assert.equal(findShortcutRfiRow(rows, 'two:response', target('one:inquiry')), null)
  assert.equal(findShortcutRfiRow(rows, 'two:response', target('two:response', false)), null)
  assert.equal(getRfiRowShortcutAction(shortcut('-', { repeat: true })), null)
})
