// No Electron import here so the module stays importable in Vitest.

/**
 * True only for https: URLs on the site's own origin. http://localhost is
 * allowed only in an unpackaged build and only when siteUrl is itself
 * http://localhost[:port] with the same origin. URLs with credentials are rejected.
 */
export function isSafeExternalUrl(url, siteUrl, isPackaged) {
  let target
  let site
  try {
    target = new URL(url)
    site = new URL(siteUrl)
  } catch {
    return false
  }
  if (target.username || target.password) return false
  if (target.origin !== site.origin) return false
  if (target.protocol === 'https:') return true
  return target.protocol === 'http:' && target.hostname === 'localhost' && !isPackaged
}

/**
 * True when `url` belongs to the renderer. `rendererUrl` is the dev server URL in dev or the
 * file://.../out/renderer/index.html URL in production. For http(s) the whole origin is allowed; for file:
 * only that exact path on the same (empty) host is allowed. `rendererUrl` may also be a predicate
 * (url: string) => boolean. Used by hardenWindow and to check the sender of every IPC call.
 */
export function isRendererUrl(url, rendererUrl) {
  try {
    if (typeof rendererUrl === 'function') return Boolean(rendererUrl(url))
    const own = new URL(rendererUrl)
    const t = new URL(url)
    // A file: URL with a host is a UNC share on Windows (file://server/share/...), so the host must
    // match the renderer's too (both empty).
    if (own.protocol === 'file:') return t.protocol === 'file:' && t.host === own.host && t.pathname === own.pathname
    return t.origin === own.origin
  } catch {
    return false
  }
}

/** Locks a BrowserWindow to the renderer (see isRendererUrl for `rendererUrl`). */
export function hardenWindow(win, { rendererUrl }) {
  const guard = (event, url) => {
    if (!isRendererUrl(url, rendererUrl)) event.preventDefault()
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', guard)
  win.webContents.on('will-redirect', guard)
}
