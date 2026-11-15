---
name: electron-development
description: "Use when writing, reviewing or debugging code in the Regrowth Desktop Electron app: main-process modules, the preload bridge, IPC, the utility-process worker, tray and window lifecycle, safeStorage, electron-vite config, electron-builder packaging, fuses, electron-updater, or Vitest tests for any of these. Also use for errors such as 'module not found' in a preload, 'Cannot use import statement' in a preload, '__dirname is not defined', a tray icon that disappears, or a utility process that exits without replying."
license: MIT
---

# Electron Development (Regrowth Desktop)

## Overview

Regrowth Desktop is a Windows tray app. Its stack is fixed. Build with what is listed here, and raise a question with the user before swapping any part of it.

| Concern | Choice |
| --- | --- |
| Language | Plain JavaScript, ES modules (`"type": "module"`). No TypeScript. |
| Build | electron-vite |
| Packaging | electron-builder, NSIS, x64, per-user install |
| Updates | electron-updater, GitHub Releases provider |
| Renderer | React + Tailwind, no router, no Inertia |
| Tests | Vitest, test files beside their module as `*.test.js` |
| Heavy work | `utilityProcess`, never the main process |

## Check the docs for the installed version

Electron ships a new major about every 8 weeks, so do not rely on memory for API details. Read the versions in `package.json`, then query Context7:

| Library | Context7 ID |
| --- | --- |
| Electron | `/electron/electron` |
| electron-vite | `/alex8088/electron-vite-docs` |
| electron-builder and electron-updater | `/websites/electron_build` |

## The four processes

| Process | Source | Can use | Cannot use |
| --- | --- | --- | --- |
| Main | `src/main` | Node, all Electron main modules | DOM |
| Utility (worker) | `src/worker` | Node, `process.parentPort` | Electron main modules, DOM |
| Preload | `src/preload` | `contextBridge`, `ipcRenderer`, and Node's `events`, `timers`, `url` only | Any npm package at runtime, `fs`, `path` |
| Renderer | `src/renderer` | DOM, `window.regrowthDesktop` | Node, Electron |

## Rules

### 1. Keep `electron` out of logic modules

Vitest runs in plain Node, where `import 'electron'` gives a file path, not the API. So every module with logic takes its dependencies as arguments (`fetch`, `fs`, `clock`, `safeStorage`, `execFile`), and only the glue files import `electron`: `src/main/index.js`, `tray.js` and `parseInWorker.js`. A module that imports `electron` cannot be unit-tested, so move its logic out.

```js
// src/main/tokenStore.js: testable, no electron import
export function createTokenStore({ filePath, fs, safeStorage, platform }) { /* ... */ }

// src/main/index.js: glue
import { app, safeStorage } from 'electron'
const tokenStore = createTokenStore({ filePath, fs, safeStorage, platform: process.platform })
```

### 2. The main process is ESM

- `__dirname` and `require` do not exist. Use `import.meta.dirname`.
- `electron-updater` is CommonJS: `import electronUpdater from 'electron-updater'`, then `const { autoUpdater } = electronUpdater`.
- `safeStorage`, `utilityProcess.fork`, `Tray` and `BrowserWindow` only work after `app.whenReady()`.

### 3. The preload is a single CommonJS bundle

A sandboxed preload cannot be an ES module and cannot load npm packages at runtime. Build it as `.cjs` with everything bundled in:

```js
// electron.vite.config.js
preload: {
  build: {
    externalizeDeps: false,
    rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
  },
},
```

The bridge exposes one function per IPC channel. Never expose `ipcRenderer` itself or a function that takes a channel name. Every listener returns its own unsubscribe function, and React effects return it as their cleanup.

```js
contextBridge.exposeInMainWorld('regrowthDesktop', {
  getState: () => ipcRenderer.invoke('app:get-state'),
  onState: (callback) => {
    const handler = (_event, state) => callback(state)
    ipcRenderer.on('app:state', handler)
    return () => ipcRenderer.removeListener('app:state', handler)
  },
})
```

### 4. Every window is locked down

```js
new BrowserWindow({
  webPreferences: {
    preload: path.join(import.meta.dirname, '../preload/index.cjs'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webviewTag: false,
  },
})
```

- `setWindowOpenHandler(() => ({ action: 'deny' }))`, and `will-navigate` is prevented for any URL outside the renderer.
- Every `shell.openExternal` call goes through `isSafeExternalUrl` (`src/main/security.js`). An unchecked `file:` or `javascript:` URL is code execution.
- The renderer's CSP is `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:`. After changing it, run `npm run dev` and check the window still renders, because the dev server's React refresh needs more than the production build does.

### 5. IPC: request and reply, validated in main

