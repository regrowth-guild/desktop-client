import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTokenStore, TokenStorageUnavailableError } from './tokenStore.js'

const fakeSafe = (over = {}) => ({
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (s) => Buffer.from(s, 'utf8').reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString('utf8'),
  ...over
})
const tokens = { accessToken: 'SECRET-A', refreshToken: 'SECRET-R', expiresAt: 123 }
const mk = (safe, platform = 'win32') => createTokenStore({ filePath, fs, safeStorage: safe, platform })

let dir, filePath
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokens-'))
  filePath = path.join(dir, 'tokens.bin')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('tokenStore', () => {
  it('round_trips_encrypted_tokens', () => {
    const store = mk(fakeSafe())
    expect(store.load()).toBeNull()
    store.save(tokens)
    expect(fs.readFileSync(filePath).toString('latin1')).not.toContain('SECRET')
    expect(store.load()).toEqual(tokens)
    expect(fs.readdirSync(dir)).toEqual(['tokens.bin'])
    store.clear()
    expect(store.load()).toBeNull()
    store.clear()
  })

  it('refuses_basic_text_on_linux', () => {
    const safe = fakeSafe({ getSelectedStorageBackend: () => 'basic_text' })
    expect(() => mk(safe, 'linux').save(tokens)).toThrow(TokenStorageUnavailableError)
    expect(fs.existsSync(filePath)).toBe(false)
    mk(safe, 'win32').save(tokens)
    expect(fs.existsSync(filePath)).toBe(true)
  })

  it('refuses when encryption is unavailable', () => {
    expect(() => mk(fakeSafe({ isEncryptionAvailable: () => false })).save(tokens)).toThrow(
      TokenStorageUnavailableError
    )
  })

  it('returns null on decrypt failure or malformed JSON', () => {
    mk(fakeSafe()).save(tokens)
    const bad = fakeSafe({
      decryptString: () => {
        throw new Error('boom')
      }
    })
    expect(mk(bad).load()).toBeNull()
    fs.writeFileSync(filePath, Buffer.from('not json').reverse())
    expect(mk(fakeSafe()).load()).toBeNull()
    fs.writeFileSync(filePath, Buffer.from('{"accessToken":1}').reverse())
    expect(mk(fakeSafe()).load()).toBeNull()
  })
})
