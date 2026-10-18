import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { Modal } from '../../components/Modal.jsx'
import { REMARK_LIMIT } from '../../domain/constants.js'
import { normalizeReportRemark } from '../../domain/reportRemarks.js'
import { filterLearnedWords } from '../../domain/remarkWords.js'
import { clearLearnedRemarkPhrases, clearLearnedRemarkWords, deleteLearnedRemarkPhrase, deleteLearnedRemarkWord } from '../../database/repositories.js'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { RemarkWordGhost } from './RemarkWordGhost.jsx'
import { usePhraseDropdown } from './usePhraseDropdown.js'
import { SmartWritingProvider } from '../smart-writing/SmartWritingProvider.jsx'
import { useSmartWriting } from '../smart-writing/useSmartWriting.js'
import { acceptSmartWord, getSmartWritingState, insertSmartPhrase } from '../smart-writing/smartWritingCore.js'

const normalizePhrase = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase()

export function RemarkEditor(props) { return <SmartWritingProvider><RemarkEditorView {...props} /></SmartWritingProvider> }

function RemarkEditorView({ initialValue = '', label = 'Reports Remark', onSave, onCancel, onDraftChange, seedPhrases = [], error: externalError = '', dialog = false, title = 'Edit Reports Remark' }) {
  const [draft, setDraft] = useState(initialValue)
  const { phrases: learned, words: learnedWords, refresh, error: historyError, index: wordIndex, candidates: wordCandidates } = useSmartWriting()
  const [caret, setCaret] = useState({ start: 0, end: 0 })
  const [manage, setManage] = useState(false)
  const [wordQuery, setWordQuery] = useState('')
  const [wordLimit, setWordLimit] = useState(40)
  const [error, setError] = useState(externalError)
  const [composing, setComposing] = useState(false)
  const [suppressedGhostKey, setSuppressedGhostKey] = useState('')
  const textareaRef = useRef(null)
  const textareaWrapRef = useRef(null)
  const ghostLayerRef = useRef(null)
  const initialFocusDone = useRef(false)
  const savingRef = useRef(false)
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const menuId = `remark-phrase-list-${reactId}`
  const displayedError = error || historyError || externalError

  const wordMatches = useMemo(() => filterLearnedWords(learnedWords, wordQuery, wordLimit), [learnedWords, wordQuery, wordLimit])
  const rawGhost = composing ? null : getSmartWritingState({ text: draft, selectionStart: caret.start, selectionEnd: caret.end, wordIndex, wordCandidates }).ghost
  const rawGhostKey = rawGhost ? `${rawGhost.start}:${normalizePhrase(draft.slice(rawGhost.start, rawGhost.end))}` : ''
  const ghost = rawGhost && rawGhostKey !== suppressedGhostKey ? rawGhost : null
  const ghostRef = useRef(ghost)
  useLayoutEffect(() => { ghostRef.current = ghost }, [ghost])

  const getPhraseState = () => {
    const textarea = textareaRef.current
    if (!textarea) return { query: '', phrases: [] }
    const state = getSmartWritingState({ text: textarea.value, selectionStart: textarea.selectionStart, selectionEnd: textarea.selectionEnd, wordIndex, wordCandidates, learnedPhrases: [...learned, ...seedPhrases.map((text) => ({ text, frequency: 0, lastUsedAt: '1970-01-01T00:00:00.000Z' }))] })
    return { query: state.phraseRange.query, phrases: state.phrases }
  }

  const acceptGhost = (selectedGhost) => {
    const textarea = textareaRef.current
    if (!textarea || composing) return
    const insertion = acceptSmartWord(draft, textarea.selectionStart, selectedGhost)
    if (!insertion) return
    setDraft(insertion.value)
    onDraftChange?.(insertion.value)
    setCaret({ start: insertion.selectionStart, end: insertion.selectionEnd })
    setSuppressedGhostKey('')
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(insertion.selectionStart, insertion.selectionEnd)
    })
  }

  const acceptPhrase = (phrase) => {
    const textarea = textareaRef.current
    if (!textarea) return
    const inserted = insertSmartPhrase(textarea.value, textarea.selectionStart, textarea.selectionEnd, phrase)
    setDraft(inserted.value)
    onDraftChange?.(inserted.value)
    setCaret({ start: inserted.selectionStart, end: inserted.selectionEnd })
    setSuppressedGhostKey('')
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(inserted.selectionStart, inserted.selectionEnd)
    })
  }

  const dismissGhost = (selectedGhost) => {
    setSuppressedGhostKey(`${selectedGhost.start}:${normalizePhrase(draft.slice(selectedGhost.start, selectedGhost.end))}`)
  }
  const phraseMenuActive = usePhraseDropdown({
    textareaRef,
    menuContainerRef: textareaWrapRef,
    menuId,
    getPhraseState,
    getGhost: () => ghostRef.current,
    acceptGhost,
    acceptPhrase,
    dismissGhost,
    save,
  })

  useEffect(() => {
    if (!dialog) return undefined
    return useWorkspaceStore.getState().registerNavigationGuard(() => draft === initialValue || window.confirm('Discard this unsaved Reports Remark and leave the page?'))
  }, [dialog, draft, initialValue])
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 96), 280)}px`
    if (ghostLayerRef.current) {
      ghostLayerRef.current.scrollTop = textarea.scrollTop
      ghostLayerRef.current.scrollLeft = textarea.scrollLeft
    }
  }, [draft, ghost])

  const refreshCaret = (event, dismiss = false) => {
    const element = event.currentTarget
    setCaret({ start: element.selectionStart, end: element.selectionEnd })
    if (dismiss && suppressedGhostKey) setSuppressedGhostKey('')
  }

  async function save() {
    if (savingRef.current) return
    setError('')
    if (draft.length > REMARK_LIMIT) { setError(`Remark must be ${REMARK_LIMIT} characters or fewer.`); return }
    const changed = normalizeReportRemark(draft) !== normalizeReportRemark(initialValue)
    if (!changed) { onCancel(true); return }
    savingRef.current = true
    try {
      // The parent owns the shared save-with-learning operation, which stages a
      // durable event before persisting and finishes it exactly once.
      const result = await onSave(draft)
      // Refreshing the displayed history is best-effort; a refresh failure must
      // never turn a successful save into a reported save failure.
      try {
         await refresh()
      } catch { /* History refresh is optional. */ }
      if (result?.learningError) setError('Remark saved; word history will retry.')
      else onCancel(true)
    } catch (reason) { setError(reason.message) }
    finally { savingRef.current = false }
  }
  const cancel = () => {
    if (draft !== initialValue && !window.confirm('Discard unsaved Reports Remark changes?')) return
    onCancel(false)
  }
  const onKeyDown = (event) => {
    // Tribute handles phrase-menu arrows, Enter, Tab, and Escape on the textarea.
    // When no phrase menu is active, Enter remains the browser's normal newline.
    if (event.key === 'Escape' && !phraseMenuActive && !ghostRef.current) { event.preventDefault(); event.stopPropagation(); cancel() }
  }
  const syncGhostScroll = (event) => {
    const mirror = ghostLayerRef.current
    if (!mirror) return
    mirror.scrollTop = event.currentTarget.scrollTop
    mirror.scrollLeft = event.currentTarget.scrollLeft
  }

  const content = <div className="remark-editor" aria-label={label}>
    <label className="remark-editor-label" htmlFor={`reports-remark-draft-${reactId}`}>{label}</label>
    <div className="remark-textarea-wrap" ref={textareaWrapRef}>
      <RemarkWordGhost value={draft} caret={caret.start} ghost={ghost} layerRef={ghostLayerRef} />
      <textarea
        id={`reports-remark-draft-${reactId}`}
        ref={textareaRef}
        autoFocus
        value={draft}
        maxLength={REMARK_LIMIT + 1}
        className={ghost ? 'has-word-ghost' : ''}
        aria-label={label}
        aria-autocomplete={phraseMenuActive ? 'list' : 'none'}
        aria-controls={phraseMenuActive ? menuId : undefined}
        aria-expanded={phraseMenuActive}
        aria-invalid={Boolean(displayedError)}
        aria-describedby={displayedError ? `remark-editor-error-${reactId}` : undefined}
        onFocus={(event) => {
          if (!initialFocusDone.current) {
            initialFocusDone.current = true
            event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length)
            refreshCaret(event)
          }
        }}
        onChange={(event) => {
          const next = event.target.value
          setDraft(next)
          onDraftChange?.(next)
          setError('')
          refreshCaret(event)
          if (rawGhostKey && normalizePhrase(next) !== normalizePhrase(draft)) setSuppressedGhostKey('')
        }}
        onClick={(event) => refreshCaret(event, true)}
        onKeyUp={(event) => refreshCaret(event, ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key))}
        onSelect={(event) => refreshCaret(event, true)}
        onScroll={syncGhostScroll}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={(event) => { setComposing(false); refreshCaret(event, true) }}
        onKeyDown={onKeyDown}
      />
    </div>
    {displayedError && <small className="report-remark-error" id={`remark-editor-error-${reactId}`} role="alert">{displayedError}</small>}
    <div className="remark-editor-tools"><span>{draft.length}/{REMARK_LIMIT}</span><button type="button" className="secondary-button" onClick={() => setManage((value) => !value)}>{manage ? 'Hide learned suggestions' : 'Manage learned words & phrases'}</button><button type="button" className="remark-icon-button" aria-label="Save Reports Remark" onClick={() => void save()}><Check /></button><button type="button" className="remark-icon-button" aria-label="Cancel Reports Remark edit" onClick={cancel}><X /></button></div>
    {manage && <div className="remark-learned-manager">
       <section><div><strong>Learned words ({learnedWords.length})</strong><button type="button" className="secondary-button" onClick={async () => { await clearLearnedRemarkWords(); await refresh(); setWordQuery(''); setWordLimit(40) }}>Clear learned words</button></div>
        <input type="search" id={`remark-word-search-${reactId}`} name={`remark-word-search-${reactId}`} className="remark-learned-search" value={wordQuery} placeholder="Search learned words" aria-label="Search learned words" onChange={(event) => { setWordQuery(event.target.value); setWordLimit(40) }} />
        {wordMatches.total ? <>
           {wordMatches.visible.map((entry) => <span key={entry.key}>{entry.word}<small>×{entry.frequency}</small><button type="button" aria-label={`Remove learned word ${entry.word}`} onClick={async () => { await deleteLearnedRemarkWord(entry.key); await refresh() }}>×</button></span>)}
          <small className="remark-learned-count">{wordMatches.total} match{wordMatches.total === 1 ? '' : 'es'}{wordMatches.hasMore ? ` · showing ${wordMatches.visible.length}` : ''}</small>
          {wordMatches.hasMore && <button type="button" className="secondary-button" onClick={() => setWordLimit((value) => value + 40)}>Show more</button>}
        </> : <small>{learnedWords.length ? 'No matching learned words.' : 'No learned words yet.'}</small>}
      </section>
       <section><div><strong>Learned phrases ({learned.length})</strong><button type="button" className="secondary-button" onClick={async () => { await clearLearnedRemarkPhrases(); await refresh() }}>Clear learned phrases</button></div>{learned.length ? learned.slice(0, 30).map((entry) => <span key={entry.key}>{entry.text}<button type="button" aria-label={`Remove learned phrase ${entry.text}`} onClick={async () => { await deleteLearnedRemarkPhrase(entry.key); await refresh() }}>×</button></span>) : <small>No learned phrases yet.</small>}</section>
    </div>}
    <p className="remark-editor-hint">Gray word completion: <kbd>Tab</kbd> completes the word · Phrase list: <kbd>Enter</kbd> or mouse to select · <kbd>Esc</kbd> dismisses</p>
  </div>

  return dialog ? <Modal title={title} size="remark" initialFocusRef={textareaRef} onClose={cancel}><div className="modal-body">{content}</div><footer className="modal-actions"><button type="button" className="secondary-button" onClick={cancel}>Cancel</button><button type="button" className="primary-button" onClick={() => void save()}>Save remark</button></footer></Modal> : content
}
