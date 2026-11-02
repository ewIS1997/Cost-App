export function isScenarioDocumentUnchanged(document, loadedDocument) {
  if (!loadedDocument || document.projectId !== loadedDocument.projectId) return false
  return JSON.stringify({ scenarios: document.scenarios, decisions: document.decisions })
    === JSON.stringify({ scenarios: loadedDocument.scenarios, decisions: loadedDocument.decisions })
}

export function createScenarioSaveGeneration() {
  let latestGeneration = 0
  return {
    begin() { latestGeneration += 1; return latestGeneration },
    isLatest(generation) { return generation === latestGeneration },
  }
}
