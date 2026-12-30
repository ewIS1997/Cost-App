import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { commitRfiDocument, duplicateRfiRow as duplicateRfiRowTransaction, loadRfiDocument, registerRfiFlusher } from '../../database/rfiRepository.js'
import { finishRemarkLearningEvent, settleRfiRemarkLearningEvents, stageRfiRemarkLearningEvent } from '../../database/repositories.js'
import { extractRfiCellPlainText, RFI_CELL_KEYS, getAllRfiRows } from '../../domain/rfiDocument.js'
import { createPendingOperationTracker } from './pendingOperations.js'
import { mergeDuplicatedRfiRow } from './duplicateMerge.js'

const DEBOUNCE_MS = 350

export function useRfiDocument(projectId) {
  const [document, setDocument] = useState(null)
  const [status, setStatus] = useState('Loading')
  const [error, setError] = useState('')
  const [loadedProjectId, setLoadedProjectId] = useState(null)
  const [pendingOperationCount, setPendingOperationCount] = useState(0)
  const [duplicating, setDuplicating] = useState(false)
  const documentRef = useRef(null)
  const persistedDocumentRef = useRef(null)
  const learningBaselineRef = useRef(null)
  const baseRevisionRef = useRef(0)
  const sequenceRef = useRef(0)
  const persistedSequenceRef = useRef(0)
  const timerRef = useRef(null)
  const queueRef = useRef(Promise.resolve())
  const pendingBlobsRef = useRef(new Map())
  const removedImagesRef = useRef(new Set())
  const conflictRef = useRef(false)
  const pendingOperationsRef = useRef(null)
  const duplicationRef = useRef(null)
  if (pendingOperationsRef.current == null) pendingOperationsRef.current = createPendingOperationTracker(setPendingOperationCount)

  useEffect(() => {
    let active = true
    documentRef.current = null; persistedDocumentRef.current = null
    pendingBlobsRef.current.clear(); removedImagesRef.current.clear()
    conflictRef.current = false
    loadRfiDocument(projectId).then((loaded) => {
      if (!active) return
      documentRef.current = loaded; baseRevisionRef.current = loaded.revision
      persistedDocumentRef.current = loaded
      learningBaselineRef.current = loaded
      sequenceRef.current = 0; persistedSequenceRef.current = 0
      setDocument(loaded); setStatus('Saved'); setError(''); setLoadedProjectId(projectId)
    }).catch((reason) => { if (active) { documentRef.current = null; setDocument(null); setError(reason.message); setStatus('Save failed'); setLoadedProjectId(projectId) } })
    return () => { active = false; clearTimeout(timerRef.current) }
  }, [projectId])

  const persist = useCallback((learn = true) => {
    clearTimeout(timerRef.current)
    if (!documentRef.current || conflictRef.current) return queueRef.current
    setStatus('Saving'); setError('')
    const write = async () => {
      // Snapshot only after earlier queued writes have advanced the revision.
      // This also folds in edits made while the preceding commit was in flight.
      const sequence = sequenceRef.current
      const snapshot = structuredClone(documentRef.current)
      snapshot.revision = baseRevisionRef.current
      const newBlobs = [...pendingBlobsRef.current.values()]
      const removedImageIds = [...removedImagesRef.current]
      // Autosave protects the draft after short typing pauses. Only a flush
      // (blur, explicit save or navigation) teaches the completed cell text.
      const alreadySaved = persistedSequenceRef.current === sequence && !newBlobs.length && !removedImageIds.length
      const prior = learningBaselineRef.current
      const learningEvents = []
      const priorRows = new Map(getAllRfiRows(prior).map(row => [row.id, row]))
      const currentRows = getAllRfiRows(snapshot)
      for (const row of currentRows) for (const cellKey of RFI_CELL_KEYS) {
        const oldRow = priorRows.get(row.id)
        const oldText = extractRfiCellPlainText(oldRow?.cells?.[cellKey])
        const text = extractRfiCellPlainText(row.cells[cellKey])
        if (oldText === text) continue
        await settleRfiRemarkLearningEvents({ projectId, rfiRowId: row.id, cellKey, nextText: text })
        if (!learn) continue
        const eventId = await stageRfiRemarkLearningEvent({ projectId, rfiRowId: row.id, cellKey, revision: baseRevisionRef.current + (alreadySaved ? 0 : 1), text })
        if (eventId) learningEvents.push(eventId)
      }
      const currentIds = new Set(currentRows.map(row => row.id))
      for (const oldRow of priorRows.values()) if (!currentIds.has(oldRow.id)) for (const cellKey of RFI_CELL_KEYS) {
        await settleRfiRemarkLearningEvents({ projectId, rfiRowId: oldRow.id, cellKey, nextText: '' })
      }
      const result = alreadySaved ? { document: persistedDocumentRef.current } : await commitRfiDocument({ projectId, expectedRevision: baseRevisionRef.current, document: snapshot, newBlobs, removedImageIds })
      if (result.conflict) {
        conflictRef.current = true
        throw new Error('This RFI document changed in another tab. Reload or reconcile before saving again.')
      }
      baseRevisionRef.current = result.document.revision
      persistedDocumentRef.current = result.document
      if (learn) learningBaselineRef.current = result.document
      persistedSequenceRef.current = Math.max(persistedSequenceRef.current, sequence)
      for (const blob of newBlobs) pendingBlobsRef.current.delete(blob.id)
      for (const id of removedImageIds) removedImagesRef.current.delete(id)
      let learningFailed = false
      for (const eventId of learningEvents) try {
        const learned = await finishRemarkLearningEvent(eventId)
        if (learned.applied) window.dispatchEvent(new Event('smart-writing-history-updated'))
      } catch { learningFailed = true }
      if (sequence === sequenceRef.current) {
        documentRef.current = { ...documentRef.current, revision: result.document.revision, updatedAt: result.document.updatedAt }
        setDocument(documentRef.current); setStatus('Saved'); setError(learningFailed ? 'Saved; Smart Writing history will retry.' : '')
      }
    }
    const attempt = queueRef.current.then(write).catch((reason) => {
      setStatus(conflictRef.current ? 'Conflict' : 'Save failed'); setError(reason.message); throw reason
    })
    // Keep the internal chain settled so a retry can append a new commit.
    queueRef.current = attempt.catch(() => {})
    return attempt
  }, [projectId])

  const update = useCallback((updater, { newBlobs = [], removedImageIds = [], immediate = false } = {}) => {
    if (!documentRef.current) return
    const next = typeof updater === 'function' ? updater(documentRef.current) : updater
    documentRef.current = next
    sequenceRef.current += 1
    for (const blob of newBlobs) pendingBlobsRef.current.set(blob.id, blob)
    for (const id of removedImageIds) removedImagesRef.current.add(id)
    setDocument(next); setStatus('Saving'); setError('')
    clearTimeout(timerRef.current)
    if (immediate) void persist().catch(() => {})
    else timerRef.current = setTimeout(() => { void persist(false).catch(() => {}) }, DEBOUNCE_MS)
  }, [persist])

  const flush = useCallback(async (skipDuplication = false) => {
    clearTimeout(timerRef.current)
    if (!documentRef.current) throw new Error('The RFI document has not loaded yet.')
    if (conflictRef.current) throw new Error('Resolve the RFI conflict before continuing.')
    if (!skipDuplication && duplicationRef.current) await duplicationRef.current
    await pendingOperationsRef.current.waitForIdle()
    if (learningBaselineRef.current === persistedDocumentRef.current && persistedSequenceRef.current === sequenceRef.current && !pendingBlobsRef.current.size && !removedImagesRef.current.size) return documentRef.current
    await persist()
    return documentRef.current
  }, [persist])

  const registerPendingOperation = useCallback((operation) => {
    return pendingOperationsRef.current.register(operation)
  }, [])

  const retry = useCallback(async () => {
    if (conflictRef.current) throw new Error('Reload the document before retrying a conflicting save.')
    await persist()
  }, [persist])

  const currentProjectLoaded = loadedProjectId === projectId
  const currentDocument = currentProjectLoaded ? document : null
  const currentStatus = currentProjectLoaded ? status : 'Loading'
  const currentError = currentProjectLoaded ? error : ''

  useEffect(() => {
    if (!currentDocument) return undefined
    const unregister = useWorkspaceStore.getState().registerNavigationGuard(async () => {
      try { await flush(); return true } catch { return false }
    })
    const unregisterFlusher = registerRfiFlusher(projectId, flush)
    const onPageHide = () => { void flush().catch(() => {}) }
    window.addEventListener('pagehide', onPageHide)
    return () => { unregister(); unregisterFlusher(); window.removeEventListener('pagehide', onPageHide) }
  }, [currentDocument, flush, projectId])

  const reload = useCallback(async () => {
    clearTimeout(timerRef.current)
    const loaded = await loadRfiDocument(projectId)
    documentRef.current = loaded; baseRevisionRef.current = loaded.revision; conflictRef.current = false
    persistedDocumentRef.current = loaded
    learningBaselineRef.current = loaded
    sequenceRef.current = 0; persistedSequenceRef.current = 0
    pendingBlobsRef.current.clear(); removedImagesRef.current.clear()
    setDocument(loaded); setStatus('Saved'); setError('')
  }, [projectId])

  const duplicateRow = useCallback((sheetId, rowId) => {
    if (duplicationRef.current) return duplicationRef.current
    const operation = (async () => {
      await flush(true)
      const current = documentRef.current
      const sequence = sequenceRef.current
      setDuplicating(true)
      setStatus('Duplicating...')
      const result = await duplicateRfiRowTransaction({ projectId, expectedRevision: baseRevisionRef.current, document: current, rowId, sheetId })
      if (result.conflict) {
        conflictRef.current = true; setStatus('Conflict')
        throw new Error('This RFI document changed in another tab. Reload or reconcile before duplicating.')
      }
      baseRevisionRef.current = result.document.revision
      persistedDocumentRef.current = result.document
      learningBaselineRef.current = result.document
      if (sequence !== sequenceRef.current) {
        try { documentRef.current = mergeDuplicatedRfiRow(current, documentRef.current, result.document, sheetId) }
        catch (reason) { conflictRef.current = true; setStatus('Conflict'); setError(reason.message); throw reason }
        setDocument(documentRef.current)
        setStatus('Saving')
        void persist().catch(() => {})
      } else {
        documentRef.current = result.document; sequenceRef.current += 1; persistedSequenceRef.current = sequenceRef.current
        setDocument(result.document); setStatus('Saved'); setError('')
      }
      return documentRef.current
    })()
    duplicationRef.current = operation
    return operation.catch((reason) => {
      if (!conflictRef.current) {
        setStatus(persistedSequenceRef.current === sequenceRef.current ? 'Saved' : 'Save failed')
        setError(reason.message)
      }
      throw reason
    }).finally(() => {
      if (duplicationRef.current === operation) duplicationRef.current = null
      setDuplicating(false)
    })
  }, [flush, persist, projectId])

  return { document: currentDocument, status: currentStatus, error: currentError, update, flush, retry, reload, duplicateRow, registerPendingOperation, hasPendingOperations: pendingOperationCount > 0, duplicating }
}
