import { GRM_NOT_FOUND } from '../shared/statusMessages.js'
// Pure reducer for the renderer-visible state. Holds no names or GUIDs.
// showWindow is derived: true for needs-setup, signed-out or a sign-in failure.
//
// AppState: {status, message, statusAt, linked, signingIn, signInError, signInMessage, wowFolder,
//            targets: [{gameVersion, title, clientFolder, filePath, lastUploadAt, pathOverride}], showWindow}
//  - statusAt: the ISO time the current status refers to (for "Uploaded at", the time the sync started),
//    or null.
//  - signInError: 'timeout' | 'denied' | 'state' | 'exchange' | 'cancelled' | 'too-many-clients' | 'browser' |
//    'server' (R41) | 'config' (no OAuth client ID or an unusable site URL in this build) | 'storage' (secure
//    token storage unavailable) | null. A failure without a reason is recorded as 'exchange' (R42).
//
// Events: linked, signed-out, sign-in-started, sign-in-failed {reason, message}, targets-loaded {targets},
// folder-set {wowFolder}, file-found {gameVersion, filePath}, path-override-set {gameVersion, pathOverride},
// status {status, message, at?, gameVersion?, lastUploadAt?}.

export { GRM_NOT_FOUND }

export const initialAppState = {
  status: 'starting',
  message: '',
  statusAt: null,
  linked: false,
  signingIn: false,
  signInError: null,
  signInMessage: null,
  wowFolder: null,
  targets: [],
  showWindow: false
}

const finish = (s) => ({
  ...s,
  showWindow: s.status === 'needs-setup' || s.status === 'signed-out' || s.signInError !== null
})

const mapTarget = (state, gameVersion, fn) =>
  state.targets.map((t) => (t.gameVersion === gameVersion ? fn(t) : t))

const stringOrNull = (v) => (typeof v === 'string' ? v : null)

export function reduceAppState(state, event) {
  switch (event?.type) {
    case 'linked': {
      // R42: signing in again does not hide a missing WoW folder.
      const keepSetup = state.status === 'needs-setup' && state.wowFolder === null
      return finish({
        ...state,
        linked: true,
        signingIn: false,
        signInError: null,
        signInMessage: null,
        status: keepSetup ? 'needs-setup' : 'idle',
        message: keepSetup ? state.message : '',
        statusAt: null
      })
    }
    case 'signed-out':
      return finish({ ...state, linked: false, signingIn: false, status: 'signed-out', message: 'Signed out', statusAt: null })
    case 'sign-in-started':
      return finish({ ...state, signingIn: true, signInError: null, signInMessage: null })
    case 'sign-in-failed':
      return finish({
        ...state,
        signingIn: false,
        signInError: event.reason ?? 'exchange',
        signInMessage: event.message ?? null
      })
    case 'targets-loaded':
      return finish({
        ...state,
        targets: (event.targets ?? []).map((t) => ({
          gameVersion: t.gameVersion,
          title: t.title,
          clientFolder: stringOrNull(t.clientFolder),
          filePath: null,
          lastUploadAt: stringOrNull(t.lastUploadAt),
          pathOverride: stringOrNull(t.pathOverride)
        }))
      })
    case 'folder-set': {
      const wowFolder = event.wowFolder ?? null
      if (wowFolder === null) {
        return finish({ ...state, wowFolder: null, status: 'needs-setup', message: 'Choose your World of Warcraft folder', statusAt: null })
      }
      const leaving = state.status === 'needs-setup'
      return finish({ ...state, wowFolder, status: leaving ? 'idle' : state.status, message: leaving ? '' : state.message })
    }
    case 'file-found': {
      const filePath = event.filePath ?? null
      const next = { ...state, targets: mapTarget(state, event.gameVersion, (t) => ({ ...t, filePath })) }
      // R42: derived from the targets, so it clears once every target has a file.
      if (next.targets.some((t) => t.filePath === null)) next.message = GRM_NOT_FOUND
      else if (next.message === GRM_NOT_FOUND) next.message = ''
      return finish(next)
    }
    case 'path-override-set':
      return finish({
        ...state,
        targets: mapTarget(state, event.gameVersion, (t) => ({ ...t, pathOverride: stringOrNull(event.pathOverride) }))
      })
    case 'status': {
      const next = { ...state, status: event.status, message: event.message ?? '', statusAt: stringOrNull(event.at) }
      if (event.gameVersion && event.lastUploadAt !== undefined) {
        next.targets = mapTarget(state, event.gameVersion, (t) => ({ ...t, lastUploadAt: event.lastUploadAt }))
      }
      return finish(next)
    }
    default:
      return state
  }
}
