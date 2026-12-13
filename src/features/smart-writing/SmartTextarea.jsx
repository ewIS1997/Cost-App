import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rateSuggestion } from '../../domain/writingPreferences.js'
import { insertOption, writingOptions } from './smartWritingCore.js'
import { useSmartWriting } from './useSmartWriting.js'
import { WritingMenu } from './WritingMenu.jsx'

// A temporary off-screen mirror measures wrapped lines using the editor's font.
function caretRect(field) {
  if (!field) return null
  const rect = field.getBoundingClientRect()
  const style = getComputedStyle(field)
  const mirror = document.createElement('div')
  Object.assign(mirror.style, { position: 'fixed', visibility: 'hidden', top: '0', left: '0', boxSizing: 'border-box', width: `${field.clientWidth}px`, font: style.font, lineHeight: style.lineHeight, padding: style.padding, letterSpacing: style.letterSpacing, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', tabSize: style.tabSize })
  mirror.textContent = field.value.slice(0, field.selectionStart)
  const marker = document.createElement('span')
  marker.textContent = '\u200b'
  mirror.append(marker)
  document.body.append(mirror)
  const point = marker.getBoundingClientRect()
  mirror.remove()
  const left = rect.left + field.clientLeft + point.left - field.scrollLeft
  const top = rect.top + field.clientTop + point.top - field.scrollTop
  const lineStart = rect.left + field.clientLeft + parseFloat(style.paddingLeft)
  const lineEnd = rect.left + field.clientLeft + field.clientWidth - parseFloat(style.paddingRight)
  return { left, top, bottom: top + point.height, font: style.font, lineStart, lineEnd, fieldRect: rect }
}

export function SmartTextarea({ ref, onChange, onBlur, onKeyDown, onSave, value, suggestionLimit, ...props }) {
  const own = useRef(null)
  const field = typeof ref === 'function' ? own : ref ?? own
  const id = useId()
  const { engine } = useSmartWriting()
  const [cursor, setCursor] = useState(null)
  const [active, setActive] = useState(-1)
  const composing = useRef(false)
  const pending = useRef(null)
  const previewRef = useRef(null)
  const maxLength = suggestionLimit ?? props.maxLength
  const { options, ghost } = useMemo(() => cursor && cursor.value === value ? writingOptions(engine, value, cursor.at, { manual: cursor.manual, maxLength }) : { options: [] }, [cursor, value, engine, maxLength])
  const close = () => { setCursor(null); setActive(-1) }
  const update = (el, manual = false) => {
    if (composing.current || el.selectionStart !== el.selectionEnd) return close()
    setActive(-1)
    setCursor({ at: el.selectionStart, value: el.value, manual })
  }
  useLayoutEffect(() => {
    if (pending.current !== null) {
      field.current.setSelectionRange(pending.current, pending.current)
      pending.current = null
    }
  }, [field, value])
  const pick = i => {
    const item = options[i]
    if (!item || field.current.selectionStart !== cursor.at || field.current.selectionEnd !== cursor.at) return close()
    const next = insertOption(value, item)
    rateSuggestion(item.value, true)
    pending.current = next.caret
    close()
    onChange({ target: { value: next.value } })
  }
  const handle = event => {
    if (composing.current || event.nativeEvent.isComposing || event.altKey || event.shiftKey) return
    const modifier = event.ctrlKey || event.metaKey
    if (modifier && event.key === ' ') update(event.currentTarget, true)
    else if (modifier && event.key === 'Enter' && onSave) void onSave()
    else if (!options.length) return
    else if (event.key === 'ArrowDown') setActive(Math.min(options.length - 1, active + 1))
    else if (event.key === 'ArrowUp') setActive(active < 0 ? options.length - 1 : Math.max(0, active - 1))
    else if (!modifier && event.key === 'Enter' && active >= 0) pick(active)
    else if (!modifier && event.key === 'Tab' && (options[active] || (ghost && previewRef.current?.style.visibility === 'visible'))) pick(active < 0 ? 0 : active)
    else if (event.key === 'Escape') { rateSuggestion(options[Math.max(active, 0)]?.value, false); close() }
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  return <>
    <textarea {...props} ref={typeof ref === 'function' ? element => { own.current = element; ref(element) } : field} value={value} autoComplete="off" aria-autocomplete="both" aria-expanded={!!options.length} aria-controls={options.length ? id : undefined} aria-activedescendant={options[active] ? `${id}-option-${active}` : undefined}
      onKeyDownCapture={handle} onKeyDown={onKeyDown}
      onChange={event => { update(event.currentTarget); onChange(event) }}
      onBlur={event => { close(); onBlur?.(event) }}
      onSelect={event => { if (cursor && (event.target.selectionStart !== cursor.at || event.target.selectionEnd !== cursor.at)) close() }}
      onCompositionStart={() => { composing.current = true; close() }}
      onCompositionEnd={event => { composing.current = false; update(event.currentTarget) }} />
    {!!options.length && <WritingMenu id={id} items={options} active={active} onPick={pick} ghost={ghost} previewRef={previewRef} anchor={() => caretRect(field.current)} />}
  </>
}
