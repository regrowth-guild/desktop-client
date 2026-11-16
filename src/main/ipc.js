import { CHANNELS } from '../shared/ipcChannels.js'

// IPC request handlers (electron-development rule 5). No Electron import: index.js passes
// `handle = ipcMain.handle.bind(ipcMain)` and an `isTrustedSender(event)` check.
//
// The renderer is untrusted. Every call is refused unless it comes from the app's own window, and every
// argument is checked for type and length here, before an action sees it. A thrown error never crosses
// IPC: the renderer gets `{ok: false, reason, message}` with a fixed message (or null for the calls whose
// contract is a value), and the log gets the error's name and code only (the logger reduces Errors).
//
// Nothing here returns roster data, names, GUIDs or tokens: getState returns the AppState only.

const GAME_VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_PATH = 1024
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** A game version slug such as `classic_era`: 1–64 characters, letters, digits, `.`, `_` and `-`. */
export function isGameVersion(value) {
  return typeof value === 'string' && GAME_VERSION.test(value) && !FORBIDDEN_KEYS.has(value)
}

/** null, or a non-empty string of at most 1024 characters with no control characters. */
export function isPathOrNull(value) {
  if (value === null) return true
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH && !CONTROL_CHARS.test(value)
}

const invalid = (message) => ({ ok: false, reason: 'invalid-argument', message })
const FAILED = Object.freeze({ ok: false, reason: 'error', message: 'Something went wrong. Please try again.' })
const UNTRUSTED = Object.freeze({ ok: false, reason: 'untrusted-sender', message: 'Request refused.' })

/**
 * Registers every request channel. `actions`: getState(), chooseWowFolder(), setPathOverride(gameVersion,
 * path|null), syncNow(), signIn(), cancelSignIn(), copyDiagnostics().
 */
export function registerIpc({ handle, isTrustedSender, actions, log }) {
  // `valueCall`: the call's contract is a plain value (AppState, a folder path or null), so a refusal or a
  // failure is null rather than a result object.
  const register = (channel, fn, { valueCall = false } = {}) => {
    handle(channel, async (event, ...args) => {
      let trusted = false
      try {
        trusted = Boolean(isTrustedSender(event))
      } catch {
        trusted = false
      }
      if (!trusted) {
        log.warn('IPC call from an untrusted sender refused.', { channel })
        return valueCall ? null : { ...UNTRUSTED }
      }
      try {
        return await fn(...args)
      } catch (err) {
        log.error('IPC handler failed.', { channel, error: { name: err?.name, code: err?.code } })
        return valueCall ? null : { ...FAILED }
      }
    })
  }

  register(CHANNELS.getState, () => actions.getState(), { valueCall: true })
  register(CHANNELS.chooseWowFolder, () => actions.chooseWowFolder(), { valueCall: true })
  register(CHANNELS.setPathOverride, (...args) => {
    const [gameVersion, path] = args
    if (args.length !== 2) return invalid('Expected a game version and a path or null.')
    if (!isGameVersion(gameVersion)) return invalid('Unknown game version.')
    if (!isPathOrNull(path)) return invalid('The path must be text of at most 1024 characters, or empty.')
    return actions.setPathOverride(gameVersion, path)
  })
  // Calls that take no arguments ignore anything the renderer sends.
  register(CHANNELS.syncNow, () => actions.syncNow())
  register(CHANNELS.signIn, () => actions.signIn())
  register(CHANNELS.cancelSignIn, () => actions.cancelSignIn())
  register(CHANNELS.copyDiagnostics, () => actions.copyDiagnostics())
}
