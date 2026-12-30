import test from 'node:test'
import assert from 'node:assert/strict'
import { copyCostSheetText } from './copyCostSheetText.js'

function fallbackEnvironment(result = true) {
  const calls = []
  const textarea = {
    style: {}, focus: (options) => calls.push(['focus', options]), select: () => calls.push(['select']), remove: () => calls.push(['remove']),
  }
  const previousFocus = { isConnected: true, focus: (options) => calls.push(['restore', options]) }
  const document = {
    activeElement: previousFocus,
    body: { append: (element) => { assert.equal(element, textarea); calls.push(['append']) } },
    createElement: (tag) => { assert.equal(tag, 'textarea'); return textarea },
    execCommand: (command) => { calls.push([command]); if (result instanceof Error) throw result; return result },
  }
  return { environment: { navigator: {}, document }, calls, textarea, previousFocus }
}

test('native clipboard receives exact text and is awaited without DOM fallback', async () => {
  const calls = []
  let finish
  const pending = new Promise((resolve) => { finish = resolve })
  const environment = {
    navigator: { clipboard: { async writeText(text) { calls.push(text); await pending } } },
    document: { createElement() { assert.fail('must not use fallback') } },
  }
  let complete = false
  const copying = copyCostSheetText('a\tb\r\nc', environment).then(() => { complete = true })
  assert.deepEqual(calls, ['a\tb\r\nc'])
  assert.equal(complete, false)
  finish()
  await copying
  assert.equal(complete, true)
})

test('native clipboard denial propagates rather than attempting a fallback', async () => {
  const environment = { navigator: { clipboard: { writeText: async () => { throw new Error('Permission denied') } } }, document: { createElement() { assert.fail('must not use fallback') } } }
  await assert.rejects(copyCostSheetText('text', environment), /Permission denied/)
})

test('fallback selects the report, removes textarea, and restores focus without scrolling', async () => {
  const { environment, calls, textarea } = fallbackEnvironment()
  await copyCostSheetText('report\t123', environment)
  assert.equal(textarea.value, 'report\t123')
  assert.equal(textarea.readOnly, true)
  assert.equal(textarea.style.position, 'fixed')
  assert.deepEqual(calls, [['append'], ['focus', { preventScroll: true }], ['select'], ['copy'], ['remove'], ['restore', { preventScroll: true }]])
})

test('fallback cleans up on false result or exception and rejects unavailable access', async () => {
  for (const result of [false, new Error('Copy failed')]) {
    const { environment, calls } = fallbackEnvironment(result)
    await assert.rejects(copyCostSheetText('report', environment), /Clipboard access|Copy failed/)
    assert.deepEqual(calls.slice(-2), [['remove'], ['restore', { preventScroll: true }]])
  }
  await assert.rejects(copyCostSheetText('report', { navigator: {}, document: {} }), /Clipboard access is unavailable/)
})

test('fallback skips restoring disconnected elements', async () => {
  const { environment, calls, previousFocus } = fallbackEnvironment()
  previousFocus.isConnected = false
  await copyCostSheetText('report', environment)
  assert.equal(calls.at(-1)[0], 'remove')
})
