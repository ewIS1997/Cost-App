import test from 'node:test'
import assert from 'node:assert/strict'
import { cellEditorAction, isGridEditorTarget } from './gridEditorEvents.js'

test('text navigation and clipboard shortcuts remain native in cell edit mode', () => {
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'c', 'x', 'v', 'a']) {
    for (const modifiers of [{}, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { ctrlKey: true, shiftKey: true }]) {
      assert.equal(cellEditorAction({ key, ...modifiers }), null)
    }
  }
})

test('editor commit, cancel and multiline shortcuts are explicit', () => {
  assert.equal(cellEditorAction({ key: 'Enter' }), 'commit')
  assert.equal(cellEditorAction({ key: 'Tab', shiftKey: true }), 'tab')
  assert.equal(cellEditorAction({ key: 'Escape' }), 'cancel')
  assert.equal(cellEditorAction({ key: 'Enter', altKey: true }, true), null)
  for (const key of ['Enter', 'Tab', 'Escape']) {
    assert.equal(cellEditorAction({ key, nativeEvent: { isComposing: true } }), null)
    assert.equal(cellEditorAction({ key, isComposing: true }), null)
  }
})

test('clipboard routing depends on the event target, not a stale grid selection', () => {
  const selector = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'
  const editorChild = { closest(value) { assert.equal(value, selector); return {} } }
  assert.equal(isGridEditorTarget(editorChild), true)
  assert.equal(isGridEditorTarget({ closest: () => null }), false)
  assert.equal(isGridEditorTarget(null), false)
})
