import { useContext } from 'react'
import { SmartWritingContext } from './smartWritingContext.js'
import { createWritingEngine } from './smartWritingCore.js'

let standalone

export function useSmartWriting() {
  const value = useContext(SmartWritingContext)
  if (value) return value
  // Standalone BOQ entry grids can run without a workspace or IndexedDB.
  standalone ??= { engine: createWritingEngine() }
  return standalone
}
