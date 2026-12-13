import { useCallback, useEffect, useMemo, useState } from 'react'
import { listLearnedRemarkPhrases, listLearnedRemarkWords } from '../../database/repositories.js'
import { createWritingEngine } from './smartWritingCore.js'
import { SmartWritingContext } from './smartWritingContext.js'

export function SmartWritingProvider({ children, project }) {
  const [history, setHistory] = useState({ phrases: [], words: [], error: '' })
  const [prepared, setPrepared] = useState(null)
  const refresh = useCallback(async () => {
    const [phrases, words] = await Promise.all([listLearnedRemarkPhrases(), listLearnedRemarkWords()])
    setHistory({ phrases, words, error: '' })
    return { phrases, words }
  }, [])
  useEffect(() => {
    let active = true
    const load = () => Promise.all([listLearnedRemarkPhrases(), listLearnedRemarkWords()]).then(([phrases, words]) => { if (active) setHistory({ phrases, words, error: '' }) }).catch((reason) => { if (active) setHistory((value) => ({ ...value, error: reason.message })) })
    void load()
    window.addEventListener('smart-writing-history-updated', load)
    return () => { active = false; window.removeEventListener('smart-writing-history-updated', load) }
  }, [])
  // Keep typing responsive when switching columns in a large project. Build
  // the field-specific index during idle time and discard superseded results.
  const large = project?.length > 500
  const immediateProject = large ? undefined : project
  const fallback = useMemo(() => createWritingEngine({ ...history, project: immediateProject }), [history, immediateProject])
  useEffect(() => {
    if (!large) return
    const prepare = () => setPrepared({ history, project, engine: createWritingEngine({ ...history, project }) })
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(prepare, { timeout: 500 })
      return () => window.cancelIdleCallback(id)
    }
    const id = window.setTimeout(prepare, 0)
    return () => window.clearTimeout(id)
  }, [large, history, project])
  const engine = prepared?.history === history && prepared.project === project ? prepared.engine : fallback
  const value = useMemo(() => ({ ...history, refresh, engine }), [history, refresh, engine])
  return <SmartWritingContext.Provider value={value}>{children}</SmartWritingContext.Provider>
}
