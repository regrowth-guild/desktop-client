import { writeFileAtomicSync } from './atomicWrite.js'

// Encrypted token file (spec § 12.2). No Electron import here: `safeStorage` is injected.
// `fs` is the Node `fs` module (sync API), because `load()` is synchronous. Token values are never logged.
export class TokenStorageUnavailableError extends Error {
  constructor() {
    super('Secure token storage is not available on this system')
    this.name = 'TokenStorageUnavailableError'
  }
}

const validTokens = (t) =>
  t !== null &&
  typeof t === 'object' &&
  typeof t.accessToken === 'string' &&
  typeof t.refreshToken === 'string' &&
  typeof t.expiresAt === 'number'

export function createTokenStore({ filePath, fs, safeStorage, platform }) {
  return {
    load() {
      try {
        const buf = fs.readFileSync(filePath)
        const tokens = JSON.parse(safeStorage.decryptString(buf))
        return validTokens(tokens) ? tokens : null
      } catch {
        return null
      }
    },
    save(tokens) {
      if (
        !safeStorage.isEncryptionAvailable() ||
        (platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
      ) {
        throw new TokenStorageUnavailableError()
      }
      const encrypted = safeStorage.encryptString(JSON.stringify(tokens))
      writeFileAtomicSync(fs, filePath, encrypted)
    },
    clear() {
      try {
        fs.unlinkSync(filePath)
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err
      }
    }
  }
}
