import test from 'node:test'
import assert from 'node:assert/strict'
import { applyResourceCategoryAssignments, createResourceCategoryDefinition, getResourceCategory, listResourceCategories, parseResourceCategoryPaste, resourceCategoryLabel, validateResourceCategoryDefinitions, validateResourceCategoryName, validateResourceCategories } from './resourceCategories.js'
import { getProjectResourceKey } from './projectResources.js'

test('defaults missing assignments to Uncategorized and applies by normalized resource key', () => {
    const key = getProjectResourceKey('  Cement ', ' Bag ')
    const categories = applyResourceCategoryAssignments({}, [{ key, category: 'material' }])
    assert.equal(getResourceCategory(categories, 'cement', 'bag'), 'material')
    assert.equal(getResourceCategory(categories, 'cement', 'ton'), 'uncategorized')
  })

test('clears Uncategorized assignments and rejects malformed maps', () => {
    const key = getProjectResourceKey('Cement', 'Bag')
    assert.deepEqual(applyResourceCategoryAssignments({ [key]: 'material' }, [{ key, category: 'uncategorized' }]), {})
    assert.equal(validateResourceCategories({ [key]: 'unknown' }).length, 1)
})

test('validates a complete clipboard batch and preserves blank row positions', () => {
    assert.deepEqual(parseResourceCategoryPaste('Fabrication\n\nOthers', 3), { values: ['fabrication', 'uncategorized', 'others'] })
    assert.match(parseResourceCategoryPaste('Material\nnope', 3).error, /row 2/i)
    assert.match(parseResourceCategoryPaste('Others\nMaterial', 1).error, /visible rows/i)
})

test('assigns, validates, and displays Installation', () => {
    const key = getProjectResourceKey('Conduit', 'm')
    const categories = applyResourceCategoryAssignments({}, [{ key, category: 'installation' }])
    assert.equal(getResourceCategory(categories, 'Conduit', 'm'), 'installation')
    assert.deepEqual(validateResourceCategories(categories), [])
    assert.equal(resourceCategoryLabel('installation'), 'Installation')
})

test('accepts Installation in pasted categories and includes it in invalid category help', () => {
    assert.deepEqual(parseResourceCategoryPaste('Installation', 1), { values: ['installation'] })
    assert.deepEqual(parseResourceCategoryPaste('iNsTaLlAtIoN', 1), { values: ['installation'] })
    assert.match(parseResourceCategoryPaste('nope', 1).error, /Installation/)
})

test('creates a project category with a stable ID, assigns and pastes by its label', () => {
  const definition = createResourceCategoryDefinition('  Equipment  ')
  const definitions = [definition]
  const key = getProjectResourceKey('Crane', 'day')
  assert.match(definition.value, /^custom:/)
  assert.equal(definition.label, 'Equipment')
  assert.equal(listResourceCategories(definitions).at(-1), definition)
  assert.deepEqual(validateResourceCategoryDefinitions(definitions), [])
  assert.deepEqual(parseResourceCategoryPaste('eQuIpMeNt', 1, definitions), { values: [definition.value] })
  const assignments = applyResourceCategoryAssignments({}, [{ key, category: definition.value }], definitions)
  assert.deepEqual(validateResourceCategories(assignments, definitions), [])
  assert.equal(resourceCategoryLabel(getResourceCategory(assignments, 'Crane', 'day'), definitions), 'Equipment')
  assert.deepEqual(applyResourceCategoryAssignments(assignments, [{ key, category: 'uncategorized' }], definitions), {})
  assert.throws(() => applyResourceCategoryAssignments({}, [{ key, category: definition.value }]), /invalid/i)
})

test('rejects invalid, duplicate and excessive custom categories without losing legacy compatibility', () => {
  assert.deepEqual(validateResourceCategoryDefinitions(undefined), [])
  assert.deepEqual(validateResourceCategories(undefined), [])
  assert.match(validateResourceCategoryName(' ', []), /1–40/)
  assert.match(validateResourceCategoryName('a'.repeat(41), []), /1–40/)
  assert.match(validateResourceCategoryName('mAtErIaL', []), /already exists/)
  const existing = { value: 'custom:equipment', label: 'Equipment' }
  assert.match(validateResourceCategoryName(' equipment ', [existing]), /already exists/)
  assert.match(validateResourceCategoryName('New', Array.from({ length: 50 }, (_, index) => ({ value: `custom:${index}`, label: `Group ${index}` }))), /up to 50/)
  assert.ok(validateResourceCategoryDefinitions([existing, existing]).length)
  assert.ok(validateResourceCategoryDefinitions([existing, { value: 'custom:other', label: 'EQUIPMENT' }]).length)
  assert.ok(validateResourceCategoryDefinitions([{ value: 'custom:bad', label: ' Bad ' }]).length)
  assert.ok(validateResourceCategoryDefinitions([{ value: 'material', label: 'Wrong' }]).length)
  assert.match(parseResourceCategoryPaste('Equipment\nNo match', 2, [existing]).error, /row 2/)
})
