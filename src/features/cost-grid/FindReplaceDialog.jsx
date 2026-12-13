import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, LockKeyhole, Search } from 'lucide-react'
import { Modal } from '../../components/Modal.jsx'
import { getFindPreview } from './gridFind.js'

export function FindReplaceDialog({
  onClose, findInputRef, replaceInputRef, findText, onFindTextChange,
  currentFindIndex, findMatches, goToFindMatch, onSelectMatch, showReplace, replaceWith,
  onReplaceWithChange, replaceCurrentMatch, replaceAllMatches, findMatchCount,
  findSelectionOnly, findMatchCase, onMatchCaseChange, findEntireCell,
  onEntireCellChange, findSelectionCandidate, setFindSelectionScope,
  onToggleReplace, findMessage,
}) {
  const resultsRef = useRef(null)
  const hasQuery = Boolean(findText.trim())
  const activeMatch = findMatches[currentFindIndex]

  useEffect(() => {
    const list = resultsRef.current
    const active = list?.querySelector('[aria-current="true"]')
    if (!active) return
    // Scroll the list only; scrollIntoView can also move the worksheet behind the modal.
    if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop
    else if (active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = active.offsetTop + active.offsetHeight - list.clientHeight
    }
  }, [currentFindIndex, findMatches])

  const onResultKeyDown = (event, index) => {
    let next
    if (event.key === 'ArrowDown') next = (index + 1) % findMatches.length
    else if (event.key === 'ArrowUp') next = (index - 1 + findMatches.length) % findMatches.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = findMatches.length - 1
    else return
    event.preventDefault()
    onSelectMatch(next)
    resultsRef.current?.querySelectorAll('button')[next]?.focus({ preventScroll: true })
  }

  return <Modal title="Find & Replace" onClose={onClose} className="find-replace-modal">
    <div className="modal-body find-replace-content">
      <div className="find-search-section">
        <div className="find-replace-field">
          <label className="find-field-caption" htmlFor="worksheet-find">Find in worksheet</label>
          <div className="find-input-wrap">
            <Search aria-hidden="true" />
            <input id="worksheet-find" ref={findInputRef} type="search" value={findText} placeholder="Search text, codes, or values…" onChange={onFindTextChange} onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); goToFindMatch(event.shiftKey ? -1 : 1) }
            }} />
            {hasQuery && <span className="find-result-count" aria-label="Current result">{activeMatch ? currentFindIndex + 1 : 0} / {findMatches.length}</span>}
            <button type="button" className="find-input-nav" aria-label="Previous match" title="Previous match (Shift+Enter)" onClick={() => goToFindMatch(-1)} disabled={!findMatches.length}><ArrowUp /></button>
            <button type="button" className="find-input-nav" aria-label="Next match" title="Next match (Enter)" onClick={() => goToFindMatch(1)} disabled={!findMatches.length}><ArrowDown /></button>
          </div>
        </div>
        <div className="find-options" role="group" aria-label="Search options">
          <label className="find-option-chip"><input type="checkbox" checked={findMatchCase} onChange={onMatchCaseChange} /><span>Match case</span></label>
          <label className="find-option-chip"><input type="checkbox" checked={findEntireCell} onChange={onEntireCellChange} /><span>Entire cell</span></label>
          <label className="find-option-chip" title={!findSelectionOnly && !findSelectionCandidate ? 'Select worksheet cells before opening Find to search a selection.' : 'Search only the selected cells'}><input type="checkbox" checked={findSelectionOnly} disabled={!findSelectionOnly && !findSelectionCandidate} onChange={(event) => setFindSelectionScope(event.target.checked)} /><span>Current selection</span></label>
        </div>
      </div>

      <section className="find-results-section" aria-labelledby="find-results-heading">
        <div className="find-results-heading">
          <h3 id="find-results-heading">Results <span>{hasQuery ? findMatchCount.toLocaleString() : '—'}</span></h3>
          <span className="find-scope-label">{findSelectionOnly ? 'Current selection' : 'Visible cells'}</span>
        </div>
        <p className="find-results-summary" role="status">{!hasQuery ? 'Search your worksheet without changing any data.' : findMatchCount > findMatches.length
          ? `Showing the first ${findMatches.length} of ${findMatchCount.toLocaleString()} matching cells. Narrow your search.`
          : `${findMatchCount.toLocaleString()} matching ${findMatchCount === 1 ? 'cell' : 'cells'}${findMatchCount ? ' · Select a result to go to its cell.' : ''}`}</p>
        <div className="find-results-list" ref={resultsRef}>
          {findMatches.length ? <ul aria-label="Matching cells">
            {findMatches.map((match, index) => <li key={`${match.rowId}:${match.columnKey}`}>
              <button type="button" className={`find-result-item${index === currentFindIndex ? ' is-active' : ''}`} aria-current={index === currentFindIndex ? 'true' : undefined} tabIndex={index === (activeMatch ? currentFindIndex : 0) ? 0 : -1} onClick={() => onSelectMatch(index)} onKeyDown={(event) => onResultKeyDown(event, index)} title={match.value}>
                <span className="find-result-number" aria-hidden="true">{index + 1}</span>
                <span className="find-result-detail">
                  <span className="find-result-location"><strong>Row {match.rowIndex + 1}</strong><span aria-hidden="true">/</span><span>{match.columnLabel}</span>{!match.editable && <span className="find-result-readonly"><LockKeyhole aria-hidden="true" /> Read-only</span>}</span>
                  <span className="find-result-text" dir="auto">{getFindPreview(match.value, findText, findMatchCase, findEntireCell).map((part, partIndex) => part.matched ? <mark key={partIndex}>{part.text}</mark> : <span key={partIndex}>{part.text}</span>)}</span>
                </span>
                <ChevronRight className="find-result-arrow" aria-hidden="true" />
              </button>
            </li>)}
          </ul> : <div className="find-results-empty"><Search aria-hidden="true" /><strong>{hasQuery ? 'No results found' : 'Find the right cell, faster'}</strong><p>{hasQuery ? 'Try different text or change your search options.' : 'Type text to search visible cells.'}</p></div>}
        </div>
      </section>

      <div className="find-replacement-section">
        <button type="button" className={`find-toggle-replace${showReplace ? ' is-open' : ''}`} aria-expanded={showReplace} aria-controls="find-replace-controls" onClick={onToggleReplace}><span>{showReplace ? 'Hide replacement' : 'Replace matches'}</span><kbd>Ctrl+H</kbd><span className="find-toggle-indicator" aria-hidden="true">{showReplace ? '−' : '+'}</span></button>
        {showReplace && <div id="find-replace-controls" className="find-replace-controls">
          <label className="find-replace-field"><span className="find-field-caption">Replace with</span>
            <div className="find-input-wrap replace-input-wrap"><input ref={replaceInputRef} type="text" value={replaceWith} placeholder="Enter replacement text…" onChange={onReplaceWithChange} onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && activeMatch?.editable) { event.preventDefault(); replaceCurrentMatch() }
            }} /></div>
          </label>
          <div className="find-replace-actions">
            <span className="find-replace-safety">{activeMatch && !activeMatch.editable ? 'This result is read-only.' : 'Read-only cells are skipped by Replace all.'}</span>
            <button type="button" className="secondary-button" onClick={replaceCurrentMatch} disabled={!hasQuery || !activeMatch?.editable}>Replace</button>
            <button type="button" className="primary-button" onClick={replaceAllMatches} disabled={!hasQuery || !findMatches.length}>Replace all</button>
          </div>
        </div>}
        {findMessage && <p className="find-replace-message" role="status">{findMessage}</p>}
      </div>
      <div className="find-keyboard-hint"><span><kbd>Enter</kbd> next</span><span><kbd>Shift</kbd> + <kbd>Enter</kbd> previous</span><span><kbd>Esc</kbd> close</span></div>
    </div>
  </Modal>
}
