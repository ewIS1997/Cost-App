import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { database } from './database.js'
import { createProjectWithFirstSheet, exportProjectSnapshot } from './repositories.js'
import { enqueueResourceScenarioDocument, establishResourceScenarioBaseline, flushResourceScenarioDocument, loadResourceScenarioDocument, saveResourceScenarioDocument } from './resourceScenarioRepository.js'
import { isScenarioDocumentUnchanged } from '../domain/resourceScenarioEditor.js'

test('scenario documents persist with a project backup and reject stale revisions', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Scenario persistence')
    const loaded = await loadResourceScenarioDocument(project.id, null)
    const saved = await saveResourceScenarioDocument({
      projectId: project.id,
      scenarios: [{ id: 'scenario-a', name: 'Tender', rates: {}, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }],
      decisions: [],
    }, loaded.revision ?? 0)
    await assert.rejects(saveResourceScenarioDocument({ ...saved, scenarios: [] }, loaded.revision ?? 0), /changed elsewhere/)

    const backup = await exportProjectSnapshot(project.id)
    assert.equal(backup.resourceScenarioDocument.scenarios[0].name, 'Tender')
  } finally {
    database.close()
    await database.delete()
  }
})

test('scenario flush waits for queued writes, rejects failures, and permits a successful retry', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Scenario flush')
    const baseline = await loadResourceScenarioDocument(project.id, null)
    establishResourceScenarioBaseline(project.id, baseline.revision ?? 0)
    const scenario = { id: 'scenario-b', name: 'Queued tender', rates: {}, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }
    const queued = enqueueResourceScenarioDocument({ projectId: project.id, scenarios: [scenario], decisions: [] }, baseline.revision ?? 0)
    const laterScenario = { ...scenario, name: 'Later queued tender' }
    const queuedLater = enqueueResourceScenarioDocument({ projectId: project.id, scenarios: [laterScenario], decisions: [] }, baseline.revision ?? 0)
    const backupPromise = exportProjectSnapshot(project.id)
    await queued
    await queuedLater
    const backup = await backupPromise
    assert.equal(backup.resourceScenarioDocument.scenarios[0].name, 'Later queued tender')

    await assert.rejects(enqueueResourceScenarioDocument({ projectId: project.id, scenarios: [{ ...scenario, name: '' }], decisions: [] }, baseline.revision ?? 0), /invalid/)
    await assert.rejects(flushResourceScenarioDocument(project.id), /could not be saved/)
    await assert.rejects(exportProjectSnapshot(project.id), /could not be saved/)

    await enqueueResourceScenarioDocument({ projectId: project.id, scenarios: [laterScenario], decisions: [] }, baseline.revision ?? 0)
    await flushResourceScenarioDocument(project.id)
    assert.equal((await exportProjectSnapshot(project.id)).resourceScenarioDocument.scenarios[0].name, 'Later queued tender')
  } finally {
    database.close()
    await database.delete()
  }
})

test('background loads and exports cannot advance an editor baseline past an external write', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Scenario revision conflict')
    const editorDocument = await loadResourceScenarioDocument(project.id, null)
    establishResourceScenarioBaseline(project.id, editorDocument.revision ?? 0)
    const externalScenario = { id: 'external', name: 'Other tab', rates: {}, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }
    await saveResourceScenarioDocument({ projectId: project.id, scenarios: [externalScenario], decisions: [] }, editorDocument.revision ?? 0)

    const backup = await exportProjectSnapshot(project.id)
    assert.equal(backup.resourceScenarioDocument.scenarios[0].name, 'Other tab')
    const staleScenario = { id: 'stale', name: 'Stale editor', rates: {}, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }
    await assert.rejects(enqueueResourceScenarioDocument({ projectId: project.id, scenarios: [staleScenario], decisions: [] }, editorDocument.revision ?? 0), /changed elsewhere/)
    await assert.rejects(flushResourceScenarioDocument(project.id), /changed elsewhere/)
    assert.equal((await database.resourceScenarioDocuments.get(project.id)).scenarios[0].name, 'Other tab')
  } finally {
    database.close()
    await database.delete()
  }
})

test('scenario edits reverted while a prior write is pending are queued in order', async () => {
  await database.delete()
  await database.open()
  try {
    const { project } = await createProjectWithFirstSheet('Scenario revert while pending')
    const loaded = await loadResourceScenarioDocument(project.id, null)
    establishResourceScenarioBaseline(project.id, loaded.revision ?? 0)
    let lastScheduled = { projectId: project.id, scenarios: loaded.scenarios, decisions: loaded.decisions }
    const changed = {
      projectId: project.id,
      scenarios: [{ id: 'scenario-pending', name: 'Pending edit', rates: {}, quotes: {}, escalationPercent: 0, contingencyPercent: 0 }],
      decisions: [],
    }
    assert.equal(isScenarioDocumentUnchanged(loaded, lastScheduled), true)

    const writes = []
    if (!isScenarioDocumentUnchanged(changed, lastScheduled)) {
      lastScheduled = changed
      writes.push(enqueueResourceScenarioDocument(changed, loaded.revision ?? 0))
    }
    const reverted = { projectId: project.id, scenarios: loaded.scenarios, decisions: loaded.decisions }
    assert.equal(isScenarioDocumentUnchanged(reverted, lastScheduled), false)
    lastScheduled = reverted
    writes.push(enqueueResourceScenarioDocument(reverted, loaded.revision ?? 0))

    await Promise.all(writes)
    await flushResourceScenarioDocument(project.id)
    const saved = await database.resourceScenarioDocuments.get(project.id)
    assert.deepEqual(saved.scenarios, loaded.scenarios)
    assert.equal(saved.revision, (loaded.revision ?? 0) + 2)
  } finally {
    database.close()
    await database.delete()
  }
})
