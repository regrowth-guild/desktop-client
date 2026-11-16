import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { createStartup, STARTUP_MESSAGES } from './startup.js'
import { createDiscovery } from './features/grm/discovery.js'
import { GRM_NOT_FOUND } from '../shared/statusMessages.js'

const WOW = path.resolve('/games/wow')
const TOKENS = { accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: 9e15 }
const target = (gameVersion) => ({
  gameVersion,
  title: `Title ${gameVersion}`,
  guildKey: 'Regrowth-Server',
  clientFolder: `_${gameVersion}_`,
  savedVariablesGlob: `_${gameVersion}_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua`
})
const fileFor = (gameVersion, account = 'ACC') =>
  path.join(WOW, `_${gameVersion}_`, 'WTF', 'Account', account, 'SavedVariables', 'Guild_Roster_Manager.lua')

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

class SignInError extends Error {
  constructor(reason, message) {
    super(message ?? `default ${reason}`)
    this.name = 'SignInError'
    this.reason = reason
  }
}

function fakeSettings(wowFolder = null) {
  let current = {
    deviceId: 'device-1',
    wowFolder,
    features: { grm: { pathOverrides: {}, lastHashes: {}, lastUploadAt: {}, pending: {}, warnedAddonVersions: [] } }
  }
  return {
    get: () => current,
    update: vi.fn(async (patch) => {
      current = {
        ...current,
        wowFolder: patch.wowFolder !== undefined ? patch.wowFolder : current.wowFolder,
        features: { grm: { ...current.features.grm, ...(patch.features?.grm ?? {}) } }
      }
      return current
    })
  }
}

function setup({
  tokens = TOKENS,
  wowFolder = null,
  detected = WOW,
  targets = [target('classic')],
  files = { classic: fileFor('classic') },
  targetsResult,
  directories = [WOW],
  configError = null
} = {}) {
  const calls = []
  let stored = tokens
  const tokenStore = {
    load: vi.fn(() => stored),
    save: vi.fn((t) => {
      stored = t
    }),
    clear: vi.fn(() => {
      stored = null
    })
  }
  const settings = fakeSettings(wowFolder)
  const grmApi = {
    getTargets: vi.fn(async () => targetsResult ?? { kind: 'targets', targets, serverTime: 1 })
  }
  const sessions = []
  const signIn = vi.fn(() => {
    let resolve
    let reject
    const done = new Promise((res, rej) => {
      resolve = res
      reject = rej
    })
    const s = { done, resolve, reject, cancel: vi.fn(() => reject(new SignInError('cancelled'))) }
    sessions.push(s)
    return s
  })
  const watcher = { paths: [], onChange: null, add: vi.fn(), close: vi.fn(async () => {}) }
  const watchFiles = vi.fn((paths, onChange) => {
    watcher.paths = paths
    watcher.onChange = onChange
    return watcher
  })
  const findFile = vi.fn(async ({ target: t }) => files[t.gameVersion] ?? null)
  const scheduler = {
    setFiles: vi.fn(() => calls.push('setFiles')),
    start: vi.fn(async () => calls.push('start')),
    stop: vi.fn(() => calls.push('stop')),
    syncNow: vi.fn(async () => calls.push('syncNow')),
    fileChanged: vi.fn(async () => {})
  }
  const confirmations = { start: vi.fn(), stop: vi.fn() }
  const timers = []
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const onState = vi.fn()
  const onShowWindow = vi.fn()
  const onProblem = vi.fn()
  const discovery = createDiscovery({
    findFile,
    watchFiles,
    onFileFound: (gameVersion, filePath) => app.fileFound(gameVersion, filePath),
    onFilesChanged: (found) => scheduler.setFiles(found),
    onFileChanged: (t, f) => scheduler.fileChanged(t, f),
    log
  })
  const deps = {
    tokenStore,
    settings,
    grmApi,
    signIn,
    detectWowFolder: vi.fn(async () => detected),
    discovery,
    scheduler,
    confirmations,
    isDirectory: vi.fn(async (p) => directories.includes(p)),
    configError,
    log,
    onState,
    onShowWindow,
    onProblem,
    setTimeout: vi.fn((fn, ms) => {
      timers.push({ fn, ms })
      return timers.length
    }),
    clearTimeout: vi.fn()
  }
  const app = createStartup(deps)
  return { app, deps, tokenStore, settings, grmApi, signIn, sessions, watcher, watchFiles, findFile, scheduler, confirmations, timers, log, onState, onShowWindow, onProblem, calls }
}

