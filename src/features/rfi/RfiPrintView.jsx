import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RfiBlocksView } from './RfiCell.jsx'
import { collectRfiImageIds } from '../../domain/rfiDocument.js'
import { rfiPrintLayoutKey, sameRfiSnapshot } from './rfiPrintProjection.js'
import { RFI_PRINT_REPLY_RESERVE_PX, buildRfiPrintUnits, flattenPrintUnits, paginateRfiCards, printPageCapacities, rfiPrintPage } from './rfiPrintPagination.js'
import { waitForImageDecode } from './imageReadiness.js'

const EMPTY_IMAGE_STATES = Object.freeze({})

function unitToBlocks(unit) {
  if (unit.kind === 'image') return [unit.block]
  if (unit.kind === 'table') return [{ type: 'table', rows: unit.rows, displayWidth: unit.displayWidth }]
  return [{ type: 'text', richText: unit.doc }]
}

export function RfiPrintView({ project, document, sheetId, sheetName = 'RFI Register', replySpace = 'normal', orientation = 'landscape', onReady }) {
  const [printState, setPrintState] = useState({ document: null, ready: false, imageStates: EMPTY_IMAGE_STATES })
  const [layout, setLayout] = useState({ key: '', pages: null, validated: false })
  const [layoutError, setLayoutError] = useState('')
  const measureRef = useRef(null)
  const titleRef = useRef(null)
  const headingRef = useRef(null)
  const page = rfiPrintPage(orientation)
  const printRows = useMemo(() => buildRfiPrintUnits(document), [document])
  const flat = useMemo(() => flattenPrintUnits(printRows), [printRows])
  const imageIds = useMemo(() => document?.sheets ? collectRfiImageIds(document) : collectRfiImageIds({ sheets: [document] }), [document])
  const imageStates = sameRfiSnapshot(printState.document, document) ? printState.imageStates : EMPTY_IMAGE_STATES
  const signature = imageIds.map((id) => imageStates[id] ?? '').join('|')
  const space = ['compact', 'normal', 'generous'].includes(replySpace) ? replySpace : 'normal'
  const layoutKey = rfiPrintLayoutKey(document, sheetId ?? document?.id, page.orientation, space)
  const pages = layout.key === layoutKey ? layout.pages : null
  const pagesReady = layout.key === layoutKey && layout.validated
  const onImageState = useCallback((imageId, state) => setPrintState((current) => {
    const imageStatesForDocument = sameRfiSnapshot(current.document, document) ? current.imageStates : EMPTY_IMAGE_STATES
    if (imageStatesForDocument[imageId] === state) return current
    return { document, ready: false, imageStates: { ...imageStatesForDocument, [imageId]: state } }
  }), [document])

  useEffect(() => {
    let active = true
    onReady?.(false, document, false, layoutKey)
    if (imageIds.some((id) => imageStates[id] === 'error')) { onReady?.(false, document, true, layoutKey); return () => { active = false } }
    if (imageIds.length && !imageIds.every((id) => imageStates[id] === 'loaded')) { return () => { active = false } }
    const settle = async () => {
      try {
        await globalThis.document.fonts?.ready
        const images = [...globalThis.document.querySelectorAll('.rfi-print-measure img')]
        const results = await Promise.all(images.map((image) => waitForImageDecode(image)))
        if (!active) return
        if (!results.every(Boolean)) { setLayoutError('A referenced RFI image could not be decoded for print.'); onReady?.(false, document, true, layoutKey); return }
        const nodes = measureRef.current?.children ?? []
        const heightsByKey = new Map(flat.map((item, index) => [item.unit.key, nodes[index]?.getBoundingClientRect().height ?? 0]))
        const titleNode = titleRef.current?.firstElementChild
        const titleHeight = titleNode ? titleNode.getBoundingClientRect().height + parseFloat(getComputedStyle(titleNode).marginBottom) : 0
        const capacities = printPageCapacities(page, titleHeight, headingRef.current?.getBoundingClientRect().height ?? 0)
        const cards = paginateRfiCards(printRows, heightsByKey, capacities, RFI_PRINT_REPLY_RESERVE_PX[space])
        setLayoutError('')
        const nextPages = cards.length ? cards : [[]]
        setLayout((current) => current.key === layoutKey && JSON.stringify(current.pages) === JSON.stringify(nextPages) ? current : { key: layoutKey, pages: nextPages, validated: false })
      } catch (reason) {
        if (active) { setLayoutError(reason.message || 'The RFI content could not be paginated for print.'); onReady?.(false, document, true, layoutKey) }
      }
    }
    void settle()
    return () => { active = false }
    // signature carries imageStates values and flat carries printRows units; their identities would retrigger on every load event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, flat, imageIds, signature, onReady, space, page.orientation, layoutKey])

  useEffect(() => {
    if (!pages || layout.key !== layoutKey) return undefined
    let active = true
    onReady?.(false, document, false, layoutKey)
    const check = async () => {
      try {
        await globalThis.document.fonts?.ready
        const images = [...globalThis.document.querySelectorAll('.rfi-print-page img')]
        const results = await Promise.all(images.map((image) => waitForImageDecode(image)))
        if (!active) return
        const allReady = results.every(Boolean)
        if (!allReady) { onReady?.(false, document, true, layoutKey); return }
        const pageElements = [...globalThis.document.querySelectorAll('.rfi-print-page')]
        const overflowPage = pageElements.findIndex((element) => element.getBoundingClientRect().height > page.heightPx - 8 || element.scrollWidth > page.widthPx + 2 || [...element.querySelectorAll('td,th,.rfi-image-block,.rfi-pasted-table')].some((node) => node.scrollWidth > node.clientWidth + 2))
        if (overflowPage >= 0) {
          setLayoutError(`Print page ${overflowPage + 1} exceeds the ${page.orientation} A4 printable area. Reduce an oversized block or choose landscape.`)
          onReady?.(false, document, true, layoutKey)
          return
        }
        setLayout((current) => current.key === layoutKey ? { ...current, validated: true } : current)
        onReady?.(true, document, false, layoutKey)
      } catch {
        if (active) onReady?.(false, document, true, layoutKey)
      }
    }
    void check()
    return () => { active = false }
  }, [pages, document, onReady, page.heightPx, page.widthPx, page.orientation, layout.key, layoutKey])

  const title = <header className="rfi-print-header"><div><p>{project.name} · {sheetName}</p><h2>Request for Information / Technical Inquiry</h2></div><time dateTime={new Date().toISOString()}>{new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(new Date())}</time></header>
  const tableHeading = <table className="rfi-print-table"><colgroup><col className="rfi-print-col-ref" /><col className="rfi-print-col-inquiry" /><col className="rfi-print-col-reply" /></colgroup><thead><tr><th scope="col">Serial</th><th scope="col">{document.headers?.inquiry ?? 'Technical Discrepancy / Inquiry'}</th><th scope="col">{document.headers?.response ?? 'Client Response'}</th></tr></thead></table>

  return <section className={`rfi-print-root rfi-print-${page.orientation} reply-${space}`} data-print-ready={pagesReady} aria-label="RFI printable document">
    <div aria-hidden="true" className="rfi-print-measure" style={{ width: `${page.widthMm}mm` }}>
      <div ref={titleRef}>{title}</div>
      <div ref={headingRef}>{tableHeading}</div>
      <div ref={measureRef}>
      {flat.map((item) => <div key={item.unit.key} className="rfi-print-measure-unit" style={{ width: `calc(${item.column === 'inquiry' ? '58%' : '36%'} - 16px)` }}>
        <RfiBlocksView projectId={project.id} blocks={unitToBlocks(item.unit)} print onImageState={onImageState} />
      </div>)}
      </div>
    </div>
    {(layoutError || imageIds.some((id) => imageStates[id] === 'error') && 'A referenced RFI image could not be loaded.') && <p className="rfi-print-load-error" role="alert">{layoutError || 'A referenced RFI image could not be loaded.'}</p>}
    {(pages ?? []).map((cards, pageIndex) => <div className="rfi-print-page" key={pageIndex}>
      {pageIndex === 0 && title}
      <table className="rfi-print-table">
        <colgroup><col className="rfi-print-col-ref" /><col className="rfi-print-col-inquiry" /><col className="rfi-print-col-reply" /></colgroup>
        <thead><tr><th scope="col">Serial</th><th scope="col">{document.headers?.inquiry ?? 'Technical Discrepancy / Inquiry'}</th><th scope="col">{document.headers?.response ?? 'Client Response'}</th></tr></thead>
        <tbody>{cards.map((card) => <tr key={card.rowId}>
          <th scope="row">{card.serial}{card.continued && <span className="rfi-print-continued"> (cont.)</span>}</th>
          <td><RfiBlocksView projectId={project.id} blocks={card.inquiry.flatMap(unitToBlocks)} print /></td>
          <td className={card.last ? 'rfi-print-reply' : undefined} style={card.last ? { '--rfi-reply-height': `${card.replyReservePx}px` } : undefined}><RfiBlocksView projectId={project.id} blocks={card.response.flatMap(unitToBlocks)} print /></td>
        </tr>)}</tbody>
      </table>
    </div>)}
  </section>
}
