import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { liveQuery } from 'dexie'
import { ConfirmDialog } from '../components/Modal.jsx'
import { createNextProjectRevision, deleteProjectRevision, listDeletedProjectRevisions, listProjectRevisionFamily, listProjectRevisionSummaries, restoreDeletedProjectRevision, selectProjectRevision } from '../database/repositories.js'
import { projectRoutePath } from '../domain/projectRoutes.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { deleteRevisionAndRefresh } from '../domain/revisionDeletion.js'
import { formatRevisionMoney, summarizeProjectRevision } from '../domain/projectRevisionSummary.js'

export function RevisionCenterPage() {
  const navigate = useNavigate()
  const project = useWorkspaceStore((state) => state.project)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const preferences = useUiStore((state) => state.preferences)
  const [revisions, setRevisions] = useState([])
  const [deletedRevisions, setDeletedRevisions] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadedFamilyId, setLoadedFamilyId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)
  const familyId = familyIdFor(project)

  const refresh = useCallback(async (liveProjectId = project?.id, requestedFamilyId = familyIdFor(project)) => {
    if (!liveProjectId || !requestedFamilyId) return
    const [live, deleted] = await Promise.all([listProjectRevisionSummaries(liveProjectId), listDeletedProjectRevisions(requestedFamilyId)])
    setRevisions(live)
    setDeletedRevisions(deleted)
  }, [project])

  useEffect(() => {
    let active = true
    if (!project || !familyId) return () => { active = false }
    const projectId = project.id
    const subscription = liveQuery(() => Promise.all([
      listProjectRevisionSummaries(projectId),
      listDeletedProjectRevisions(familyId),
    ])).subscribe({
      next: ([items, deleted]) => {
        if (!active) return
        setRevisions(items)
        setDeletedRevisions(deleted)
        setLoadedFamilyId(familyId)
        setError('')
        setLoading(false)
      },
      error: (cause) => {
        if (!active) return
        setError(cause.message)
        setLoading(false)
      },
    })
    return () => { active = false; subscription.unsubscribe() }
  }, [project, familyId])

  if (!project) return <div className="placeholder-panel">Loading project…</div>
  const familyName = revisions[0]?.familyName ?? project.name
  let currentSummary = null
  let currentSummaryError = ''
  try { currentSummary = summarizeProjectRevision(project, sheets) }
  catch (cause) { currentSummaryError = cause.message }
  const displayRevisions = revisions.map((revision) => revision.id === project.id && currentSummary
    ? { ...revision, summary: currentSummary }
    : revision)

  const createRevision = async () => {
    setBusy(true); setError('')
    try {
      await useWorkspaceStore.getState().guardNavigation()
      await useWorkspaceStore.getState().flushProject(project.id)
      const created = await createNextProjectRevision(project.id)
      useWorkspaceStore.getState().clear()
      await useWorkspaceStore.getState().load(created.project.id, true)
      await refresh(created.project.id, created.project.revisionFamilyId ?? created.project.id)
      navigate(projectRoutePath(created.project, 'revisions'))
      notify(`Revision ${created.project.projectRevisionNumber} created.`, 'success')
    } catch (cause) { setError(cause.message) }
    finally { setBusy(false) }
  }

  const switchRevision = async (revision) => {
    if (revision.id === project.id || busy) return
    setBusy(true); setError('')
    try {
      await useWorkspaceStore.getState().guardNavigation()
      await selectProjectRevision(familyId, revision.id)
      useWorkspaceStore.getState().clear()
      await useWorkspaceStore.getState().load(revision.id, true)
      navigate(projectRoutePath(revision, 'revisions'))
      await refresh(revision.id, familyId)
    } catch (cause) { setError(cause.message) }
    finally { setBusy(false) }
  }

  const removeRevision = async () => {
    if (!deleteTarget || busy) return
    setBusy(true); setError('')
    const deletedCurrent = deleteTarget.id === project.id
    let result
    try {
      await useWorkspaceStore.getState().guardNavigation()
      result = await deleteProjectRevision(familyId, deleteTarget.id)
      setDeleteTarget(null)
    } catch (cause) {
      setError(cause.message)
      setBusy(false)
      return
    }
    const outcome = await deleteRevisionAndRefresh(async () => result, async () => {
      let liveProjectId = project.id
      if (deletedCurrent) {
        useWorkspaceStore.getState().clear()
        await useWorkspaceStore.getState().load(result.nextRevisionId, true)
        liveProjectId = result.nextRevisionId
        const next = (await listProjectRevisionFamily(result.nextRevisionId)).find((item) => item.id === result.nextRevisionId)
        if (!next) throw new Error('The surviving revision could not be found.')
        navigate(projectRoutePath(next, 'revisions'), { replace: true })
      }
      await refresh(liveProjectId, familyId)
    })
    if (outcome.refreshError) setError(`Revision deleted, but this page could not refresh: ${outcome.refreshError.message}. Reload to continue.`)
    else notify(`Revision ${deleteTarget.projectRevisionNumber} deleted. Restore it under Deleted revisions.`, 'success')
    setBusy(false)
  }

  const restoreRevision = async (deleted) => {
    if (busy) return
    setBusy(true); setError('')
    try {
      await useWorkspaceStore.getState().guardNavigation()
      const result = await restoreDeletedProjectRevision(familyId, deleted.revisionId)
      await refresh(result.project.id, familyId)
      if (result.selected) {
        useWorkspaceStore.getState().clear()
        await useWorkspaceStore.getState().load(result.project.id, true)
        navigate(projectRoutePath(result.project, 'revisions'), { replace: true })
      }
      notify(`Revision ${deleted.revisionNumber} restored.`, 'success')
    } catch (cause) { setError(cause.message) }
    finally { setBusy(false) }
  }

  const onlyRevision = revisions.length === 1
  return <div className="page-wrap revision-center">
    <header className="page-heading revision-heading"><div><p className="eyebrow">PROJECT HISTORY</p><h1>Revisions</h1><p className="subtitle">{familyName} · Independent project copies with their own costs and pricing.</p></div>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void createRevision()}>{busy ? 'Working…' : 'Create New Revision'}</button>
    </header>
    {error && <p className="form-error" role="alert">{error}</p>}
    {currentSummaryError && <p className="form-error" role="alert">Could not calculate the current revision summary: {currentSummaryError}</p>}
    <section className="revision-list" aria-label="Project revisions"><div className="revision-section-heading"><h2>Revision history</h2><span>{displayRevisions.length} {displayRevisions.length === 1 ? 'revision' : 'revisions'}</span></div>
      {(loading || loadedFamilyId !== familyId) && <p className="revision-empty" role="status">Loading revision history…</p>}
      {!loading && loadedFamilyId === familyId && displayRevisions.length === 0 && <p className="revision-empty">No revisions found.</p>}
      {displayRevisions.map((revision) => <article className={`revision-card${revision.id === project.id ? ' is-current' : ''}`} key={revision.id}>
        <div className="revision-card-main">
          <div className="revision-card-heading"><div><h3>Revision {revision.projectRevisionNumber ?? 0}</h3><p>{revision.id === project.id ? 'You are currently working on this revision.' : 'Select this revision to work on it.'}</p></div>
            {revision.id === project.id && <span className="revision-badge">Current</span>}
          </div>
          {revision.summary && <div className="revision-metrics" aria-label={`Summary for revision ${revision.projectRevisionNumber ?? 0}`}>
            <div><span>Total Cost</span><strong>{formatRevisionMoney(revision.summary.totalCost, preferences)}</strong></div>
            <div><span>Indicative Selling Price</span><strong>{formatRevisionMoney(revision.summary.totalPrice, preferences)}</strong></div>
            <div><span>Total BoQ Items</span><strong>{revision.summary.boqItemCount.toLocaleString()}</strong></div>
          </div>}
          <p className="revision-price-note">Indicative estimate: calculated cost divided by this revision’s Cost Share, rounded once. It may differ from the downloadable priced BOQ, which rounds each imported item’s unit price before multiplying by quantity. Use the priced BOQ for its issued amounts.</p>
          {onlyRevision && <p className="revision-last-note">The last revision cannot be deleted here. Use Delete project on the Projects page to remove the entire project.</p>}
        </div>
        <div className="revision-card-actions">
          {revision.id !== project.id && <button type="button" className="secondary-button" disabled={busy} onClick={() => void switchRevision(revision)}>Select Revision</button>}
          <button type="button" className="danger-button" disabled={busy || onlyRevision} onClick={() => setDeleteTarget(revision)}>Delete</button>
        </div>
      </article>)}
    </section>
    <section className="revision-list revision-deleted-list" aria-label="Deleted revisions"><div className="revision-section-heading"><h2>Deleted revisions</h2></div>
      {!loading && loadedFamilyId === familyId && !deletedRevisions.length && <p className="revision-empty">No deleted revisions to restore.</p>}
      {deletedRevisions.map((deleted) => <article className="revision-card" key={deleted.revisionId}>
        <div><h3>Revision {deleted.revisionNumber}</h3><p>Deleted {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(deleted.deletedAt))}</p></div>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void restoreRevision(deleted)}>Restore</button>
      </article>)}
    </section>
    {deleteTarget && <ConfirmDialog title={`Delete Revision ${deleteTarget.projectRevisionNumber ?? 0}?`} danger confirmLabel="Delete" onClose={() => !busy && setDeleteTarget(null)} onConfirm={() => void removeRevision()}>
      <p>Revision {deleteTarget.projectRevisionNumber ?? 0} will be moved to Deleted revisions, where it can be restored. Other revisions will remain and will not be renumbered.</p>
    </ConfirmDialog>}
  </div>
}

function familyIdFor(project) { return project ? project.revisionFamilyId ?? project.id : null }
