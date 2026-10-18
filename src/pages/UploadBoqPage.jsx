import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, CircleHelp, FileSpreadsheet, Upload } from 'lucide-react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useWorkspaceStore } from '../stores/workspaceStore.js'
import { notify } from '../stores/uiStore.js'
import { projectRoutePath, findProjectByRouteSegment } from '../domain/projectRoutes.js'
import { commitOriginalBoqImport, isProjectPristineForBoqImport } from '../database/boqRepository.js'
import { createId } from '../domain/normalization.js'
import { buildBoqImportPlan } from '../features/upload-boq/boqImportPlan.js'
import { BOQ_COLUMN_FIELDS, columnLetterToNumber, columnNumberToLetter, parseBoqWorkbookForPreview, validateBoqRange } from '../features/upload-boq/boqWorkbookParse.js'
import { getBoqPreviewColumnCount, linkBoqFieldToColumn } from '../features/upload-boq/boqColumnMapping.js'
import { createLatestRequestController } from '../features/upload-boq/latestRequest.js'
import { BoqWorksheetGrid } from '../features/upload-boq/BoqWorksheetGrid.jsx'

function emptyMapping() { return Object.fromEntries(BOQ_COLUMN_FIELDS.map(({ key }) => [key, null])) }

function getCurrentStep({ parsed, previewSheet, headerRow, mappingComplete, mappingConfirmed, plan }) {
  if (!parsed || !previewSheet) return 1
  if (headerRow === null) return 2
  if (!mappingComplete || !mappingConfirmed) return 3
  if (!plan) return 4
  return 4
}

function getValidationBlockReason({ parsed, previewSheet, importAllowed, headerRow, mappingComplete, mappingConfirmed, firstRow, lastRow }) {
  if (!parsed || !previewSheet) return 'Choose a workbook and worksheet to begin.'
  if (parsed.readOnlyReason) return 'This workbook is read-only. You can preview and map it, but cannot validate or import it. Copy the required sheet into a clean workbook to continue.'
  if (!importAllowed) return 'Return to Cost Load and reopen Upload BOQ to verify the empty project and target worksheet.'
  if (headerRow === null) return 'Select the worksheet header row by clicking its Excel row number.'
  if (!mappingComplete) return 'Link both required fields: BOQ Code and BOQ Quantity.'
  if (!mappingConfirmed) return 'Confirm the column links before validating rows.'
  if (!firstRow || !lastRow) return 'Set the first and last data rows.'
  try {
    const range = validateBoqRange(firstRow, lastRow)
    if (range.firstRow <= headerRow) return 'The first data row must come after the selected header row.'
  } catch (cause) { return cause.message }
  return ''
}

const WORKFLOW_STEPS = ['Choose Sheet', 'Select Header', 'Link Columns', 'Validate & Import']
const MAPPING_FIELDS = [...BOQ_COLUMN_FIELDS].sort((left, right) => Number(right.required) - Number(left.required))

