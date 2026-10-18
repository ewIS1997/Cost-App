import { useEffect, useRef, useState } from 'react'
import { getRfiImage } from '../../database/rfiRepository.js'
import { createRevisionCloudPath } from '../../domain/rfiAnnotations.js'
import { RFI_IMAGE_WIDTH_MAX, RFI_IMAGE_WIDTH_MIN } from '../../domain/rfiDocument.js'

export function RfiImage({ projectId, imageId, displayWidth = 60, alignment = 'left', annotations = [], selected = false, loading = 'eager', resolveImage, onLoadState, onResize, onRemove, onContextMenu }) {
  const [source, setSource] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const resizeRef = useRef(null)

  useEffect(() => {
    let active = true, url = ''
    onLoadState?.(imageId, 'loading')
    Promise.resolve(resolveImage ? resolveImage(imageId) : getRfiImage(imageId, projectId)).then((record) => {
      if (!record) throw new Error('This image is unavailable in the current project.')
      url = URL.createObjectURL(record.blob)
      if (active) { setSource({ imageId, url, width: record.width, height: record.height }); setLoadError(null) }
      else URL.revokeObjectURL(url)
    }).catch((reason) => { if (active) { setLoadError({ imageId, message: reason.message }); onLoadState?.(imageId, 'error') } })
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [imageId, projectId, resolveImage, onLoadState])

  const beginResize = (event) => {
    event.preventDefault(); event.stopPropagation()
    const containerWidth = event.currentTarget.closest('.rfi-image-block')?.parentElement?.clientWidth ?? event.currentTarget.closest('.rfi-image')?.parentElement?.clientWidth ?? 1
    resizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: displayWidth, containerWidth: Math.max(containerWidth, 1) }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const resize = (event) => {
    const start = resizeRef.current
    if (!start || event.pointerId !== start.pointerId) return
    const width = Math.round(Math.max(RFI_IMAGE_WIDTH_MIN, Math.min(RFI_IMAGE_WIDTH_MAX, start.startWidth + ((event.clientX - start.startX) / start.containerWidth) * 100)))
    onResize?.(width)
  }
  const finishResize = (event) => {
    if (resizeRef.current?.pointerId === event.pointerId) resizeRef.current = null
  }
  const imageSource = source?.imageId === imageId ? source : null
  const src = imageSource?.url ?? ''
  const error = loadError?.imageId === imageId ? loadError.message : ''
  const alignmentStyle = alignment === 'center' ? { marginLeft: 'auto', marginRight: 'auto' } : alignment === 'right' ? { marginLeft: 'auto', marginRight: '0' } : { marginLeft: '0', marginRight: 'auto' }
  return <figure className={`rfi-image${selected ? ' is-selected' : ''}`} style={{ width: '100%', ...alignmentStyle }} contentEditable={false} onContextMenu={onContextMenu}>
    {src && <div className="rfi-image-stage" onPointerMove={resize} onPointerUp={finishResize} onPointerCancel={finishResize}>
      <img src={src} width={imageSource?.width} height={imageSource?.height} alt="RFI supporting image" draggable="false" loading={loading} onLoad={(event) => { if (event.currentTarget.naturalWidth) { setLoadError(null); onLoadState?.(imageId, 'loaded') } }} onError={() => { setLoadError({ imageId, message: 'This supporting image could not be decoded.' }); onLoadState?.(imageId, 'error') }} />
      {annotations.length > 0 && <svg className="rfi-annotation-overlay" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><defs><marker id="rfi-arrowhead" markerUnits="userSpaceOnUse" markerWidth="0.04" markerHeight="0.04" refX="0.03" refY="0.02" orient="auto"><path d="M0,0 L0.04,0.02 L0,0.04 z" fill="context-stroke" /></marker></defs>{annotations.map((shape) => <AnnotationShape key={shape.id} shape={shape} />)}</svg>}
      {selected && <button type="button" className="rfi-image-resize-handle" aria-label={`Resize image, current width ${displayWidth} percent`} title="Drag image corner to resize" onPointerDown={beginResize} onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
        event.preventDefault(); event.stopPropagation()
        const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -2 : 2
        onResize?.(Math.max(RFI_IMAGE_WIDTH_MIN, Math.min(RFI_IMAGE_WIDTH_MAX, displayWidth + delta)))
      }}>◢</button>}
    </div>}
    {error && <span role="alert" className="rfi-image-error">{error}</span>}
    <figcaption><span>{annotations.length ? `${annotations.length} saved annotation${annotations.length === 1 ? '' : 's'}` : 'Supporting image'}</span>{selected && <button type="button" className="rfi-image-remove" onClick={onRemove}>Remove image</button>}</figcaption>
  </figure>
}

function AnnotationShape({ shape }) {
  const g = shape.geometry, common = { stroke: shape.color, strokeWidth: shape.strokeWidth, fill: shape.type === 'highlight' ? `${shape.color}55` : 'none', vectorEffect: 'non-scaling-stroke' }
  if (shape.type === 'arrow' || shape.type === 'curved-arrow') return shape.type === 'arrow'
    ? <line x1={g.start.x} y1={g.start.y} x2={g.end.x} y2={g.end.y} {...common} markerEnd="url(#rfi-arrowhead)" />
    : <path d={`M ${g.start.x} ${g.start.y} Q ${g.control.x} ${g.control.y} ${g.end.x} ${g.end.y}`} {...common} markerEnd="url(#rfi-arrowhead)" />
  if (shape.type === 'circle') return <ellipse cx={g.x + g.width / 2} cy={g.y + g.height / 2} rx={g.width / 2} ry={g.height / 2} {...common} />
  if (shape.type === 'callout') return <g><line x1={g.anchor.x} y1={g.anchor.y} x2={g.label.x} y2={g.label.y} {...common} /><text x={g.label.x} y={g.label.y} fill={shape.color} fontSize="0.035">{shape.text}</text></g>
  if (shape.type === 'revision-cloud') return <path d={createRevisionCloudPath(g)} {...common} />
  return <rect x={g.x} y={g.y} width={g.width} height={g.height} {...common} />
}