- Use `ipcRenderer.invoke` with `ipcMain.handle`. Channel names are static strings with a feature prefix (`app:`, `grm:`).
- The renderer is untrusted. Each handler checks the type and length of every argument before using it. A path from the renderer is only ever used after a check; a URL from the renderer is never opened.
- Only an Error's `message` crosses IPC. Return `{ ok: true, ... }` or `{ ok: false, reason, message }` instead of throwing.
- Tokens, the OAuth client and update controls stay in main. No channel returns a token.

### 6. Heavy work runs in a utility process

```js
// main
const child = utilityProcess.fork(workerPath, [], {
  execArgv: ['--max-old-space-size=1024'],
  serviceName: 'SavedVariables parser',
})
child.postMessage(request)
child.once('message', resolve)
child.once('exit', (code) => reject(new Error(`Worker exited with code ${code}`)))

// worker
process.parentPort.on('message', (event) => {
  process.parentPort.postMessage(routeRequest(event.data))
})
```

- An out-of-memory worker exits without replying, so the `exit` handler is what reports it.
- Never use `child_process.fork`. It throws once the `runAsNode` fuse is off (rule 9).
- Fork per request and kill the child after its reply.

### 7. Tray app lifecycle

- Keep the `Tray` in a module-level variable. A tray held only in a local variable is garbage-collected and its icon vanishes.
- `app.requestSingleInstanceLock()` first; quit if it returns false, and focus the window on `second-instance`.
- Handle `window-all-closed` without quitting. Closing the window hides it; only the tray's "Quit" sets an `isQuitting` flag and calls `app.quit()`.
- Call `app.setAppUserModelId('gg.regrowth.desktop')` on Windows.
- Call `app.setLoginItemSettings({ openAtLogin: true })` and the updater only when `app.isPackaged`. In dev they would register or update `electron.exe`.

### 8. Secrets and logs

- Tokens are stored only through `safeStorage`, after checking `isEncryptionAvailable()`.
- Never log a token, an `Authorization` header or a GRM note field. The logger masks keys matching `/token|authorization/i`; do not work around it by logging a string.
- Build-time values come from `MAIN_VITE_*` variables in the git-ignored `.env`. Nothing secret is committed, because the repo is public.

### 9. Packaging

- `appId: gg.regrowth.desktop` and `productName: Regrowth Desktop` are permanent.
- Keep `asar` on and flip the fuses in `electron-builder.yml`:

```yaml
electronFuses:
  runAsNode: false
  enableNodeOptionsEnvironmentVariable: false
  enableNodeCliInspectArguments: false
  enableEmbeddedAsarIntegrityValidation: true
  onlyLoadAppFromAsar: true
  grantFileProtocolExtraPrivileges: false
```

- After changing fuses, install a packaged build and confirm that the worker still parses a real file with its heap cap, and that the renderer still loads.
- NSIS cannot be built on macOS. Windows installers come from CI or a Windows machine.
- A release is only usable by electron-updater once `latest.yml` is uploaded with the installer.

## Common mistakes

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Unable to load preload scripts -> module not found` | Preload imports a package that was left external | `externalizeDeps: false` for the preload |
| `Cannot use import statement outside a module` in the preload | Preload built as ESM | Output `.cjs` (rule 3) |
| `__dirname is not defined` | ESM main | `import.meta.dirname` |
| Vitest fails on `import ... from 'electron'` | Logic module imports Electron | Inject the dependency (rule 1) |
| Tray icon disappears after a while | Tray was garbage-collected | Module-level reference |
| App quits when the window closes | Default `window-all-closed` behaviour | Rule 7 |
| Worker promise never settles | No `exit` handler | Reject on `exit` (rule 6) |
| `autoUpdater` is undefined | Named import from a CommonJS package | Default import, then destructure |
| Update check throws in dev | Updater ran unpackaged | Guard with `app.isPackaged` |

## Before a release

- [ ] Every `BrowserWindow` matches rule 4.
- [ ] The preload exposes named functions only, and no dynamic channel names exist.
- [ ] Every `ipcMain.handle` validates its arguments.
- [ ] Every `shell.openExternal` call goes through `isSafeExternalUrl`.
- [ ] `npm audit --audit-level=high` is clean and the lockfile is committed.
- [ ] No source maps, `.env` or private fixtures are in the packaged app.
- [ ] The fuses in rule 9 are set, and a packaged build was smoke-tested.
- [ ] The tag matches `package.json`'s version.

## Credits

The security checklist is adapted from `jwynia/agent-skills` (`electron-best-practices`, MIT). The fuses and ASAR-integrity guidance is adapted from `jamditis/claude-skills-journalism` (`electron-dev`, MIT).