export function UploadBoqPage() {
  const { projectRoute } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const [requestController] = useState(createLatestRequestController)
  const [parsed, setParsed] = useState(null)
  const [worksheetIndex, setWorksheetIndex] = useState('')
  const [previewSheet, setPreviewSheet] = useState(null)
  const [headerRow, setHeaderRow] = useState(null)
  const [firstRow, setFirstRow] = useState('')
  const [lastRow, setLastRow] = useState('')
  const [rangeTouched, setRangeTouched] = useState(false)
  const [mapping, setMapping] = useState(emptyMapping)
  const [mappingConfirmed, setMappingConfirmed] = useState(false)
  const [plan, setPlan] = useState(null)
  const [error, setError] = useState('')
  const [mappingError, setMappingError] = useState('')
  const [worksheetError, setWorksheetError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMessage, setLoadingMessage] = useState('')
  const [zoom, setZoom] = useState(1)
  const [mappingExtent, setMappingExtent] = useState('G')
  const [mappingExtentError, setMappingExtentError] = useState('')
  const errorRef = useRef(null)
  const project = useWorkspaceStore((state) => state.project)
  const sheets = useWorkspaceStore((state) => state.sheets)
  const activeSheetId = useWorkspaceStore((state) => state.activeSheetId)
  const expected = location.state?.boqExpected
  const projectMatches = project && (!expected?.projectId || expected.projectId === project.id)
    && (!projectRoute || findProjectByRouteSegment([{ ...project, routeSlug: project.routeSlug }], projectRoute)?.id === project.id)
  const targetSheetId = expected?.sheetId ?? activeSheetId
  const targetSheet = sheets.find((sheet) => sheet.id === targetSheetId)
  const importAllowed = Boolean(parsed?.importable && targetSheet && projectMatches
    && expected?.projectId === project?.id && expected?.sheetId === targetSheet.id
    && expected.projectUpdatedAt !== undefined && expected.sheetUpdatedAt !== undefined
    && isProjectPristineForBoqImport(project, sheets))
  const mappingComplete = Boolean(mapping.boqCode && mapping.boqQty)
  const worksheetNames = useMemo(() => parsed?.worksheets ?? [], [parsed])
  const mappingColumnCount = useMemo(() => {
    let requested = 0
    try { requested = columnLetterToNumber(mappingExtent) } catch { /* Keep the last safe extent while invalid text is being edited. */ }
    return Math.max(getBoqPreviewColumnCount(null, mapping), requested)
  }, [mapping, mappingExtent])
  const currentStep = getCurrentStep({ parsed, previewSheet, headerRow, mappingComplete, mappingConfirmed, plan })
  const validationBlockReason = getValidationBlockReason({ parsed, previewSheet, importAllowed, headerRow, mappingComplete, mappingConfirmed, firstRow, lastRow })

  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])

  useEffect(() => () => requestController.cancel(), [requestController])
  useEffect(() => {
    let alive = true
    async function loadWorksheet() {
      setPreviewSheet(null)
      setWorksheetError('')
      if (!parsed || worksheetIndex === '') { setLoading(false); setLoadingMessage(''); return }
      setLoading(true)
      setLoadingMessage('Loading worksheet…')
      try {
        const next = await parsed.loadPreviewWorksheet(Number(worksheetIndex))
        if (alive) {
          setPreviewSheet(next)
          setHeaderRow(null)
          setFirstRow('')
          setLastRow(String(next.rowCount))
          setRangeTouched(false)
          setMapping(emptyMapping())
          setMappingConfirmed(false)
          setPlan(null)
          setError('')
        }
      } catch (cause) { if (alive) setWorksheetError(cause.message) }
      finally { if (alive) { setLoading(false); setLoadingMessage('') } }
    }
    void loadWorksheet()
    return () => { alive = false }
  }, [parsed, worksheetIndex])

  async function chooseFile(file) {
    setError(''); setMappingError(''); setPlan(null); setParsed(null); setWorksheetIndex(''); setPreviewSheet(null)
    setWorksheetError('')
      setHeaderRow(null); setFirstRow(''); setLastRow(''); setRangeTouched(false); setMapping(emptyMapping()); setMappingConfirmed(false); setMappingExtent('G'); setMappingExtentError('')
    if (!file) { requestController.cancel(); return }
    setLoading(true)
    setLoadingMessage('Reading workbook safely…')
    await requestController.run(
      () => parseBoqWorkbookForPreview(file),
      (result) => { setParsed(result); setLoading(false); setLoadingMessage('') },
      (cause) => { setError(cause.message); setLoading(false); setLoadingMessage('') },
    )
  }

  function invalidatePlan() { setPlan(null); setMappingConfirmed(false); setError('') }

  function changeMapping(column, fieldKey) {
    const result = linkBoqFieldToColumn(mapping, column, fieldKey)
    if (result.conflictField) { setMappingError(result.conflictField); return }
    setMappingError('')
    setMapping(result.mapping)
    invalidatePlan()
  }

  function selectHeaderRow(row) {
    setHeaderRow(row)
    if (!rangeTouched) setFirstRow(String(row + 1))
    invalidatePlan()
  }

  function stageImport() {
    setError(''); setPlan(null)
    try {
      if (!parsed?.importable) throw new Error(parsed?.readOnlyReason || 'This workbook cannot be imported safely.')
      if (!expected || expected.projectId !== project.id || expected.sheetId !== targetSheet.id) throw new Error('Reopen Upload BOQ from Cost Load so the target worksheet can be verified.')
      if (!isProjectPristineForBoqImport(project, sheets)) throw new Error('Upload BOQ is available only for an empty project, and only once.')
      if (headerRow === null) throw new Error('Select the worksheet header row by clicking its Excel row number.')
      if (!mappingComplete) throw new Error('Link both BOQ Code and BOQ Quantity to Excel columns.')
      if (!mappingConfirmed) throw new Error('Confirm the column links before validating rows.')
      const range = validateBoqRange(firstRow, lastRow || previewSheet.rowCount)
      if (range.firstRow <= headerRow) throw new Error('The first data row must be after the selected header row.')
      setPlan(buildBoqImportPlan({ workbook: parsed.workbook, worksheetIndex: Number(worksheetIndex), ...range, columns: mapping, targetSheet }))
    } catch (cause) { setError([cause.message, ...(cause.blockingErrors ?? [])].join('\n')) }
  }

  async function importPlan() {
    if (!plan || busy) return
    setBusy(true); setError('')
    try {
      const state = useWorkspaceStore.getState()
      await state.guardNavigation()
      await state.flushProject(project.id)
      const latest = useWorkspaceStore.getState()
      if (latest.project?.id !== project.id || latest.activeSheetId !== targetSheet.id) throw new Error('The project or target worksheet changed. Return to Cost Load and reopen this page.')
      if (!expected || expected.projectId !== project.id || expected.sheetId !== targetSheet.id) throw new Error('The project or target worksheet could not be verified. Reopen Upload BOQ from Cost Load.')
      if (!isProjectPristineForBoqImport(latest.project, latest.sheets)) throw new Error('Upload BOQ is available only for an empty project, and only once.')
      const workbookId = createId()
      const references = plan.references.map((reference) => ({ ...reference, workbookId }))
      const metadata = {
        projectId: project.id, workbookId, fileName: parsed.fileName, mimeType: parsed.originalBlob.type,
        sheetNames: parsed.worksheets.map((item) => item.name), selectedSheetName: plan.worksheetName,
        selectedSheetIndex: plan.worksheetIndex, firstRow: plan.firstRow, lastRow: plan.lastRow,
        columns: plan.mapping, importedAt: new Date().toISOString(), references,
      }
      await commitOriginalBoqImport({
        projectId: project.id, expectedSheetId: targetSheet.id,
        expectedProjectUpdatedAt: expected.projectUpdatedAt, expectedSheetUpdatedAt: expected.sheetUpdatedAt,
        candidateSheet: plan.candidateSheet, metadata, blob: parsed.originalBlob,
      })
      try { await useWorkspaceStore.getState().load(project.id, true) }
      catch {
        notify('The BOQ import was saved, but the workspace could not refresh. Reopen this project to load the imported items.', 'warning')
        navigate(projectRoutePath(project), { replace: true })
        return
      }
      notify(`Imported ${plan.imported} BOQ items. Original workbook saved offline.`, 'success')
      navigate(projectRoutePath(project), { replace: true })
    } catch (cause) { setError(cause.message) }
    finally { setBusy(false) }
  }

  async function goBack() {
    try { await useWorkspaceStore.getState().guardNavigation(); navigate(projectRoutePath(project), { replace: true }) }
    catch (cause) { setError(cause.message) }
  }

  if (!project || !projectMatches || !targetSheet) return <section className="upload-boq-page"><p role="status">Opening BOQ upload workspace…</p></section>

  return <div className="upload-boq-page">
    <header className="upload-boq-page-header">
      <div className="upload-boq-page-title"><button type="button" className="secondary-button" onClick={() => void goBack()} disabled={busy}><ArrowLeft aria-hidden="true" /> Back to Cost Load</button><div className="upload-boq-title-copy"><p className="eyebrow">ORIGINAL BOQ · {project.name}</p><h1>BOQ Worksheet Preview</h1></div></div>
      <div className="upload-boq-file-control"><label className="secondary-button"><Upload aria-hidden="true" /> {parsed ? 'Replace workbook' : 'Choose workbook'}<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy || loading} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void chooseFile(file) }} /></label>{parsed && <span className="upload-boq-file-name" title={parsed.fileName}>{parsed.fileName}</span>}</div>
    </header>
    <section className="upload-boq-controls" aria-label="Upload and preview steps">
      <ol className="upload-boq-progress" aria-label="BOQ import progress">
        {WORKFLOW_STEPS.map((label, index) => {
          const step = index + 1
          const complete = step === 1 ? Boolean(previewSheet) : step === 2 ? headerRow !== null : step === 3 ? mappingComplete && mappingConfirmed : Boolean(plan)
          return <li key={label} className={`${complete ? 'is-complete' : ''}${!complete && currentStep === step ? ' is-current' : ''}`} aria-current={!complete && currentStep === step ? 'step' : undefined}>
            <span className="upload-boq-progress-marker">{complete ? <Check aria-hidden="true" /> : step}</span><span>{label}</span>
          </li>
        })}
      </ol>
      <div className="upload-boq-toolbar">
        <label className="upload-boq-worksheet-field"><span>Worksheet</span><select name="worksheet" value={worksheetIndex} disabled={!parsed || busy || loading} onChange={(event) => { const selected = worksheetNames.find((item) => item.index === Number(event.target.value)); setWorksheetIndex(event.target.value); setMappingExtent(columnNumberToLetter(Math.max(7, selected?.bounds?.lastColumn ?? 0))); setMappingExtentError(''); setPlan(null); setError(''); setMappingError(''); setWorksheetError('') }}><option value="">Choose a worksheet…</option>{worksheetNames.map((item) => <option value={item.index} key={`${item.index}:${item.name}`}>{item.name}</option>)}</select></label>
        <label><span>First data row</span><input name="firstDataRow" type="number" min="1" inputMode="numeric" autoComplete="off" value={firstRow} disabled={busy || !previewSheet} onChange={(event) => { setFirstRow(event.target.value); setRangeTouched(true); invalidatePlan() }} /></label>
        <label><span>Last data row</span><input name="lastDataRow" type="number" min="1" inputMode="numeric" autoComplete="off" value={lastRow} disabled={busy || !previewSheet} onChange={(event) => { setLastRow(event.target.value); setRangeTouched(true); invalidatePlan() }} /></label>
        <label><span>Show mapping columns through</span><input name="mappingColumnExtent" value={mappingExtent} disabled={busy || !previewSheet} aria-invalid={Boolean(mappingExtentError)} aria-describedby={mappingExtentError ? 'mapping-column-extent-error' : undefined} onChange={(event) => {
          const value = event.target.value.trim().toUpperCase()
          setMappingExtent(value)
          try {
            columnLetterToNumber(value)
            setMappingExtentError('')
          } catch (cause) { setMappingExtentError(cause.message) }
        }} onBlur={() => {
          try { setMappingExtent(columnNumberToLetter(columnLetterToNumber(mappingExtent))); setMappingExtentError('') }
          catch (cause) { setMappingExtentError(cause.message) }
        }} />{mappingExtentError && <small id="mapping-column-extent-error" role="alert">{mappingExtentError}</small>}</label>
        <div className="upload-boq-zoom" role="group" aria-label="Preview zoom"><button type="button" className="secondary-button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 0.7} onClick={() => setZoom((value) => Math.max(0.7, Math.round((value - 0.1) * 10) / 10))}>−</button><span>{Math.round(zoom * 100)}%</span><button type="button" className="secondary-button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 1.5} onClick={() => setZoom((value) => Math.min(1.5, Math.round((value + 0.1) * 10) / 10))}>+</button></div>
      </div>
      {parsed?.readOnlyReason && <aside className="upload-boq-readonly-notice" role="status"><strong>Read-only preview</strong><span>{parsed.readOnlyReason} Viewing and mapping are available; validation, import, and priced export are not.</span></aside>}
    </section>
    <section className="upload-boq-page-body">
      <div className="upload-boq-sheet-panel">
        {loading && <p className="upload-boq-loading" role="status"><span className="upload-boq-spinner" aria-hidden="true" />{loadingMessage || 'Loading…'}</p>}
        {!parsed && !loading && <div className="upload-boq-empty"><FileSpreadsheet aria-hidden="true" /><h2>Start with an original BOQ workbook</h2><p>Choose an .xlsx file to preview its worksheet, select the header row, and map columns.</p><label className="primary-button upload-boq-empty-action"><Upload aria-hidden="true" /> Choose workbook<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void chooseFile(file) }} /></label></div>}
        {parsed && !previewSheet && !loading && !worksheetError && <div className="upload-boq-empty"><FileSpreadsheet aria-hidden="true" /><h2>Choose a worksheet</h2><p>Select a worksheet above to show its read-only preview here.</p></div>}
        {worksheetError && <div className="upload-boq-empty upload-boq-empty-error" role="alert"><CircleHelp aria-hidden="true" /><h2>Could not load this worksheet</h2><p>{worksheetError}</p><p>Choose another worksheet or select the file again.</p></div>}
        {previewSheet && <BoqWorksheetGrid worksheet={previewSheet} mapping={mapping} mappingColumnCount={mappingColumnCount} onMappingChange={changeMapping} headerRow={headerRow} onHeaderRowChange={selectHeaderRow} zoom={zoom} disabled={busy} />}
      </div>
      <aside className="upload-boq-inspector">
        <div className="upload-boq-inspector-heading"><div><p className="eyebrow">SETUP</p><h2>Import setup</h2></div><span className="upload-boq-step-count">Step {Math.min(currentStep, 4)} of 4</span></div>
        <section className="upload-boq-inspector-section" aria-labelledby="upload-boq-header-title">
          <h3 id="upload-boq-header-title">1. Header row</h3>
          <p className="muted-text">Click the row number beside your column headings.</p>
          <p className="upload-boq-selection">{headerRow === null ? 'No header row selected' : `Excel row ${headerRow} selected`}</p>
        </section>
        <section className="upload-boq-inspector-section" aria-labelledby="upload-boq-links-title">
          <h3 id="upload-boq-links-title">2. Link BOQ fields</h3>
          <p className="muted-text">Use the dropdown above each Excel column.</p>
          <ul className="upload-boq-mapping-summary">{MAPPING_FIELDS.map((field) => <li key={field.key} className={mapping[field.key] ? 'is-linked' : ''}><span>{field.label}{field.required && <small>Required</small>}</span><strong>{mapping[field.key] ? `Column ${mapping[field.key]}` : 'Not linked'}</strong></li>)}</ul>
          {mappingError && <p className="form-error upload-boq-error" role="alert">{mappingError}</p>}
        </section>
        {mappingComplete && <button type="button" className={`secondary-button upload-boq-confirm-button${mappingConfirmed ? ' is-confirmed' : ''}`} disabled={busy || !headerRow} onClick={() => { setMappingConfirmed(true); setError(''); setPlan(null) }}>{mappingConfirmed && <Check aria-hidden="true" />}{mappingConfirmed ? 'Column links confirmed' : 'Confirm column links'}</button>}
        {plan && <section className="upload-boq-result" aria-live="polite"><h3>Import preview</h3><div className="upload-boq-result-counts"><span><strong>{plan.examined}</strong> examined</span><span><strong>{plan.imported}</strong> to import</span><span><strong>{plan.skipped}</strong> skipped</span></div><p>Missing code: {plan.reasonCounts.missingCode}; invalid or missing quantity: {plan.reasonCounts.invalidQuantity}.</p><ul>{plan.rows.slice(0, 20).map((row, index) => <li key={row.sourceItemId}>Excel row {plan.references[index].excelRow}: {row.boqCode} · {row.boqQty}</li>)}</ul></section>}
        {error && <p ref={errorRef} className="form-error upload-boq-error" role="alert" tabIndex={-1} style={{ whiteSpace: 'pre-line' }}>{error}</p>}
        {!plan && <div className={`upload-boq-next-step${validationBlockReason ? '' : ' is-ready'}`} role="status">{validationBlockReason || 'Ready to validate the selected data rows.'}</div>}
        <div className="upload-boq-inspector-actions">
          {plan
            ? <button className="primary-button" type="button" disabled={busy} onClick={() => void importPlan()}>{busy ? 'Importing…' : `Import ${plan.imported} items`}</button>
            : <button className="primary-button" type="button" disabled={Boolean(validationBlockReason) || busy || loading} onClick={stageImport}>{busy ? 'Validating…' : 'Validate rows'}</button>}
        </div>
      </aside>
    </section>
    <p className="upload-boq-preview-note">Read-only worksheet preview. Supported cell styles, dimensions, and merged cells are shown where available; images, charts, conditional formatting, and advanced Excel features may differ.</p>
  </div>
}
