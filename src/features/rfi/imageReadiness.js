export function waitForImageDecode(image, timeoutMs = 10000) {
  if (image.complete) return Promise.resolve(image.naturalWidth > 0)
  return new Promise((resolve) => {
    let settled = false
    let timer
    const finish = (ready) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      image.removeEventListener('load', loaded)
      image.removeEventListener('error', failed)
      resolve(ready)
    }
    const loaded = () => finish(image.naturalWidth > 0)
    const failed = () => finish(false)
    image.addEventListener('load', loaded, { once: true })
    image.addEventListener('error', failed, { once: true })
    timer = setTimeout(() => finish(false), timeoutMs)
    if (image.complete) finish(image.naturalWidth > 0)
    else if (typeof image.decode === 'function') void image.decode().then(() => finish(image.naturalWidth > 0), failed)
  })
}
