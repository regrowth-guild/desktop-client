import { describe, it, expect, vi } from 'vitest'
import { detectWowFolder, normaliseWowFolder } from './wowFolder.js'

const REG = (p) => ({
  stdout: `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft\r\n    InstallPath    REG_SZ    ${p}\r\n\r\n`,
})
const DEFAULT = 'C:\\Program Files (x86)\\World of Warcraft'

describe('detectWowFolder', () => {
  it('reads_the_registry_install_path', async () => {
    const execFile = vi.fn().mockResolvedValue(REG('D:\\Games\\World of Warcraft\\_retail_\\'))
    const exists = vi.fn(async (p) => p === 'D:\\Games\\World of Warcraft')
    expect(await detectWowFolder({ platform: 'win32', execFile, exists })).toBe('D:\\Games\\World of Warcraft')
    expect(execFile.mock.calls[0][0]).toBe('reg')
    expect(execFile.mock.calls[0][1]).toEqual([
      'query',
      'HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft',
      '/v',
      'InstallPath',
    ])
  })

  it('strips_a_classic_segment_and_keeps_a_plain_path', async () => {
    const exists = async () => true
    expect(
      await detectWowFolder({ platform: 'win32', execFile: async () => REG('E:/WoW/_classic_era_'), exists }),
    ).toBe('E:/WoW')
    expect(await detectWowFolder({ platform: 'win32', execFile: async () => REG('E:\\WoW'), exists })).toBe('E:\\WoW')
  })

  it('never_returns_a_bare_drive', async () => {
    const exists = async () => true
    expect(await detectWowFolder({ platform: 'win32', execFile: async () => REG('D:\\_retail_\\'), exists })).toBe('D:\\')
  })

  it('falls_back_to_the_default_path', async () => {
    const exists = async (p) => p === DEFAULT
    const execFile = async () => {
      throw new Error('ERROR: The system was unable to find the specified registry key')
    }
    expect(await detectWowFolder({ platform: 'win32', execFile, exists })).toBe(DEFAULT)
  })

  it('falls_back_when_the_registry_path_does_not_exist', async () => {
    const exists = async (p) => p === DEFAULT
    expect(await detectWowFolder({ platform: 'win32', execFile: async () => REG('Z:\\Gone'), exists })).toBe(DEFAULT)
  })

  it('uses_applications_on_darwin', async () => {
    const exists = async (p) => p === '/Applications/World of Warcraft'
    expect(await detectWowFolder({ platform: 'darwin', execFile: vi.fn(), exists })).toBe(
      '/Applications/World of Warcraft',
    )
  })

  it('returns_null_when_nothing_exists', async () => {
    expect(
      await detectWowFolder({ platform: 'win32', execFile: async () => REG('C:\\x'), exists: async () => false }),
    ).toBeNull()
    expect(await detectWowFolder({ platform: 'linux', execFile: vi.fn(), exists: async () => true })).toBeNull()
  })
})

describe('normaliseWowFolder', () => {
  const GAME_FOLDERS = ['_forever_', '_anniversary_', '_retail_', '_classic_era_', '_RETAIL_', '_ptr2_']

  it('takes_any_game_folder_as_its_install_folder_on_win32_paths', () => {
    for (const game of GAME_FOLDERS) {
      expect(normaliseWowFolder(`D:\\Games\\World of Warcraft\\${game}`)).toBe('D:\\Games\\World of Warcraft')
      expect(normaliseWowFolder(`D:\\Games\\World of Warcraft\\${game}\\`)).toBe('D:\\Games\\World of Warcraft')
    }
  })

  it('takes_any_game_folder_as_its_install_folder_on_posix_paths', () => {
    for (const game of GAME_FOLDERS) {
      expect(normaliseWowFolder(`/games/World of Warcraft/${game}`)).toBe('/games/World of Warcraft')
      expect(normaliseWowFolder(`/games/World of Warcraft/${game}/`)).toBe('/games/World of Warcraft')
    }
  })

  it('keeps_a_normal_install_root', () => {
    expect(normaliseWowFolder('D:\\Games\\World of Warcraft')).toBe('D:\\Games\\World of Warcraft')
    expect(normaliseWowFolder('/games/World of Warcraft')).toBe('/games/World of Warcraft')
    for (const notGame of ['_half', 'half_', '__', '_a__b_', '_a-b_', 'Interface']) {
      expect(normaliseWowFolder(`/games/wow/${notGame}`)).toBe(`/games/wow/${notGame}`)
    }
  })

  it('takes_a_target_client_folder_as_a_game_folder', () => {
    const clientFolders = ['Odd Folder']
    expect(normaliseWowFolder('E:\\WoW\\odd folder', { clientFolders })).toBe('E:\\WoW')
    expect(normaliseWowFolder('/games/wow/Odd Folder', { clientFolders })).toBe('/games/wow')
    expect(normaliseWowFolder('/games/wow/Other', { clientFolders })).toBe('/games/wow/Other')
    // Unusable client folders are ignored.
    expect(normaliseWowFolder('/games/wow/Other', { clientFolders: [null, '', 'a/b', 42] })).toBe('/games/wow/Other')
  })

  it('never_returns_a_bare_drive_or_an_empty_path', () => {
    expect(normaliseWowFolder('D:\\_anniversary_')).toBe('D:\\')
    expect(normaliseWowFolder('/_forever_')).toBe('/')
  })
})

describe('detectWowFolder game folders', () => {
  it('strips_this_guilds_game_folders_from_the_registry_path', async () => {
    const exists = async () => true
    for (const game of ['_forever_', '_anniversary_']) {
      expect(
        await detectWowFolder({ platform: 'win32', execFile: async () => REG(`D:\\WoW\\${game}`), exists }),
      ).toBe('D:\\WoW')
    }
  })

  it('strips_a_target_client_folder_from_the_registry_path', async () => {
    const exists = async () => true
    expect(
      await detectWowFolder({
        platform: 'win32',
        execFile: async () => REG('D:\\WoW\\Odd Folder'),
        exists,
        clientFolders: ['Odd Folder'],
      }),
    ).toBe('D:\\WoW')
  })
})
