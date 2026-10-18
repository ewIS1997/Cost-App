import { NodeViewWrapper } from '@tiptap/react'
import { RfiImage } from './RfiImage.jsx'

export function RfiImageNodeView({ node, selected, updateAttributes, deleteNode, extension, editor, getPos }) {
  const openContextMenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    const position = getPos()
    editor.commands.setNodeSelection(position)
    extension.options.openImageMenu?.(event, node.attrs.imageId, position)
  }
  return <NodeViewWrapper as="div" className="rfi-image-block" style={{ width: `${node.attrs.displayWidth}%` }} contentEditable={false} data-drag-handle>
    <RfiImage
      projectId={extension.options.projectId}
      imageId={node.attrs.imageId}
      displayWidth={node.attrs.displayWidth}
      alignment={node.attrs.alignment ?? 'left'}
      annotations={node.attrs.annotations}
      selected={selected}
      resolveImage={extension.options.resolveImage}
      onResize={(displayWidth) => updateAttributes({ displayWidth })}
      onRemove={() => { extension.options.onImageRemoved?.(node.attrs.imageId); deleteNode() }}
      onContextMenu={openContextMenu}
    />
  </NodeViewWrapper>
}
