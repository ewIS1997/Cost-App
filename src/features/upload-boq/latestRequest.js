export function createLatestRequestController() {
  let generation = 0
  return {
    async run(request, onSuccess, onFailure) {
      const requestGeneration = ++generation
      try {
        const result = await request()
        if (requestGeneration !== generation) return false
        onSuccess(result)
        return true
      } catch (error) {
        if (requestGeneration === generation) onFailure(error)
        return false
      }
    },
    cancel() { generation += 1 },
  }
}
