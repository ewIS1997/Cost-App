import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

export async function createFilterDomHarness() {
  const dom = new JSDOM('<!doctype html><html><body><div class="app-shell"></div><button id="trigger">Filter</button><div id="host"></div></body></html>', { url: 'http://localhost' })
  const originalGlobals = new Map()
  const frames = new Map()
  let frameId = 0
  const observers = new Set()
  class ResizeObserverMock {
    constructor(callback) { this.callback = callback; observers.add(this) }
    observe() {}
    disconnect() { observers.delete(this) }
  }
  const globals = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver, ResizeObserver: ResizeObserverMock,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [key, value] of Object.entries(globals)) {
    originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  dom.window.requestAnimationFrame = (callback) => { frames.set(++frameId, callback); return frameId }
  dom.window.cancelAnimationFrame = (id) => frames.delete(id)
  const server = await createServer({ configFile: false, server: { middlewareMode: true, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('host'))
  const { act } = React
  const flush = async () => {
    await act(async () => {
      await Promise.resolve()
      const pending = [...frames.values()]
      frames.clear()
      pending.forEach((callback) => callback(0))
      await Promise.resolve()
    })
  }
  return {
    React, act, root, dom, observers, frames,
    load: (path) => server.ssrLoadModule(path),
    flush,
    render: async (element) => { await act(async () => root.render(element)); await flush() },
    click: async (element) => {
      if (!element) throw new Error('Missing click target')
      await act(async () => {
        element.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
        element.click()
      })
      await flush()
    },
    key: async (element, key, options = {}) => {
      const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
      await act(async () => element.dispatchEvent(event))
      await flush()
      return event
    },
    input: async (element, value) => {
      await act(async () => {
        const prototype = element.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value)
        element.dispatchEvent(new dom.window.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      })
      await flush()
    },
    close: async () => {
      await act(async () => root.unmount())
      await server.close()
      dom.window.close()
      for (const [key, descriptor] of originalGlobals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    },
  }
}
