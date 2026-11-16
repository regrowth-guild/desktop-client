import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { createDiscovery, normaliseWowFolder, pathKey } from './discovery.js'
import { findSavedVariables } from './findSavedVariables.js'

const WOW = path.resolve('/games/wow')
const GLOB = (folder) => `${folder}/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua`
const target = (gameVersion, folder = `_${gameVersion}_`) => ({
  gameVersion,
  title: gameVersion,
  guildKey: 'Regrowth-Server',
  savedVariablesGlob: GLOB(folder)
})
const fileIn = (folder, account = 'ACC') =>
  path.join(WOW, folder, 'WTF', 'Account', account, 'SavedVariables', 'Guild_Roster_Manager.lua')

function fakeWatch() {
  const w = { paths: [], onChange: null, add: vi.fn((p) => w.paths.push(...p)), close: vi.fn(async () => {}) }
  const watchFiles = vi.fn((paths, onChange) => {
    w.paths = [...paths]
    w.onChange = onChange
    return w
  })
  return { w, watchFiles }
}

describe('discovery helpers', () => {
  it('takes_a_game_folder_as_its_install_folder', () => {
    expect(normaliseWowFolder(path.join(WOW, '_classic_era_'))).toBe(WOW)
    expect(normaliseWowFolder(path.join(WOW, '_retail_') + path.sep)).toBe(WOW)
    expect(normaliseWowFolder(WOW)).toBe(WOW)
  })
  it('takes_this_guilds_game_folders_as_their_install_folder_on_win32_and_posix_paths', () => {
    for (const game of ['_forever_', '_anniversary_', '_retail_', '_classic_era_']) {
      expect(normaliseWowFolder(`C:\\Games\\World of Warcraft\\${game}`)).toBe('C:\\Games\\World of Warcraft')
      expect(normaliseWowFolder(`/games/wow/${game}/`)).toBe('/games/wow')
    }
    expect(normaliseWowFolder('C:\\Games\\World of Warcraft')).toBe('C:\\Games\\World of Warcraft')
    expect(normaliseWowFolder('/games/wow')).toBe('/games/wow')
  })
  it('takes_a_loaded_targets_client_folder_as_a_game_folder', () => {
    expect(normaliseWowFolder('/games/wow/Odd Folder', { clientFolders: ['Odd Folder'] })).toBe('/games/wow')
    expect(normaliseWowFolder('/games/wow/Odd Folder')).toBe('/games/wow/Odd Folder')
  })
  it('compares_paths_case_insensitively_on_windows_only', () => {
    expect(pathKey('/A/b', 'win32')).toBe(pathKey('/a/B', 'win32'))
    expect(pathKey('/A/b', 'linux')).not.toBe(pathKey('/a/B', 'linux'))
  })
})

