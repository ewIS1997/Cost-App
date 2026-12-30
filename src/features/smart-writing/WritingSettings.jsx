import { useState } from 'react'
import { Modal } from '../../components/Modal.jsx'
import { clearFeedback, saveWritingPreferences, writingPreferences } from '../../domain/writingPreferences.js'
import { clearLearnedRemarkPhrases, clearLearnedRemarkWords, deleteLearnedRemarkPhrase, deleteLearnedRemarkWord, listLearnedRemarkPhrases, listLearnedRemarkWords } from '../../database/repositories.js'
import { notify } from '../../stores/uiStore.js'

const labels = {
  words: 'Word autocomplete', phrases: 'Phrase suggestions', inline: 'Inline completion',
  dictionary: 'Engineering dictionary', fuzzy: 'Allow minor typos in phrase searches',
  learning: 'Learn from saved remarks and RFIs', minimum: 'Minimum typed characters',
  wordLimit: 'Maximum word suggestions', phraseLimit: 'Maximum phrase suggestions',
}

async function loadHistory() {
  const words = await listLearnedRemarkWords()
  const phrases = await listLearnedRemarkPhrases()
  return { words, phrases }
}

export function WritingSettings() {
  const [settings, setSettings] = useState(writingPreferences)
  const [list, setList] = useState(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  function update(key, value) {
    const next = { ...settings, [key]: value }
    try {
      saveWritingPreferences(next)
      setSettings(next)
      if (!next.learning) clearFeedback()
    } catch (error) { notify(error.message, 'error') }
  }
  async function run(task) {
    setBusy(true)
    try { await task() } catch (error) { notify(error.message, 'error') } finally { setBusy(false) }
  }
  const manage = key => run(async () => {
    const history = await loadHistory()
    setQuery('')
    setList({ key, items: history[key] })
  })
  const remove = key => run(async () => {
    await (list.key === 'words' ? deleteLearnedRemarkWord(key) : deleteLearnedRemarkPhrase(key))
    setList(current => current && { ...current, items: current.items.filter(entry => entry.key !== key) })
  })
  const clear = () => run(async () => {
    if (!window.confirm('Clear all learned words and phrases on this device? Project text and the engineering dictionary will remain available.')) return
    await clearLearnedRemarkWords()
    await clearLearnedRemarkPhrases()
    clearFeedback()
    notify('Writing history cleared.')
  })
  const download = () => run(async () => {
    const blob = new Blob([JSON.stringify(await loadHistory(), null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.download = 'writing-history.json'
    link.href = URL.createObjectURL(blob)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  })
  const matches = list?.items.filter(item => item.key.includes(query.trim().toLocaleLowerCase()))
  return <>
    {Object.entries(labels).map(([key, label]) => <label className="setting-row" key={key}>
      <strong>{label}</strong>
      {typeof settings[key] === 'boolean'
        ? <input type="checkbox" checked={settings[key]} onChange={event => update(key, event.target.checked)} />
        : <select value={settings[key]} onChange={event => update(key, Number(event.target.value))}>
          {Array.from({ length: key === 'minimum' ? 5 : 10 }, (_, i) => <option key={i}>{i + 1}</option>)}
        </select>}
    </label>)}
    <div className="settings-backup-actions">
      <button className="secondary-button" disabled={busy} onClick={() => manage('words')}>Manage words</button>
      <button className="secondary-button" disabled={busy} onClick={() => manage('phrases')}>Manage phrases</button>
      <button className="secondary-button" disabled={busy} onClick={download}>Export history</button>
      <button className="danger-button" disabled={busy} onClick={clear}>Clear history</button>
    </div>
    {list && <Modal title={`Learned ${list.key}`} onClose={() => setList(null)}>
      <div className="modal-body">
        <input className="remark-learned-search" type="search" aria-label="Search history" placeholder="Search history" value={query} onChange={event => setQuery(event.target.value)} />
        <p>{matches.length} matches · Project text and built-in suggestions are separate.</p>
        <div className="writing-history">{matches.map(item => <div key={item.key}><span>{item.word ?? item.text} (×{item.frequency})</span><button disabled={busy} className="secondary-button" onClick={() => remove(item.key)}>Remove</button></div>)}</div>
      </div>
    </Modal>}
  </>
}
