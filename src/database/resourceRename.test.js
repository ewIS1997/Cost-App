import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { database } from './database.js'
import { createProjectWithFirstSheet, renameProjectResource } from './repositories.js'
import { loadResourceScenarioDocument, saveResourceScenarioDocument } from './resourceScenarioRepository.js'
import { createBlankRow, createSheetRecord } from '../domain/normalization.js'
import { getProjectResourceKey, summarizeProjectResources } from '../domain/projectResources.js'
import { previewResourceRename, validateResourceRenameName } from '../domain/resourceRename.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'

const row = (id, resource, unit, rate) => ({ ...createBlankRow(), id, resource, unit, rate, cqbi: 1, cr: 1, boqQty: 2 })

async function fixture() {
  await database.delete()
  await database.open()
  const { project, sheets } = await createProjectWithFirstSheet('Rename resources')
  const second = createSheetRecord(project.id, 'Second', 1, new Date().toISOString(), false)
  const first = { ...sheets[0], data: { ...sheets[0].data, rows: [row('a', 'Steel', 'kg', 10), row('other', 'Steel', 'm', 3)] } }
  const nextSecond = { ...second, data: { ...second.data, rows: [row('b', 'STEEL', 'kg', 20), row('target', 'Iron', 'kg', 30)] } }
  const nextProject = { ...project, unassignedItems: [{ id: 'u', boqCode: 'U', description: '', remark: '', attachmentSheetId: null, attachmentCode: '', rows: [{ ...row('c', 'Steel', 'kg', 40), boqCode: 'U' }] }] }
  await database.sheets.bulkPut([first, nextSecond])
  await database.projects.put(nextProject)
  const doc = await loadResourceScenarioDocument(project.id, null)
  return { project: nextProject, sheets: [first, nextSecond], document: doc }
}

test('rename changes every matching worksheet and Unassigned row without changing rates or other units', async () => {
  const { project, sheets, document } = await fixture()
  try {
    const oldKey = getProjectResourceKey('Steel', 'kg')
    const preview = previewResourceRename(project, sheets, document, oldKey, '  Copper  ')
    assert.equal(preview.rowCount, 3)
    const result = await renameProjectResource(project.id, preview, {}, 0)
    assert.equal(result.summary.sheetCount, 2)
    const savedSheets = await database.sheets.where('projectId').equals(project.id).toArray()
    assert.deepEqual(savedSheets.flatMap((sheet) => sheet.data.rows).filter((item) => item.unit === 'kg').map((item) => [item.resource, item.rate]).sort((a, b) => a[1] - b[1]), [['Copper', 10], ['Copper', 20], ['Iron', 30]])
    assert.equal(savedSheets.flatMap((sheet) => sheet.data.rows).find((item) => item.unit === 'm').resource, 'Steel')
    assert.equal((await database.projects.get(project.id)).unassignedItems[0].rows[0].resource, 'Copper')
    assert.equal(summarizeProjectResources(savedSheets, result.project.unassignedItems).find((item) => item.name === 'Copper').lineCount, 3)
    await assert.rejects(renameProjectResource(project.id, preview, {}, 0), /changed|no longer available/)
  } finally { database.close(); await database.delete() }
})

test('merge requires explicit choices and atomically rekeys categories, scenario rates and quotes', async () => {
  const { project, sheets, document } = await fixture()
  try {
    const source = getProjectResourceKey('Steel', 'kg'), target = getProjectResourceKey('Iron', 'kg')
    const tagged = { ...project, resourceCategories: { [source]: 'material', [target]: 'installation' } }
    await database.projects.put(tagged)
    const sourceQuote = { supplier: 'Source' }, targetQuote = { supplier: 'Target' }
    const scenario = { id: 'scenario', name: 'Estimate', rates: { [source]: '12', [target]: '90' }, quotes: { [source]: sourceQuote, [target]: targetQuote }, escalationPercent: 0, contingencyPercent: 0 }
    const savedDocument = await saveResourceScenarioDocument({ ...document, scenarios: [scenario] }, 0)
    const preview = previewResourceRename(tagged, sheets, savedDocument, source, 'IRON')
    assert.equal(preview.merge, true)
    assert.equal(preview.name, 'Iron')
    assert.equal(preview.categoryConflict, true)
    assert.equal(preview.scenarios[0].conflict, true)
    await assert.rejects(renameProjectResource(project.id, preview, {}, 1), /Choose which resource category/)
    assert.equal((await database.sheets.get(sheets[0].id)).data.rows[0].resource, 'Steel')
    const result = await renameProjectResource(project.id, preview, { category: 'source', scenarios: { scenario: 'target' } }, 1)
    assert.equal(result.document.scenarios[0].rates[target], '90')
    assert.deepEqual(result.document.scenarios[0].quotes[target], targetQuote)
    assert.equal(Object.hasOwn(result.document.scenarios[0].rates, source), false)
    assert.equal(Object.hasOwn(result.project.resourceCategories, source), false)
    assert.equal(result.project.resourceCategories[target], 'material')
    assert.equal(summarizeProjectResources(await database.sheets.where('projectId').equals(project.id).toArray(), result.project.unassignedItems).find((item) => item.key === target).lineCount, 4)
    assert.equal(result.document.revision, 2)
  } finally { database.close(); await database.delete() }
})

