export const RFI_ANNOTATION_COLORS = Object.freeze(['#d62828', '#f77f00', '#fcbf49', '#2a9d8f', '#277da1', '#6a4c93', '#ffffff', '#111111'])
export const RFI_ANNOTATION_STROKES = Object.freeze([1, 2, 3, 4, 6, 8])
const clamp = (value) => Math.max(0, Math.min(1, Number(value) || 0))

export function toNormalizedPoint(clientX, clientY, bounds) {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) throw new Error('An image surface with measurable dimensions is required.')
  return { x: clamp((clientX - bounds.left) / bounds.width), y: clamp((clientY - bounds.top) / bounds.height) }
}

export function createAnnotation(type, start, end = start, options = {}) {
  const a = { x: clamp(start.x), y: clamp(start.y) }, b = { x: clamp(end.x), y: clamp(end.y) }
  let geometry
  if (type === 'arrow' || type === 'curved-arrow') geometry = { start: a, end: b, ...(type === 'curved-arrow' ? { control: { x: clamp((a.x + b.x) / 2), y: clamp((a.y + b.y) / 2 - 0.12) } } : {}) }
  else if (type === 'revision-cloud' || type === 'rectangle' || type === 'circle' || type === 'highlight') geometry = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }
  else if (type === 'callout') geometry = { anchor: a, label: b }
  else throw new Error('Unsupported RFI annotation type.')
  return { id: options.id ?? globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, type, geometry, color: RFI_ANNOTATION_COLORS.includes(options.color) ? options.color : RFI_ANNOTATION_COLORS[0], strokeWidth: RFI_ANNOTATION_STROKES.includes(options.strokeWidth) ? options.strokeWidth : 2, ...(type === 'callout' ? { text: String(options.text ?? '').slice(0, 240) } : {}) }
}

function mapPoints(value, mapper) {
  if (Array.isArray(value)) return value.map((item) => mapPoints(item, mapper))
  if (value && typeof value === 'object') {
    if (Number.isFinite(value.x) && Number.isFinite(value.y)) return mapper(value)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapPoints(item, mapper)]))
  }
  return value
}

export function moveAnnotation(annotation, deltaX, deltaY) {
  if (['revision-cloud', 'rectangle', 'circle', 'highlight'].includes(annotation.type)) {
    const geometry = annotation.geometry
    return { ...annotation, geometry: { ...geometry, x: Math.max(0, Math.min(1 - geometry.width, geometry.x + deltaX)), y: Math.max(0, Math.min(1 - geometry.height, geometry.y + deltaY)) } }
  }
  return { ...annotation, geometry: mapPoints(annotation.geometry, (point) => ({ x: clamp(point.x + deltaX), y: clamp(point.y + deltaY) })) }
}

export function resizeAnnotation(annotation, scaleX, scaleY, origin = { x: 0, y: 0 }) {
  const sx = Math.max(0.05, Math.min(20, Number(scaleX) || 1)), sy = Math.max(0.05, Math.min(20, Number(scaleY) || 1))
  if (['revision-cloud', 'rectangle', 'circle', 'highlight'].includes(annotation.type)) {
    const geometry = annotation.geometry
    const x = clamp(origin.x + (geometry.x - origin.x) * sx), y = clamp(origin.y + (geometry.y - origin.y) * sy)
    return { ...annotation, geometry: { ...geometry, x, y, width: Math.min(1 - x, clamp(geometry.width * sx)), height: Math.min(1 - y, clamp(geometry.height * sy)) } }
  }
  return { ...annotation, geometry: mapPoints(annotation.geometry, (point) => ({ x: clamp(origin.x + (point.x - origin.x) * sx), y: clamp(origin.y + (point.y - origin.y) * sy) })) }
}

export function nudgeAnnotation(annotation, direction, amount = 0.005) {
  const offsets = { left: [-amount, 0], right: [amount, 0], up: [0, -amount], down: [0, amount] }
  const [x, y] = offsets[direction] ?? [0, 0]
  return moveAnnotation(annotation, x, y)
}

export function deleteAnnotation(annotations, annotationId) { return annotations.filter((annotation) => annotation.id !== annotationId) }

export function createRevisionCloudPath({ x, y, width, height }) {
  const step = Math.max(0.018, Math.min(width, height) / 3)
  const side = (start, end, count, outward) => {
    let path = ''
    for (let index = 0; index < count; index += 1) {
      const from = index / count, to = (index + 1) / count
      const ax = start.x + (end.x - start.x) * from, ay = start.y + (end.y - start.y) * from
      const bx = start.x + (end.x - start.x) * to, by = start.y + (end.y - start.y) * to
      const controlX = clamp((ax + bx) / 2 + outward.x * step / 2), controlY = clamp((ay + by) / 2 + outward.y * step / 2)
      path += ` Q ${controlX} ${controlY} ${bx} ${by}`
    }
    return path
  }
  const horizontal = Math.max(2, Math.ceil(width / step)), vertical = Math.max(2, Math.ceil(height / step))
  return `M ${x} ${y}${side({ x, y }, { x: x + width, y }, horizontal, { x: 0, y: -1 })}${side({ x: x + width, y }, { x: x + width, y: y + height }, vertical, { x: 1, y: 0 })}${side({ x: x + width, y: y + height }, { x, y: y + height }, horizontal, { x: 0, y: 1 })}${side({ x, y: y + height }, { x, y }, vertical, { x: -1, y: 0 })} Z`
}
