import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import electronUpdater from 'electron-updater'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, safeStorage, session, shell } from 'electron'
import { CHANNELS } from '../shared/ipcChannels.js'
import { createApiClient } from './apiClient.js'
import { createLogger } from './logger.js'
import { createSettings } from './settings.js'
import { createTokenStore } from './tokenStore.js'
import { signIn } from './signIn.js'
import { hardenWindow, isRendererUrl, isSafeExternalUrl } from './security.js'
import { registerIpc } from './ipc.js'
import { createStartup } from './startup.js'
import { createTray } from './tray.js'
import { createUpdater } from './updater.js'
import { detectWowFolder } from './wowFolder.js'
import { hashFile } from './hashFile.js'
import { parseInWorker } from './parseInWorker.js'
import { watchFiles } from './watchFiles.js'
import { createWorkArea } from './workArea.js'
import { createGrmApi } from './features/grm/grmApi.js'
import { createDiscovery } from './features/grm/discovery.js'
import { findSavedVariables } from './features/grm/findSavedVariables.js'
import { runSync } from './features/grm/runSync.js'
import { createSyncScheduler } from './features/grm/syncScheduler.js'
import { createPusherClient, createSyncConfirmations } from './features/grm/syncConfirmations.js'

// The app's glue (Task 11): lifecycle, the window, the tray and the wiring of every module. The flow itself
// lives in startup.js, the IPC checks in ipc.js and the tray's contents in trayModel.js, which are tested.

const SITE_URL = String(import.meta.env.MAIN_VITE_SITE_URL ?? '').replace(/\/+$/, '')
const CLIENT_ID = String(import.meta.env.MAIN_VITE_OAUTH_CLIENT_ID ?? '').trim()
const REVERB = {
  appKey: String(import.meta.env.MAIN_VITE_REVERB_APP_KEY ?? '').trim(),
  host: import.meta.env.MAIN_VITE_REVERB_HOST,
  port: import.meta.env.MAIN_VITE_REVERB_PORT,
  scheme: import.meta.env.MAIN_VITE_REVERB_SCHEME
}

const clock = { now: () => Date.now() }
const rendererFile = path.join(import.meta.dirname, '../renderer/index.html')
const rendererUrl =
  !app.isPackaged && process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL : pathToFileURL(rendererFile).href

let win = null
let trayHandle = null
let startup = null
let logger = null
let updater = null
let quitting = false
let shutdownStarted = false

// ---- Window ----

function createWindow() {
  win = new BrowserWindow({
    width: 560,
    height: 700,
    minWidth: 420,
    minHeight: 480,
    show: false,
    title: 'Regrowth Desktop',
    backgroundColor: '#231a13',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false
    }
  })
  win.removeMenu()
  hardenWindow(win, { rendererUrl })
  win.on('close', (event) => {
    // Closing the window hides it; only the tray's Quit ends the app.
    if (!quitting) {
      event.preventDefault()
      win.hide()
    }
  })
  win.once('ready-to-show', () => win?.show())
  // One URL string for loading and for the IPC sender check (R44a): loadFile would encode the path itself, and
  // any difference (a non-ASCII user folder, say) would make every IPC call look untrusted.
  win.loadURL(rendererUrl)
}

