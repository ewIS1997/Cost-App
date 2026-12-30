import test from 'node:test'
import assert from 'node:assert/strict'
import { createFilterDomHarness } from '../filtering/test-support/filterDomHarness.js'

test('Find & Replace result list interactions and feedback', async (t) => {
  const harness = await createFilterDomHarness()
  t.after(() => harness.close())
  const { React } = harness
  const { FindReplaceDialog } = await harness.load('/src/features/cost-grid/FindReplaceDialog.jsx')
  let selected = -1
  let direction = 0
  let replacements = 0
  const matches = [
    { rowId: 'a', rowIndex: 2, columnKey: 'resource', columnLabel: 'Resource', value: 'Pipe supply', editable: true },
    { rowId: 'b', rowIndex: 9, columnKey: 'cost', columnLabel: 'Cost', value: 'pipe calculated', editable: false },
  ]
  const props = {
    onClose() {}, findInputRef: React.createRef(), replaceInputRef: React.createRef(),
    findText: 'pipe', onFindTextChange() {}, currentFindIndex: 0,
    findMatches: matches, goToFindMatch(value) { direction = value }, onSelectMatch(index) { selected = index },
    showReplace: true, replaceWith: '', onReplaceWithChange() {},
    replaceCurrentMatch() { replacements++ }, replaceAllMatches() {}, findMatchCount: 2,
    findSelectionOnly: false, findMatchCase: false, onMatchCaseChange() {}, findEntireCell: false,
    onEntireCellChange() {}, findSelectionCandidate: null, setFindSelectionScope() {}, onToggleReplace() {}, findMessage: '',
  }
  const render = (overrides = {}) => harness.render(React.createElement(FindReplaceDialog, { ...props, ...overrides }))
  const buttons = () => [...document.querySelectorAll('.find-result-item')]
  await render()
  assert.match(buttons()[0].textContent, /Row 3.*Resource.*Pipe supply/)
  assert.equal(buttons()[0].querySelector('mark').textContent, 'Pipe')
  assert.equal(buttons()[0].getAttribute('aria-current'), 'true')
  assert.equal(buttons()[1].tabIndex, -1)
  assert.match(buttons()[1].textContent, /Row 10.*Cost.*Read-only/)
  await harness.click(buttons()[1])
  assert.equal(selected, 1)
  await harness.key(buttons()[0], 'ArrowDown')
  assert.equal(selected, 1)
  assert.equal(document.activeElement, buttons()[1])
  await harness.key(buttons()[1], 'Home')
  assert.equal(selected, 0)
  await harness.key(buttons()[0], 'End')
  assert.equal(selected, 1)
  await harness.key(document.getElementById('worksheet-find'), 'Enter', { shiftKey: true })
  assert.equal(direction, -1)
  await harness.key(document.getElementById('worksheet-find'), 'Enter', { isComposing: true })
  assert.equal(direction, -1)

  await render({ currentFindIndex: 1 })
  assert.equal(buttons()[1].getAttribute('aria-current'), 'true')
  assert.equal(document.querySelector('.find-replace-actions .secondary-button').disabled, true)
  await harness.key(props.replaceInputRef.current, 'Enter')
  assert.equal(replacements, 0)
  await render({ currentFindIndex: 0 })
  await harness.key(props.replaceInputRef.current, 'Enter')
  assert.equal(replacements, 1)

  await render({ findMatchCount: 550, findSelectionOnly: true })
  assert.match(document.querySelector('.find-results-summary').textContent, /first 2 of 550/)
  assert.equal(document.querySelector('.find-scope-label').textContent, 'Current selection')
  await render({ findMatches: [], findMatchCount: 0, currentFindIndex: -1 })
  assert.match(document.querySelector('.find-results-empty').textContent, /No results found/)
  assert.equal(document.querySelector('[aria-label="Next match"]').disabled, true)
  await render({ findText: '', findMatches: [], findMatchCount: 0, currentFindIndex: -1, showReplace: false })
  assert.match(document.querySelector('.find-results-empty').textContent, /Type text to search visible cells/)
  assert.equal(document.getElementById('find-replace-controls'), null)
})
