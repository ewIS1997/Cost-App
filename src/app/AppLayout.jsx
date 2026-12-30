import { useEffect, useMemo, useRef, useState } from 'react'
import { calculateProjectPricing } from '../domain/resourcePricing.js'
import { PricingContext, moneyText } from '../features/pricing/pricingContext.js'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { readSettings, writeSettings } from '../database/repositories.js'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { notify, useUiStore } from '../stores/uiStore.js'
import { getProjectRouteSlug, projectRoutePath } from '../domain/projectRoutes.js'
import { resolveDarkTheme } from '../domain/theme.js'

const links = [
  ['Projects', '/projects'],
  ['Settings', '/settings'],
]

export function AppLayout({ children }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { project, sheets, saveStatus, retryFailedSaves } = useWorkspaceStore()
  const pricing = useMemo(() => project && calculateProjectPricing(project, sheets), [project, sheets])
  const projectRouteActive = /^\/projects\/[^/]+\/(?:cost-load|upload-boq|original-boq|resources|cost-sheet|summary|reports|rfi|revisions)$/.test(location.pathname)
  const routeProjectSegment = projectRouteActive ? location.pathname.split('/')[2] : null
  const workspaceMatchesRoute = Boolean(project && (routeProjectSegment === project.id || routeProjectSegment === getProjectRouteSlug(project)))
  const preferences=useUiStore((state)=>state.preferences)
  const fontFamily=preferences?.fontFamily??'inter'
  const [settings, setSettings] = useState(null)
  const previousHashRef = useRef(window.location.hash)
  useEffect(() => { previousHashRef.current = window.location.hash }, [location.pathname, location.search, location.hash])
  useEffect(() => { readSettings().then((value)=>{setSettings(value);useUiStore.getState().setPreferences(value)}).catch((error) => notify(`Browser storage is unavailable: ${error.message}`, 'error')) }, [])
  useEffect(()=>{const refresh=()=>readSettings().then((value)=>{setSettings(value);useUiStore.getState().setPreferences(value)}).catch((error)=>notify(`Could not refresh preferences: ${error.message}`,'error'));window.addEventListener('boq-settings-updated',refresh);return()=>window.removeEventListener('boq-settings-updated',refresh)},[])
  useEffect(()=>{document.documentElement.dataset.appFont=fontFamily;return()=>{delete document.documentElement.dataset.appFont}},[fontFamily])
  const [systemDark,setSystemDark]=useState(()=>window.matchMedia?.('(prefers-color-scheme: dark)').matches??false)
  useEffect(()=>{const media=window.matchMedia?.('(prefers-color-scheme: dark)');if(!media)return;const change=(event)=>setSystemDark(event.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change)},[])
  useEffect(() => { if (location.state?.unknownRoute) notify('Unknown route. Showing Projects.', 'warning') }, [location.state])
  useEffect(() => {
    const handler=(event)=>{
      const link=event.target.closest?.('a[href]')
      if(link?.classList.contains('skip-to-content')){event.preventDefault();document.getElementById('main-content')?.focus();return}
      if(!link||link.target||link.hasAttribute('download')||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return
      const url=new URL(link.href,window.location.href)
      if(url.origin!==window.location.origin||url.hash===window.location.hash)return
      event.preventDefault()
      useWorkspaceStore.getState().guardNavigation().then(()=>navigate(url.hash.slice(1)||'/projects')).catch((error)=>notify(error.message,'error'))
     }
      const onHashChange=(event)=>{
        const target=event.newURL?new URL(event.newURL,window.location.href).hash:window.location.hash
        const previous=event.oldURL?new URL(event.oldURL,window.location.href).hash:previousHashRef.current
        if(target===previous)return
        if(!useWorkspaceStore.getState().navigationGuard){previousHashRef.current=target;return}
        // HashRouter also listens to hashchange; resume its navigation only
        // after the active page has committed and flushed its current edit.
        event.stopImmediatePropagation()
        useWorkspaceStore.getState().guardNavigation().then(()=>{
          previousHashRef.current=target
          navigate(target.slice(1)||'/projects',{replace:true})
        }).catch((error)=>{
          previousHashRef.current=previous
          navigate(previous.slice(1)||'/projects',{replace:true})
         notify(error.message,'error')
       })
      }
      document.addEventListener('click',handler,true)
      window.addEventListener('hashchange',onHashChange,true)
      return()=>{document.removeEventListener('click',handler,true);window.removeEventListener('hashchange',onHashChange,true)}
  },[navigate])
  const dismissStorageNotice = async () => { try { const next = { ...settings, storageNoticeDismissed: true }; await writeSettings(next); setSettings(next);useUiStore.getState().setPreferences(next) } catch (error) { notify(`Could not save notice preference: ${error.message}`, 'error') } }
  // Explicit app-wide dark mode must also cover projects that were previously
  // saved in light mode. A project's own dark mode remains available otherwise.
  const warm=preferences?.theme==='warm'
  const neon=preferences?.theme==='neon'
  const dark=resolveDarkTheme(preferences?.theme,project?.darkMode,systemDark)

  return (
    <div className={`app-shell${dark?' theme-dark':''}${warm?' theme-warm':''}${neon?' theme-neon':''} font-${preferences?.fontSize??'default'} density-${preferences?.density??'comfortable'}`} style={{'--app-font-scale':preferences?.fontSize==='small' ? 0.92 : preferences?.fontSize==='large' ? 1.08 : 1}}>
      <a className="skip-to-content" href="#main-content">Skip to main content</a>
      <header className="app-topbar">
        <a className="brand" href="#/projects" aria-label="BOQ Cost Load home">
          <span className="brand-mark">B</span>
          <span>BOQ <strong>Cost Load</strong></span>
        </a>
        <nav aria-label="Main navigation" className="top-nav">
          {links.map(([label, to]) => (
            <NavLink key={to} to={to} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>
              {label}
            </NavLink>
          ))}
        </nav>
        {projectRouteActive && project && <nav aria-label="Project pages" className="top-nav project-nav">
          <NavLink to={projectRoutePath(project, 'cost-load')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>Cost Load</NavLink>
          <NavLink to={projectRoutePath(project, 'resources')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>Resources</NavLink>
          <NavLink to={projectRoutePath(project, 'cost-sheet')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>Cost Sheet</NavLink>
          <NavLink to={projectRoutePath(project, 'reports')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>Reports</NavLink>
          <NavLink to={projectRoutePath(project, 'rfi')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>RFIs</NavLink>
          <NavLink to={projectRoutePath(project, 'revisions')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>Revisions</NavLink>
          {location.pathname.endsWith('/original-boq') && <NavLink to={projectRoutePath(project, 'original-boq')} className={({ isActive }) => isActive ? 'top-nav-link active' : 'top-nav-link'}>Original BOQ</NavLink>}
        </nav>}
        <span className="topbar-label">{workspaceMatchesRoute ? project.name : 'PROJECT WORKSPACE'}</span>
        {projectRouteActive && workspaceMatchesRoute && <span className="current-revision-indicator" role="status">Current Revision: Rev. {project.projectRevisionNumber ?? 0}</span>}
        <span className={`connection-state${saveStatus === 'Save failed' ? ' is-error' : ''}`} role="status" aria-live="polite"><i /> {project ? saveStatus : 'Local workspace'}{project&&saveStatus==='Save failed'&&<button type="button" onClick={()=>retryFailedSaves().catch((error)=>notify(`Retry failed: ${error.message}`,'error'))}>Retry</button>}</span>
        {workspaceMatchesRoute && <div className="project-price" title={pricing.issues.join(' · ')}>
          TOTAL PROJECT PRICE<strong aria-live="polite">{moneyText(pricing.total)}</strong>
        </div>}
      </header>
      <main className="main-area" id="main-content" tabIndex={-1}>
        <section className="page-content"><PricingContext.Provider value={pricing}>{children}</PricingContext.Provider></section>
        {settings && !settings.storageNoticeDismissed && <aside className="storage-notice" role="status"><span>Projects are stored in this browser, not in this HTML file. Keep JSON backups for important estimates.</span><button type="button" onClick={dismissStorageNotice}>Dismiss</button></aside>}
      </main>
    </div>
  )
}
