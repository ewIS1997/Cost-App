import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Extension } from '@tiptap/core'
import { useEditor, EditorContent } from '@tiptap/react'
import { Document } from '@tiptap/extension-document'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Text } from '@tiptap/extension-text'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { Underline } from '@tiptap/extension-underline'
import { TextStyle } from '@tiptap/extension-text-style'
import { Color } from '@tiptap/extension-color'
import { Highlight } from '@tiptap/extension-highlight'
import { UndoRedo } from '@tiptap/extensions'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Fragment } from '@tiptap/pm/model'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useSmartWriting } from './useSmartWriting.js'
import { getSmartWritingState, resolveSmartWritingKey, insertSmartPhrase } from './smartWritingCore.js'
import { RfiImageBlock, RfiTableBlock, RfiTableRow, RfiTableCell, RfiTextSize, cellBlocksToEditorDocument, editorDocumentToCellBlocks, sanitizePastedHtml, tablePasteFromClipboard } from '../rfi/rfiRichDocument.js'
import { prepareImageAttachment } from '../../domain/imageAttachments.js'
import { createId } from '../../domain/normalization.js'
import { RFI_TEXT_MAX_BYTES_PER_CELL, RFI_IMAGE_WIDTH_MIN, RFI_IMAGE_WIDTH_MAX } from '../../domain/rfiDocument.js'
import { getRfiImage } from '../../database/rfiRepository.js'
import { copyWholeRfiCell, writeRfiCellClipboard } from '../rfi/rfiCellCopy.js'