describe('createDiscovery', () => {
  it('finds_a_file_per_target_and_watches_found_files_and_missing_account_folders', async () => {
    const { w, watchFiles } = fakeWatch()
    const onFileFound = vi.fn()
    const findFile = vi.fn(async ({ target: t }) => (t.gameVersion === 'classic' ? fileIn('_classic_') : null))
    const d = createDiscovery({ findFile, watchFiles, onFileFound })
    const found = await d.run({ wowFolder: WOW, targets: [target('classic'), target('anniversary')], overrides: {} })
    expect(found).toEqual([{ target: target('classic'), filePath: fileIn('_classic_') }])
    expect(onFileFound.mock.calls).toEqual([
      ['classic', fileIn('_classic_')],
      ['anniversary', null]
    ])
    expect(w.paths.sort()).toEqual([fileIn('_classic_'), path.join(WOW, '_anniversary_', 'WTF', 'Account')].sort())
  })

  it('passes_the_override_and_watches_its_account_folder', async () => {
    const { w, watchFiles } = fakeWatch()
    const findFile = vi.fn(async () => null)
    const d = createDiscovery({ findFile, watchFiles })
    const override = GLOB('_custom_')
    await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: { classic: override } })
    expect(findFile).toHaveBeenCalledWith({ wowFolder: WOW, target: target('classic'), override })
    expect(w.paths).toEqual([path.join(WOW, '_custom_', 'WTF', 'Account')])
  })

  it('watches_the_account_folder_for_an_override_naming_one_account', async () => {
    const { w, watchFiles } = fakeWatch()
    const findFile = vi.fn(async () => null)
    const d = createDiscovery({ findFile, watchFiles })
    const override = '_custom_/WTF/Account/123456#1/SavedVariables/Guild_Roster_Manager.lua'
    await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: { classic: override } })
    expect(findFile).toHaveBeenCalledWith({ wowFolder: WOW, target: target('classic'), override })
    expect(w.paths).toEqual([path.join(WOW, '_custom_', 'WTF', 'Account')])
  })

  it('forwards_changes_to_a_found_file', async () => {
    const { w, watchFiles } = fakeWatch()
    const onFileChanged = vi.fn()
    const findFile = vi.fn(async () => fileIn('_classic_'))
    const d = createDiscovery({ findFile, watchFiles, onFileChanged, platform: 'linux' })
    await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })
    w.onChange(fileIn('_classic_'))
    expect(onFileChanged).toHaveBeenCalledWith(target('classic'), fileIn('_classic_'))
    w.onChange(path.join(WOW, '_classic_', 'WTF', 'Account', 'ACC', 'SavedVariables', 'Other.lua'))
    expect(onFileChanged).toHaveBeenCalledTimes(1)
    expect(findFile).toHaveBeenCalledTimes(1)
  })

  it('searches_again_when_a_grm_file_appears_for_a_missing_target', async () => {
    const { w, watchFiles } = fakeWatch()
    const onFileFound = vi.fn()
    const onFileChanged = vi.fn()
    let present = false
    const findFile = vi.fn(async () => (present ? fileIn('_classic_', 'NEW') : null))
    const d = createDiscovery({ findFile, watchFiles, onFileFound, onFileChanged })
    expect(await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })).toEqual([])
    present = true
    w.onChange(fileIn('_classic_', 'NEW'))
    await d.rediscoverMissing()
    expect(onFileFound).toHaveBeenLastCalledWith('classic', fileIn('_classic_', 'NEW'))
    expect(onFileChanged).toHaveBeenCalledWith(target('classic'), fileIn('_classic_', 'NEW'))
    expect(w.add).toHaveBeenCalledWith([fileIn('_classic_', 'NEW')])
    // Found now: a later rediscovery does not search for it again.
    const calls = findFile.mock.calls.length
    await d.rediscoverMissing()
    expect(findFile.mock.calls.length).toBe(calls)
  })

  // I3: the account choice is made again on each recheck, so an officer who switches accounts is synced.
  it('switches_to_the_newly_chosen_account_file_on_recheck', async () => {
    const { w, watchFiles } = fakeWatch()
    const order = []
    const onFileFound = vi.fn((...a) => order.push(['found', ...a]))
    const onFilesChanged = vi.fn((list) => order.push(['files', list]))
    const onFileChanged = vi.fn((...a) => order.push(['changed', ...a]))
    let account = 'ONE'
    const findFile = vi.fn(async ({ target: t }) => (t.gameVersion === 'classic' ? fileIn('_classic_', account) : fileIn('_era_')))
    const d = createDiscovery({ findFile, watchFiles, onFileFound, onFilesChanged, onFileChanged, platform: 'linux' })
    await d.run({ wowFolder: WOW, targets: [target('classic'), target('era')], overrides: {} })
    order.length = 0

    // Same choice: nothing happens.
    await d.recheck()
    expect(order).toEqual([])
    expect(findFile).toHaveBeenCalledTimes(4)

    account = 'TWO'
    await d.recheck()
    expect(order).toEqual([
      ['found', 'classic', fileIn('_classic_', 'TWO')],
      [
        'files',
        [
          { target: target('classic'), filePath: fileIn('_classic_', 'TWO') },
          { target: target('era'), filePath: fileIn('_era_') }
        ]
      ],
      ['changed', target('classic'), fileIn('_classic_', 'TWO')]
    ])
    expect(w.add).toHaveBeenCalledWith([fileIn('_classic_', 'TWO')])
    // Changes to the new file are forwarded; the old file is no longer the version's file.
    onFileChanged.mockClear()
    w.onChange(fileIn('_classic_', 'TWO'))
    expect(onFileChanged).toHaveBeenCalledWith(target('classic'), fileIn('_classic_', 'TWO'))
    onFileChanged.mockClear()
    w.onChange(fileIn('_classic_', 'ONE'))
    expect(onFileChanged).not.toHaveBeenCalled()
  })

  it('keeps_the_current_file_when_a_recheck_finds_none', async () => {
    const { watchFiles } = fakeWatch()
    const onFilesChanged = vi.fn()
    let present = true
    const findFile = vi.fn(async () => (present ? fileIn('_classic_') : null))
    const d = createDiscovery({ findFile, watchFiles, onFilesChanged })
    await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })
    present = false
    await d.recheck()
    expect(onFilesChanged).not.toHaveBeenCalled()
  })

  // M9: the recheck is also the backstop for a missing file that turns up without a watcher event.
  it('finds_a_missing_file_on_recheck_without_a_watcher_event', async () => {
    const { watchFiles } = fakeWatch()
    const onFileFound = vi.fn()
    const onFileChanged = vi.fn()
    let present = false
    const findFile = vi.fn(async () => (present ? fileIn('_classic_', 'NEW') : null))
    const d = createDiscovery({ findFile, watchFiles, onFileFound, onFileChanged })
    await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })
    present = true
    await d.recheck()
    expect(onFileFound).toHaveBeenLastCalledWith('classic', fileIn('_classic_', 'NEW'))
    expect(onFileChanged).toHaveBeenCalledWith(target('classic'), fileIn('_classic_', 'NEW'))
  })

  it('drops_a_recheck_superseded_by_a_newer_run', async () => {
    const { watchFiles } = fakeWatch()
    const onFilesChanged = vi.fn()
    const onFileChanged = vi.fn()
    let account = 'ONE'
    let gate = null
    const findFile = vi.fn(async () => {
      if (gate) await gate
      return fileIn('_classic_', account)
    })
    const d = createDiscovery({ findFile, watchFiles, onFilesChanged, onFileChanged })
    await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })
    account = 'TWO'
    let release
    gate = new Promise((r) => (release = r))
    const rechecking = d.recheck()
    gate = null
    const rerun = d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })
    release()
    await rechecking
    await rerun
    expect(onFilesChanged).not.toHaveBeenCalled()
    expect(onFileChanged).not.toHaveBeenCalled()
  })

  it('treats_a_failed_search_as_no_file', async () => {
    const { watchFiles } = fakeWatch()
    const log = { debug() {}, info() {}, warn: vi.fn(), error() {} }
    const d = createDiscovery({ findFile: vi.fn(async () => { throw new Error('boom') }), watchFiles, log })
    expect(await d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })).toEqual([])
    expect(log.warn).toHaveBeenCalled()
  })

  it('never_logs_a_path', async () => {
    const { watchFiles } = fakeWatch()
    const calls = []
    const rec = (...args) => calls.push(args)
    const log = { debug: rec, info: rec, warn: rec, error: rec }
    const failing = Object.assign(new Error(`EACCES: open '${fileIn('_classic_')}'`), { code: 'EACCES', path: fileIn('_classic_') })
    const findFile = vi.fn(async ({ target: t }) => {
      if (t.gameVersion === 'classic') throw failing
      return fileIn('_era_')
    })
    const throwingWatch = () => {
      throw Object.assign(new Error(`ENOSPC ${WOW}`), { code: 'ENOSPC', path: WOW })
    }
    await createDiscovery({ findFile, watchFiles, log }).run({ wowFolder: WOW, targets: [target('classic'), target('era')], overrides: {} })
    await createDiscovery({ findFile, watchFiles: throwingWatch, log }).run({ wowFolder: WOW, targets: [target('era')], overrides: {} })
    expect(calls.length).toBeGreaterThan(0)
    expect(JSON.stringify(calls)).not.toContain(WOW)
    expect(calls).toContainEqual(['GRM file search failed.', { gameVersion: 'classic', code: 'EACCES' }])
    expect(calls).toContainEqual(['Could not watch the GRM files.', { code: 'ENOSPC' }])
  })

  it('watches_nothing_for_an_override_findSavedVariables_would_refuse', async () => {
    const { w, watchFiles } = fakeWatch()
    const d = createDiscovery({ findFile: vi.fn(async () => null), watchFiles })
    await d.run({
      wowFolder: WOW,
      targets: [target('classic'), target('era')],
      overrides: { classic: path.resolve('/elsewhere/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua') }
    })
    expect(w.paths).toEqual([path.join(WOW, '_era_', 'WTF', 'Account')])
  })

  it('drops_a_superseded_run_and_closes_the_old_watcher', async () => {
    const { w, watchFiles } = fakeWatch()
    let release
    const gate = new Promise((r) => (release = r))
    const findFile = vi.fn(async ({ wowFolder }) => {
      if (wowFolder === WOW) await gate
      return null
    })
    const d = createDiscovery({ findFile, watchFiles })
    const first = d.run({ wowFolder: WOW, targets: [target('classic')], overrides: {} })
    const second = d.run({ wowFolder: path.resolve('/other'), targets: [target('classic')], overrides: {} })
    release()
    expect(await first).toBeNull()
    expect(await second).toEqual([])
    await d.close()
    expect(w.close).toHaveBeenCalled()
  })
})

