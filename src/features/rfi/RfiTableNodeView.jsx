const MIN_TABLE_WIDTH = 40
const MAX_TABLE_WIDTH = 100

export function createRfiTableNodeView({ node, view, getPos }) {
  const dom = document.createElement('div')
  dom.className = 'rfi-table-block'
  const table = document.createElement('table')
  table.className = 'rfi-pasted-table'
  const contentDOM = document.createElement('tbody')
  table.append(contentDOM)
  const handle = document.createElement('button')
  handle.type = 'button'
  handle.className = 'rfi-table-resize-handle'
  handle.textContent = '◢'
  handle.title = 'Drag table corner to resize'
  handle.setAttribute('aria-label', 'Resize pasted table')
  dom.append(table, handle)

  let width = node.attrs.displayWidth ?? MAX_TABLE_WIDTH
  let drag = null
  const paint = (nextWidth) => {
    width = Math.max(MIN_TABLE_WIDTH, Math.min(MAX_TABLE_WIDTH, Math.round(nextWidth)))
    dom.style.width = `${width}%`
    handle.setAttribute('aria-label', `Resize pasted table, current width ${width} percent`)
  }
  const saveWidth = (nextWidth) => {
    if (!view.isDestroyed) view.dispatch(view.state.tr.setNodeMarkup(getPos(), undefined, { ...node.attrs, displayWidth: nextWidth }))
  }
  const pointerDown = (event) => {
    event.preventDefault(); event.stopPropagation()
    const editorWidth = dom.closest('.rfi-rich-content')?.clientWidth ?? 1
    drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: width, editorWidth: Math.max(editorWidth, 1) }
    handle.setPointerCapture(event.pointerId)
  }
  const pointerMove = (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return
    paint(drag.startWidth + (event.clientX - drag.startX) / drag.editorWidth * 100)
  }
  const pointerEnd = (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return
    const nextWidth = width
    drag = null
    saveWidth(nextWidth)
  }
  const keyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    event.preventDefault(); event.stopPropagation()
    const nextWidth = Math.max(MIN_TABLE_WIDTH, Math.min(MAX_TABLE_WIDTH, width + (event.key === 'ArrowRight' ? 2 : -2)))
    paint(nextWidth)
    saveWidth(nextWidth)
  }
  handle.addEventListener('pointerdown', pointerDown)
  dom.addEventListener('pointermove', pointerMove)
  dom.addEventListener('pointerup', pointerEnd)
  dom.addEventListener('pointercancel', pointerEnd)
  handle.addEventListener('keydown', keyDown)
  paint(width)

  return {
    dom,
    contentDOM,
    update(updatedNode) {
      if (updatedNode.type.name !== node.type.name) return false
      node = updatedNode
      paint(node.attrs.displayWidth ?? MAX_TABLE_WIDTH)
      return true
    },
    stopEvent: (event) => event.target === handle,
    destroy() {
      handle.removeEventListener('pointerdown', pointerDown)
      dom.removeEventListener('pointermove', pointerMove)
      dom.removeEventListener('pointerup', pointerEnd)
      dom.removeEventListener('pointercancel', pointerEnd)
      handle.removeEventListener('keydown', keyDown)
    },
  }
}
