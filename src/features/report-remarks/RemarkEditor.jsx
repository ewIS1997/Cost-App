import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { Modal } from '../../components/Modal.jsx'
import { REMARK_LIMIT } from '../../domain/constants.js'
import { normalizeReportRemark } from '../../domain/reportRemarks.js'
import { filterLearnedWords } from '../../domain/remarkWords.js'
import { clearLearnedRemarkPhrases, clearLearnedRemarkWords, deleteLearnedRemarkPhrase, deleteLearnedRemarkWord } from '../../database/repositories.js'
import { useWorkspaceStore } from '../../stores/workspaceStore.js'
import { SmartTextarea } from '../smart-writing/SmartTextarea.jsx'
import { SmartWritingProvider } from '../smart-writing/SmartWritingProvider.jsx'
import { useSmartWriting } from '../smart-writing/useSmartWriting.js'

export function RemarkEditor(props) { return <SmartWritingProvider project={props.seedPhrases}><RemarkEditorView {...props} /></SmartWritingProvider> }

function RemarkEditorView({ initialValue = '', label = 'Reports Remark', onSave, onCancel, onDraftChange, error: externalError = '', dialog = false, title = 'Edit Reports Remark' }) {
  const [draft, setDraft] = useState(initialValue)
  const { phrases: learned, words: learnedWords, refresh, error: historyError } = useSmartWriting()
  const [manage, setManage] = useState(false)
  const [wordQuery, setWordQuery] = useState('')
  const [wordLimit, setWordLimit] = useState(40)
  const [error, setError] = useState(externalError)
  const textareaRef = useRef(null)
  const initialFocusDone = useRef(false)
  const savingRef = useRef(false)
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const displayedError = error || historyError || externalError

  const wordMatches = useMemo(() => filterLearnedWords(learnedWords, wordQuery, wordLimit), [learnedWords, wordQuery, wordLimit])

  useEffect(() => {
    if (!dialog) return undefined
    return useWorkspaceStore.getState().registerNavigationGuard(() => draft === initialValue || window.confirm('Discard this unsaved Reports Remark and leave the page?'))
  }, [dialog, draft, initialValue])
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 96), 280)}px`
  }, [draft])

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
    if (!dialog && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() }
  }

  const content = <div className="remark-editor" aria-label={label}>
    <label className="remark-editor-label" htmlFor={`reports-remark-draft-${reactId}`}>{label}</label>
    <div className="remark-textarea-wrap">
      <SmartTextarea onSave={save}
        id={`reports-remark-draft-${reactId}`}
        ref={textareaRef}
        autoFocus
        value={draft}
        maxLength={REMARK_LIMIT}
        aria-label={label}
        aria-invalid={Boolean(displayedError)}
        aria-describedby={displayedError ? `remark-editor-error-${reactId}` : undefined}
        onFocus={(event) => {
          if (!initialFocusDone.current) {
            initialFocusDone.current = true
            event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length)
          }
        }}
        onChange={(event) => {
          const next = event.target.value
          setDraft(next)
          onDraftChange?.(next)
          setError('')
        }}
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
