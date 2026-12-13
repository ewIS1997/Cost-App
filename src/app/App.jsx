import { useEffect, useState } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { AppLayout } from './AppLayout.jsx'
import { ErrorBoundary } from '../components/ErrorBoundary.jsx'
import { ToastRegion } from '../components/ToastRegion.jsx'
import { notify } from '../stores/uiStore.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { CostLoadPage } from '../pages/CostLoadPage.jsx'
import { NewProjectPage } from '../pages/NewProjectPage.jsx'
import { ProjectsPage } from '../pages/ProjectsPage.jsx'
import { ReportsPage } from '../pages/ReportsPage.jsx'
import { SettingsPage } from '../pages/SettingsPage.jsx'
import { SummaryPage } from '../pages/SummaryPage.jsx'
import { ResourcesPage } from '../pages/ResourcesPage.jsx'
import { RfiPage } from '../pages/RfiPage.jsx'
import { UploadBoqPage } from '../pages/UploadBoqPage.jsx'
import { OriginalBoqPage } from '../pages/OriginalBoqPage.jsx'
import { RevisionCenterPage } from '../pages/RevisionCenterPage.jsx'
import { CostSheetPage } from '../pages/CostSheetPage.jsx'
import { listAllProjectsWithSheetCounts, selectProjectRevision } from '../database/repositories.js'
import { canonicalProjectRoutePath, findProjectByRouteSegment, shouldStartProjectCostRevision } from '../domain/projectRoutes.js'
import { ensureLegacyCostBaseline } from '../features/cost-revisions/prepareCostRelease.js'
import { startCostRevision } from '../database/costRevisionRepository.js'

export function App() {
  return (
    <ErrorBoundary><HashRouter>
      <AppLayout>
        <Routes>
          <Route path="/" element={<Navigate to="/projects" replace />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/new" element={<NewProjectPage />} />
          <Route path="/projects/:projectRoute/cost-load" element={<ProjectRoute section="cost-load"><CostLoadPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/upload-boq" element={<ProjectRoute section="upload-boq"><UploadBoqPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/original-boq" element={<ProjectRoute section="original-boq"><OriginalBoqPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/resources" element={<ProjectRoute section="resources"><ResourcesPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/cost-sheet" element={<ProjectRoute section="cost-sheet"><CostSheetPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/summary" element={<ProjectRoute section="summary"><SummaryPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/reports" element={<ProjectRoute section="reports"><ReportsPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/rfi" element={<ProjectRoute section="rfi"><RfiPage /></ProjectRoute>} />
          <Route path="/projects/:projectRoute/revisions" element={<ProjectRoute section="revisions"><RevisionCenterPage /></ProjectRoute>} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/projects" replace state={{ unknownRoute: true }} />} />
        </Routes>
      </AppLayout><ToastRegion />
    </HashRouter></ErrorBoundary>
  )
}

function ProjectRoute({ children, section }) {
  const { projectRoute } = useParams(); const navigate = useNavigate(); const location = useLocation(); const [readyRoute, setReadyRoute] = useState(null); const load = useWorkspaceStore((state) => state.load)
  useEffect(() => {
    let cancelled = false
    const openProject = async () => {
      try {
        const projects = await listAllProjectsWithSheetCounts()
        if (cancelled) return
        const project = findProjectByRouteSegment(projects, projectRoute)
        if (!project) { notify('That project no longer exists.', 'error'); navigate('/projects', { replace: true }); return }
        const canonicalPath = canonicalProjectRoutePath(projects, projectRoute, section)
        if (location.pathname !== canonicalPath) { navigate(`${canonicalPath}${location.search}${location.hash}`, { replace: true }); return }
        // Flush/approve leaving the current workspace before changing the target's
        // legacy cost checkpoint state. A cancelled navigation must not unlock another project.
        await useWorkspaceStore.getState().guardNavigation()
        if (cancelled) return
        await selectProjectRevision(project.revisionFamilyId ?? project.id, project.id)
        if (cancelled) return
        let transitioned = false
        if (shouldStartProjectCostRevision(section, project.costRevisionState)) {
          await startCostRevision(project.id)
          transitioned = true
        }
        if (cancelled) return
        const loaded = await load(project.id, transitioned)
        if (cancelled) return
        if (!loaded) { notify('That project no longer exists.', 'error'); navigate('/projects', { replace: true }) }
        else {
          if (loaded.project.legacyBaselinePending) {
            try { await ensureLegacyCostBaseline(project.id); useWorkspaceStore.getState().clear(); await load(project.id, true) }
            catch (error) { notify(`Could not save the optional legacy cost checkpoint. The project remains editable; reopening it will retry. ${error.message}`, 'warning') }
          }
          if (!cancelled) setReadyRoute(projectRoute)
        }
      } catch (error) {
        if (!cancelled) { notify(`Unable to open project: ${error.message}`, 'error'); navigate('/projects', { replace: true }) }
      }
    }
    openProject()
    return () => { cancelled = true }
  }, [load, navigate, location.hash, location.pathname, location.search, projectRoute, section])
  return readyRoute === projectRoute ? children : <div className="placeholder-panel">Opening project...</div>
}
