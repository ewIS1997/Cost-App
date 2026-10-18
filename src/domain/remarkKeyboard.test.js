import test from 'node:test'
import assert from 'node:assert/strict'
import { remarkKeyboardAction } from './remarkKeyboard.js'

test('plain Tab accepts the ghost before an open phrase menu', () => {
  assert.equal(remarkKeyboardAction({ key: 'Tab', ghost: true, phraseMenu: true }), 'accept-ghost')
  assert.equal(remarkKeyboardAction({ key: 'Tab', ghost: true, phraseMenu: true, shift: true }), 'native-tab')
})

test('Tribute phrases require explicit navigation before Tab or Enter acceptance', () => {
  assert.equal(remarkKeyboardAction({ key: 'Tab', phraseMenu: true }), 'native-tab')
  assert.equal(remarkKeyboardAction({ key: 'Enter', phraseMenu: true }), 'native-enter')
  assert.equal(remarkKeyboardAction({ key: 'Tab', phraseMenu: true, phraseSelection: true }), 'accept-phrase')
  assert.equal(remarkKeyboardAction({ key: 'Enter', phraseMenu: true, phraseSelection: true }), 'accept-phrase')
})

test('save shortcut wins before menu Enter, and ordinary Enter remains native multiline input', () => {
  assert.equal(remarkKeyboardAction({ key: 'Enter', ctrl: true, phraseMenu: true }), 'save')
  assert.equal(remarkKeyboardAction({ key: 'Enter', meta: true, phraseMenu: true }), 'save')
  assert.equal(remarkKeyboardAction({ key: 'Enter', phraseMenu: true }), 'native-enter')
  assert.equal(remarkKeyboardAction({ key: 'Enter' }), 'native')
})

test('Escape dismisses only the highest-priority suggestion and respects IME composition', () => {
  assert.equal(remarkKeyboardAction({ key: 'Escape', ghost: true, phraseMenu: true }), 'dismiss-ghost')
  assert.equal(remarkKeyboardAction({ key: 'Escape', phraseMenu: true }), 'dismiss-phrase')
  assert.equal(remarkKeyboardAction({ key: 'Escape' }), 'close-editor')
  assert.equal(remarkKeyboardAction({ key: 'Tab', ghost: true, composing: true }), 'native')
})

test('Space dismisses a ghost without consuming normal typing', () => {
  assert.equal(remarkKeyboardAction({ key: ' ', ghost: true }), 'dismiss-ghost-space')
  assert.equal(remarkKeyboardAction({ key: ' ', ghost: false }), 'native')
})
