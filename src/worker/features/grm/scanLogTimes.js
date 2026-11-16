/**
 * scanLogTimes: finds the newest date in one guild's GRM log without the Lua
 * parser (spec § 5.1, § 12.3). A linear tokenizer builds only small lists of
 * numbers and markers; no log text is kept in the result.
 *
 * Each entry of `GRM_LogReport_Save[guildKey]` holds its time as a direct child
 * table in one of two forms: bare `{day, month, year, hour, minute}` or wrapped
 * `{text, "YYYYMMDD", {day, month, year, hour, minute}}`. GRM appends entries in
 * recording order, not time order (`Modules/GRM_Log.lua`, `Log.AddLog`,
 * spec § 4.3), so the newest is found by comparing values, never by position.
 */
import { normaliseLogTime } from './grmQuirks.js'

const DATE8 = /^[0-9]{8}$/
const isDigit = (c) => c >= '0' && c <= '9'
const isIdent = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || isDigit(c)

/** Token kinds: '{', '}', '=', 's' (string, decoded in v), 'n' (number), 'i' (identifier), 'o' (punctuation). */
function* tokens(src) {
  const n = src.length
  let i = 0
  // Level of a long bracket opening at `at` ('[' '='* '['), or -1.
  const longLevel = (at) => {
    let j = at + 1
    while (src[j] === '=') j++
    return src[j] === '[' ? j - at - 1 : -1
  }
  const skipLong = (at, level) => {
    const close = ']' + '='.repeat(level) + ']'
    const end = src.indexOf(close, at + level + 2)
    return end === -1 ? n : end + close.length
  }
  while (i < n) {
    const c = src[i]
    if (c === '-' && src[i + 1] === '-') {
      if (src[i + 2] === '[' && longLevel(i + 2) >= 0) i = skipLong(i + 2, longLevel(i + 2))
      else while (i < n && src[i] !== '\n') i++
    } else if (c === '"' || c === "'") {
      let v = ''
      i++
      while (i < n && src[i] !== c) {
        if (src[i] === '\\') i++
        v += src[i] ?? ''
        i++
      }
      i++
      yield { k: 's', v }
    } else if (c === '[' && longLevel(i) >= 0) {
      i = skipLong(i, longLevel(i))
      yield { k: 's', v: '' }
    } else if (c === '{' || c === '}' || c === '=') {
      i++
      yield { k: c }
    } else if (isDigit(c) || (c === '-' && (isDigit(src[i + 1]) || src[i + 1] === '.'))) {
      let j = i + 1
      while (j < n && (isIdent(src[j]) || src[j] === '.')) j++
      yield { k: 'n', v: Number(src.slice(i, j)) }
      i = j
    } else if (isIdent(c)) {
      let j = i + 1
      while (j < n && isIdent(src[j])) j++
      yield { k: 'i' }
      i = j
    } else {
      i++
      yield { k: 'o' }
    }
  }
}

const pad = (v, w) => String(v).padStart(w, '0')
const fmt = (t) => `${pad(t.year, 4)}-${pad(t.month, 2)}-${pad(t.day, 2)} ${pad(t.hour, 2)}:${pad(t.minute, 2)}`

/**
 * The first direct child of an entry that is a bare five-integer date list or
 * a wrapped {text, "YYYYMMDD", list}, normalised. Items are numbers, 'd8'
 * (an eight-digit string), null (anything else) or child tables.
 */
function entryTime(entry) {
  for (const child of entry) {
    if (!Array.isArray(child)) continue
    let list = null
    if (child.length === 5) list = child
    else if (child.length === 3 && child[1] === 'd8' && Array.isArray(child[2])) list = child[2]
    if (!list) continue
    const t = normaliseLogTime(list)
    if (t) return t
  }
  return null
}

/**
 * @param {string} logSource GRM_LogReport_Save table text (from sliceTables)
 * @param {string} guildKey
 * @returns {{latestLog: string|null, entries: number}}
 */
export function scanLogTimes(logSource, guildKey) {
  let latestLog = null
  let entries = 0
  if (typeof logSource !== 'string' || typeof guildKey !== 'string') return { latestLog, entries }

  let depth = 0
  let p1 = null // previous token
  let p2 = null // the one before
  let inGuild = false
  const stack = [] // stack[0] is the guild table, stack[1] the current entry, and so on

  for (const tok of tokens(logSource)) {
    if (!inGuild) {
      if (tok.k === '{') {
        depth++
        if (depth === 2 && p1?.k === '=' && p2?.k === 's' && p2.v === guildKey) {
          inGuild = true
          stack.push([])
        }
      } else if (tok.k === '}') {
        depth--
      }
      if (tok.k !== 'o') {
        // punctuation such as the brackets around a key is not tracked
        p2 = p1
        p1 = tok
      }
      continue
    }
    const top = stack[stack.length - 1]
    if (tok.k === '{') {
      const t = []
      top.push(t)
      stack.push(t)
    } else if (tok.k === '}') {
      const done = stack.pop()
      if (stack.length === 0) break
      if (stack.length === 1) {
        const t = entryTime(done)
        if (t) {
          entries++
          const s = fmt(t)
          if (latestLog === null || s > latestLog) latestLog = s
        }
        stack[0].pop() // the guild table keeps nothing
      }
    } else if (tok.k === '=') {
      top.pop() // the item before '=' was a key
    } else if (stack.length > 1) {
      if (tok.k === 'n') top.push(tok.v)
      else if (tok.k === 's') top.push(DATE8.test(tok.v) ? 'd8' : null)
      else if (tok.k === 'i') top.push(null)
    } else if (tok.k !== 'o') {
      // a key or value directly in the guild table: nothing to keep
    }
  }
  return { latestLog, entries }
}
