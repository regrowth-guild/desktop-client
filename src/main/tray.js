import { Menu, Tray, nativeImage } from 'electron'
import { trayIconName, trayMenuItems, trayStatusLine } from './trayModel.js'
// Imported with ?asset from electron-vite's public directory (resources/): each resolves to the file's
// path at run time. nativeImage loads the matching `@2x` file beside it on high-DPI screens.
import idleIcon from '../../resources/tray/idle.png?asset'
import uploadingIcon from '../../resources/tray/uploading.png?asset'
import uploadedIcon from '../../resources/tray/uploaded.png?asset'
import syncedIcon from '../../resources/tray/synced.png?asset'
import needsSetupIcon from '../../resources/tray/needs-setup.png?asset'
import warningIcon from '../../resources/tray/warning.png?asset'
import signedOutIcon from '../../resources/tray/signed-out.png?asset'

// The tray icon and menu (spec § 12.9). What to show comes from trayModel.js; this file only wires it to
// Electron. The Tray is held at module level: one held only in a local variable is garbage-collected and
// its icon disappears.

const ICON_PATHS = {
  idle: idleIcon,
  uploading: uploadingIcon,
  uploaded: uploadedIcon,
  synced: syncedIcon,
  'needs-setup': needsSetupIcon,
  warning: warningIcon,
  'signed-out': signedOutIcon
}

let tray = null
const images = new Map()

const imageFor = (name) => {
  if (!images.has(name)) images.set(name, nativeImage.createFromPath(ICON_PATHS[name] ?? ICON_PATHS.idle))
  return images.get(name)
}

/**
 * Creates the tray. `actions`: {open, syncNow, copyDiagnostics, restartToUpdate, quit}. Returns {update(state), setUpdateVersion(version), destroy()}.
 */
export function createTray(state, actions) {
  const handlers = {
    open: actions.open,
    'sync-now': actions.syncNow,
    'copy-diagnostics': actions.copyDiagnostics,
    'restart-to-update': actions.restartToUpdate,
    quit: actions.quit
  }
  let iconName = null
  let updateVersion = null
  let lastState = state

  tray = new Tray(imageFor(trayIconName(state)))
  // Windows opens the context menu on right-click; a left click opens the window.
  tray.on('click', () => actions.open())

  function update(next) {
    if (!tray) return
    lastState = next
    const name = trayIconName(next)
    if (name !== iconName) {
      iconName = name
      tray.setImage(imageFor(name))
    }
    tray.setToolTip(`Regrowth Desktop: ${trayStatusLine(next)}`)
    const template = trayMenuItems(next, { updateVersion }).map(({ action, ...item }) =>
      action ? { ...item, click: () => handlers[action]?.() } : item
    )
    tray.setContextMenu(Menu.buildFromTemplate(template))
  }

  update(state)
  return {
    update,
    setUpdateVersion(version) {
      updateVersion = version
      update(lastState)
    },
    destroy() {
      tray?.destroy()
      tray = null
    }
  }
}
