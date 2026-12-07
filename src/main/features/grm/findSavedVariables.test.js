import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findSavedVariables, savedVariablesAccountDir } from './findSavedVariables.js'

const GLOB = '_forever_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'
const FILE = 'Guild_Roster_Manager.lua'
const target = { gameVersion: 'forever', guildKey: 'G-1', savedVariablesGlob: GLOB }
let root, wow

async function addFile(account, rel = '_forever_') {
  const dir = path.join(wow, rel, 'WTF', 'Account', account, 'SavedVariables')
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'Guild_Roster_Manager.lua')
  await fs.promises.writeFile(file, 'x')
  return file
}
const probeFrom = (map) => vi.fn(async (f) => map[path.basename(path.dirname(path.dirname(f)))])

beforeEach(async () => {
  root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'grm-')))
  wow = path.join(root, 'WoW')
  await fs.promises.mkdir(wow)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.promises.rm(root, { recursive: true, force: true })
})

describe('findSavedVariables', () => {
  it('picks_the_file_with_the_newest_log_entry_holding_the_guild_key', async () => {
    await addFile('111#1')
    const b = await addFile('222#1')
    await addFile('333#1')
    const probe = probeFrom({
      '111#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
      '222#1': { hasGuild: true, latestLog: '2026-03-01 10:00' },
      '333#1': { hasGuild: true, latestLog: null },
    })
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBe(b)
    expect(probe).toHaveBeenCalledWith(b, 'G-1')
  })

  it('ignores_files_without_the_guild_key_even_with_a_newer_log', async () => {
    const a = await addFile('111#1')
    await addFile('222#1')
    const probe = probeFrom({
      '111#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
      '222#1': { hasGuild: false, latestLog: '2027-01-01 10:00' },
    })
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBe(a)
  })

  it('returns_null_when_no_file_holds_the_guild', async () => {
    await addFile('111#1')
    const probe = probeFrom({ '111#1': { hasGuild: false, latestLog: null } })
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBeNull()
  })

  it('treats_a_rejecting_or_malformed_probe_as_no_guild_and_continues', async () => {
    await addFile('111#1')
    await addFile('222#1')
    const c = await addFile('333#1')
    const probe = vi.fn(async (f) => {
      if (f.includes('111#1')) throw new Error('timeout')
      if (f.includes('222#1')) return { ok: false, reason: 'error', message: 'secret text' }
      return { hasGuild: true, latestLog: null }
    })
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log })).toBe(c)
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret text')
  })

  it('never_reads_the_modified_time', async () => {
    const a = await addFile('111#1')
    const b = await addFile('222#1')
    await fs.promises.utimes(b, new Date(), new Date())
    await fs.promises.utimes(a, new Date(2000, 0, 1), new Date(2000, 0, 1))
    const spies = [
      vi.spyOn(fs, 'statSync'),
      vi.spyOn(fs.promises, 'stat'),
      vi.spyOn(fs, 'stat'),
      vi.spyOn(fs, 'lstatSync'),
      vi.spyOn(fs.promises, 'lstat'),
      vi.spyOn(fs, 'lstat'),
    ]
    const probe = probeFrom({
      '111#1': { hasGuild: true, latestLog: '2026-05-01 10:00' },
      '222#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
    })
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBe(a)
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })

  it('breaks_a_tie_by_sorted_path_and_logs_it', async () => {
    const a = await addFile('111#1')
    await addFile('222#1')
    const probe = probeFrom({
      '111#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
      '222#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
    })
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log })).toBe(a)
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/several candidates/i), expect.objectContaining({ gameVersion: 'forever', candidates: 2 }))
  })

  it('breaks_an_all_null_tie_by_sorted_path', async () => {
    const a = await addFile('111#1')
    await addFile('222#1')
    const probe = probeFrom({
      '111#1': { hasGuild: true, latestLog: null },
      '222#1': { hasGuild: true, latestLog: null },
    })
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log })).toBe(a)
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/several candidates/i), expect.objectContaining({ gameVersion: 'forever', candidates: 2 }))
  })

  it('honours_the_override', async () => {
    await addFile('111#1')
    const b = await addFile('222#1', '_classic_')
    const override = path.join(wow, '_classic_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua')
    const probe = probeFrom({ '222#1': { hasGuild: true, latestLog: null } })
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log: vi.fn() })).toBe(b)
  })

  it('handles_account_folders_with_hash_suffixes', async () => {
    const a = await addFile('123456789#1')
    const probe = probeFrom({ '123456789#1': { hasGuild: true, latestLog: '2026-01-01 10:00' } })
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBe(a)
  })

  it('refuses_a_glob_that_escapes_the_wow_folder', async () => {
    await addFile('111#1')
    const outside = path.join(root, 'Elsewhere')
    await fs.promises.mkdir(path.join(outside, 'WTF/Account/x/SavedVariables'), { recursive: true })
    await fs.promises.writeFile(path.join(outside, 'WTF/Account/x/SavedVariables/Guild_Roster_Manager.lua'), 'x')
    const bad = [
      '../Elsewhere/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua',
      '_forever_/../../Elsewhere/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua',
      path.join(outside, 'WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'),
      '_forever_/Interface/*/SavedVariables/Guild_Roster_Manager.lua',
      '_forever_/WTF/Account/*/SavedVariables/Other.lua',
      '_forever_/WTF/Account/**/SavedVariables/Guild_Roster_Manager.lua',
      '_forever_/WTF/Account/*/*/SavedVariables/Guild_Roster_Manager.lua',
      '_forever_/WTF/Account/{a,b}/SavedVariables/Guild_Roster_Manager.lua',
      '*/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua',
      '_forever_\\..\\..\\Elsewhere\\WTF\\Account\\*\\SavedVariables\\Guild_Roster_Manager.lua',
    ]
    for (const savedVariablesGlob of bad) {
      const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
      const log = vi.fn()
      const r = await findSavedVariables({ wowFolder: wow, target: { ...target, savedVariablesGlob }, probe, log })
      expect(r, savedVariablesGlob).toBeNull()
      expect(probe, savedVariablesGlob).not.toHaveBeenCalled()
      expect(log, savedVariablesGlob).toHaveBeenCalled()
    }
  })

  it('refuses_a_non_string_glob_or_wow_folder_and_logs_it', async () => {
    for (const savedVariablesGlob of [null, undefined, 42, {}]) {
      const log = vi.fn()
      const probe = vi.fn()
      expect(
        await findSavedVariables({ wowFolder: wow, target: { ...target, savedVariablesGlob }, probe, log }),
      ).toBeNull()
      expect(log).toHaveBeenCalled()
      expect(probe).not.toHaveBeenCalled()
    }
    for (const wowFolder of [null, undefined, 7]) {
      const log = vi.fn()
      expect(await findSavedVariables({ wowFolder, target, override: GLOB, probe: vi.fn(), log })).toBeNull()
      expect(log).toHaveBeenCalled()
    }
  })

  it('compares_names_case_insensitively_on_win32_only', async () => {
    const dir = path.join(wow, '_forever_/wtf/account/x/savedvariables')
    await fs.promises.mkdir(dir, { recursive: true })
    const file = path.join(dir, 'guild_roster_manager.lua')
    await fs.promises.writeFile(file, 'x')
    const override = path.join(wow, '_forever_/wtf/account/*/savedvariables/guild_roster_manager.lua')
    const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log: vi.fn(), platform: 'win32' })).toBe(
      await fs.promises.realpath(file),
    )
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log, platform: 'linux' })).toBeNull()
    expect(log).toHaveBeenCalled()
  })

  it('skips_a_directory_named_like_the_file', async () => {
    await fs.promises.mkdir(path.join(wow, '_forever_/WTF/Account/d/SavedVariables', FILE), { recursive: true })
    const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })

  it('logs_the_error_code_for_a_failure_other_than_enoent', async () => {
    await addFile('111#1')
    const real = fs.promises.realpath
    vi.spyOn(fs.promises, 'realpath').mockImplementation(async (p, ...rest) => {
      if (String(p).includes('111#1')) throw Object.assign(new Error('nope secret'), { code: 'EACCES' })
      return real(p, ...rest)
    })
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, probe: vi.fn(), log })).toBeNull()
    const text = JSON.stringify(log.mock.calls)
    expect(text).toContain('EACCES')
    expect(text).not.toContain('secret')
  })

  it('sorts_full_candidate_paths_for_the_tie_break', async () => {
    await addFile('123456789#1')
    const copy = await addFile('123456789#1 - Copy')
    const same = { hasGuild: true, latestLog: '2026-01-01 10:00' }
    const probe = vi.fn(async () => same)
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn() })).toBe(copy)
  })

  it.skipIf(process.platform === 'win32')('refuses_a_symlink_that_resolves_inside_but_outside_the_shape', async () => {
    await fs.promises.mkdir(path.join(wow, 'Interface'), { recursive: true })
    await fs.promises.writeFile(path.join(wow, 'Interface', FILE), 'x')
    const dir = path.join(wow, '_forever_/WTF/Account/x/SavedVariables')
    await fs.promises.mkdir(dir, { recursive: true })
    await fs.promises.symlink(path.join(wow, 'Interface', FILE), path.join(dir, FILE))
    const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log })).toBeNull()
    expect(probe).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/outside the expected location/), { gameVersion: 'forever', reason: 'outside' })
    expect(JSON.stringify(log.mock.calls)).not.toContain(root)
  })

  it.skipIf(process.platform === 'win32')('refuses_a_symlink_pointing_out_of_the_wow_folder', async () => {
    const outside = path.join(root, 'Elsewhere')
    await fs.promises.mkdir(path.join(outside, 'SavedVariables'), { recursive: true })
    await fs.promises.writeFile(path.join(outside, 'SavedVariables/Guild_Roster_Manager.lua'), 'x')
    await fs.promises.mkdir(path.join(wow, '_forever_/WTF/Account'), { recursive: true })
    await fs.promises.symlink(outside, path.join(wow, '_forever_/WTF/Account/evil'))
    const dir = path.join(wow, '_forever_/WTF/Account/file/SavedVariables')
    await fs.promises.mkdir(dir, { recursive: true })
    await fs.promises.symlink(
      path.join(outside, 'SavedVariables/Guild_Roster_Manager.lua'),
      path.join(dir, 'Guild_Roster_Manager.lua'),
    )
    const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
    const log = vi.fn()
    expect(await findSavedVariables({ wowFolder: wow, target, probe, log })).toBeNull()
    expect(probe).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalled()
  })

  it('refuses_an_unsafe_override', async () => {
    const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
    const log = vi.fn()
    const override = path.join(root, 'Elsewhere/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua')
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log })).toBeNull()
    expect(log).toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })

  it('does_not_treat_a_sibling_with_a_shared_prefix_as_inside', async () => {
    const sibling = wow + '2'
    await fs.promises.mkdir(path.join(sibling, '_forever_/WTF/Account/x/SavedVariables'), { recursive: true })
    await fs.promises.writeFile(
      path.join(sibling, '_forever_/WTF/Account/x/SavedVariables/Guild_Roster_Manager.lua'),
      'x',
    )
    const probe = vi.fn()
    const override = path.join(sibling, GLOB)
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log: vi.fn() })).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })

  // I3 concern 1: a recheck (`current` given) leaves the current file only on a definitive result.
  describe('recheck with the current file', () => {
    it('keeps_the_current_file_when_its_probe_fails', async () => {
      const a = await addFile('111#1')
      await addFile('222#1')
      const log = vi.fn()
      for (const failure of [
        async () => {
          throw new Error('timeout')
        },
        async () => ({ ok: false, reason: 'error', message: 'Could not read the GRM file (Error)' }),
      ]) {
        const probe = vi.fn(async (f) =>
          f.includes('111#1') ? failure() : { hasGuild: true, latestLog: '2026-09-01 10:00' },
        )
        expect(await findSavedVariables({ wowFolder: wow, target, probe, log, current: a })).toBe(a)
      }
      expect(log).toHaveBeenCalledWith(expect.any(String), { gameVersion: 'forever', reason: 'current-probe-failed' })
    })

    it('switches_when_the_current_file_definitively_lacks_the_guild', async () => {
      const a = await addFile('111#1')
      const b = await addFile('222#1')
      const probe = probeFrom({
        '111#1': { hasGuild: false, latestLog: null },
        '222#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
      })
      expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn(), current: a })).toBe(b)
    })

    it('switches_when_the_current_file_is_gone', async () => {
      const a = await addFile('111#1')
      const b = await addFile('222#1')
      await fs.promises.rm(a)
      const probe = probeFrom({ '222#1': { hasGuild: true, latestLog: '2026-01-01 10:00' } })
      expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn(), current: a })).toBe(b)
    })

    it('switches_only_to_a_challenger_with_a_strictly_newer_log_time', async () => {
      await addFile('111#1')
      const b = await addFile('222#1')
      const newer = probeFrom({
        '111#1': { hasGuild: true, latestLog: '2026-09-01 10:00' },
        '222#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
      })
      const a = path.join(wow, '_forever_/WTF/Account/111#1/SavedVariables', FILE)
      expect(await findSavedVariables({ wowFolder: wow, target, probe: newer, log: vi.fn(), current: b })).toBe(a)
      // A tie keeps the current file, even though it sorts later by path.
      const tie = probeFrom({
        '111#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
        '222#1': { hasGuild: true, latestLog: '2026-01-01 10:00' },
      })
      expect(await findSavedVariables({ wowFolder: wow, target, probe: tie, log: vi.fn(), current: b })).toBe(b)
    })

    it('keeps_the_current_file_when_a_challengers_probe_fails', async () => {
      const a = await addFile('111#1')
      await addFile('222#1')
      const probe = vi.fn(async (f) => {
        if (f.includes('222#1')) throw new Error('timeout')
        return { hasGuild: true, latestLog: '2026-01-01 10:00' }
      })
      expect(await findSavedVariables({ wowFolder: wow, target, probe, log: vi.fn(), current: a })).toBe(a)
    })
  })

  // M7: an override may pin one account folder instead of `*`.
  it('uses_exactly_the_named_account_folder_without_choosing_by_log', async () => {
    await addFile('111#1')
    const b = await addFile('222#1')
    const probe = probeFrom({
      '111#1': { hasGuild: true, latestLog: '2026-05-01 10:00' },
      '222#1': { hasGuild: false, latestLog: null },
    })
    const override = '_forever_/WTF/Account/222#1/SavedVariables/Guild_Roster_Manager.lua'
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log: vi.fn() })).toBe(b)
    expect(probe).not.toHaveBeenCalled()
    const absolute = path.join(wow, override)
    expect(await findSavedVariables({ wowFolder: wow, target, override: absolute, probe, log: vi.fn() })).toBe(b)
  })

  it('returns_null_when_the_named_account_folder_has_no_file', async () => {
    await addFile('111#1')
    const probe = vi.fn(async () => ({ hasGuild: true, latestLog: null }))
    const override = '_forever_/WTF/Account/999#1/SavedVariables/Guild_Roster_Manager.lua'
    expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log: vi.fn() })).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })

  it('refuses_a_named_account_folder_with_glob_or_path_characters', async () => {
    await addFile('111#1')
    for (const account of ['1*', '1?1#1', '[1]', '{1,2}', 'C:', '.']) {
      const probe = vi.fn()
      const log = vi.fn()
      const override = `_forever_/WTF/Account/${account}/SavedVariables/Guild_Roster_Manager.lua`
      expect(await findSavedVariables({ wowFolder: wow, target, override, probe, log }), account).toBeNull()
      expect(log, account).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ reason: 'unsafe-pattern' }))
    }
  })

  // M2: log lines carry the game version and a reason or error code, never a path or account folder name.
  it('never_logs_a_path_or_an_account_folder_name', async () => {
    const calls = []
    const log = (...args) => calls.push(args)
    const probe = vi.fn(async (f) => {
      if (f.includes('ACCT_PROBE_FAIL')) throw new Error('boom')
      if (f.includes('ACCT_NO_ANSWER')) return { ok: false }
      return { hasGuild: true, latestLog: '2026-01-01 10:00' }
    })
    await addFile('ACCT_TIE_A')
    await addFile('ACCT_TIE_B')
    await addFile('ACCT_PROBE_FAIL')
    await addFile('ACCT_NO_ANSWER')
    await addFile('ACCT_EACCES')
    await fs.promises.mkdir(path.join(wow, '_forever_/WTF/Account/ACCT_DIR/SavedVariables', FILE), { recursive: true })
    const real = fs.promises.realpath
    vi.spyOn(fs.promises, 'realpath').mockImplementation(async (p, ...rest) => {
      if (String(p).includes('ACCT_EACCES')) throw Object.assign(new Error(`EACCES ${p}`), { code: 'EACCES', path: p })
      return real(p, ...rest)
    })
    await findSavedVariables({ wowFolder: wow, target, probe, log })
    await findSavedVariables({ wowFolder: wow, target, override: path.join(root, 'Elsewhere', GLOB), probe, log })
    await findSavedVariables({ wowFolder: path.join(root, 'Missing'), target, probe, log })
    await findSavedVariables({ wowFolder: wow, target: { ...target, savedVariablesGlob: 7 }, probe, log })
    vi.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error(`EPERM ${wow}`), { code: 'EPERM', path: wow }))
    await findSavedVariables({ wowFolder: wow, target, probe, log })
    expect(calls.length).toBeGreaterThanOrEqual(8)
    const text = JSON.stringify(calls)
    expect(text).not.toContain(root)
    expect(text).not.toContain('ACCT_')
    expect(text).not.toContain('Elsewhere')
    for (const [message, meta] of calls) {
      expect(typeof message).toBe('string')
      expect(meta).toMatchObject({ gameVersion: 'forever' })
    }
    expect(calls).toContainEqual([expect.any(String), { gameVersion: 'forever', code: 'EACCES' }])
    expect(calls).toContainEqual([expect.any(String), { gameVersion: 'forever', code: 'EPERM' }])
    expect(calls).toContainEqual([expect.any(String), expect.objectContaining({ gameVersion: 'forever', reason: 'unsafe-pattern' })])
    expect(calls).toContainEqual([expect.any(String), expect.objectContaining({ gameVersion: 'forever', code: 'ENOENT' })])
    expect(calls).toContainEqual([expect.any(String), { gameVersion: 'forever', reason: 'probe-failed' }])
    expect(calls).toContainEqual([expect.any(String), { gameVersion: 'forever', reason: 'no-answer' }])
    expect(calls).toContainEqual([expect.any(String), { gameVersion: 'forever', reason: 'not-a-file' }])
  })

  it('returns_null_when_the_account_folder_is_missing', async () => {
    expect(await findSavedVariables({ wowFolder: wow, target, probe: vi.fn(), log: vi.fn() })).toBeNull()
  })
})

