import test from 'node:test'
import assert from 'node:assert/strict'
import { boqCategorySuggestions } from './boqCategorySuggestions.js'

const definitions = [{ id: 'doors', name: 'Doors' }, { id: 'frames', name: 'Door Frames' }, { id: 'windows', name: 'Windows' }]

test('suggests prior categories on focus and filters them as users type', () => {
  assert.deepEqual(boqCategorySuggestions(definitions).matches, definitions)
  assert.deepEqual(boqCategorySuggestions(definitions, ' door ').matches.map(({ id }) => id), ['doors', 'frames'])
  assert.deepEqual(boqCategorySuggestions(definitions, 'no match').matches, [])
})

test('never offers to create an existing category regardless of casing or surrounding space', () => {
  assert.equal(boqCategorySuggestions(definitions, ' doors ').canCreate, false)
  assert.equal(boqCategorySuggestions(definitions, 'DOORS').canCreate, false)
  assert.equal(boqCategorySuggestions(definitions, 'Door').canCreate, true)
  assert.equal(boqCategorySuggestions(definitions, '  ').canCreate, false)
})