// I3 concern 1: with the real findSavedVariables, a recheck leaves the current file only on a definitive
// result, so an older account's snapshot is never uploaded because of a passing read failure.
describe('recheck with findSavedVariables', () => {
  let root
  let wow
  const glob = '_forever_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'
  const forever = { gameVersion: 'forever', title: 'Forever', guildKey: 'G-1', savedVariablesGlob: glob }

  beforeEach(async () => {
    root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grm-recheck-')))
    wow = path.join(root, 'WoW')
    for (const account of ['ONE', 'TWO']) {
      const dir = path.join(wow, '_forever_', 'WTF', 'Account', account, 'SavedVariables')
      await fs.promises.mkdir(dir, { recursive: true })
      await fs.promises.writeFile(path.join(dir, 'Guild_Roster_Manager.lua'), 'x')
    }
  })
  afterEach(async () => {
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  const fileOf = (account) => path.join(wow, '_forever_', 'WTF', 'Account', account, 'SavedVariables', 'Guild_Roster_Manager.lua')
  const accountOf = (f) => path.basename(path.dirname(path.dirname(f)))

  async function started(answers) {
    const { watchFiles } = fakeWatch()
    const onFilesChanged = vi.fn()
    const onFileChanged = vi.fn()
    const probe = vi.fn(async (f) => {
      const answer = answers[accountOf(f)]
      return typeof answer === 'function' ? answer() : answer
    })
    const d = createDiscovery({
      findFile: (args) => findSavedVariables({ ...args, probe, log: () => {} }),
      watchFiles,
      onFilesChanged,
      onFileChanged
    })
    const found = await d.run({ wowFolder: wow, targets: [forever], overrides: {} })
    return { d, found, onFilesChanged, onFileChanged }
  }

  it('does_not_switch_when_the_current_files_probe_rejects', async () => {
    const answers = {
      ONE: { hasGuild: true, latestLog: '2026-09-01 10:00' },
      TWO: { hasGuild: true, latestLog: '2026-01-01 10:00' }
    }
    const ctx = await started(answers)
    expect(ctx.found).toEqual([{ target: forever, filePath: fileOf('ONE') }])
    answers.ONE = () => Promise.reject(new Error('timeout'))
    await ctx.d.recheck()
    answers.ONE = { ok: false, reason: 'error', message: 'Could not read the GRM file (Error)' }
    await ctx.d.recheck()
    expect(ctx.onFilesChanged).not.toHaveBeenCalled()
    expect(ctx.onFileChanged).not.toHaveBeenCalled()
  })

  it('switches_when_the_current_file_definitively_lacks_the_guild', async () => {
    const answers = {
      ONE: { hasGuild: true, latestLog: '2026-09-01 10:00' },
      TWO: { hasGuild: true, latestLog: '2026-01-01 10:00' }
    }
    const ctx = await started(answers)
    answers.ONE = { hasGuild: false, latestLog: null }
    await ctx.d.recheck()
    expect(ctx.onFilesChanged).toHaveBeenCalledWith([{ target: forever, filePath: fileOf('TWO') }])
    expect(ctx.onFileChanged).toHaveBeenCalledWith(forever, fileOf('TWO'))
  })

  it('switches_when_the_challenger_has_a_strictly_newer_log_time', async () => {
    const answers = {
      ONE: { hasGuild: true, latestLog: '2026-09-01 10:00' },
      TWO: { hasGuild: true, latestLog: '2026-01-01 10:00' }
    }
    const ctx = await started(answers)
    answers.TWO = { hasGuild: true, latestLog: '2026-09-01 10:00' } // a tie keeps the current file
    await ctx.d.recheck()
    expect(ctx.onFilesChanged).not.toHaveBeenCalled()
    answers.TWO = { hasGuild: true, latestLog: '2026-09-02 08:00' }
    await ctx.d.recheck()
    expect(ctx.onFilesChanged).toHaveBeenCalledWith([{ target: forever, filePath: fileOf('TWO') }])
  })
})