describe('createStartup', () => {
  it('starts_sign_in_without_tokens_and_shows_the_window', async () => {
    const { app, signIn, onShowWindow, grmApi } = setup({ tokens: null })
    await app.start()
    const s = app.getState()
    expect(s.status).toBe('signed-out')
    expect(s.signingIn).toBe(true)
    expect(s.showWindow).toBe(true)
    expect(onShowWindow).toHaveBeenCalledTimes(1)
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(grmApi.getTargets).not.toHaveBeenCalled()
  })

  it('links_fetches_targets_detects_the_folder_and_starts_watching', async () => {
    const ctx = setup()
    await ctx.app.start()
    await flush()
    const s = ctx.app.getState()
    expect(s.linked).toBe(true)
    expect(s.showWindow).toBe(false)
    expect(ctx.onShowWindow).not.toHaveBeenCalled()
    expect(s.wowFolder).toBe(WOW)
    expect(ctx.settings.update).toHaveBeenCalledWith({ wowFolder: WOW })
    expect(s.targets).toEqual([{ gameVersion: 'classic', title: 'Title classic', clientFolder: '_classic_', filePath: fileFor('classic'), lastUploadAt: null, pathOverride: null }])
    expect(ctx.confirmations.start).toHaveBeenCalled()
    expect(ctx.scheduler.setFiles).toHaveBeenCalledWith([{ target: target('classic'), filePath: fileFor('classic') }])
    // setFiles before start (Task 9s carry-over).
    expect(ctx.calls.indexOf('setFiles')).toBeLessThan(ctx.calls.lastIndexOf('start'))
    expect(ctx.watcher.paths).toEqual([fileFor('classic')])
  })

  it('uses_the_stored_folder_without_detecting', async () => {
    const ctx = setup({ wowFolder: WOW, detected: null })
    await ctx.app.start()
    await flush()
    expect(ctx.app.getState().wowFolder).toBe(WOW)
    expect(ctx.settings.update).not.toHaveBeenCalled()
  })

  it('needs_setup_without_a_folder_and_resumes_when_one_is_chosen', async () => {
    const ctx = setup({ detected: null })
    await ctx.app.start()
    await flush()
    let s = ctx.app.getState()
    expect(s.status).toBe('needs-setup')
    expect(s.showWindow).toBe(true)
    expect(ctx.onShowWindow).toHaveBeenCalledTimes(1)
    expect(ctx.scheduler.start).not.toHaveBeenCalled()

    expect(await ctx.app.setWowFolder(path.join(WOW, 'missing'))).toMatchObject({ ok: false })
    const r = await ctx.app.setWowFolder(path.join(WOW, '_classic_era_'))
    expect(r).toEqual({ ok: true, wowFolder: WOW })
    await flush()
    s = ctx.app.getState()
    expect(s.status).toBe('idle')
    expect(s.wowFolder).toBe(WOW)
    expect(ctx.settings.get().wowFolder).toBe(WOW)
    expect(ctx.scheduler.start).toHaveBeenCalled()
  })

  it('stores_the_install_folder_when_a_game_folder_is_chosen', async () => {
    const ctx = setup({ detected: null, targets: [target('anniversary'), { ...target('odd'), clientFolder: 'Odd Folder' }], files: {} })
    await ctx.app.start()
    await flush()
    for (const chosen of [path.join(WOW, '_anniversary_'), path.join(WOW, '_forever_'), path.join(WOW, 'Odd Folder')]) {
      expect(await ctx.app.setWowFolder(chosen)).toEqual({ ok: true, wowFolder: WOW })
      expect(ctx.settings.get().wowFolder).toBe(WOW)
    }
  })

  it('detects_the_folder_with_the_targets_client_folders', async () => {
    const ctx = setup({ targets: [{ ...target('odd'), clientFolder: 'Odd Folder' }], files: {} })
    await ctx.app.start()
    await flush()
    expect(ctx.deps.detectWowFolder).toHaveBeenCalledWith({ clientFolders: ['Odd Folder'] })
  })

  it('a_stored_folder_that_is_gone_needs_setup_without_overwriting_it', async () => {
    const ctx = setup({ wowFolder: path.resolve('/unmounted'), directories: [] })
    await ctx.app.start()
    await flush()
    expect(ctx.app.getState().status).toBe('needs-setup')
    expect(ctx.app.getState().message).toBe(STARTUP_MESSAGES.folderGone)
    expect(ctx.settings.update).not.toHaveBeenCalled()
  })

  it('reports_grm_not_found_and_picks_up_a_file_that_appears', async () => {
    const files = {}
    const ctx = setup({ files })
    await ctx.app.start()
    await flush()
    let s = ctx.app.getState()
    expect(s.message).toBe(GRM_NOT_FOUND)
    expect(s.targets[0].filePath).toBeNull()
    expect(ctx.watcher.paths).toEqual([path.join(WOW, '_classic_', 'WTF', 'Account')])
    expect(ctx.scheduler.setFiles).toHaveBeenCalledWith([])

    files.classic = fileFor('classic', 'NEW')
    ctx.watcher.onChange(fileFor('classic', 'NEW'))
    await flush()
    s = ctx.app.getState()
    expect(s.targets[0].filePath).toBe(fileFor('classic', 'NEW'))
    expect(s.message).toBe('')
    expect(ctx.scheduler.fileChanged).toHaveBeenCalledWith(target('classic'), fileFor('classic', 'NEW'))
  })

  // I3: every 15 minutes the account choice is made again; a switch reaches the scheduler and the window.
  it('picks_up_an_account_switch_on_the_15_minute_recheck', async () => {
    const files = { classic: fileFor('classic', 'ONE') }
    const ctx = setup({ files })
    await ctx.app.start()
    await flush()
    const recheck = ctx.timers.filter((t) => t.ms === 15 * 60_000)
    expect(recheck).toHaveLength(1)
    ctx.scheduler.setFiles.mockClear()

    files.classic = fileFor('classic', 'TWO')
    recheck[0].fn()
    await flush()
    expect(ctx.scheduler.setFiles).toHaveBeenCalledWith([{ target: target('classic'), filePath: fileFor('classic', 'TWO') }])
    expect(ctx.scheduler.fileChanged).toHaveBeenCalledWith(target('classic'), fileFor('classic', 'TWO'))
    expect(ctx.calls.lastIndexOf('setFiles')).toBeGreaterThan(-1)
    expect(ctx.app.getState().targets[0].filePath).toBe(fileFor('classic', 'TWO'))
    // Re-armed for the next tick, and the scheduler was not restarted.
    expect(ctx.timers.filter((t) => t.ms === 15 * 60_000)).toHaveLength(2)
    expect(ctx.scheduler.start).toHaveBeenCalledTimes(1)

    // An unchanged choice touches nothing.
    ctx.scheduler.setFiles.mockClear()
    ctx.scheduler.fileChanged.mockClear()
    ctx.timers.at(-1).fn()
    await flush()
    expect(ctx.scheduler.setFiles).not.toHaveBeenCalled()
    expect(ctx.scheduler.fileChanged).not.toHaveBeenCalled()
  })

  // M9: a missing file that appears without a watcher event is found on the same recheck.
  it('finds_a_missing_file_on_the_recheck_without_a_watcher_event', async () => {
    const files = {}
    const ctx = setup({ files })
    await ctx.app.start()
    await flush()
    expect(ctx.app.getState().message).toBe(GRM_NOT_FOUND)
    files.classic = fileFor('classic', 'NEW')
    ctx.timers.find((t) => t.ms === 15 * 60_000).fn()
    await flush()
    expect(ctx.app.getState().targets[0].filePath).toBe(fileFor('classic', 'NEW'))
    expect(ctx.scheduler.fileChanged).toHaveBeenCalledWith(target('classic'), fileFor('classic', 'NEW'))
  })

  it('stops_rechecking_after_sign_out', async () => {
    const files = { classic: fileFor('classic', 'ONE') }
    const ctx = setup({ files })
    await ctx.app.start()
    await flush()
    const recheck = ctx.timers.find((t) => t.ms === 15 * 60_000)
    ctx.app.handleSignedOut()
    expect(ctx.deps.clearTimeout).toHaveBeenCalledWith(ctx.timers.indexOf(recheck) + 1)
    const searches = ctx.findFile.mock.calls.length
    files.classic = fileFor('classic', 'TWO')
    recheck.fn()
    await flush()
    expect(ctx.findFile.mock.calls.length).toBe(searches)
  })

  it('signs_in_saves_the_tokens_and_runs_the_flow', async () => {
    const ctx = setup({ tokens: null })
    await ctx.app.start()
    ctx.sessions[0].resolve(TOKENS)
    await flush()
    expect(ctx.tokenStore.save).toHaveBeenCalledWith(TOKENS)
    const s = ctx.app.getState()
    expect(s.linked).toBe(true)
    expect(s.signingIn).toBe(false)
    expect(ctx.scheduler.start).toHaveBeenCalled()
    expect(JSON.stringify(ctx.onState.mock.calls)).not.toContain('secret')
    expect(JSON.stringify(ctx.log.info.mock.calls)).not.toContain('secret')
  })

  it('records_a_failed_sign_in_and_can_start_again', async () => {
    const ctx = setup({ tokens: null })
    await ctx.app.start()
    ctx.sessions[0].reject(new SignInError('too-many-clients', 'Server says too many.'))
    await flush()
    let s = ctx.app.getState()
    expect(s.signInError).toBe('too-many-clients')
    expect(s.signInMessage).toBe('Server says too many.')
    expect(s.showWindow).toBe(true)

    expect(ctx.app.signIn()).toEqual({ ok: true })
    expect(ctx.app.getState().signingIn).toBe(true)
    ctx.sessions[1].reject(new TypeError('C:\\Users\\Someone\\boom'))
    await flush()
    s = ctx.app.getState()
    expect(s.signInError).toBe('exchange')
    expect(s.signInMessage).toBeNull()
  })

  it('cancels_a_sign_in', async () => {
    const ctx = setup({ tokens: null })
    await ctx.app.start()
    expect(ctx.app.signIn()).toEqual({ ok: true }) // already running: no second browser
    expect(ctx.signIn).toHaveBeenCalledTimes(1)
    ctx.app.cancelSignIn()
    await flush()
    expect(ctx.app.getState().signInError).toBe('cancelled')
    expect(ctx.app.getState().signingIn).toBe(false)
  })

  it('reports_unavailable_token_storage', async () => {
    const ctx = setup({ tokens: null })
    ctx.tokenStore.save.mockImplementation(() => {
      throw Object.assign(new Error('Secure token storage is not available on this system'), { name: 'TokenStorageUnavailableError' })
    })
    await ctx.app.start()
    ctx.sessions[0].resolve(TOKENS)
    await flush()
    const s = ctx.app.getState()
    expect(s.linked).toBe(false)
    expect(s.signInError).toBe('storage')
    expect(s.signInMessage).toBe(STARTUP_MESSAGES.storage)
  })

  it('refuses_to_sign_in_without_a_client_id', async () => {
    const ctx = setup({ tokens: null, configError: 'This build has no OAuth client ID.' })
    await ctx.app.start()
    expect(ctx.signIn).not.toHaveBeenCalled()
    const s = ctx.app.getState()
    expect(s.signInError).toBe('config')
    expect(s.signInMessage).toBe('This build has no OAuth client ID.')
    expect(s.showWindow).toBe(true)
  })

  it('shows_the_config_message_without_an_api_client', async () => {
    const ctx = setup({ configError: 'The site URL must use https://.' })
    // index.js passes grmApi: null when createApiClient refused the site URL.
    const app = createStartup({ ...ctx.deps, grmApi: null })
    await app.start()
    expect(ctx.tokenStore.load).not.toHaveBeenCalled()
    expect(app.getState().signInError).toBe('config')
    expect(app.getState().signInMessage).toBe('The site URL must use https://.')
    expect(app.getState().showWindow).toBe(true)
  })

  it('signs_out_once_and_stops_everything', async () => {
    const ctx = setup()
    await ctx.app.start()
    await flush()
    ctx.app.handleStatus({ status: 'uploading', message: 'Uploading', gameVersion: 'classic', at: 'x' })
    ctx.app.handleSignedOut()
    await flush()
    const s = ctx.app.getState()
    expect(s.status).toBe('signed-out')
    expect(s.linked).toBe(false)
    expect(s.showWindow).toBe(true)
    expect(ctx.scheduler.stop).toHaveBeenCalled()
    expect(ctx.confirmations.stop).toHaveBeenCalledTimes(1)
    expect(ctx.tokenStore.clear).toHaveBeenCalledTimes(1)
    expect(ctx.watcher.close).toHaveBeenCalled()
    const broadcasts = ctx.onState.mock.calls.length
    ctx.app.handleSignedOut()
    ctx.app.handleStatus({ status: 'signed-out', message: 'x', gameVersion: 'classic' })
    expect(ctx.tokenStore.clear).toHaveBeenCalledTimes(1)
    expect(ctx.onState.mock.calls.length).toBe(broadcasts)
    expect(ctx.onShowWindow).toHaveBeenCalledTimes(1)
  })

  it('retries_the_targets_with_backoff', async () => {
    const ctx = setup({ targetsResult: { kind: 'retry', retryAfterSeconds: null, serverTime: null } })
    await ctx.app.start()
    expect(ctx.timers[0].ms).toBe(60_000)
    expect(ctx.app.getState().message).toBe(STARTUP_MESSAGES.unreachable(1))
    expect(ctx.app.getState().status).toBe('idle')
    ctx.timers[0].fn()
    await flush()
    expect(ctx.grmApi.getTargets).toHaveBeenCalledTimes(2)
    expect(ctx.timers[1].ms).toBe(5 * 60_000)
    ctx.grmApi.getTargets.mockResolvedValueOnce({ kind: 'retry', retryAfterSeconds: 7200, serverTime: null })
    ctx.timers[1].fn()
    await flush()
    expect(ctx.timers[2].ms).toBe(7200 * 1000)
  })

  it('warns_once_when_the_account_is_forbidden', async () => {
    const ctx = setup({ targetsResult: { kind: 'forbidden', serverTime: 1 } })
    await ctx.app.start()
    expect(ctx.app.getState().status).toBe('warning')
    expect(ctx.onProblem).toHaveBeenCalledWith(STARTUP_MESSAGES.forbidden)
    expect(ctx.timers).toHaveLength(0)
    ctx.grmApi.getTargets.mockResolvedValueOnce({ kind: 'forbidden', serverTime: 1 })
    ctx.app.syncNow()
    await flush()
    expect(ctx.grmApi.getTargets).toHaveBeenCalledTimes(2)
    expect(ctx.onProblem).toHaveBeenCalledTimes(1)
  })

  it('a_signed_out_targets_response_signs_out', async () => {
    const ctx = setup({ targetsResult: { kind: 'signed-out', serverTime: null } })
    await ctx.app.start()
    expect(ctx.app.getState().status).toBe('signed-out')
    expect(ctx.tokenStore.clear).toHaveBeenCalled()
  })

  it('maps_scheduler_statuses_and_notifies_problems_once', async () => {
    const ctx = setup()
    await ctx.app.start()
    await flush()
    await ctx.settings.update({ features: { grm: { lastUploadAt: { classic: '2026-11-15T10:00:00.000Z' } } } })
    ctx.app.handleStatus({ status: 'uploaded', message: 'Uploaded', gameVersion: 'classic', at: '2026-11-15T10:03:00.000Z', rowCounts: { members: 3 } })
    let s = ctx.app.getState()
    expect(s.status).toBe('uploaded')
    expect(s.statusAt).toBe('2026-11-15T10:00:00.000Z')
    expect(s.targets[0].lastUploadAt).toBe('2026-11-15T10:00:00.000Z')
    ctx.app.handleStatus({ status: 'warning', message: 'Clock is out', gameVersion: 'classic', at: 'x' })
    ctx.app.handleStatus({ status: 'warning', message: 'Clock is out', gameVersion: 'classic', at: 'y' })
    expect(ctx.onProblem).toHaveBeenCalledTimes(1)
    ctx.app.handleStatus({ status: 'synced', message: 'Synced', gameVersion: 'classic', at: '2026-11-15T10:00:00.000Z' })
    ctx.app.handleStatus({ status: 'warning', message: 'Clock is out', gameVersion: 'classic', at: 'z' })
    expect(ctx.onProblem).toHaveBeenCalledTimes(2)
    s = ctx.app.getState()
    expect(s.status).toBe('warning')
  })

  // M4: the clock-skew seconds drift between ticks, so the text changes; notifications follow the problem
  // kind and the game version instead.
  it('notifies_once_per_problem_kind_and_game_version_even_when_the_text_changes', async () => {
    const ctx = setup({ targets: [target('classic'), target('era')], files: { classic: fileFor('classic'), era: fileFor('era') } })
    await ctx.app.start()
    await flush()
    const skew = (seconds, gameVersion = 'classic') =>
      ctx.app.handleStatus({ status: 'warning', problem: 'clock-skew', message: `Your PC clock is ${seconds} seconds out`, gameVersion, at: 'x' })
    skew(75)
    ctx.app.handleStatus({ status: 'uploading', message: 'Uploading', gameVersion: 'classic', at: 'x' })
    skew(76)
    skew(80)
    expect(ctx.onProblem).toHaveBeenCalledTimes(1)
    expect(ctx.onProblem).toHaveBeenLastCalledWith('Your PC clock is 75 seconds out')
    // The window still shows the latest text.
    expect(ctx.app.getState().message).toBe('Your PC clock is 80 seconds out')
    skew(81, 'era')
    expect(ctx.onProblem).toHaveBeenCalledTimes(2)
    ctx.app.handleStatus({ status: 'warning', problem: 'parse-timeout', message: 'Too long', gameVersion: 'era', at: 'x' })
    expect(ctx.onProblem).toHaveBeenCalledTimes(3)
  })

  it('notifies_a_refused_targets_fetch_once_although_the_minutes_change', async () => {
    const ctx = setup({ targetsResult: { kind: 'rejected', status: 400, serverTime: 1 } })
    await ctx.app.start()
    expect(ctx.app.getState().message).toBe(STARTUP_MESSAGES.refused(1))
    ctx.timers[0].fn()
    await flush()
    expect(ctx.app.getState().message).toBe(STARTUP_MESSAGES.refused(5))
    expect(ctx.onProblem).toHaveBeenCalledTimes(1)
  })

  it('sets_and_clears_a_path_override_and_searches_again', async () => {
    const ctx = setup()
    await ctx.app.start()
    await flush()
    ctx.app.handleStatus({ status: 'uploading', message: 'Uploading', gameVersion: 'classic', at: 'x' })
    expect(await ctx.app.setPathOverride('retail', null)).toMatchObject({ ok: false, reason: 'unknown-target' })
    expect(await ctx.app.setPathOverride('classic', 'C:\\somewhere\\file.lua')).toMatchObject({ ok: false, reason: 'invalid' })
    // R44c: the same rule as findSavedVariables (inside the WoW folder, no glob characters in the prefix).
    const tail = 'WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'
    for (const refused of [path.resolve('/elsewhere', tail), `_classic_*/${tail}`, `[ab]/${tail}`]) {
      const r = await ctx.app.setPathOverride('classic', refused)
      expect(r).toMatchObject({ ok: false, reason: 'invalid' })
      expect(r.message).toMatch(/inside your World of Warcraft folder/)
    }
    expect(ctx.settings.update).not.toHaveBeenCalledWith(expect.objectContaining({ features: expect.anything() }))
    expect(await ctx.app.setPathOverride('classic', path.join(WOW, '_abs_', tail))).toMatchObject({ ok: true })
    expect(await ctx.app.setPathOverride('classic', null)).toMatchObject({ ok: true })
    const override = '_custom_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'
    const r = await ctx.app.setPathOverride('classic', `  ${override} `)
    expect(r).toEqual({ ok: true, filePath: fileFor('classic') })
    expect(ctx.settings.get().features.grm.pathOverrides).toEqual({ classic: override })
    expect(ctx.findFile).toHaveBeenLastCalledWith({ wowFolder: WOW, target: target('classic'), override })
    let s = ctx.app.getState()
    expect(s.targets[0].pathOverride).toBe(override)
    // Restarting the scheduler resets a stale 'uploading' (Task 9s carry-over).
    expect(s.status).toBe('idle')
    expect(await ctx.app.setPathOverride('classic', null)).toMatchObject({ ok: true })
    expect(ctx.settings.get().features.grm.pathOverrides).toEqual({})
    s = ctx.app.getState()
    expect(s.targets[0].pathOverride).toBeNull()
  })

  it('accepts_an_override_that_names_one_account_folder', async () => {
    const ctx = setup()
    await ctx.app.start()
    await flush()
    const pinned = '_classic_\\WTF\\Account\\123456#1\\SavedVariables\\Guild_Roster_Manager.lua'
    expect(await ctx.app.setPathOverride('classic', pinned)).toMatchObject({ ok: true })
    expect(ctx.settings.get().features.grm.pathOverrides).toEqual({ classic: pinned })
    expect(ctx.findFile).toHaveBeenLastCalledWith({ wowFolder: WOW, target: target('classic'), override: pinned })
    for (const refused of ['A*', 'A?B', '[AB]', 'C:']) {
      const r = await ctx.app.setPathOverride('classic', `_classic_/WTF/Account/${refused}/SavedVariables/Guild_Roster_Manager.lua`)
      expect(r, refused).toMatchObject({ ok: false, reason: 'invalid' })
      expect(r.message).toMatch(/account folder name or \*/)
    }
  })

  it('sync_now_needs_a_sign_in_and_a_folder', async () => {
    const out = setup({ tokens: null })
    await out.app.start()
    expect(out.app.syncNow()).toMatchObject({ ok: false, reason: 'signed-out' })

    const ctx = setup()
    await ctx.app.start()
    await flush()
    expect(ctx.app.syncNow()).toEqual({ ok: true })
    await flush()
    expect(ctx.scheduler.syncNow).toHaveBeenCalled()
  })

  it('diagnostics_facts_hold_only_whitelisted_fields', async () => {
    const ctx = setup()
    await ctx.app.start()
    await flush()
    ctx.app.handleStatus({ status: 'synced', message: 'Synced', gameVersion: 'classic', at: 'x', rowCounts: { members: 4, leavers: 1, altGroups: 0, bans: 0 }, addonVersion: 'R1.99' })
    const facts = ctx.app.diagnosticsFacts()
    expect(Object.keys(facts).sort()).toEqual(['addonVersion', 'rowCounts', 'status'])
    expect(facts.status).toEqual({ status: 'synced', message: 'Synced' })
    expect(JSON.stringify(facts)).not.toContain(WOW)
  })

  it('shuts_down_cleanly', async () => {
    const ctx = setup({ tokens: null })
    await ctx.app.start()
    await ctx.app.shutdown()
    expect(ctx.sessions[0].cancel).toHaveBeenCalled()
    expect(ctx.scheduler.stop).toHaveBeenCalled()
    expect(ctx.confirmations.stop).toHaveBeenCalled()
  })
})
