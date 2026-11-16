import fs from 'node:fs'
import path from 'node:path'

// Why readdir and not fs.promises.glob: the server's pattern is untrusted, so only one exact shape is
// accepted (`<literal prefix>/WTF/Account/<account>/SavedVariables/Guild_Roster_Manager.lua`) and only its
// single `*` account segment is expanded. Handing server input to a general glob engine would accept far more.
// The account segment is `*` (every account folder; the file with the guild and the newest log entry wins)
// or one literal account folder name with no glob or path characters (M7: an override may pin an account,
// and that file is used as it is, with no choice by log entry).
const FILE_NAME = 'Guild_Roster_Manager.lua'
const TAIL = ['WTF', 'Account', '*', 'SavedVariables', FILE_NAME]
const GLOB_CHARS = /[*?[\]{}()!]/
// A literal account folder name: no glob characters, no separators, no drive colon, no control characters.
const ACCOUNT_BAD = /[*?[\]{}()!:\\/\u0000-\u001f]/

/** True when `candidate` is `root` or inside it (relative-path check, so C:\WoW2 is not inside C:\WoW). */
function isInside(root, candidate) {
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

const sameName = (win) => (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)

const isAccountName = (s) => s !== '' && s !== '.' && s !== '..' && !ACCOUNT_BAD.test(s)

/** Returns {prefix, tail, account} of a safe pattern (account: the literal account folder, or null for `*`), or null. */
function parsePattern(wowFolder, raw, same) {
  const normal = raw.replace(/\\/g, '/')
  if (normal === '' || normal.split('/').includes('..')) return null
  const root = path.resolve(wowFolder)
  const abs = path.resolve(root, normal)
  if (!isInside(root, abs)) return null
  const segments = path.relative(root, abs).split(path.sep).filter(Boolean)
  if (segments.length < TAIL.length) return null
  const prefix = segments.slice(0, segments.length - TAIL.length)
  const tail = segments.slice(prefix.length)
  if (!tail.every((s, i) => (TAIL[i] === '*' ? s === '*' || isAccountName(s) : same(s, TAIL[i])))) return null
  if (prefix.some((s) => GLOB_CHARS.test(s) || s === '.')) return null
  return { prefix, tail, account: tail[2] === '*' ? null : tail[2] }
}

/**
 * The `.../WTF/Account` folder a pattern searches, or null when findSavedVariables would refuse the pattern
 * (outside the WoW folder, a `..` segment, glob characters or `.` in the prefix, an account segment that is
 * neither `*` nor a plain folder name, or the wrong tail). Shared
 * with the path override check and the "GRM not found" watch so all three apply this one rule (R44c).
 * Textual only: findSavedVariables still checks the real paths when it searches.
 */
export function savedVariablesAccountDir(wowFolder, raw, platform = process.platform) {
  if (typeof wowFolder !== 'string' || wowFolder === '' || typeof raw !== 'string') return null
  const parsed = parsePattern(wowFolder, raw, sameName(platform === 'win32'))
  if (!parsed) return null
  return path.join(wowFolder, ...parsed.prefix, parsed.tail[0], parsed.tail[1])
}

/** The resolved path must itself have the SavedVariables shape under the real WoW folder. */
function hasSafeShape(realRoot, real, prefix, same) {
  const rel = path.relative(realRoot, real)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false
  const segs = rel.split(path.sep)
  if (segs.length !== prefix.length + TAIL.length) return false
  if (!prefix.every((p, i) => same(segs[i], p))) return false
  const t = segs.slice(prefix.length)
  return same(t[0], 'WTF') && same(t[1], 'Account') && t[2] !== '' && same(t[3], 'SavedVariables') && same(t[4], FILE_NAME)
}

const codeOf = (err) => String(err?.code ?? 'UNKNOWN')

async function expand(wowFolder, { prefix, tail, account }, realRoot, same, note) {
  const accountDir = path.join(wowFolder, ...prefix, tail[0], tail[1])
  let entries
  if (account !== null) {
    entries = [account]
  } else {
    try {
      entries = await fs.promises.readdir(accountDir)
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') note('Could not list the WoW account folder.', { code: codeOf(err) })
      return []
    }
  }
  const found = new Set()
  for (const name of entries) {
    const candidate = path.join(accountDir, name, tail[3], tail[4])
    let real
    try {
      real = await fs.promises.realpath(candidate)
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') note('Could not resolve a SavedVariables file.', { code: codeOf(err) })
      continue
    }
    if (!isInside(realRoot, real) || !hasSafeShape(realRoot, real, prefix, same)) {
      note('Refused a SavedVariables path that resolves outside the expected location.', { reason: 'outside' })
      continue
    }
    try {
      const siblings = await fs.promises.readdir(path.dirname(real), { withFileTypes: true })
      const entry = siblings.find((d) => d.name === path.basename(real))
      if (!entry || !entry.isFile()) {
        note('Skipped a SavedVariables entry that is not a regular file.', { reason: 'not-a-file' })
        continue
      }
    } catch (err) {
      note('Could not list a SavedVariables folder.', { code: codeOf(err) })
      continue
    }
    found.add(real)
  }
  return [...found].sort()
}

/**
 * Finds the GRM file that holds the target's guild and has the newest log entry. A pattern that names one
 * account folder (M7) returns that file when it exists, without probing. Never reads a modified time
 * (spec 12.4). `probe(filePath, guildKey)` resolves `{hasGuild, latestLog}`.
 *
 * `current` (a recheck, I3 concern 1): the file chosen before. It is left only on a definitive result: it
 * is gone, or its probe answered that it does not hold the guild, or another file holds the guild with a
 * strictly newer log entry. When its probe fails (rejects, times out or gives no answer), it is kept for
 * this search. A tie, or a challenger whose probe fails, keeps it too. Without `current`, a failed probe
 * counts as "no guild" (initial discovery).
 */
export async function findSavedVariables({ wowFolder, target, override, probe, log, current = null, platform = process.platform }) {
  const raw = override ?? target?.savedVariablesGlob
  // M2: every line carries the game version and a reason or error code, never a path or an account name.
  const gameVersion = typeof target?.gameVersion === 'string' ? target.gameVersion : 'unknown'
  const note = (message, meta = {}) => log(message, { gameVersion, ...meta })
  if (typeof wowFolder !== 'string' || wowFolder === '') {
    note('Refused a SavedVariables search: no WoW folder.', { reason: 'no-wow-folder' })
    return null
  }
  if (typeof raw !== 'string') {
    note('Refused an unsafe SavedVariables pattern.', { reason: 'not-a-string', override: override != null })
    return null
  }
  const same = sameName(platform === 'win32')
  const parsed = parsePattern(wowFolder, raw, same)
  if (!parsed) {
    note('Refused an unsafe SavedVariables pattern.', { reason: 'unsafe-pattern', override: override != null })
    return null
  }
  let realRoot
  try {
    realRoot = await fs.promises.realpath(wowFolder)
  } catch (err) {
    note('WoW folder not found.', { code: codeOf(err) })
    return null
  }
  const files = await expand(wowFolder, parsed, realRoot, same, note)
  if (parsed.account !== null) {
    // A named account folder: that file, as it is (the parse still checks the guild).
    note('Checked the named account folder.', { files: files.length })
    return files[0] ?? null
  }
  const key = (p) => (platform === 'win32' ? p.toLowerCase() : p)
  const currentFile = typeof current === 'string' ? files.find((f) => key(f) === key(current)) ?? null : null
  const holders = []
  let currentHolder = null
  for (const file of files) {
    let result
    let failed = null
    try {
      result = await probe(file, target.guildKey)
      if (typeof result?.hasGuild !== 'boolean') failed = 'no-answer'
    } catch {
      failed = 'probe-failed'
    }
    if (failed !== null) {
      if (file === currentFile) {
        note('Kept the current SavedVariables file: its probe failed.', { reason: 'current-probe-failed' })
        return currentFile
      }
      note('Could not read a SavedVariables file.', { reason: failed })
      continue
    }
    if (result.hasGuild) {
      const holder = { file, latestLog: typeof result.latestLog === 'string' ? result.latestLog : null }
      holders.push(holder)
      if (file === currentFile) currentHolder = holder
    }
  }
  note('Checked the SavedVariables files.', { files: files.length, holders: holders.length })
  if (holders.length === 0) return null
  const rank = (h) => h.latestLog ?? ''
  if (currentHolder !== null) {
    // The current file still holds the guild: only a strictly newer log entry replaces it.
    return holders.reduce((a, b) => (rank(b) > rank(a) ? b : a), currentHolder).file
  }
  const best = holders.reduce((a, b) => (rank(b) > rank(a) ? b : a))
  if (holders.filter((h) => rank(h) === rank(best)).length > 1) {
    note('Several candidates share the newest log entry; using the first by path.', {
      candidates: holders.filter((h) => rank(h) === rank(best)).length
    })
  }
  return best.file
}