describe('savedVariablesAccountDir', () => {
  const wow = path.resolve('/games/wow')
  const tail = 'WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'
  it('returns_the_account_folder_for_a_pattern_findSavedVariables_accepts', () => {
    expect(savedVariablesAccountDir(wow, `_classic_/${tail}`)).toBe(path.join(wow, '_classic_', 'WTF', 'Account'))
    expect(savedVariablesAccountDir(wow, path.join(wow, '_classic_', tail))).toBe(path.join(wow, '_classic_', 'WTF', 'Account'))
    expect(savedVariablesAccountDir(wow, '_classic_\\WTF\\Account\\*\\SavedVariables\\Guild_Roster_Manager.lua')).toBe(
      path.join(wow, '_classic_', 'WTF', 'Account')
    )
  })
  it('accepts_a_literal_account_folder_name', () => {
    const accountDir = path.join(wow, '_classic_', 'WTF', 'Account')
    expect(savedVariablesAccountDir(wow, '_classic_/WTF/Account/ACC/SavedVariables/Guild_Roster_Manager.lua')).toBe(accountDir)
    expect(savedVariablesAccountDir(wow, '_classic_\\WTF\\Account\\123456#1\\SavedVariables\\Guild_Roster_Manager.lua')).toBe(accountDir)
    expect(savedVariablesAccountDir(wow, path.join(wow, '_classic_/WTF/Account/My Account/SavedVariables/Guild_Roster_Manager.lua'))).toBe(accountDir)
  })
  it('refuses_what_findSavedVariables_refuses', () => {
    for (const bad of [
      path.resolve('/elsewhere', tail), // absolute, outside the WoW folder
      `_classic_*/${tail}`, // glob character in the prefix
      `{a,b}/${tail}`, // brace glob in the prefix
      `_c?_/${tail}`, // ? glob in the prefix
      `../${tail}`,
      '_classic_/WTF/Account/*/SavedVariables/Other.lua',
      // M7: a literal account folder holds no glob or path characters.
      '_classic_/WTF/Account/A*/SavedVariables/Guild_Roster_Manager.lua',
      '_classic_/WTF/Account/A?B/SavedVariables/Guild_Roster_Manager.lua',
      '_classic_/WTF/Account/[AB]/SavedVariables/Guild_Roster_Manager.lua',
      '_classic_/WTF/Account/{A,B}/SavedVariables/Guild_Roster_Manager.lua',
      '_classic_/WTF/Account/C:/SavedVariables/Guild_Roster_Manager.lua',
      '_classic_/WTF/Account/./SavedVariables/Guild_Roster_Manager.lua',
      '',
      null
    ]) {
      expect(savedVariablesAccountDir(wow, bad)).toBeNull()
    }
    expect(savedVariablesAccountDir(null, `_classic_/${tail}`)).toBeNull()
    const lower = '_classic_/wtf/account/*/savedvariables/guild_roster_manager.lua'
    expect(savedVariablesAccountDir(wow, lower, 'linux')).toBeNull()
    expect(savedVariablesAccountDir(wow, lower, 'win32')).not.toBeNull()
  })
})