function showWindow() {
  if (!win || win.isDestroyed()) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function isTrustedSender(event) {
  return Boolean(win && !win.isDestroyed() && event.sender === win.webContents && isRendererUrl(event.senderFrame?.url, rendererUrl))
}

function broadcast(state) {
  if (win && !win.isDestroyed()) win.webContents.send(CHANNELS.state, state)
  trayHandle?.update(state)
}

function notify(message) {
  if (!message || !Notification.isSupported()) return
  const n = new Notification({ title: 'Regrowth Desktop', body: message })
  n.on('click', () => showWindow())
  n.show()
}

function quit() {
  quitting = true
  app.quit()
}

// ---- Wiring ----

function main() {
  if (process.platform === 'win32') app.setAppUserModelId('gg.regrowth.desktop')
  // The window loads only the app's own renderer; it never needs a permission (camera, notifications...).
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))

  logger = createLogger({ dir: app.getPath('logs'), fs, clock })
  logger.info('Regrowth Desktop starting.', { version: app.getVersion(), packaged: app.isPackaged })
  process.on('unhandledRejection', (err) => logger.error('Unhandled rejection.', { error: err }))

  const userData = app.getPath('userData')
  const settingsPath = path.join(userData, 'settings.json')
  const firstRun = !fs.existsSync(settingsPath)
  let settings
  try {
    settings = createSettings({ filePath: settingsPath, fs })
  } catch (err) {
    // SettingsReadError: a locked or unreadable file. Never overwrite it with defaults; say so and stop.
    logger.error('Settings could not be read.', { error: err })
    dialog.showErrorBox(
      'Regrowth Desktop',
      `${err?.name === 'SettingsReadError' ? err.message : 'Settings could not be read'}. ` +
        'Close any program that may be using it, then start Regrowth Desktop again.'
    )
    quit()
    return
  }
  // In development this would register electron.exe itself.
  if (firstRun && app.isPackaged) app.setLoginItemSettings({ openAtLogin: true })

  const tokenStore = createTokenStore({ filePath: path.join(userData, 'tokens.bin'), fs, safeStorage, platform: process.platform })
  const device = { id: settings.get().deviceId, name: `Regrowth Desktop on ${os.hostname()}` }

  // Every shell.openExternal call goes through isSafeExternalUrl.
  const openExternal = async (url) => {
    if (!isSafeExternalUrl(url, SITE_URL, app.isPackaged)) throw new Error('Refused to open an unsafe URL')
    await shell.openExternal(url)
  }

  let configError = CLIENT_ID
    ? null
    : 'This build of Regrowth Desktop has no OAuth client ID (MAIN_VITE_OAUTH_CLIENT_ID), so it cannot sign in.'
  let apiClient = null
  try {
    apiClient = createApiClient({
      siteUrl: SITE_URL,
      clientId: CLIENT_ID,
      fetch: globalThis.fetch,
      clock,
      tokenStore,
      device,
      isPackaged: app.isPackaged,
      onSignedOut: () => startup?.handleSignedOut(),
      log: logger
    })
  } catch (err) {
    logger.error('The site URL was refused.', { error: err })
    configError = 'This build of Regrowth Desktop has no usable site URL (MAIN_VITE_SITE_URL), so it cannot sign in.'
  }
  const grmApi = apiClient ? createGrmApi({ apiClient, log: logger, clock }) : null

  // One in-memory roster state cache shared by runSync and the scheduler (R26/R33).
  const cache = new Map()
  const stateCache = { get: (gameVersion) => cache.get(gameVersion), set: (gameVersion, value) => cache.set(gameVersion, value) }
  const workArea = createWorkArea({ fs, baseDir: path.join(app.getPath('temp'), 'regrowth-desktop'), log: logger })
  const parse = ({ filePath, target, includeBans }) =>
    parseInWorker({ type: 'grm:parse', filePath, guildKey: target.guildKey, gameVersion: target.gameVersion, includeBans }).then(
      (reply) => reply?.result ?? reply
    )
  const boundRunSync = ({ snapshot, hash, target }) => runSync({ snapshot, hash, target, grmApi, stateCache, clock, log: logger })

  const scheduler = createSyncScheduler({
    clock,
    settings,
    stateCache,
    hashFile: (filePath) => hashFile(filePath, { createReadStream: fs.createReadStream }),
    parse,
    runSync: boundRunSync,
    workArea,
    onStatus: (status) => startup?.handleStatus(status),
    log: logger
  })

  let confirmations = null
  if (apiClient && REVERB.appKey) {
    confirmations = createSyncConfirmations({
      createClient: createPusherClient(REVERB),
      apiClient,
      deviceId: device.id,
      onConfirmed: (confirmation) => scheduler.confirm(confirmation),
      log: logger
    })
  } else {
    logger.info('No Reverb app key: sync confirmations are off.')
  }

  const probe = (filePath, guildKey) => parseInWorker({ type: 'grm:has-guild', filePath, guildKey })
  const discovery = createDiscovery({
    findFile: ({ wowFolder, target, override, current }) =>
      findSavedVariables({
        wowFolder,
        target,
        override,
        current,
        probe,
        log: (message, meta) => logger.info(message, meta),
        platform: process.platform
      }),
    watchFiles: (paths, onChange) =>
      watchFiles(paths, onChange, { onError: (err) => logger.warn('File watcher error.', { error: err }) }),
    onFileFound: (gameVersion, filePath) => startup?.fileFound(gameVersion, filePath),
    // A recheck chose another account's file (I3): the scheduler forgets the old one before checking the new.
    onFilesChanged: (found) => scheduler.setFiles(found),
    onFileChanged: (target, filePath) =>
      Promise.resolve(scheduler.fileChanged(target, filePath)).catch((err) => logger.error('File check failed.', { error: err })),
    log: logger,
    platform: process.platform
  })

  const execFileAsync = promisify(execFile)
  startup = createStartup({
    tokenStore,
    settings,
    grmApi,
    signIn: () => signIn({ siteUrl: SITE_URL, clientId: CLIENT_ID, device, fetch: globalThis.fetch, openExternal }),
    detectWowFolder: ({ clientFolders } = {}) =>
      detectWowFolder({
        clientFolders,
        platform: process.platform,
        execFile: execFileAsync,
        exists: (p) => fs.promises.access(p).then(() => true, () => false)
      }),
    discovery,
    scheduler,
    confirmations,
    // A directory check without stat: opendir fails for anything that is not a readable directory.
    isDirectory: async (p) => {
      const dir = await fs.promises.opendir(p)
      await dir.close()
      return true
    },
    configError,
    log: logger,
    onState: broadcast,
    onShowWindow: showWindow,
    onProblem: notify,
    platform: process.platform
  })

  const copyDiagnostics = () => {
    clipboard.writeText(
      logger.diagnostics({ appVersion: app.getVersion(), os: `${os.platform()} ${os.release()}`, ...startup.diagnosticsFacts() })
    )
    return { ok: true }
  }

  const chooseWowFolder = async () => {
    const options = { title: 'Choose your World of Warcraft folder', properties: ['openDirectory'] }
    const result = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths?.[0]) return null
    const outcome = await startup.setWowFolder(result.filePaths[0])
    return outcome.ok ? outcome.wowFolder : null
  }

  registerIpc({
    handle: ipcMain.handle.bind(ipcMain),
    isTrustedSender,
    actions: {
      getState: () => startup.getState(),
      chooseWowFolder,
      setPathOverride: (gameVersion, filePath) => startup.setPathOverride(gameVersion, filePath),
      syncNow: () => startup.syncNow(),
      signIn: () => startup.signIn(),
      cancelSignIn: () => startup.cancelSignIn(),
      copyDiagnostics
    },
    log: logger
  })

  trayHandle = createTray(startup.getState(), {
    open: showWindow,
    syncNow: () => startup.syncNow(),
    copyDiagnostics,
    // quitAndInstall must not be blocked by the hide-on-close handler.
    restartToUpdate: () => {
      quitting = true
      electronUpdater.autoUpdater.quitAndInstall()
    },
    quit
  })

  // Never in development: it would try to update electron.exe itself.
  if (app.isPackaged) {
    electronUpdater.autoUpdater.logger = {
      info: (message) => logger.info(String(message)),
      warn: (message) => logger.warn(String(message)),
      error: (message) => logger.error(String(message)),
      debug: (message) => logger.debug(String(message))
    }
    updater = createUpdater({
      autoUpdater: electronUpdater.autoUpdater,
      log: logger,
      onStatus: (status) => {
        if (status.kind === 'downloaded') trayHandle?.setUpdateVersion(status.version)
      }
    })
    updater.start()
  }

  startup.start().catch((err) => logger.error('Start-up failed.', { error: err }))
}

// ---- Lifecycle ----

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (app.isReady()) showWindow()
  })
  // A tray app keeps running with no window open.
  app.on('window-all-closed', () => {})
  app.on('before-quit', (event) => {
    quitting = true
    if (shutdownStarted || !startup) return
    shutdownStarted = true
    event.preventDefault()
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000))
    Promise.race([startup.shutdown(), timeout])
      .catch((err) => logger?.error('Shutdown failed.', { error: err }))
      .finally(() => {
        updater?.stop()
        trayHandle?.destroy()
        app.quit()
      })
  })
  app.whenReady().then(main)
}
