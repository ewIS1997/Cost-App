import { useContext } from 'react'
import { SmartWritingContext } from './smartWritingContext.js'

export function useSmartWriting() {
  const value = useContext(SmartWritingContext)
  if (!value) throw new Error('useSmartWriting must be used inside SmartWritingProvider.')
  return value
}
