/** Serialize Cost Sheet saves and retain the newest snapshot for explicit retry. */
export function createCostSheetSaveQueue(save, onStateChange = () => {}) {
  let latest = null
  let latestVersion = 0
  let savedVersion = 0
  let running = null
  let state = { status: 'saved', error: '' }

  const publish = (status, error = '') => {
    state = { status, error }
    onStateChange(state)
  }

  const drain = async () => {
    if (running) return running
    running = (async () => {
      try {
        while (savedVersion < latestVersion) {
          const snapshot = latest
          const version = latestVersion
          publish('saving')
          await save(snapshot.projectId, snapshot.adjustments)
          savedVersion = version
        }
        publish('saved')
      } catch (error) {
        publish('failed', error.message || 'Unable to save Cost Sheet adjustments.')
        throw error
      } finally {
        running = null
      }
    })()
    return running
  }

  return {
    enqueue(projectId, adjustments) {
      latest = { projectId, adjustments: structuredClone(adjustments) }
      latestVersion += 1
      publish('saving')
      return drain()
    },
    retry() {
      if (!latest || state.status !== 'failed') return Promise.resolve()
      return drain()
    },
    async flush() {
      if (state.status === 'failed') throw new Error(state.error)
      if (running) await running
      if (savedVersion < latestVersion) await drain()
    },
    getState() { return { ...state } },
    getLatest() { return latest ? structuredClone(latest) : null },
  }
}