test('invalid names, released projects, and stale scenarios cannot change persisted resource rows', async () => {
  const { project, sheets, document } = await fixture()
  try {
    const source = getProjectResourceKey('Steel', 'kg')
    assert.match(validateResourceRenameName('  '), /Enter/)
    assert.match(validateResourceRenameName('x'.repeat(501)), /500/)
    const preview = previewResourceRename(project, sheets, document, source, 'Other')
    await saveResourceScenarioDocument({ ...document, scenarios: [{ id: 's', name: 'S', rates: {}, quotes: {} }] }, 0)
    await assert.rejects(renameProjectResource(project.id, preview, {}, 0), /changed elsewhere/)
    await database.projects.put({ ...project, costRevisionState: 'released', latestCostRevisionNumber: 1 })
    await assert.rejects(renameProjectResource(project.id, preview, {}, 1), /read-only/)
    assert.equal((await database.sheets.get(sheets[0].id)).data.rows[0].resource, 'Steel')
  } finally { database.close(); await database.delete() }
})

test('case-only renames retain identity, category, and scenario override', async () => {
  const { project, sheets, document } = await fixture()
  try {
    const source = getProjectResourceKey('Steel', 'kg')
    const tagged = { ...project, resourceCategories: { [source]: 'material' } }
    await database.projects.put(tagged)
    const scenario = { id: 's', name: 'Plan', rates: { [source]: '14' }, quotes: { [source]: { supplier: 'Supplier' } } }
    const savedDocument = await saveResourceScenarioDocument({ ...document, scenarios: [scenario] }, 0)
    const preview = previewResourceRename(tagged, sheets, savedDocument, source, 'steel')
    assert.equal(preview.merge, false)
    assert.equal(preview.unchanged, false)
    const result = await renameProjectResource(project.id, preview, {}, 1)
    assert.equal(result.project.resourceCategories[source], 'material')
    assert.deepEqual(result.document.scenarios[0], scenario)
    assert.equal(result.document.revision, 1)
    assert.ok(result.sheets.flatMap((sheet) => sheet.data.rows).filter((item) => getProjectResourceKey(item.resource, item.unit) === source).every((item) => item.resource === 'steel'))
  } finally { database.close(); await database.delete() }
})

test('merge can use source override and quote while preserving historical decisions', async () => {
  const { project, sheets, document } = await fixture()
  try {
    const source = getProjectResourceKey('Steel', 'kg'), target = getProjectResourceKey('Iron', 'kg')
    const historical = { id: 'history', scenarioId: 's', scenarioName: 'Plan', reason: 'Prior estimate', appliedAt: new Date().toISOString(), resources: [{ key: source, name: 'Steel', previousRates: [10], rate: 14, expression: null }] }
    const scenario = { id: 's', name: 'Plan', rates: { [source]: '14', [target]: '90' }, quotes: { [source]: { supplier: 'Source' }, [target]: { supplier: 'Target' } } }
    const savedDocument = await saveResourceScenarioDocument({ ...document, scenarios: [scenario], decisions: [historical] }, 0)
    const preview = previewResourceRename(project, sheets, savedDocument, source, 'Iron')
    await assert.rejects(renameProjectResource(project.id, preview, { scenarios: {} }, 1), /Choose which override/)
    assert.equal((await database.projects.get(project.id)).unassignedItems[0].rows[0].resource, 'Steel')
    const result = await renameProjectResource(project.id, preview, { scenarios: { s: 'source' } }, 1)
    assert.deepEqual(result.document.scenarios[0].quotes[target], { supplier: 'Source' })
    assert.equal(result.document.scenarios[0].rates[target], '14')
    assert.deepEqual(result.document.decisions, [historical])
    assert.equal(Object.hasOwn(result.document.scenarios[0].quotes, source), false)
  } finally { database.close(); await database.delete() }
})

test('workspace rename flushes a pending worksheet edit before replacing resource identities', async () => {
  const { project } = await fixture()
  try {
    await useWorkspaceStore.getState().load(project.id, true)
    const oldKey = getProjectResourceKey('Steel', 'kg')
    const firstSheetId = useWorkspaceStore.getState().sheets.find((sheet) => sheet.data.rows.some((item) => item.id === 'a')).id
    useWorkspaceStore.getState().mutateSheet(firstSheetId, (draft) => { draft.rows.find((item) => item.id === 'a').rate = 77 })
    const state = useWorkspaceStore.getState()
    const document = await loadResourceScenarioDocument(project.id, null)
    const preview = previewResourceRename(state.project, state.sheets, document, oldKey, 'Copper')
    await state.renameResource(project.id, preview, {}, document.revision ?? 0)
    assert.equal((await database.sheets.get(firstSheetId)).data.rows.find((item) => item.id === 'a').rate, 77)
    assert.equal((await database.sheets.get(firstSheetId)).data.rows.find((item) => item.id === 'a').resource, 'Copper')
    assert.equal(useWorkspaceStore.getState().sheets.find((sheet) => sheet.id === firstSheetId).data.rows.find((item) => item.id === 'a').resource, 'Copper')
    assert.deepEqual(useWorkspaceStore.getState().histories[firstSheetId], { undo: [], redo: [] })
  } finally { useWorkspaceStore.getState().clear(); database.close(); await database.delete() }
})

test('stale merge rows reject the whole transaction, including scenario and category changes', async () => {
  const { project, sheets, document } = await fixture()
  try {
    const source = getProjectResourceKey('Steel', 'kg')
    const preview = previewResourceRename(project, sheets, document, source, 'Iron')
    const changedSheet = { ...sheets[0], data: { ...sheets[0].data, rows: sheets[0].data.rows.map((item) => item.id === 'a' ? { ...item, rate: 55 } : item) } }
    await database.sheets.put(changedSheet)
    await assert.rejects(renameProjectResource(project.id, preview, {}, 0), /details changed/)
    assert.equal((await database.sheets.get(changedSheet.id)).data.rows.find((item) => item.id === 'a').resource, 'Steel')
    assert.equal((await database.resourceScenarioDocuments.get(project.id)).revision, undefined)
  } finally { database.close(); await database.delete() }
})
