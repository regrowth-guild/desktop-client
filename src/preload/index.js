import { contextBridge, ipcRenderer } from 'electron'
import { CHANNELS } from '../shared/ipcChannels.js'

// The only bridge between the sandboxed renderer and the main process. Built as one CommonJS bundle
// (out/preload/index.cjs). It exposes one named function per channel; ipcRenderer itself, and any function
// that takes a channel name, are never exposed. The main process validates every argument.

contextBridge.exposeInMainWorld('regrowthDesktop', {
  /** @returns {Promise<AppState>} */
  getState: () => ipcRenderer.invoke(CHANNELS.getState),
  /** Calls `callback(state)` on every AppState change. Returns an unsubscribe function. */
  onState: (callback) => {
    const handler = (_event, state) => callback(state)
    ipcRenderer.on(CHANNELS.state, handler)
    return () => ipcRenderer.removeListener(CHANNELS.state, handler)
  },
  /** Opens the folder picker. @returns {Promise<string|null>} the chosen WoW folder, or null. */
  chooseWowFolder: () => ipcRenderer.invoke(CHANNELS.chooseWowFolder),
  /** @returns {Promise<{ok: boolean, reason?: string, message?: string, filePath?: string|null}>} */
  setPathOverride: (gameVersion, path) => ipcRenderer.invoke(CHANNELS.setPathOverride, gameVersion, path),
  syncNow: () => ipcRenderer.invoke(CHANNELS.syncNow),
  signIn: () => ipcRenderer.invoke(CHANNELS.signIn),
  cancelSignIn: () => ipcRenderer.invoke(CHANNELS.cancelSignIn),
  copyDiagnostics: () => ipcRenderer.invoke(CHANNELS.copyDiagnostics)
})
