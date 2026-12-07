# Regrowth Desktop

A small tray app for officers of the Regrowth guild. It watches your Guild Roster Manager (GRM) SavedVariables file and sends the Regrowth roster to [regrowth.gg](https://regrowth.gg) whenever World of Warcraft writes it.

GRM sync is the app's first feature. The app is built as a framework for more features later.

## Installing

1. Download `Regrowth-Desktop-Setup-<version>.exe` from the [latest release](https://github.com/regrowth-guild/desktop-client/releases/latest).
2. Run it. It installs for your user only, so you do not need admin rights.
3. Windows SmartScreen may warn about early pilot builds, which are not signed yet. Choose **More info**, then **Run anyway**.

The app updates itself in the background. It installs an update when you quit, or when you choose **Restart to update** in the tray menu.

## How it works

- **It reacts to file changes.** WoW only writes SavedVariables when you log out, disconnect, quit or `/reload`, so the app watches the file instead of polling the game. It also re-checks every 15 minutes.
- **It only sends Regrowth.** Your GRM file holds every guild you have been in, plus notes and other personal data. The app parses the file on your PC and sends only the configured guild's roster.
- **It only sends what changed.** The app compares your roster with the server's current state and uploads only the rows that differ.
- **The newer row wins.** When two officers sync, the row with the later GRM time is kept.
- **You sign in through your browser.** Sign-in uses OAuth with PKCE and a loopback redirect. Tokens are encrypted with Electron's `safeStorage`.

The app finds your WoW install from the registry (or the default install folder), then looks for `WTF/Account/<account>/SavedVariables/Guild_Roster_Manager.lua` in each game folder the server asks it to watch, such as `_forever_`. You can choose the folder, or a specific file, yourself in the settings window.

Closing the window hides it. The app keeps running in the tray, and the tray icon shows its status. Use **Quit** in the tray menu to stop it.

## Platform support

Windows only for now. The code avoids ruling out macOS, but no macOS build is planned.

## Development

### Requirements

- Node.js 24
- npm

### Setup

```sh
npm install
cp .env.example .env
```

Then fill in `.env`:

| Variable | Purpose |
| --- | --- |
| `MAIN_VITE_SITE_URL` | Base URL of the Regrowth site. `http://localhost` is allowed only in development. Release builds need `https://`. |
| `MAIN_VITE_OAUTH_CLIENT_ID` | The "Regrowth Desktop" OAuth client ID from the site. Without it the app cannot sign in. |
| `MAIN_VITE_REVERB_APP_KEY` | Reverb app key for sync confirmations. Must match the server's `REVERB_APP_KEY`. Leave blank to turn confirmations off. |
| `MAIN_VITE_REVERB_HOST`, `_PORT`, `_SCHEME` | Where the Reverb server listens. |

These values are baked in at build time. Never commit `.env`.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the app with hot reload. |
| `npm run build` | Builds the main, preload, worker and renderer bundles into `out/`. |
| `npm test` | Runs the Vitest suite. |
| `npm run dist:win` | Release-env check, build, then a local Windows NSIS installer in `dist/` (no publish). Needs Windows or CI. |
| `npm run release` | Same, but uploads the installer and `latest.yml` to a draft GitHub release, which must then be published (CI does this automatically). Needs `GH_TOKEN`. |

Releases: pushing a `v*` tag runs the release workflow. When signing is enabled, `AZURE_SIGNING_PUBLISHER_NAME` must equal the Artifact Signing certificate's subject CN exactly. Every signed install pins that value in its `app-update.yml` and checks every later update against it, so a mismatch strands officers on that version.

Other scripts in [scripts/](scripts/):

- `node scripts/check-release-env.mjs` fails unless `MAIN_VITE_SITE_URL` is an `https://` URL. Run it before any release build.
- `node scripts/make-tray-icons.mjs` regenerates the tray icons in [resources/tray/](resources/tray/).
- `node scripts/anonymise-fixtures.mjs <forever.lua> <anniversary.lua>` rebuilds the test fixtures from real GRM files. It refuses to write anything if a real name or string would leak into the output.

## Project layout

```
src/
  main/       Main process: lifecycle, window, tray, sign-in, settings, API client, file watching
    features/grm/   GRM discovery, diffing, sync scheduling and the GRM API
  preload/    The context bridge between the window and the main process (built as CommonJS)
  renderer/   The settings window (React 19 and Tailwind 4)
  worker/     Utility process that parses the Lua SavedVariables file off the main thread
  shared/     Code used by both the main process and the renderer, such as IPC channel names
fixtures/     Anonymised GRM files used by the tests
resources/    Tray icons
scripts/      Build and maintenance scripts
```

Most main-process modules take their dependencies (`fs`, `fetch`, the clock and so on) as arguments and import nothing from Electron, so they can be tested without it. [src/main/index.js](src/main/index.js) wires them together.

### Security

- The window runs with `contextIsolation`, `sandbox` and no Node integration, and every permission request is denied.
- IPC handlers accept calls only from the app's own window.
- External links are opened only if they point at the configured site.
- The settings file holds no names, GUIDs, tokens or roster data. The roster cache lives in memory only.
- Logs record statuses and paths, never tokens, headers or request bodies.

### Test fixtures

[fixtures/](fixtures/) holds anonymised copies of real GRM files from WoW Forever and TBC Anniversary. Put real GRM files in `fixtures/private/`, which is git-ignored, and never commit them.

## Troubleshooting

The tray menu and the settings window both have **Copy diagnostics**, which copies the app version, OS, sync status, row counts and GRM version to the clipboard. Paste it into your message when you report a problem.

## Licence

[GNU General Public License v3.0](LICENSE).
