export function createPendingOperationTracker(onChange = () => {}) {
  const pending = new Set()
  const settle = (operation) => {
    pending.delete(operation)
    onChange(pending.size)
  }
  return {
    register(operation) {
      const tracked = Promise.resolve(operation)
      pending.add(tracked)
      onChange(pending.size)
      tracked.then(() => settle(tracked), () => settle(tracked))
      return tracked
    },
    async waitForIdle() {
      while (pending.size) await Promise.all([...pending])
    },
    get size() { return pending.size },
  }
}
