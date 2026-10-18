import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Tribute from 'tributejs'
import { resolveSmartWritingKey } from '../smart-writing/smartWritingCore.js'

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])

/** Tribute renders the existing complete-phrase suggestions; phrase ranking stays in remarkSuggestions.js. */
export function usePhraseDropdown({ textareaRef, menuContainerRef, menuId, getPhraseState, getGhost, acceptGhost, acceptPhrase, dismissGhost, save }) {
  const callbacksRef = useRef(null)
  const tributeRef = useRef(null)
  const phraseSelectionRef = useRef(false)
  const phraseQueryRef = useRef(null)
  const skipTributeKeyupRef = useRef(null)
  const [isActive, setIsActive] = useState(false)
  useLayoutEffect(() => {
    callbacksRef.current = { getPhraseState, getGhost, acceptGhost, acceptPhrase, dismissGhost, save }
  }, [getPhraseState, getGhost, acceptGhost, acceptPhrase, dismissGhost, save])

  const keepTabInsideDialog = (textarea, event) => {
    const dialog = textarea.closest('[role="dialog"][aria-modal="true"]')
    if (!dialog) return
    const focusable = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((item) => !item.disabled && item.getClientRects().length > 0 && getComputedStyle(item).visibility !== 'hidden')
    if (!focusable.length) { event.preventDefault(); return }
    if (event.shiftKey && document.activeElement === focusable[0]) {
      event.preventDefault()
      focusable.at(-1).focus()
    } else if (!event.shiftKey && document.activeElement === focusable.at(-1)) {
      event.preventDefault()
      focusable[0].focus()
    }
  }

  useEffect(() => {
    const textarea = textareaRef.current
    const menuContainer = menuContainerRef.current
    if (!textarea || !menuContainer) return undefined

    const handleGhostKeys = (event) => {
      const callbacks = callbacksRef.current
      const ghost = callbacks?.getGhost()
      const phraseMenu = Boolean(tributeRef.current?.isActive)
      const action = resolveSmartWritingKey(event, { ghost: Boolean(ghost), phraseMenu, phraseSelection: phraseSelectionRef.current })

      if (phraseMenu && !event.ctrlKey && !event.metaKey && !event.altKey && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        phraseSelectionRef.current = true
        return
      }
      if (phraseMenu && !['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(event.key)) phraseSelectionRef.current = false

      if (action === 'save') {
        event.preventDefault()
        event.stopImmediatePropagation()
        callbacks?.save()
      } else if (action === 'accept-ghost') {
        event.preventDefault()
        event.stopImmediatePropagation()
        skipTributeKeyupRef.current = event.key
        callbacks?.acceptGhost(ghost)
        tributeRef.current?.hideMenu()
        phraseSelectionRef.current = false
      } else if (action === 'dismiss-ghost') {
        event.preventDefault()
        event.stopImmediatePropagation()
        callbacks?.dismissGhost(ghost)
      } else if (action === 'dismiss-ghost-space') {
        callbacks?.dismissGhost(ghost)
      } else if (action === 'native-enter' && phraseMenu) {
        // Let the textarea perform its newline default; bypass Tribute's
        // automatically-selected first result.
        event.stopImmediatePropagation()
        skipTributeKeyupRef.current = event.key
        tributeRef.current?.hideMenu()
        phraseSelectionRef.current = false
      } else if (action === 'native-tab' && phraseMenu) {
        // Let normal focus movement occur, but do not let Tribute accept a
        // phrase the user did not explicitly navigate to.
        event.stopImmediatePropagation()
        keepTabInsideDialog(textarea, event)
      }
    }
    const skipHandledKeyup = (event) => {
      if (skipTributeKeyupRef.current !== event.key) return
      skipTributeKeyupRef.current = null
      event.stopImmediatePropagation()
    }
    const clearExplicitPhraseSelection = () => { phraseSelectionRef.current = false }
    textarea.addEventListener('keydown', handleGhostKeys, true)
    textarea.addEventListener('keyup', skipHandledKeyup, true)
    textarea.addEventListener('click', clearExplicitPhraseSelection)
    textarea.addEventListener('select', clearExplicitPhraseSelection)

    const tribute = new Tribute({
      autocompleteMode: true,
      replaceTextSuffix: '',
      selectClass: 'is-active',
      containerClass: 'remark-tribute-menu',
      menuContainer,
      menuItemLimit: 6,
      menuShowMinLength: 1,
      searchOpts: { skip: true },
      noMatchTemplate: () => '',
      lookup: 'value',
      fillAttr: 'value',
      menuItemTemplate: (item) => escapeHtml(item.original.value),
      selectTemplate: (item) => {
        const phrase = item?.original?.value
        if (phrase) callbacksRef.current?.acceptPhrase(phrase)
        // The controlled React editor performs the range-aware insertion.
        return null
      },
      values: (_query, callback) => {
        const state = callbacksRef.current?.getPhraseState() ?? { query: '', phrases: [] }
        if (state.query !== phraseQueryRef.current) phraseSelectionRef.current = false
        phraseQueryRef.current = state.query
        callback(state.phrases.map((value) => ({ key: value, value })))
      },
    })
    // Autocomplete mode defaults to a single-word range. Allow spaces so
    // Tribute stays open across a phrase, while our value callback ranks the full text.
    tribute.allowSpaces = true

    const reflectMenuSemantics = () => {
      const menu = menuContainer.querySelector('.remark-tribute-menu')
      if (!menu) return
      menu.id = menuId
      menu.setAttribute('role', 'listbox')
      menu.setAttribute('aria-label', 'Estimation phrase suggestions')
      menu.querySelectorAll('li').forEach((option, index) => {
        option.id = `${menuId}-option-${index}`
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', String(option.classList.contains('is-active')))
      })
      const selected = menu.querySelector('li.is-active')
      if (selected) textarea.setAttribute('aria-activedescendant', selected.id)
      else textarea.removeAttribute('aria-activedescendant')
    }
    const observer = new MutationObserver(reflectMenuSemantics)
    observer.observe(menuContainer, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
    const onActive = (event) => {
      const active = event.type === 'tribute-active-true'
      setIsActive(active)
      if (!active) phraseSelectionRef.current = false
    }
    textarea.addEventListener('tribute-active-true', onActive)
    textarea.addEventListener('tribute-active-false', onActive)

    // Attach Tribute after the capture-phase ghost handler so a valid ghost Tab wins.
    tributeRef.current = tribute
    tribute.attach(textarea)
    return () => {
      observer.disconnect()
      textarea.removeEventListener('tribute-active-true', onActive)
      textarea.removeEventListener('tribute-active-false', onActive)
      textarea.removeEventListener('keydown', handleGhostKeys, true)
      textarea.removeEventListener('keyup', skipHandledKeyup, true)
      textarea.removeEventListener('click', clearExplicitPhraseSelection)
      textarea.removeEventListener('select', clearExplicitPhraseSelection)
      tribute.detach(textarea)
      tributeRef.current = null
      phraseSelectionRef.current = false
      skipTributeKeyupRef.current = null
      setIsActive(false)
    }
  }, [textareaRef, menuContainerRef, menuId])

  return isActive
}
