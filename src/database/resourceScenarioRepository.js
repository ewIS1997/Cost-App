import { database } from './database.js'
import { validateScenarioCollection, validateScenarioDecisions } from '../domain/resourceScenarios.js'
import { createId } from '../domain/normalization.js'

const emptyDocument = (projectId) => ({ projectId, scenarios: [], decisions: [] })
const scenarioKey = (projectId) => `resource-scenarios-v2:${projectId}`
const legacyScenarioKey = (projectId) => `resource-scenarios-v1:${projectId}`
const decisionKey = (projectId) => `resource-scenario-decisions-v1:${projectId}`
const scenarioQueues = new Map()
const scenarioFailures = new Map()
const scenarioRevisions = new Map()

function queueFor(projectId) {
  if (!scenarioQueues.has(projectId)) scenarioQueues.set(projectId, Promise.resolve())
  return scenarioQueues.get(projectId)
}

export function validateScenarioDocument(document, projectId = document?.projectId) {
  return Boolean(document && document.projectId === projectId
    && validateScenarioCollection(document.scenarios)
    && validateScenarioDecisions(document.decisions, document.scenarios))
}

function readLegacy(storage, key) {
  const raw = storage.getItem(key)
  return raw === null ? null : JSON.parse(raw)
}

/** Migrate device-local planning data once. Legacy data is deleted only after the DB commit. */
export async function loadResourceScenarioDocument(projectId, storage) {
  if (!projectId) throw new Error('A project is required to load resource scenarios.')
  const existing = await database.resourceScenarioDocuments.get(projectId)
  if (existing) {
    if (!validateScenarioDocument(existing, projectId)) throw new Error('Saved resource scenarios are invalid; they were preserved and not overwritten.')
    return existing
  }

  let scenarios = [], decisions = []
  let hadLegacy
  try {
    const candidate = storage ?? globalThis.localStorage
    // Node may expose a localStorage global without implementing the Web Storage
    // interface. Treat that as an empty legacy source, not as corrupt browser data.
    const target = candidate && typeof candidate.getItem === 'function'
      && typeof candidate.removeItem === 'function' ? candidate : null
    if (storage && !target) throw new Error('The supplied storage object is not usable.')
    if (!target) {
      const document = emptyDocument(projectId)
      await database.transaction('rw', database.projects, database.resourceScenarioDocuments, async () => {
        if (!await database.projects.get(projectId)) throw new Error('Project no longer exists.')
        await database.resourceScenarioDocuments.add(document)
      })
      return document
    }
    const v2 = readLegacy(target, scenarioKey(projectId))
    const v1 = v2 === null ? readLegacy(target, legacyScenarioKey(projectId)) : null
    const legacy = v2 ?? v1
    const history = readLegacy(target, decisionKey(projectId))
    hadLegacy = legacy !== null || history !== null
    if (legacy !== null) {
      if (legacy?.version === 2 && validateScenarioCollection(legacy.scenarios)) scenarios = legacy.scenarios
      else if (legacy?.version === 1 && validateScenarioCollection(legacy.scenarios)) scenarios = legacy.scenarios.map((item) => ({ ...item, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }))
      else throw new Error('Saved resource scenarios are invalid; choose the recovery action before replacing them.')
    }
    if (history !== null) {
      if (history?.version !== 1 || !validateScenarioDecisions(history.records, scenarios)) throw new Error('Saved resource decision history is invalid; choose the recovery action before replacing it.')
      decisions = history.records
    }
  } catch (error) {
    throw new Error(`Could not safely migrate browser-local scenario data. ${error.message}`, { cause: error })
  }

  const document = { projectId, scenarios, decisions }
  if (!validateScenarioDocument(document, projectId)) throw new Error('Legacy scenario data references an unavailable scenario; data was preserved.')
  try {
    await database.transaction('rw', database.projects, database.resourceScenarioDocuments, async () => {
      if (!await database.projects.get(projectId)) throw new Error('Project no longer exists; legacy scenario data was preserved.')
      await database.resourceScenarioDocuments.add(document)
    })
  } catch (error) {
    const concurrent = await database.resourceScenarioDocuments.get(projectId)
    if (!validateScenarioDocument(concurrent, projectId)) throw error
    return concurrent
  }
  if (hadLegacy) {
    try { const target = storage ?? globalThis.localStorage; target.removeItem(scenarioKey(projectId)); target.removeItem(legacyScenarioKey(projectId)); target.removeItem(decisionKey(projectId)) }
    catch { /* Database is canonical once committed; stale legacy keys are ignored. */ }
  }
  return document
}

