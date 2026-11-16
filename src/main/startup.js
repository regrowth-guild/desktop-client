import { initialAppState, reduceAppState } from './appState.js'
import { normaliseWowFolder } from './features/grm/discovery.js'
import { savedVariablesAccountDir } from './features/grm/findSavedVariables.js'
import { TICK_INTERVAL_MS } from './features/grm/syncScheduler.js'

// The running app's flow (spec § 12.2 from start-up to watching the files, § 12.3), and the actions behind
// the window and the tray. No Electron import: index.js injects every dependency.
//
// createStartup({tokenStore, settings, grmApi, signIn, detectWowFolder, discovery, scheduler, confirmations,
//                isDirectory, configError, log, onState, onShowWindow, onProblem, setTimeout, clearTimeout, platform})
//   -> {start, signIn, cancelSignIn, setWowFolder, setPathOverride, syncNow, getState, diagnosticsFacts,
//       fileFound, handleStatus, handleSignedOut, shutdown}
//
// Start-up:
//  1. Load the tokens. With none: signed-out (the window opens on the Sign in panel) and sign-in starts.
//  2. With tokens (or after signing in): start the sync confirmations, fetch the targets, then use the
//     stored WoW folder, or detect one and store it.
//  3. Find a file per target (discovery), hand the found files to the scheduler (setFiles before start),
//     and start it. The scheduler checks each file once, then watches.
//  4. No folder (or a stored one that is gone): needs-setup, until the officer picks one.
//  5. A target without a file: "GRM not found", and discovery watches its WTF/Account folder.
//  6. Every 15 minutes while watching (I3, M9), discovery.recheck() makes the account choice again for every
//     target (an officer who switches accounts is synced without a restart) and searches again for the
//     missing files. The scheduler is not restarted: hashing still dedupes unchanged files.
//
// Each run of steps 2-3 carries a run number; a newer run (sign-out, a new folder, a new override) makes
// an older one stop at its next await.
//
// Sign-out (`handleSignedOut`) is idempotent: the API client may call it again after the app's own
// sign-out, and the scheduler's 'signed-out' status calls it too.
//
// Nothing here logs or puts in AppState a token, a name, a GUID or roster data. Messages are fixed text.

const noop = () => {}
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }

/** Delays before fetching the targets again after a failure, in minutes, repeating the last. */
export const TARGET_RETRY_MINUTES = Object.freeze([1, 5, 15, 60])
const SIGN_IN_REASONS = new Set(['timeout', 'denied', 'state', 'exchange', 'cancelled', 'too-many-clients', 'browser', 'server'])
const IDLE_MESSAGE = 'Watching for GRM changes.'

export const STARTUP_MESSAGES = Object.freeze({
  forbidden: 'Your regrowth.gg account cannot upload GRM data. Ask an officer to check your permissions, then choose Sync now.',
  unreachable: (minutes) =>
    `regrowth.gg could not be reached. The app will try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  refused: (minutes) =>
    `regrowth.gg refused the request for game versions. The app will try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  noTargets: 'regrowth.gg has no game versions to sync yet.',
  folderGone: 'The World of Warcraft folder could not be found. Choose it again.',
  storage: 'Secure storage for your sign-in is not available on this PC, so the app cannot stay signed in.',
  saveFailed: 'The setting could not be saved. Please try again.',
  badOverride:
    'The path must be inside your World of Warcraft folder and end in WTF\\Account\\<account>\\SavedVariables\\Guild_Roster_Manager.lua, where <account> is one account folder name or * for every account, with no wildcards before WTF.'
})