export function RichSmartEditor({ projectId, label, cell, disabled = false, onChange, onFlush, onPendingOperation, onEscape }) {
  const { phrases, index, candidates } = useSmartWriting()
  const callbacks = useMemo(() => ({}), [])
  const composingRef = useRef(false)
  const imageMenuRef = useRef(null)
  const pendingBlobsRef = useRef([])
  const pendingBlobMapRef = useRef(new Map())
  const removedImagesRef = useRef([])
  const [suggestions, setSuggestions] = useState([])
  const [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [error, setError] = useState('')
  const [composing, setComposing] = useState(false)
  const [imageMenu, setImageMenu] = useState(null)
  const suppressedGhostRef = useRef('')
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const phraseListId = `rfi-phrases-${reactId}`

  const imageCopyCell = (view) => {
    const selected = view.state.selection.node
    if (selected?.type.name === 'rfiImage') return editorDocumentToCellBlocks({ content: [selected.toJSON()] })
    if (!view.state.selection.empty) return null
    const current = editorDocumentToCellBlocks(view.state.doc.toJSON())
    return current.blocks.some((block) => block.type === 'image') ? current : null
  }

  const ghostForState = useCallback((state) => {
    if (!state.selection.empty || state.composing || composingRef.current) return null
    const parent = state.selection.$from.parent
    if (parent.type.name !== 'paragraph') return null
    const text = parent.textContent
    const localOffset = state.selection.$from.parentOffset
    const ghost = getSmartWritingState({ text, selectionStart: localOffset, selectionEnd: localOffset, index, wordIndex: index, wordCandidates: candidates, learnedPhrases: phrases, maxLength: RFI_TEXT_MAX_BYTES_PER_CELL, suppressWhenFollowingText: false }).ghost
    const key = ghost ? `${state.selection.from}:${ghost.prefix.toLocaleLowerCase()}` : ''
    return ghost && key !== suppressedGhostRef.current ? ghost : null
  }, [index, candidates, phrases])

  const GhostDecoration = useMemo(() => Extension.create({
    name: 'rfiGhostText',
    addProseMirrorPlugins() {
      return [new Plugin({
        key: new PluginKey('rfiGhostText'),
        props: { decorations(state) {
          const ghost = callbacks.ghostForState?.(state)
          if (!ghost || !state.selection.empty) return DecorationSet.empty
          const span = document.createElement('span')
          span.className = 'smart-writing-ghost'
          span.setAttribute('aria-hidden', 'true')
          span.textContent = ghost.suffix
          return DecorationSet.create(state.doc, [Decoration.widget(state.selection.from, span, { side: 1, key: `${state.selection.from}:${ghost.suffix}` })])
        } },
      })]
    },
  }), [callbacks])
  const resolveImage = useCallback(async (imageId) => pendingBlobMapRef.current.get(imageId) ?? getRfiImage(imageId, projectId), [projectId])

  const emitChange = useCallback((instance) => {
    const blocks = editorDocumentToCellBlocks(instance.getJSON()).blocks
    const newBlobs = pendingBlobsRef.current.splice(0)
    const removedImageIds = removedImagesRef.current.splice(0)
    onChange(blocks, { newBlobs, removedImageIds })
  }, [onChange])

  const extensions = useMemo(() => [
    Document, Paragraph, Text, Bold, Italic, Underline, TextStyle, Color, Highlight.configure({ multicolor: true }), UndoRedo, RfiTextSize,
    RfiTableBlock, RfiTableRow, RfiTableCell,
    RfiImageBlock.configure({ projectId, resolveImage: (id) => callbacks.resolveImage?.(id), onImageRemoved: (id) => callbacks.onImageRemoved?.(id) }), GhostDecoration,
  ], [projectId, GhostDecoration, callbacks])

  const updateSuggestions = useCallback((instance) => {
    if (instance.isDestroyed || composing || !instance.state.selection.empty) { setSuggestions([]); setActiveSuggestion(-1); return }
    const { $from } = instance.state.selection
    if ($from.parent.type.name !== 'paragraph') { setSuggestions([]); setActiveSuggestion(-1); return }
    const text = $from.parent.textContent, offset = $from.parentOffset
    const state = getSmartWritingState({ text, selectionStart: offset, selectionEnd: offset, index, wordIndex: index, wordCandidates: candidates, learnedPhrases: phrases, maxLength: RFI_TEXT_MAX_BYTES_PER_CELL, suppressWhenFollowingText: false })
    setSuggestions(state.phrases); setActiveSuggestion(-1)
  }, [composing, index, candidates, phrases])

  const editor = useEditor({
    extensions,
    content: cellBlocksToEditorDocument(cell),
    editable: !disabled,
    autofocus: 'end',
    immediatelyRender: false,
    editorProps: {
      attributes: { class: 'rfi-rich-content', role: 'textbox', 'aria-label': label, 'aria-multiline': 'true', spellcheck: 'true' },
      transformPastedHTML: sanitizePastedHtml,
      handlePaste: (_view, event) => {
        try {
          const table = tablePasteFromClipboard(event.clipboardData?.getData('text/html') ?? '', event.clipboardData?.getData('text/plain') ?? '')
          if (table) {
            event.preventDefault()
            _view.dispatch(_view.state.tr.replaceSelectionWith(_view.state.schema.nodeFromJSON(table)).scrollIntoView())
            return true
          }
        } catch (reason) {
          event.preventDefault(); setError(reason.message); return true
        }
        const imageItem = [...(event.clipboardData?.items ?? [])].find((item) => item.kind === 'file' && item.type.startsWith('image/'))
        if (!imageItem) return false
        event.preventDefault()
        const file = imageItem.getAsFile()
        if (file) void callbacks.insertImage(file, _view.state.selection.from).catch(() => {})
        return true
      },
      handleDOMEvents: {
        compositionstart: () => { setComposing(true); setSuggestions([]); setActiveSuggestion(-1); return false },
        compositionend: () => { setComposing(false); return false },
        copy: (view, event) => {
          const withImage = imageCopyCell(view)
          if (withImage) {
            event.preventDefault()
            void writeRfiCellClipboard(withImage, (id) => callbacks.resolveImage(id)).catch((reason) => setError(reason.message))
            return true
          }
          return copyWholeRfiCell(event, editorDocumentToCellBlocks(view.state.doc.toJSON()), view.state.selection.empty)
        },
      },
      handleKeyDown: (view, event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'c') {
          const withImage = imageCopyCell(view)
          if (withImage) {
            event.preventDefault()
            void writeRfiCellClipboard(withImage, (id) => callbacks.resolveImage(id)).catch((reason) => setError(reason.message))
            return true
          }
        }
        if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && view.state.selection.node?.type.name === 'rfiImage') {
          event.preventDefault()
          callbacks.openImageMenu?.(event, view.state.selection.node.attrs.imageId, view.state.selection.from)
          return true
        }
        const currentSuggestions = callbacks.suggestions ?? []
        const currentSelection = callbacks.activeSuggestion ?? -1
        // Phrase navigation is opt-in: normal arrow keys continue moving the
        // caret until the user opens the list with Alt+ArrowDown.
        if (event.altKey && event.key === 'ArrowDown' && currentSuggestions.length && currentSelection < 0) { event.preventDefault(); setActiveSuggestion(0); return true }
        if (currentSelection >= 0 && event.key === 'ArrowDown' && currentSuggestions.length) { event.preventDefault(); setActiveSuggestion((value) => Math.min(currentSuggestions.length - 1, value + 1)); return true }
        if (currentSelection >= 0 && event.key === 'ArrowUp' && currentSuggestions.length) { event.preventDefault(); setActiveSuggestion((value) => Math.max(0, value - 1)); return true }
        const ghost = callbacks.ghostForState(view.state)
        const phraseMenu = currentSuggestions.length > 0
        const action = resolveSmartWritingKey(event, { ghost, phraseMenu, phraseSelection: currentSelection >= 0 })
        if (action === 'save') { event.preventDefault(); void callbacks.flush?.(); return true }
        if (action === 'accept-ghost') {
          event.preventDefault()
          view.dispatch(view.state.tr.insertText(ghost.suffix, view.state.selection.from))
          suppressedGhostRef.current = ''
          setSuggestions([]); setActiveSuggestion(-1)
          return true
        }
        if (action === 'accept-phrase') { event.preventDefault(); callbacks.selectPhrase(currentSelection); return true }
        if (action === 'dismiss-ghost') { event.preventDefault(); suppressedGhostRef.current = `${view.state.selection.from}:${ghost.prefix.toLocaleLowerCase()}`; view.dispatch(view.state.tr.setMeta('addToHistory', false)); return true }
        if (action === 'dismiss-phrase') { event.preventDefault(); setSuggestions([]); setActiveSuggestion(-1); return true }
        if (event.key === 'Escape' && suggestions.length) { event.preventDefault(); setSuggestions([]); setActiveSuggestion(-1); return true }
        if (event.key === 'Escape') { callbacks.onEscape?.(); return true }
        if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && ghost) { event.preventDefault(); view.dispatch(view.state.tr.insertText(ghost.suffix, view.state.selection.from)); suppressedGhostRef.current = ''; return true }
        return false
      },
    },
    onUpdate: ({ editor: instance }) => { callbacks.emitChange(instance); callbacks.updateSuggestions(instance); setError('') },
    onSelectionUpdate: ({ editor: instance }) => callbacks.updateSuggestions(instance),
  }, [])

  useEffect(() => { editor?.setEditable(!disabled) }, [editor, disabled])

  const insertImage = useCallback((file, position = null) => {
    const operation = (async () => {
      try {
      const prepared = await prepareImageAttachment(file)
      if (!editor || editor.isDestroyed) return
      const id = createId()
      const blobRecord = { id, projectId, ...prepared, createdAt: new Date().toISOString() }
      pendingBlobMapRef.current.set(id, blobRecord)
      pendingBlobsRef.current.push(blobRecord)
      const content = { type: 'rfiImage', attrs: { imageId: id, displayWidth: 60, annotations: [] } }
      if (position !== null) editor.chain().focus().insertContentAt(position, content).run()
      else editor.chain().focus().insertContent(content).run()
      setError('')
      } catch (reason) { setError(reason.message); throw reason }
    })()
    callbacks.registerPendingOperation?.(operation)
    return operation
  }, [editor, projectId, callbacks])

  const selectPhrase = useCallback((indexInMenu) => {
    if (!editor || indexInMenu < 0) return
    const selection = editor.state.selection
    if (!selection.empty || selection.$from.parent.type.name !== 'paragraph') return
    const parent = selection.$from.parent, offset = selection.$from.parentOffset
    const range = getSmartWritingState({ text: parent.textContent, selectionStart: offset, selectionEnd: offset, wordIndex: index, wordCandidates: candidates, learnedPhrases: phrases, maxLength: RFI_TEXT_MAX_BYTES_PER_CELL }).phraseRange
    const inserted = insertSmartPhrase(parent.textContent, offset, offset, suggestions[indexInMenu])
    editor.chain().focus().insertContentAt({ from: selection.$from.start() + range.start, to: selection.$from.start() + range.end }, inserted.value.slice(range.start, range.start + suggestions[indexInMenu].length)).run()
    setSuggestions([]); setActiveSuggestion(-1)
  }, [editor, index, candidates, phrases, suggestions])

  const openImageMenu = useCallback((event, imageId, position) => {
    if (disabled) return
    event.preventDefault?.()
    event.stopPropagation?.()
    const fallback = event.currentTarget?.getBoundingClientRect?.()
    const x = Math.max(8, Math.min(event.clientX || fallback?.left || 0, window.innerWidth - 240))
    const y = Math.max(8, Math.min(event.clientY || fallback?.bottom || 0, window.innerHeight - 300))
    setImageMenu({ imageId, position, x, y })
  }, [disabled])

  const updateSelectedImage = (attrs) => {
    if (!editor || !imageMenu) return
    const { state, view } = editor
    const selected = state.selection.node?.type.name === 'rfiImage' && state.selection.node.attrs.imageId === imageMenu.imageId
    let position = selected ? state.selection.from : imageMenu.position
    const image = state.doc.nodeAt(position)
    if (!image || image.type.name !== 'rfiImage' || image.attrs.imageId !== imageMenu.imageId) return
    view.dispatch(state.tr.setNodeMarkup(position, undefined, { ...image.attrs, ...attrs }).scrollIntoView())
  }

  const moveSelectedImage = (direction) => {
    if (!editor || !imageMenu) return
    const { state, view } = editor
    const position = state.selection.node?.type.name === 'rfiImage' && state.selection.node.attrs.imageId === imageMenu.imageId ? state.selection.from : imageMenu.position
    const image = state.doc.nodeAt(position)
    if (!image || image.type.name !== 'rfiImage') return
    const index = state.doc.content.content.findIndex((node) => node === image)
    const adjacentIndex = index + direction
    if (index < 0 || adjacentIndex < 0 || adjacentIndex >= state.doc.childCount) return
    const nodes = state.doc.content.content.slice()
    ;[nodes[index], nodes[adjacentIndex]] = [nodes[adjacentIndex], nodes[index]]
    const transaction = state.tr.replaceWith(0, state.doc.content.size, Fragment.fromArray(nodes))
    view.dispatch(transaction)
  }

  const removeSelectedImage = () => {
    if (!editor || !imageMenu) return
    const { state, view } = editor
    const position = state.selection.node?.type.name === 'rfiImage' && state.selection.node.attrs.imageId === imageMenu.imageId ? state.selection.from : imageMenu.position
    const image = state.doc.nodeAt(position)
    if (image?.type.name !== 'rfiImage') return
    removedImagesRef.current.push(image.attrs.imageId)
    view.dispatch(state.tr.delete(position, position + image.nodeSize).scrollIntoView())
  }

  // Tiptap's ProseMirror plugin and node-view callbacks execute outside React's
  // render cycle; this bridge receives the current callbacks after each commit.
  /* eslint-disable react-hooks/immutability */
  useLayoutEffect(() => {
    Object.assign(callbacks, {
      ghostForState,
      onImageRemoved: (imageId) => { removedImagesRef.current.push(imageId) },
      openImageMenu,
      resolveImage,
      emitChange,
      updateSuggestions,
      insertImage,
      selectPhrase,
      onEscape,
      onFlush,
      registerPendingOperation: onPendingOperation,
      suggestions,
      activeSuggestion,
    })
    callbacks.flush = async () => { emitChange(editor); await onFlush?.() }
    composingRef.current = composing
  }, [callbacks, ghostForState, resolveImage, emitChange, updateSuggestions, insertImage, selectPhrase, openImageMenu, onEscape, onFlush, onPendingOperation, suggestions, activeSuggestion, composing, editor])
  /* eslint-enable react-hooks/immutability */

  useEffect(() => {
    const dom = editor?.view.dom
    if (!dom) return
    dom.setAttribute('aria-autocomplete', suggestions.length ? 'list' : 'none')
    dom.setAttribute('aria-expanded', String(Boolean(suggestions.length)))
    if (suggestions.length) dom.setAttribute('aria-controls', phraseListId)
    else { dom.removeAttribute('aria-controls'); dom.removeAttribute('aria-activedescendant') }
    if (activeSuggestion >= 0 && suggestions.length) dom.setAttribute('aria-activedescendant', `${phraseListId}-option-${activeSuggestion}`)
    else dom.removeAttribute('aria-activedescendant')
  }, [editor, suggestions.length, activeSuggestion, phraseListId])

  useEffect(() => {
    if (imageMenu) imageMenuRef.current?.querySelector('button')?.focus()
  }, [imageMenu])

  if (!editor) return <div className="rfi-editor-loading" role="status">Loading editor…</div>
  return <div className="rfi-rich-editor" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) void Promise.resolve(callbacks.onFlush?.()).catch(() => {}) }}>
    <EditorContent editor={editor} onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} />
    {imageMenu && <div className="rfi-image-context-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) setImageMenu(null) }} onContextMenu={(event) => event.preventDefault()}>
      <div ref={imageMenuRef} className="rfi-image-context-menu" role="menu" aria-label="Arrange image" style={{ left: imageMenu.x, top: imageMenu.y }} onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); setImageMenu(null); editor.view.focus(); return }
        const items = [...event.currentTarget.querySelectorAll('[role="menuitem"]')]
        const activeIndex = items.indexOf(globalThis.document.activeElement)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(activeIndex + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus() }
        if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); items[event.key === 'Home' ? 0 : items.length - 1]?.focus() }
      }}>
        <span className="rfi-image-context-heading">Arrange image</span>
        <div className="rfi-image-context-group" role="group" aria-label="Image alignment">{[['left', 'Align left'], ['center', 'Center'], ['right', 'Align right']].map(([alignment, text]) => <button key={alignment} type="button" role="menuitem" onClick={() => { updateSelectedImage({ alignment }); setImageMenu(null) }}>{text}</button>)}</div>
        <div className="rfi-image-context-group" role="group" aria-label="Image size">{[['Small (25%)', 25], ['Side-by-side (50%)', 50], ['Large (75%)', 75], ['Full width', 100]].map(([name, width]) => <button key={name} type="button" role="menuitem" onClick={() => { updateSelectedImage({ displayWidth: Math.max(RFI_IMAGE_WIDTH_MIN, Math.min(RFI_IMAGE_WIDTH_MAX, width)) }); setImageMenu(null) }}>{name}</button>)}</div>
        <div className="rfi-image-context-group" role="group" aria-label="Image order"><button type="button" role="menuitem" onClick={() => { moveSelectedImage(-1); setImageMenu(null) }}>Move earlier</button><button type="button" role="menuitem" onClick={() => { moveSelectedImage(1); setImageMenu(null) }}>Move later</button></div>
        <button type="button" className="is-danger" role="menuitem" onClick={() => { removeSelectedImage(); setImageMenu(null) }}>Remove image</button>
      </div>
    </div>}
    {suggestions.length > 0 && <ul id={phraseListId} className="rfi-phrase-list" role="listbox" aria-label="Phrase suggestions">{suggestions.map((phrase, itemIndex) => <li key={`${itemIndex}-${phrase}`} id={`${phraseListId}-option-${itemIndex}`} role="option" aria-selected={activeSuggestion === itemIndex}><button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => selectPhrase(itemIndex)}>{phrase}</button></li>)}</ul>}
    {error && <small role="alert" className="rfi-editor-error">{error}</small>}
  </div>
}
