import { createAsyncWriteQueue } from '../domain/asyncWriteQueue.js'

// A coordinator owns pending snapshots per sheet and serialized writes per project.
// Repository transaction callbacks are injected to keep the database facade acyclic.
export function createSaveCoordinator(saveSheetAndProjectTimestamp, saveSheetsAndProjectTimestamp, combineDeletionIntents) {
  const pending = new Map()
  const pendingGroups = new Map()
  const projectWriteQueues = new Map()
  const status = (entry, value, error) => entry.listeners.forEach((listener) => listener(value, error))
  const getEntry = (sheetId) => {
    if (!pending.has(sheetId)) pending.set(sheetId, { listeners: new Set(), latest: null, active: null, timer: null, dirty: false })
    return pending.get(sheetId)
  }
  const groupForSheet = (sheetId) => [...pendingGroups.values()].find((group) => group.sheetIds.has(sheetId))
  const groupStatus = (group, value, error) => {
    for (const id of group.sheetIds) status(getEntry(id), value, error)
  }

  function enqueueProjectWrite(projectId, write) {
    const queue = projectWriteQueues.get(projectId) ?? createAsyncWriteQueue()
    projectWriteQueues.set(projectId, queue)
    return queue.enqueue(write)
  }

  async function persistLatest(entry) {
    if (entry.active) return entry.active
    entry.active = (async () => {
      while (entry.latest) {
        const pendingSnapshot = entry.latest
        entry.latest = null
        status(entry, 'Saving...')
        try {
          await enqueueProjectWrite(pendingSnapshot.sheet.projectId, () => saveSheetAndProjectTimestamp(pendingSnapshot.sheet, undefined, pendingSnapshot.intent))
          entry.dirty = Boolean(entry.latest)
          if (!entry.dirty && !groupForSheet(pendingSnapshot.sheet.id)) status(entry, 'Saved')
        } catch (error) {
          if (!entry.latest) entry.latest = pendingSnapshot
          else if (entry.latest.intent && pendingSnapshot.intent) entry.latest.intent = combineDeletionIntents(pendingSnapshot.intent, entry.latest.intent)
          else if (!entry.latest.intent) entry.latest.intent = pendingSnapshot.intent
          entry.dirty = true
          status(entry, 'Save failed', error)
          throw error
        }
      }
    })().finally(() => { entry.active = null })
    return entry.active
  }

  async function flushIndividuals(projectId) {
    while (true) {
      const entries = [...pending.values()].filter((entry) => entry.projectId === projectId && (entry.dirty || entry.active))
      await Promise.all(entries.map((entry) => {
        clearTimeout(entry.timer)
        return persistLatest(entry)
      }))
      if (![...pending.values()].some((entry) => entry.projectId === projectId && (entry.dirty || entry.active))) return
    }
  }

  function latestGroupSheets(group) {
    const snapshots = new Map(group.snapshots)
    const resolved = new Map()
    for (const [id, supplier] of group.suppliers) {
      if (!resolved.has(supplier)) resolved.set(supplier, supplier())
      const sheet = resolved.get(supplier)?.find((item) => item.id === id)
      if (!sheet) throw new Error('A worksheet in the grouped save is no longer available.')
      snapshots.set(id, sheet)
    }
    for (const [id, sheet] of group.overrides) snapshots.set(id, sheet)
    return [...group.sheetIds].map((id) => {
      const sheet = snapshots.get(id)
      if (!sheet || sheet.projectId !== group.projectId) throw new Error('A worksheet in the grouped save is no longer available.')
      return structuredClone(sheet)
    })
  }

  function persistGroup(group) {
    clearTimeout(group.timer)
    if (group.active) return group.active
    group.active = (async () => {
      try {
        await flushIndividuals(group.projectId)
        while (true) {
          const version = group.version
          const sheets = latestGroupSheets(group)
          groupStatus(group, 'Saving...')
          await enqueueProjectWrite(group.projectId, () => saveSheetsAndProjectTimestamp(sheets, undefined, group.intents))
          if (version !== group.version) continue
          clearTimeout(group.timer)
          pendingGroups.delete(group.projectId)
          for (const id of group.sheetIds) {
            const entry = getEntry(id)
            entry.dirty = false
            status(entry, 'Saved')
          }
          return
        }
      } catch (error) {
        groupStatus(group, 'Save failed', error)
        throw error
      }
    })().finally(() => { group.active = null })
    return group.active
  }

  return {
    subscribe(sheetId, callback) {
      const entry = getEntry(sheetId)
      entry.listeners.add(callback)
      return () => entry.listeners.delete(callback)
    },
    schedule(sheet, intent) {
      const group = groupForSheet(sheet.id)
      if (group) {
        group.overrides.set(sheet.id, structuredClone(sheet))
        if (intent) group.intents.set(sheet.id, group.intents.has(sheet.id) ? combineDeletionIntents(group.intents.get(sheet.id), intent) : intent)
        group.version++
        clearTimeout(group.timer)
        group.timer = setTimeout(() => persistGroup(group).catch(() => {}), 500)
        return
      }
      const entry = getEntry(sheet.id)
      entry.projectId = sheet.projectId
      entry.latest = { sheet: structuredClone(sheet), intent: intent && entry.latest?.intent ? combineDeletionIntents(entry.latest.intent, intent) : intent ?? entry.latest?.intent }
      entry.dirty = true
      clearTimeout(entry.timer)
      entry.timer = setTimeout(() => persistLatest(entry).catch(() => {}), 500)
    },
    async saveNow(sheet, intent) {
      const group = groupForSheet(sheet.id)
      if (group) {
        group.overrides.set(sheet.id, structuredClone(sheet))
        if (intent) group.intents.set(sheet.id, group.intents.has(sheet.id) ? combineDeletionIntents(group.intents.get(sheet.id), intent) : intent)
        group.version++
        return persistGroup(group)
      }
      const entry = getEntry(sheet.id)
      entry.projectId = sheet.projectId
      entry.latest = { sheet: structuredClone(sheet), intent: intent && entry.latest?.intent ? combineDeletionIntents(entry.latest.intent, intent) : intent ?? entry.latest?.intent }
      entry.dirty = true
      clearTimeout(entry.timer)
      return persistLatest(entry)
    },
    async saveGroup(sheetsOrSupplier) {
      const initial = typeof sheetsOrSupplier === 'function' ? sheetsOrSupplier() : sheetsOrSupplier
      const projectId = initial[0]?.projectId
      if (!projectId) return
      if (initial.some((sheet) => sheet.projectId !== projectId) || new Set(initial.map((sheet) => sheet.id)).size !== initial.length) {
        throw new Error('A grouped save requires distinct worksheets in one project.')
      }
      const group = pendingGroups.get(projectId) ?? { projectId, sheetIds: new Set(), suppliers: new Map(), snapshots: new Map(), overrides: new Map(), intents: new Map(), version: 0, active: null, timer: null }
      for (const sheet of initial) {
        group.sheetIds.add(sheet.id)
        group.snapshots.set(sheet.id, structuredClone(sheet))
        group.overrides.delete(sheet.id)
        if (typeof sheetsOrSupplier === 'function') group.suppliers.set(sheet.id, sheetsOrSupplier)
        else group.suppliers.delete(sheet.id)
      }
      group.version++
      pendingGroups.set(projectId, group)
      return persistGroup(group)
    },
    async retry(sheetId) {
      const group = groupForSheet(sheetId)
      if (group) return persistGroup(group)
      const entry = pending.get(sheetId)
      if (!entry?.latest) return
      return persistLatest(entry)
    },
    async flushProject(projectId) {
      while (true) {
        await flushIndividuals(projectId)
        const group = pendingGroups.get(projectId)
        if (group) await persistGroup(group)
        const queued = projectWriteQueues.get(projectId)
        if (queued) await queued.idle()
        if (!pendingGroups.has(projectId) && ![...pending.values()].some((entry) => entry.projectId === projectId && (entry.dirty || entry.active))) return
      }
    },
    async flushAll() {
      const projects = new Set([...pending.values()].filter((entry) => entry.dirty || entry.active).map((entry) => entry.projectId))
      for (const projectId of pendingGroups.keys()) projects.add(projectId)
      await Promise.all([...projects].map((projectId) => this.flushProject(projectId)))
    },
  }
}