export async function saveResourceScenarioDocument(document, expectedRevision) {
  if (!validateScenarioDocument(document)) throw new Error('Resource scenario data is invalid and was not saved.')
  const saved = await database.transaction('rw', database.projects, database.resourceScenarioDocuments, async () => {
    if (!await database.projects.get(document.projectId)) throw new Error('Project not found.')
    const current = await database.resourceScenarioDocuments.get(document.projectId)
    const revision = current?.revision ?? 0
    if (expectedRevision !== undefined && expectedRevision !== revision) throw new Error('Resource scenarios changed elsewhere. Reload before saving again.')
    const saved = { ...document, revision: revision + 1, updatedAt: new Date().toISOString() }
    await database.resourceScenarioDocuments.put(saved)
    return saved
  })
  return saved
}

/** Queue a canonical project document write and retain failures until a later write succeeds. */
export function enqueueResourceScenarioDocument(document, baselineRevision) {
  const projectId = document.projectId
  if (!scenarioRevisions.has(projectId)) {
    if (!Number.isInteger(baselineRevision) || baselineRevision < 0) {
      throw new Error('Reload this project before saving resource scenarios; its revision baseline is unavailable.')
    }
    scenarioRevisions.set(projectId, baselineRevision)
  }
  const previous = queueFor(projectId)
  const write = previous.catch(() => {}).then(async () => {
    const saved = await saveResourceScenarioDocument(document, scenarioRevisions.get(projectId))
    scenarioRevisions.set(projectId, saved.revision)
    scenarioFailures.delete(projectId)
    return saved
  }).catch((error) => {
    scenarioFailures.set(projectId, error)
    throw error
  })
  // Preserve the rejecting promise for flush callers while allowing subsequent
  // writes to run as an explicit retry after the user makes/saves another edit.
  scenarioQueues.set(projectId, write)
  return write
}

/** Establish write authority only from a document explicitly loaded for editing. */
export function establishResourceScenarioBaseline(projectId, revision) {
  if (!Number.isInteger(revision) || revision < 0) throw new Error('The saved scenario revision is invalid.')
  scenarioRevisions.set(projectId, revision)
  scenarioFailures.delete(projectId)
}

/** Used only after an explicit user-confirmed discard of unreadable local drafts. */
export async function readResourceScenarioRevision(projectId) {
  return (await database.resourceScenarioDocuments.get(projectId))?.revision ?? 0
}

export async function ensureEmptyResourceScenarioDocument(projectId) {
  const current = await database.resourceScenarioDocuments.get(projectId)
  if (current) return current
  return saveResourceScenarioDocument(emptyDocument(projectId))
}

export async function flushResourceScenarioDocument(projectId) {
  try { await queueFor(projectId) } catch { /* Report the retained failure below with project context. */ }
  const failure = scenarioFailures.get(projectId)
  if (failure) throw new Error(`Resource scenario changes could not be saved: ${failure.message}`, { cause: failure })
  return database.resourceScenarioDocuments.get(projectId)
}

export function remapResourceScenarioDocument(document, projectId) {
  const scenarioIds = new Map(document.scenarios.map((item) => [item.id, createId()]))
  return {
    projectId,
    scenarios: document.scenarios.map((item) => ({ ...structuredClone(item), id: scenarioIds.get(item.id) })),
    decisions: document.decisions.map((item) => ({ ...structuredClone(item), id: createId(), scenarioId: scenarioIds.get(item.scenarioId) ?? item.scenarioId })),
  }
}

export { emptyDocument as createEmptyResourceScenarioDocument }