export function createStartup({
  tokenStore,
  settings,
  grmApi,
  signIn: startSignIn,
  detectWowFolder,
  discovery,
  scheduler,
  confirmations = null,
  isDirectory,
  configError = null,
  log = NOOP_LOG,
  onState = noop,
  onShowWindow = noop,
  onProblem = noop,
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearTimer = (t) => globalThis.clearTimeout(t),
  platform = process.platform
}) {
  let state = initialAppState
  let targets = null // Target[] from the last successful fetch
  let run = 0
  let session = null // the sign-in in progress
  let retryTimer = null
  let recheckTimer = null
  let retryAttempt = 0
  let lastStatus = null // the scheduler's last status (rowCounts and addonVersion for diagnostics)
  let lastProblem = null
  let stopped = false

  const grm = () => settings.get().features.grm
  const clientFolders = () => (targets ?? []).map((t) => t.clientFolder).filter((c) => typeof c === 'string' && c !== '')

  function dispatch(event) {
    const prev = state
    state = reduceAppState(state, event)
    if (state === prev) return
    try {
      onState(state)
    } catch (err) {
      log.error('AppState broadcast failed.', { error: err })
    }
    if (state.showWindow && !prev.showWindow) onShowWindow()
  }

  // M4: one notification per problem kind and game version, not per text (the clock-skew seconds and the
  // retry minutes change from one attempt to the next). `key` falls back to the text without a kind.
  function problem(message, key = message) {
    if (key === lastProblem) return
    lastProblem = key
    try {
      onProblem(message)
    } catch {
      // a notification must never break the flow
    }
  }

  function warn(message, kind) {
    dispatch({ type: 'status', status: 'warning', message })
    problem(message, `startup:${kind}`)
  }

  function clearRetry() {
    if (retryTimer !== null) clearTimer(retryTimer)
    retryTimer = null
  }

  function clearRecheck() {
    if (recheckTimer !== null) clearTimer(recheckTimer)
    recheckTimer = null
  }

  // Step 6. Tied to the run that armed it: a newer run, a sign-out or a shutdown stops it.
  function armRecheck(my) {
    clearRecheck()
    recheckTimer = setTimer(() => {
      recheckTimer = null
      if (my !== run || stopped || !state.linked) return
      Promise.resolve()
        .then(() => discovery.recheck())
        .catch((err) => log.error('GRM file recheck failed.', { error: err }))
      armRecheck(my)
    }, TICK_INTERVAL_MS)
  }

  // scheduler.stop() can leave 'uploading' as the last status it emitted (Task 9s carry-over).
  function stopScheduler() {
    clearRecheck()
    scheduler.stop()
    if (state.status === 'uploading') dispatch({ type: 'status', status: 'idle', message: IDLE_MESSAGE })
  }

  function startScheduler() {
    Promise.resolve()
      .then(() => scheduler.start())
      .catch((err) => log.error('The sync scheduler failed to start.', { error: err }))
  }

  // ---- Steps 2 to 5 ----

  async function refresh() {
    const my = ++run
    clearRetry()
    try {
      confirmations?.start()
    } catch (err) {
      log.warn('Sync confirmations could not start.', { error: err })
    }
    let result
    try {
      result = await grmApi.getTargets()
    } catch (err) {
      log.error('Fetching the targets threw.', { error: err })
      result = { kind: 'retry', retryAfterSeconds: null }
    }
    if (my !== run) return
    if (result?.kind !== 'targets') return targetsFailed(result ?? {}, my)
    retryAttempt = 0
    targets = result.targets
    const g = grm()
    dispatch({
      type: 'targets-loaded',
      targets: targets.map((t) => ({
        gameVersion: t.gameVersion,
        title: typeof t.title === 'string' && t.title !== '' ? t.title : t.gameVersion,
        clientFolder: typeof t.clientFolder === 'string' ? t.clientFolder : null,
        lastUploadAt: g.lastUploadAt[t.gameVersion] ?? null,
        pathOverride: g.pathOverrides[t.gameVersion] ?? null
      }))
    })
    if (targets.length === 0) dispatch({ type: 'status', status: 'idle', message: STARTUP_MESSAGES.noTargets })
    await locate(my)
  }

  function targetsFailed(result, my) {
    const kind = result.kind
    log.warn('Could not fetch the GRM targets.', { kind: typeof kind === 'string' ? kind : 'unknown' })
    if (kind === 'signed-out') return handleSignedOut()
    if (kind === 'forbidden') return warn(STARTUP_MESSAGES.forbidden, 'targets-forbidden')
    const index = Math.min(retryAttempt, TARGET_RETRY_MINUTES.length - 1)
    retryAttempt += 1
    const retryAfter = Number.isFinite(result.retryAfterSeconds) && result.retryAfterSeconds > 0 ? result.retryAfterSeconds * 1000 : 0
    const delay = Math.max(TARGET_RETRY_MINUTES[index] * 60_000, retryAfter)
    const minutes = Math.ceil(delay / 60_000)
    if (kind === 'retry') dispatch({ type: 'status', status: 'idle', message: STARTUP_MESSAGES.unreachable(minutes) })
    else warn(STARTUP_MESSAGES.refused(minutes), 'targets-refused')
    retryTimer = setTimer(() => {
      retryTimer = null
      if (my === run && state.linked && !stopped) refresh().catch((err) => log.error('Refresh failed.', { error: err }))
    }, delay)
  }

  async function locate(my) {
    let folder = settings.get().wowFolder
    if (folder) {
      if (!(await safeIsDirectory(folder))) {
        if (my !== run) return
        // Kept in settings (it may be a drive that is not mounted yet); the officer can pick it again.
        log.warn('The stored WoW folder was not found.')
        await stopWatching()
        dispatch({ type: 'folder-set', wowFolder: null })
        dispatch({ type: 'status', status: 'needs-setup', message: STARTUP_MESSAGES.folderGone })
        return
      }
    } else {
      try {
        folder = await detectWowFolder({ clientFolders: clientFolders() })
      } catch (err) {
        log.warn('WoW folder detection failed.', { error: err })
        folder = null
      }
      if (my !== run) return
      if (folder) {
        log.info('WoW folder detected.')
        await saveSetting({ wowFolder: folder })
      }
    }
    if (my !== run) return
    if (!folder) {
      log.info('No WoW folder: needs setup.')
      await stopWatching()
      dispatch({ type: 'folder-set', wowFolder: null })
      return
    }
    dispatch({ type: 'folder-set', wowFolder: folder })
    await discover(my)
  }

  async function discover(my) {
    if (!targets || !state.wowFolder) return
    stopScheduler()
    const found = await discovery.run({ wowFolder: state.wowFolder, targets, overrides: grm().pathOverrides })
    if (found === null || my !== run) return
    scheduler.setFiles(found)
    startScheduler()
    armRecheck(my)
  }

  async function stopWatching() {
    stopScheduler()
    try {
      await discovery.close()
    } catch {
      // never fatal
    }
  }

  async function safeIsDirectory(folder) {
    try {
      return Boolean(await isDirectory(folder))
    } catch {
      return false
    }
  }

  async function saveSetting(patch) {
    try {
      await settings.update(patch)
      return true
    } catch (err) {
      log.error('Could not save the settings.', { error: err })
      return false
    }
  }

  // ---- Sign-in and sign-out ----

  function signIn() {
    if (configError) {
      dispatch({ type: 'sign-in-failed', reason: 'config', message: configError })
      return { ok: false, reason: 'config', message: configError }
    }
    if (state.linked) return { ok: false, reason: 'linked', message: 'Already signed in.' }
    if (session) return { ok: true }
    dispatch({ type: 'sign-in-started' })
    let current
    try {
      current = startSignIn()
    } catch (err) {
      log.error('Sign-in could not start.', { error: err })
      dispatch({ type: 'sign-in-failed', reason: 'server' })
      return { ok: false, reason: 'server', message: 'Sign-in could not start. Please try again.' }
    }
    session = current
    log.info('Sign-in started.')
    current.done.then(
      (tokens) => {
        if (session !== current) return
        session = null
        try {
          tokenStore.save(tokens)
        } catch (err) {
          log.error('Could not store the tokens.', { error: err })
          dispatch({ type: 'sign-in-failed', reason: 'storage', message: STARTUP_MESSAGES.storage })
          return
        }
        log.info('Signed in.')
        dispatch({ type: 'linked' })
        refresh().catch((err) => log.error('Refresh failed.', { error: err }))
      },
      (err) => {
        if (session !== current) return
        session = null
        const reason = SIGN_IN_REASONS.has(err?.reason) ? err.reason : 'exchange'
        log.warn('Sign-in failed.', { reason })
        // A SignInError's message is safe to show (for too-many-clients it is the server's own message).
        const message = err?.name === 'SignInError' && typeof err.message === 'string' ? err.message : undefined
        dispatch({ type: 'sign-in-failed', reason, message })
      }
    )
    return { ok: true }
  }

  function cancelSignIn() {
    session?.cancel()
    return { ok: true }
  }

  function handleSignedOut() {
    if (!state.linked && state.status === 'signed-out') return
    run += 1
    clearRetry()
    stopScheduler()
    try {
      confirmations?.stop()
    } catch {
      // never fatal
    }
    discovery.close().catch(noop)
    try {
      tokenStore.clear()
    } catch (err) {
      log.error('Could not clear the stored tokens.', { error: err })
    }
    targets = null
    lastProblem = null
    log.info('Signed out.')
    dispatch({ type: 'signed-out' })
  }

  // ---- Discovery ----

  // discovery.onFileFound: index.js wires it here (discovery is created before startup).
  function fileFound(gameVersion, filePath) {
    if (stopped) return
    dispatch({ type: 'file-found', gameVersion, filePath: filePath ?? null })
  }

  // ---- Scheduler statuses ----

  function handleStatus(status) {
    if (!status || typeof status.status !== 'string' || stopped) return
    lastStatus = status
    if (status.status === 'signed-out') return handleSignedOut()
    const gameVersion = typeof status.gameVersion === 'string' ? status.gameVersion : undefined
    const uploadedAt = gameVersion ? grm().lastUploadAt[gameVersion] ?? null : null
    // "Uploaded at" shows the time the sync started, which is the saved lastUploadAt.
    const at = status.status === 'uploaded' && uploadedAt ? uploadedAt : status.at
    const event = { type: 'status', status: status.status, message: status.message ?? '', at }
    if (gameVersion) Object.assign(event, { gameVersion, lastUploadAt: uploadedAt })
    dispatch(event)
    if (status.status === 'warning') {
      const kind = typeof status.problem === 'string' ? status.problem : null
      problem(status.message ?? '', kind === null ? undefined : `${kind}|${gameVersion ?? ''}`)
    }
    else if (status.status !== 'uploading') lastProblem = null
  }

  // ---- Window actions ----

  async function setWowFolder(chosen) {
    if (typeof chosen !== 'string' || chosen === '') return { ok: false, reason: 'invalid', message: 'No folder chosen.' }
    const folder = normaliseWowFolder(chosen, { clientFolders: clientFolders() })
    if (!(await safeIsDirectory(folder))) {
      return { ok: false, reason: 'invalid', message: 'That folder could not be opened.' }
    }
    if (!(await saveSetting({ wowFolder: folder }))) return { ok: false, reason: 'save-failed', message: STARTUP_MESSAGES.saveFailed }
    log.info('WoW folder chosen.')
    const my = ++run
    dispatch({ type: 'folder-set', wowFolder: folder })
    if (state.linked) {
      if (targets) await discover(my)
      else refresh().catch((err) => log.error('Refresh failed.', { error: err }))
    }
    return { ok: true, wowFolder: folder }
  }

  async function setPathOverride(gameVersion, value) {
    const target = targets?.find((t) => t.gameVersion === gameVersion)
    if (!target) return { ok: false, reason: 'unknown-target', message: 'Unknown game version.' }
    const override = typeof value === 'string' && value.trim() !== '' ? value.trim() : null
    if (override !== null) {
      if (!state.wowFolder) {
        return { ok: false, reason: 'needs-setup', message: 'Choose your World of Warcraft folder first.' }
      }
      // R44c: the exact rule findSavedVariables applies, so a saved override is never silently refused.
      if (savedVariablesAccountDir(state.wowFolder, override, platform) === null) {
        return { ok: false, reason: 'invalid', message: STARTUP_MESSAGES.badOverride }
      }
    }
    const next = {}
    for (const [key, v] of Object.entries(grm().pathOverrides)) if (key !== gameVersion) next[key] = v
    if (override !== null) next[gameVersion] = override
    if (!(await saveSetting({ features: { grm: { pathOverrides: next } } }))) {
      return { ok: false, reason: 'save-failed', message: STARTUP_MESSAGES.saveFailed }
    }
    log.info('GRM path override changed.', { gameVersion, cleared: override === null })
    dispatch({ type: 'path-override-set', gameVersion, pathOverride: override })
    if (state.linked && state.wowFolder) await discover(++run)
    const filePath = state.targets.find((t) => t.gameVersion === gameVersion)?.filePath ?? null
    return { ok: true, filePath }
  }

  function syncNow() {
    if (!state.linked) return { ok: false, reason: 'signed-out', message: 'Sign in to regrowth.gg first.' }
    if (!targets) {
      refresh().catch((err) => log.error('Refresh failed.', { error: err }))
      return { ok: true }
    }
    if (!state.wowFolder) return { ok: false, reason: 'needs-setup', message: 'Choose your World of Warcraft folder first.' }
    lastProblem = null
    discovery.rediscoverMissing().catch(noop)
    Promise.resolve()
      .then(() => scheduler.syncNow())
      .catch((err) => log.error('Sync now failed.', { error: err }))
    return { ok: true }
  }

  async function start() {
    stopped = false
    // Without an API client (an unusable site URL) nothing can be fetched: show the configuration message.
    const tokens = grmApi ? tokenStore.load() : null
    if (!tokens) {
      log.info('No stored tokens: signing in.')
      dispatch({ type: 'signed-out' })
      signIn()
      return
    }
    dispatch({ type: 'linked' })
    await refresh()
  }

  async function shutdown() {
    stopped = true
    run += 1
    clearRetry()
    clearRecheck()
    const current = session
    session = null
    current?.cancel()
    scheduler.stop()
    try {
      confirmations?.stop()
    } catch {
      // never fatal
    }
    await discovery.close().catch(noop)
  }

  /** The whitelisted facts for "Copy diagnostics" (the logger formats and filters them). */
  function diagnosticsFacts() {
    return {
      status: { status: state.status, message: state.message },
      rowCounts: lastStatus?.rowCounts,
      addonVersion: lastStatus?.addonVersion
    }
  }

  return {
    start,
    signIn,
    cancelSignIn,
    setWowFolder,
    setPathOverride,
    syncNow,
    getState: () => state,
    diagnosticsFacts,
    fileFound,
    handleStatus,
    handleSignedOut,
    shutdown
  }
}
