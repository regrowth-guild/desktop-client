import { GRM_NOT_FOUND, IDLE_MESSAGE } from '../shared/statusMessages.js'
// What the tray shows for an AppState (spec § 12.9). Pure, so tray.js (the Electron glue) stays thin.
//
// Tray states: idle (linked and idle), uploading, uploaded, synced, needs-setup, warning and signed-out.
// Each has a 16x16 and a 32x32 icon in resources/tray (`<name>.png` and `<name>@2x.png`).

export const TRAY_ICONS = Object.freeze(['idle', 'uploading', 'uploaded', 'synced', 'needs-setup', 'warning', 'signed-out'])

const MAX_LINE = 100

const missingFile = (state) => state.linked && state.wowFolder !== null && state.targets.some((t) => t.filePath === null)

const timeOf = (iso, formatTime) => {
  if (typeof iso !== 'string') return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? formatTime(new Date(ms)) : null
}

const defaultFormatTime = (date) => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const clip = (text) => (text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1).trimEnd()}…` : text)

/** The icon name for the state: one of TRAY_ICONS. */
export function trayIconName(state) {
  if (!state.linked) return 'signed-out'
  // Only the needs-setup status means setup: a start-up whose targets failed also has no folder yet (F1).
  if (state.status === 'needs-setup') return 'needs-setup'
  if (state.status === 'warning') return 'warning'
  if (state.status === 'uploading' || state.status === 'uploaded' || state.status === 'synced') return state.status
  if (missingFile(state)) return 'warning'
  return 'idle'
}

/** The one-line status shown at the top of the tray menu and in the tooltip. */
export function trayStatusLine(state, { formatTime = defaultFormatTime } = {}) {
  if (state.signingIn) return 'Signing in…'
  if (!state.linked) return state.status === 'starting' ? 'Starting…' : 'Signed out'
  switch (state.status) {
    case 'starting':
      return 'Starting…'
    case 'needs-setup':
      return 'Needs setup: choose your World of Warcraft folder'
    case 'uploading':
      return 'Uploading…'
    case 'uploaded': {
      const at = timeOf(state.statusAt, formatTime)
      return at ? `Uploaded at ${at}` : 'Uploaded'
    }
    case 'synced': {
      const at = timeOf(state.statusAt, formatTime)
      return at ? `Synced at ${at}` : 'Synced'
    }
    case 'warning':
      return clip(`Warning: ${state.message || 'something needs your attention'}`)
    default:
      if (missingFile(state)) return GRM_NOT_FOUND
      return clip(state.message || IDLE_MESSAGE)
  }
}

/**
 * The tray menu as plain items. `action` names the handler tray.js wires up: open, sync-now,
 * copy-diagnostics, restart-to-update (only once an update is downloaded: options.updateVersion) or quit.
 */
export function trayMenuItems(state, options) {
  const restart = options?.updateVersion
    ? [{ label: `Restart to update to v${options.updateVersion}`, action: 'restart-to-update' }]
    : []
  return [
    { label: trayStatusLine(state, options), enabled: false },
    { type: 'separator' },
    { label: 'Open Regrowth Desktop', action: 'open' },
    // Enabled whenever linked: syncNow refetches the targets when they never loaded (F1).
    { label: 'Sync now', action: 'sync-now', enabled: state.linked },
    { label: 'Copy diagnostics', action: 'copy-diagnostics' },
    ...restart,
    { type: 'separator' },
    { label: 'Quit', action: 'quit' }
  ]
}
