const REG_KEY = 'HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft'
const WIN_DEFAULT = 'C:\\Program Files (x86)\\World of Warcraft'
const MAC_DEFAULT = '/Applications/World of Warcraft'

// A WoW game folder below the install folder: `_retail_`, `_classic_era_`, `_forever_`, `_anniversary_` and
// any other `_name_` or `_name_name_` segment.
const GAME_SEGMENT = /^_[a-z0-9]+(?:_[a-z0-9]+)*_$/i

/** Pulls the InstallPath value out of `reg query` output (any whitespace, CRLF). */
function parseInstallPath(stdout) {
  const m = /^\s*InstallPath\s+REG_SZ\s+(.+?)\s*$/im.exec(String(stdout ?? ''))
  return m ? m[1] : null
}

/** Whether a folder name is a game folder: the `_name_` shape, or one of the targets' client folders. */
export function isGameFolder(name, clientFolders = []) {
  if (typeof name !== 'string' || name === '') return false
  if (GAME_SEGMENT.test(name)) return true
  const lower = name.toLowerCase()
  return clientFolders.some((c) => typeof c === 'string' && c !== '' && !/[\\/]/.test(c) && c.toLowerCase() === lower)
}

/**
 * The WoW install folder for a folder the officer picked or the registry names: a trailing game folder is
 * taken as its parent, because the targets' patterns start below the install folder. Either separator and
 * a trailing separator are accepted, so Windows paths work on any platform. Never returns a bare drive.
 */
export function normaliseWowFolder(folder, { clientFolders = [] } = {}) {
  if (typeof folder !== 'string') return folder
  const trimmed = folder.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut < 0 || !isGameFolder(trimmed.slice(cut + 1), clientFolders)) return folder
  const parent = trimmed.slice(0, cut)
  if (parent === '') return trimmed[cut] // the root itself
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent // never a drive-relative path
}

/** Returns the first existing WoW install folder, or null. */
export async function detectWowFolder({ platform, execFile, exists, clientFolders = [] }) {
  const candidates = []
  if (platform === 'win32') {
    try {
      const { stdout } = await execFile('reg', ['query', REG_KEY, '/v', 'InstallPath'])
      const value = parseInstallPath(stdout)
      if (value) candidates.push(normaliseWowFolder(value, { clientFolders }))
    } catch {
      // registry key missing or reg unavailable: fall through to the default
    }
    candidates.push(WIN_DEFAULT)
  } else if (platform === 'darwin') {
    candidates.push(MAC_DEFAULT)
  }
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate
  }
  return null
}
