import test from 'node:test'
import assert from 'node:assert/strict'
import { createWritingEngine, insertOption, writingOptions } from './smartWritingCore.js'

const engine = createWritingEngine({
  project: ['Pending supplier quot', 'Pending supplier quot.'],
  phrases: [{ text: 'Pending supplier quot', frequency: 20 }],
})

function completions(before, after = '') {
  const text = before + after
  return writingOptions(engine, text, before.length).options
    .filter(option => option.kind === 'Phrases').map(option => insertOption(text, option).value)
}

test('incomplete history and project phrases cannot outrank a complete phrase', () => {
  assert.deepEqual(completions('Pending supplier qu'), ['Pending supplier quotation'])
})

test('continuations preserve the sentence, capitalization and trailing text', () => {
  assert.deepEqual(completions('The price is based on suppli', ' for phase 2.'), ['The price is based on supplier quotation for phase 2.'])
  const results = completions('Please confirm supplier quot')
  assert.ok(results.length && results.every(text => text.startsWith('Please confirm supplier quotation')))
  assert.ok(results.includes('Please confirm supplier quotation excluding VAT'))
})

test('a completed phrase cannot suggest itself again through a shorter suffix', () => {
  assert.deepEqual(completions('Based on the latest approved drawings'), [])
})
