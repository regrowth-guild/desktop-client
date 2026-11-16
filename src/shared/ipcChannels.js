// The only IPC channels between the preload bridge and the main process. Static names with a feature prefix.
// Shared by src/main/ipc.js and src/preload/index.js (bundled into the preload, so it imports nothing).
export const CHANNELS = Object.freeze({
  getState: 'app:get-state',
  state: 'app:state', // main -> renderer broadcast of AppState
  chooseWowFolder: 'app:choose-wow-folder',
  setPathOverride: 'grm:set-path-override',
  syncNow: 'grm:sync-now',
  signIn: 'app:sign-in',
  cancelSignIn: 'app:cancel-sign-in',
  copyDiagnostics: 'app:copy-diagnostics'
})
