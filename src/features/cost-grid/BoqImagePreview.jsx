import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import Lightbox from 'yet-another-react-lightbox'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import 'yet-another-react-lightbox/styles.css'
import { getImageAttachment } from '../../database/repositories.js'

const PLACEHOLDER_SIZE = 1

function makePlaceholder(label) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600"><rect width="800" height="600" fill="#10171c"/><text x="400" y="300" fill="#ffffff" font-family="sans-serif" font-size="24" text-anchor="middle">${label}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

function makeImageSlide(item, index, src) {
  return {
    src,
    alt: `Detail image ${index + 1} for ${item.boqCode}`,
    width: Number.isFinite(item.width) && item.width > 0 ? item.width : PLACEHOLDER_SIZE,
    height: Number.isFinite(item.height) && item.height > 0 ? item.height : PLACEHOLDER_SIZE,
  }
}

function ZoomControls({ zoomState, isLoaded }) {
  const unavailable = !isLoaded || zoomState.disabled
  const atMinimum = zoomState.zoom <= zoomState.minZoom
  const atMaximum = zoomState.zoom >= zoomState.maxZoom

  return <div className="boq-lightbox-zoom-controls" aria-label="Image zoom controls">
    <button type="button" aria-label="Zoom out" title="Zoom out" disabled={unavailable || atMinimum} onClick={zoomState.zoomOut}><ZoomOut /></button>
    <span aria-live="polite">{Math.round(zoomState.zoom * 100)}%</span>
    <button type="button" aria-label="Zoom in" title="Zoom in" disabled={unavailable || atMaximum} onClick={zoomState.zoomIn}><ZoomIn /></button>
    <button type="button" aria-label="Reset zoom" title="Reset zoom" disabled={unavailable || atMinimum} onClick={() => zoomState.changeZoom(zoomState.minZoom)}><RotateCcw /></button>
  </div>
}

export function BoqImagePreview({ attachment, attachments, onClose, onDeleteRequest }) {
  const orderedAttachments = useMemo(
    () => [...attachments].sort((left, right) => left.position - right.position),
    [attachments],
  )
  const initialIndex = Math.max(0, orderedAttachments.findIndex((item) => item.id === attachment.id))
  const [selection, setSelection] = useState({ attachmentId: attachment.id, index: initialIndex })
  if (selection.attachmentId !== attachment.id) {
    setSelection({ attachmentId: attachment.id, index: initialIndex })
  }
  const activeIndex = selection.index
  const [images, setImages] = useState({})
  const requestedIdsRef = useRef(new Set())
  const objectUrlsRef = useRef(new Set())
  const mountedRef = useRef(false)
  const attachmentIds = orderedAttachments.map((item) => item.id)
  const attachmentSignature = attachmentIds.join('|')

  useEffect(() => {
    mountedRef.current = true
    const objectUrls = objectUrlsRef.current
    const requestedIds = requestedIdsRef.current
    return () => {
      mountedRef.current = false
      objectUrls.forEach((url) => URL.revokeObjectURL(url))
      objectUrls.clear()
      requestedIds.clear()
    }
  }, [])

  const loadAttachment = useCallback((item) => {
    if (requestedIdsRef.current.has(item.id)) return
    requestedIdsRef.current.add(item.id)
    setImages((current) => ({ ...current, [item.id]: { status: 'loading' } }))

    getImageAttachment(item.id).then((record) => {
      if (!record?.blob) {
        if (mountedRef.current) setImages((current) => ({ ...current, [item.id]: { status: 'error' } }))
        return
      }

      const url = URL.createObjectURL(record.blob)
      if (!mountedRef.current) {
        URL.revokeObjectURL(url)
        return
      }
      objectUrlsRef.current.add(url)
      const index = orderedAttachments.findIndex((attachmentItem) => attachmentItem.id === item.id)
      setImages((current) => ({ ...current, [item.id]: {
        status: 'loaded',
        slide: makeImageSlide(item, index, url),
      } }))
    }).catch(() => {
      if (mountedRef.current) setImages((current) => ({ ...current, [item.id]: { status: 'error' } }))
    })
  }, [orderedAttachments])

  useEffect(() => {
    const indices = [activeIndex - 1, activeIndex, activeIndex + 1]
      .filter((index) => index >= 0 && index < orderedAttachments.length)
    indices.forEach((index) => loadAttachment(orderedAttachments[index]))
  }, [activeIndex, attachmentSignature, loadAttachment, orderedAttachments])

  const loadingSlides = useMemo(() => orderedAttachments.map((item, index) => makeImageSlide(
    item,
    index,
    makePlaceholder('Loading image…'),
  )), [orderedAttachments])
  const errorSlides = useMemo(() => orderedAttachments.map((item, index) => makeImageSlide(
    item,
    index,
    makePlaceholder('This image is no longer available.'),
  )), [orderedAttachments])
  const slides = useMemo(() => orderedAttachments.map((item, index) => {
    const image = images[item.id]
    if (image?.status === 'loaded') return image.slide
    if (image?.status === 'error') return errorSlides[index]
    return loadingSlides[index]
  }), [errorSlides, images, loadingSlides, orderedAttachments])

  const activeAttachment = orderedAttachments[activeIndex] ?? attachment
  const handleView = useCallback(({ index }) => {
    setSelection({ attachmentId: attachment.id, index })
  }, [attachment.id])
  const isActiveImageLoaded = images[activeAttachment.id]?.status === 'loaded'

  return <Lightbox
    open
    close={onClose}
    slides={slides}
    index={activeIndex}
    plugins={[Zoom]}
    zoom={{ scrollToZoom: true, maxZoomPixelRatio: 4 }}
    carousel={{ finite: true, preload: 0, imageFit: 'contain' }}
    controller={{ closeOnBackdropClick: false }}
    className="boq-lightbox"
    toolbar={{ buttons: ['zoom', 'close'] }}
    on={{ view: handleView }}
    render={{
      slideHeader: () => <div className="boq-lightbox-title">{activeAttachment.boqCode} · Image {activeIndex + 1} of {orderedAttachments.length}</div>,
      buttonZoom: (zoomState) => <ZoomControls zoomState={zoomState} isLoaded={isActiveImageLoaded} />,
      controls: () => <>
        <footer className="boq-lightbox-actions">
          <button type="button" className="danger-button" onClick={() => onDeleteRequest(activeAttachment)}>Delete image</button>
          <button type="button" className="secondary-button" onClick={onClose}>Close</button>
        </footer>
      </>,
    }}
  />
}
