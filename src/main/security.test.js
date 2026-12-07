import { describe, it, expect, vi } from 'vitest'
import { isSafeExternalUrl, hardenWindow, isRendererUrl } from './security.js'

const SITE = 'https://regrowth.gg'

describe('isSafeExternalUrl', () => {
  it('allows_only_the_site_origin_over_https', () => {
    expect(isSafeExternalUrl('https://regrowth.gg/desktop/authorize?x=1', SITE, true)).toBe(true)
    expect(isSafeExternalUrl('https://REGROWTH.GG/path', SITE, true)).toBe(true)
    expect(isSafeExternalUrl('https://regrowth.gg:8443/', SITE, true)).toBe(false)
    expect(isSafeExternalUrl('http://regrowth.gg/', SITE, true)).toBe(false)
    expect(isSafeExternalUrl('https://user:pass@regrowth.gg/', SITE, true)).toBe(false)
  })
  it('rejects_other_hosts_and_schemes', () => {
    for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'https://evil.example',
      'https://regrowth.gg.evil.example', 'not a url', '', undefined]) {
      expect(isSafeExternalUrl(u, SITE, false)).toBe(false)
    }
    expect(isSafeExternalUrl('https://regrowth.gg', 'garbage', false)).toBe(false)
  })
  it('allows_localhost_only_when_unpackaged', () => {
    const dev = 'http://localhost:8000'
    expect(isSafeExternalUrl('http://localhost:8000/a', dev, false)).toBe(true)
    expect(isSafeExternalUrl('http://LOCALHOST:8000/a', dev, false)).toBe(true)
    expect(isSafeExternalUrl('http://localhost:8000/a', dev, true)).toBe(false)
    expect(isSafeExternalUrl('http://localhost:9999/a', dev, false)).toBe(false)
    expect(isSafeExternalUrl('http://localhost:8000/a', SITE, false)).toBe(false)
    expect(isSafeExternalUrl('http://u:p@localhost:8000/a', dev, false)).toBe(false)
  })
})

describe('hardenWindow', () => {
  const make = () => {
    const handlers = {}
    const webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn((ev, fn) => { handlers[ev] = fn })
    }
    return { win: { webContents }, webContents, handlers }
  }
  it('denies_window_open', () => {
    const { win, webContents } = make()
    hardenWindow(win, { rendererUrl: 'http://localhost:5173/' })
    expect(webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' })
  })
  it('blocks_navigation_and_redirects_outside_the_renderer', () => {
    const { win, handlers } = make()
    hardenWindow(win, { rendererUrl: 'file:///app/out/renderer/index.html' })
    for (const ev of ['will-navigate', 'will-redirect']) {
      const bad = { preventDefault: vi.fn() }
      handlers[ev](bad, 'https://evil.example/')
      expect(bad.preventDefault).toHaveBeenCalled()
      const other = { preventDefault: vi.fn() }
      handlers[ev](other, 'file:///app/out/renderer/other.html')
      expect(other.preventDefault).toHaveBeenCalled()
      const ok = { preventDefault: vi.fn() }
      handlers[ev](ok, 'file:///app/out/renderer/index.html')
      expect(ok.preventDefault).not.toHaveBeenCalled()
    }
  })
  it('blocks_a_file_url_with_a_host_such_as_a_unc_share', () => {
    const { win, handlers } = make()
    hardenWindow(win, { rendererUrl: 'file:///app/out/renderer/index.html' })
    for (const ev of ['will-navigate', 'will-redirect']) {
      const unc = { preventDefault: vi.fn() }
      handlers[ev](unc, 'file://evil-server/app/out/renderer/index.html')
      expect(unc.preventDefault).toHaveBeenCalled()
    }
  })
  it('allows_dev_server_origin', () => {
    const { win, handlers } = make()
    hardenWindow(win, { rendererUrl: 'http://localhost:5173/' })
    const ok = { preventDefault: vi.fn() }
    handlers['will-navigate'](ok, 'http://localhost:5173/some')
    expect(ok.preventDefault).not.toHaveBeenCalled()
    const bad = { preventDefault: vi.fn() }
    handlers['will-navigate'](bad, 'http://localhost:6000/')
    expect(bad.preventDefault).toHaveBeenCalled()
  })
})

describe('isRendererUrl', () => {
  it('matches_only_the_renderer', () => {
    const file = 'file:///app/out/renderer/index.html'
    expect(isRendererUrl('file:///app/out/renderer/index.html', file)).toBe(true)
    expect(isRendererUrl('file:///app/out/renderer/index.html#x', file)).toBe(true)
    expect(isRendererUrl('file://server/app/out/renderer/index.html', file)).toBe(false)
    expect(isRendererUrl('https://regrowth.gg/', file)).toBe(false)
    expect(isRendererUrl(undefined, file)).toBe(false)
    expect(isRendererUrl('http://localhost:5173/x', 'http://localhost:5173/')).toBe(true)
    expect(isRendererUrl('http://localhost:5174/', 'http://localhost:5173/')).toBe(false)
    expect(isRendererUrl('x', () => { throw new Error('boom') })).toBe(false)
  })
})
