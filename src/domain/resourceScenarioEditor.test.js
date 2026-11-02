import assert from 'node:assert/strict'
import test from 'node:test'
import { createScenarioSaveGeneration, isScenarioDocumentUnchanged } from './resourceScenarioEditor.js'

test('scenario editor recognizes unchanged loaded documents but detects edits and project changes', () => {
  const loaded = {
    projectId: 'project-a',
    scenarios: [{ id: 'scenario-a', name: 'Tender' }],
    decisions: [],
    revision: 4,
  }
  assert.equal(isScenarioDocumentUnchanged({ ...loaded }, loaded), true)
  assert.equal(isScenarioDocumentUnchanged({ ...loaded, scenarios: [{ id: 'scenario-a', name: 'Updated' }] }, loaded), false)
  assert.equal(isScenarioDocumentUnchanged({ ...loaded, projectId: 'project-b' }, loaded), false)
  assert.equal(isScenarioDocumentUnchanged({ ...loaded }, null), false)
})

test('scenario saves distinguish the latest scheduled request from earlier completions', () => {
  const saves = createScenarioSaveGeneration()
  const first = saves.begin()
  const second = saves.begin()
  assert.equal(saves.isLatest(first), false)
  assert.equal(saves.isLatest(second), true)
})
