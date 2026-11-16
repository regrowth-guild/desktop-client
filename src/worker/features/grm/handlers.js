/**
 * GRM request handlers for the utility-process worker (spec § 12.2, § 12.4, § 12.5).
 * The file's modified time is never read, and no error message quotes file content.
 */
import { sliceTables } from '../../sliceTables.js'
import { parseTables } from '../../parseTables.js'
import { scanLogTimes } from './scanLogTimes.js'
import { extractRoster } from './extractRoster.js'

const PARSE_TABLES = ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save', 'GRM_Alts', 'GRM_AddonSettings_Save']

export const UNKNOWN_REQUEST = Object.freeze({ ok: false, reason: 'error', message: 'Unknown request type' })

/** Generic failure: only the error's class name, never its message (it may quote the file). */
export function failure(err) {
  const kind = err?.constructor?.name || 'Error'
  return { ok: false, reason: 'error', message: `Could not read the GRM file (${kind})` }
}

/** True when `["key"] =` appears directly inside the table's outer braces (depth 1), outside strings and comments. */
function hasTopLevelKey(src, key) {
  const needle = `["${key}"]`
  let depth = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '-' && src[i + 1] === '-') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '"' || c === "'") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++
    } else if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '[' && depth === 1 && src.startsWith(needle, i)) {
      let j = i + needle.length
      while (/\s/.test(src[j] ?? '')) j++
      if (src[j] === '=' && src[j + 1] !== '=') return true
    }
  }
  return false
}

async function parse(request, { readFile }) {
  try {
    const text = await readFile(request.filePath, 'utf8')
    const tables = parseTables(text, PARSE_TABLES)
    const { guildKey, gameVersion, includeBans } = request
    return { result: extractRoster(tables, { guildKey, gameVersion, includeBans }) }
  } catch (err) {
    return { result: failure(err) }
  }
}

async function hasGuild(request, { readFile }) {
  try {
    const text = await readFile(request.filePath, 'utf8')
    const slices = sliceTables(text, ['GRM_GuildMemberHistory_Save', 'GRM_LogReport_Save'])
    const members = slices.get('GRM_GuildMemberHistory_Save')
    const log = slices.get('GRM_LogReport_Save')
    return {
      hasGuild: members !== undefined && hasTopLevelKey(members, request.guildKey),
      latestLog: log === undefined ? null : scanLogTimes(log, request.guildKey).latestLog
    }
  } catch (err) {
    return failure(err)
  }
}

export async function handleGrmRequest(request, deps) {
  if (request.type === 'grm:parse') return parse(request, deps)
  if (request.type === 'grm:has-guild') return hasGuild(request, deps)
  return UNKNOWN_REQUEST
}
