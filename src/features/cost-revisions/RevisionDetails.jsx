import { useEffect, useMemo, useState } from 'react'
import { getRowDerivedValues } from '../../domain/calculations.js'
import { getRevisionAsset } from '../../database/costRevisionRepository.js'

export function RevisionDetails({ revision, onDownload }) {
  const snapshot = revision.snapshot
  const summary = revision.summary ?? {}
  const sheets = snapshot.sheets ?? []
  const unassignedItems = snapshot.project?.unassignedItems ?? []
  const attachments = useMemo(() => snapshot.attachments ?? [], [snapshot])
  const [imageUrls, setImageUrls] = useState({})
  const [imageErrors, setImageErrors] = useState({})

  useEffect(() => {
    let active = true
    const urls = {}
    const errors = {}
    async function loadImages() {
      await Promise.all(attachments.map(async (attachment) => {
        try {
          const asset = await getRevisionAsset(revision.id, attachment.assetId)
          if (asset.kind !== 'attachment-image') throw new Error('Saved image asset has an invalid type.')
          urls[attachment.id] = URL.createObjectURL(asset.blob)
        } catch (error) {
          errors[attachment.id] = error.message
        }
      }))
      if (active) { setImageUrls(urls); setImageErrors(errors) }
      else Object.values(urls).forEach(URL.revokeObjectURL)
    }
    void loadImages()
    return () => {
      active = false
      Object.values(urls).forEach(URL.revokeObjectURL)
    }
  }, [revision.id, attachments])

  return <div className="modal-body revision-details">
    <p>Released {new Date(revision.releasedAt).toLocaleString()} · Project total {formatMoney(summary.total)} · {summary.rowCount ?? 0} resource lines</p>
    <h3>Cost breakdown</h3>
    <div className="summary-table-scroll"><table className="summary-table"><thead><tr><th scope="col">Worksheet</th><th scope="col">Lines</th><th scope="col">Calculated total</th></tr></thead><tbody>
      {(summary.sheets ?? []).map((sheet) => <tr key={sheet.id}><th scope="row">{sheet.name}</th><td>{sheet.rowCount}</td><td>{formatMoney(sheet.total)}</td></tr>)}
      {summary.unassigned && <tr><th scope="row">Unassigned</th><td>{summary.unassigned.rowCount}</td><td>{formatMoney(summary.unassigned.total)}</td></tr>}
      <tr><th scope="row">Project total</th><td>{summary.rowCount ?? 0}</td><td>{formatMoney(summary.total)}</td></tr>
    </tbody></table></div>

    <h3>Historical cost rows</h3>
    {sheets.map((sheet) => <section key={sheet.id} className="revision-detail-section"><h4>{sheet.name}</h4><CostRows rows={sheet.data?.rows ?? []} /></section>)}
    {unassignedItems.length > 0 && <section className="revision-detail-section"><h4>Unassigned</h4>{unassignedItems.map((item) => <div key={item.id}><strong>{item.boqCode || 'Uncoded item'}</strong><CostRows rows={item.rows ?? []} /></div>)}</section>}
    {!sheets.some((sheet) => sheet.data?.rows?.length) && !unassignedItems.some((item) => item.rows?.length) && <p>No historical cost rows.</p>}

    <h3>Saved assemblies</h3>
    {snapshot.assemblies?.length ? snapshot.assemblies.map((assembly) => <section key={assembly.id} className="revision-detail-section"><h4>{assembly.name}</h4><p>Source: {assembly.sourceSheetName} / {assembly.sourceBoqCode}</p><CostRows rows={assembly.rows ?? []} /></section>) : <p>No assemblies in this revision.</p>}

    <h3>Historical images</h3>
    {attachments.length ? <div className="revision-image-list">{attachments.map((attachment) => <figure key={attachment.id}>
      <figcaption>{sheetName(sheets, attachment.sheetId)} · BOQ {attachment.boqCode || '—'}</figcaption>
      {imageUrls[attachment.id] ? <img src={imageUrls[attachment.id]} alt={`Revision image for BOQ ${attachment.boqCode || 'item'}`} /> : <p role={imageErrors[attachment.id] ? 'status' : undefined}>{imageErrors[attachment.id] ?? 'Loading saved image…'}</p>}
    </figure>)}</div> : <p>No images in this revision.</p>}

    <h3>BOQ workbooks</h3>
    {snapshot.boqWorkbooks?.length ? snapshot.boqWorkbooks.map(({ metadata, assetId, issuedAssetId }) => <p key={metadata.workbookId}>
      {metadata.fileName} — Original BOQ <button type="button" className="secondary-button" onClick={() => void onDownload(revision, assetId, metadata.fileName, 'original-boq')}>Download original</button>
      {issuedAssetId && <> · Issued priced BOQ <button type="button" className="secondary-button" onClick={() => void onDownload(revision, issuedAssetId, metadata.fileName, 'priced-boq')}>Download priced</button></>}
    </p>) : <p>No original BOQs in this revision.</p>}

    <h3>Issued priced BOQs</h3>
    {revision.artifacts?.length ? revision.artifacts.map((artifact) => <p key={artifact.sheetId}>{artifact.fileName}: {artifact.status}{artifact.assetId ? <> <button type="button" className="secondary-button" onClick={() => void onDownload(revision, artifact.assetId, artifact.fileName, 'priced-boq')}>Download</button></> : ` — ${artifact.reason || 'No issued file was saved.'}`}</p>) : <p>No issued priced BOQs.</p>}
  </div>
}

function CostRows({ rows }) {
  const populated = rows.filter((row) => row.resource || row.boqCode || row.unit
    || [row.cqbi, row.cr, row.rate, row.override, row.boqQty].some((value) => value !== null && value !== undefined))
  if (!populated.length) return <p>No resource rows.</p>
  return <div className="summary-table-scroll"><table className="summary-table"><thead><tr><th scope="col">BOQ code</th><th scope="col">Resource</th><th scope="col">Unit</th><th scope="col">CQBI</th><th scope="col">CR</th><th scope="col">Rate</th><th scope="col">Override</th><th scope="col">Quantity</th><th scope="col">Total</th></tr></thead><tbody>{populated.map((row) => <tr key={row.id}>
    <td>{row.boqCode || '—'}</td><td>{row.resource || '—'}</td><td>{row.unit || '—'}</td><td>{formatMoney(row.cqbi)}</td><td>{formatMoney(row.cr)}</td><td>{formatMoney(row.rate)}</td><td>{formatMoney(row.override)}</td><td>{formatMoney(row.boqQty)}</td><td>{formatMoney(getRowDerivedValues(row).totalCost)}</td>
  </tr>)}</tbody></table></div>
}

function sheetName(sheets, sheetId) {
  return sheets.find((sheet) => sheet.id === sheetId)?.name ?? 'Unknown worksheet'
}

function formatMoney(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
    : '—'
}
