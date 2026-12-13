import { getProjectResourceKey } from './projectResources.js'
import { createId } from './normalization.js'

export const RESOURCE_CATEGORIES = Object.freeze([
  Object.freeze({ value: 'uncategorized', label: 'Uncategorized' }),
  Object.freeze({ value: 'fabrication', label: 'Fabrication' }),
  Object.freeze({ value: 'installation', label: 'Installation' }),
  Object.freeze({ value: 'material', label: 'Material' }),
  Object.freeze({ value: 'others', label: 'Others' }),
])

export const CUSTOM_RESOURCE_CATEGORY_LIMIT = 50
const categoryNames = (definitions) => [...RESOURCE_CATEGORIES, ...(definitions ?? [])]
const categoryValues = (definitions) => new Set(categoryNames(definitions).map(({ value }) => value))

export function listResourceCategories(definitions = []) {
  return categoryNames(definitions)
}

export function validateResourceCategoryName(name, definitions = []) {
  const label = typeof name === 'string' ? name.trim() : ''
  if (!label || label.length > 40) return 'Category name must be 1–40 characters.'
  if (definitions.length >= CUSTOM_RESOURCE_CATEGORY_LIMIT) return `A project can have up to ${CUSTOM_RESOURCE_CATEGORY_LIMIT} custom categories.`
  if (categoryNames(definitions).some((category) => category.label.toLocaleLowerCase() === label.toLocaleLowerCase())) return 'A category with this name already exists.'
  return ''
}

export function createResourceCategoryDefinition(name, definitions = []) {
  const error = validateResourceCategoryName(name, definitions)
  if (error) throw new Error(error)
  return { value: `custom:${createId()}`, label: name.trim() }
}

export function validateResourceCategoryDefinitions(definitions) {
  if (definitions === undefined) return []
  if (!Array.isArray(definitions) || definitions.length > CUSTOM_RESOURCE_CATEGORY_LIMIT) return ['Invalid custom resource category definitions.']
  const values = new Set(RESOURCE_CATEGORIES.map(({ value }) => value))
  const labels = new Set(RESOURCE_CATEGORIES.map(({ label }) => label.toLocaleLowerCase()))
  for (const definition of definitions) {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)
      || typeof definition.value !== 'string' || !/^custom:[^\s:]+$/.test(definition.value)
      || typeof definition.label !== 'string' || definition.label !== definition.label.trim()
      || !definition.label || definition.label.length > 40
      || values.has(definition.value) || labels.has(definition.label.toLocaleLowerCase())) return ['Invalid or duplicate custom resource category.']
    values.add(definition.value)
    labels.add(definition.label.toLocaleLowerCase())
  }
  return []
}

export function resourceCategoryLabel(value, definitions = []) {
  return categoryNames(definitions).find((category) => category.value === value)?.label ?? 'Uncategorized'
}

export function getResourceCategory(categories, resourceName, unit) {
  return categories?.[getProjectResourceKey(resourceName, unit)] ?? 'uncategorized'
}

export function validateResourceCategories(categories, definitions = []) {
  if (categories === undefined) return []
  if (!categories || typeof categories !== 'object' || Array.isArray(categories)) return ['Resource categories must be an object.']
  const allowedValues = categoryValues(definitions)
  for (const [key, value] of Object.entries(categories)) {
    let resourceKey
    try { resourceKey = JSON.parse(key) } catch { resourceKey = null }
    if (!Array.isArray(resourceKey) || resourceKey.length !== 2 || resourceKey.some((part) => typeof part !== 'string') || !allowedValues.has(value) || value === 'uncategorized') return [`Invalid resource category assignment for key ${key || '(empty)'}.`]
  }
  return []
}

export function parseResourceCategory(value, definitions = []) {
  const normalized = String(value ?? '').trim().toLocaleLowerCase()
  if (!normalized) return { value: 'uncategorized' }
  const category = categoryNames(definitions).find(({ value: option, label }) => option === normalized || label.toLocaleLowerCase() === normalized)
  return category ? { value: category.value } : { error: `Unknown category “${String(value)}”. Choose ${categoryNames(definitions).map(({ label }) => label).join(', ')}.` }
}

export function parseResourceCategoryPaste(text, targetCount, definitions = []) {
  const values = String(text).replace(/\r\n?/g, '\n').split('\n')
  if (values.at(-1) === '' && values.length > 1) values.pop()
  if (!values.length || values.length > targetCount) return { error: `Paste 1–${targetCount} category values into the visible rows.` }
  const parsed = values.map((value, index) => {
    const result = parseResourceCategory(value, definitions)
    return result.error ? { error: `Paste row ${index + 1}: ${result.error}` } : result
  })
  const invalid = parsed.find((item) => item.error)
  return invalid ?? { values: parsed.map((item) => item.value) }
}

export function applyResourceCategoryAssignments(categories = {}, assignments, definitions = []) {
  const errors = [...validateResourceCategoryDefinitions(definitions), ...validateResourceCategories(categories, definitions)]
  if (errors.length) throw new Error(errors[0])
  const allowedValues = categoryValues(definitions)
  const next = { ...categories }
  for (const { key, category } of assignments) {
    if (typeof key !== 'string' || !key || !allowedValues.has(category)) throw new Error('Invalid resource category assignment.')
    if (category === 'uncategorized') delete next[key]
    else next[key] = category
  }
  return next
}
