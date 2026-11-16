import { describe, it, expect } from 'vitest'
import { checkReleaseEnv } from './check-release-env.mjs'

describe('checkReleaseEnv', () => {
  it('fails_a_release_without_an_https_site_url', () => {
    for (const v of ['http://localhost', 'http://regrowth.gg', undefined, '', 'https://']) {
      const r = checkReleaseEnv({ MAIN_VITE_SITE_URL: v })
      expect(r.ok).toBe(false)
      expect(r.message).toMatch(/MAIN_VITE_SITE_URL/)
    }
    expect(checkReleaseEnv({}).ok).toBe(false)
  })
  it('passes_an_https_site_url', () => {
    expect(checkReleaseEnv({ MAIN_VITE_SITE_URL: 'https://regrowth.gg' })).toEqual({ ok: true })
  })
})
