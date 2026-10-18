import { useCallback, useEffect, useMemo, useState } from 'react'
import { listLearnedRemarkPhrases, listLearnedRemarkWords } from '../../database/repositories.js'
import { buildRemarkWordCandidates, createRemarkWordIndex } from '../../domain/remarkWords.js'
import { SmartWritingContext } from './smartWritingContext.js'

export function SmartWritingProvider({ children }) {
  const [history, setHistory] = useState({ phrases: [], words: [], error: '' })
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
  const candidates = useMemo(() => buildRemarkWordCandidates(history.words), [history.words])
  const index = useMemo(() => createRemarkWordIndex(candidates), [candidates])
  const value = useMemo(() => ({ ...history, refresh, candidates, index }), [history, refresh, candidates, index])
  return <SmartWritingContext.Provider value={value}>{children}</SmartWritingContext.Provider>
}
