import path from 'node:path'

export const noop = () => {}
// The default `log` for modules built without one. Frozen because every such module shares this one object,
// so a test or caller that patched a method on it would change logging everywhere.
export const NOOP_LOG = Object.freeze({ debug: noop, info: noop, warn: noop, error: noop })

/**
 * Rotating JSON-lines log plus the officer-copyable diagnostics report
 * (spec 12.1, 12.8, 12.9).
 *
 * Line shape: `{"t": ISO time from clock.now(), "level", "msg", ...fields}`.
 * A field named t, level or msg cannot override the three fixed keys.
 *
 * Writes are synchronous appends (lines are small and logging is rare), so
 * ordering is trivial and nothing is lost on exit. Logging never throws:
 * every failure is swallowed.
 *
 * Rotation: when a line would push app.log past maxBytes, app.2.log -> app.3.log,
 * app.1.log -> app.2.log, app.log -> app.1.log (keep = 3 rotated files), then a
 * new app.log starts. Size comes from stat().size; mtime is never read.
 *
 * Masking: any key matching /token|authorization|ticket/i, at any depth, has
 * its value replaced with MASK. Error values are reduced to {name, code}
 * because messages can quote file content or server bodies. Circular
 * references become '[circular]'.
 */
export const MASK = '[masked]'
const SECRET_KEY = /token|authorization|ticket/i
const MAX_DEPTH = 8

function sanitise(value, seen, depth) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return String(value)
    if (typeof value === 'function' || typeof value === 'symbol') return undefined
    return value
  }
  if (value instanceof Error) {
    return { name: String(value.name), code: typeof value.code === 'string' ? value.code : undefined }
  }
  if (seen.has(value)) return '[circular]'
  if (depth >= MAX_DEPTH) return '[truncated]'
  seen.add(value)
  let out
  if (Array.isArray(value)) {
    out = value.map((v) => sanitise(v, seen, depth + 1))
  } else {
    out = {}
    for (const key of Object.keys(value)) {
      let v
      try {
        v = SECRET_KEY.test(key) ? MASK : sanitise(value[key], seen, depth + 1)
      } catch {
        v = '[unreadable]'
      }
      out[key] = v
    }
  }
  seen.delete(value)
  return out
}

const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? String(n) : 'unknown')
const text = (s, max) => {
  if (typeof s !== 'string') return 'unknown'
  const t = s.replace(/[^\x20-\x7e]/g, '').trim().slice(0, max)
  return t === '' ? 'unknown' : t
}

export function createLogger({ dir, fs, clock, maxBytes = 1_048_576, keep = 3 }) {
  const main = path.join(dir, 'app.log')
  const rotated = (i) => path.join(dir, `app.${i}.log`)

  function rotate() {
    try {
      fs.rmSync(rotated(keep), { force: true })
    } catch {}
    for (let i = keep - 1; i >= 1; i--) {
      try {
        fs.renameSync(rotated(i), rotated(i + 1))
      } catch {}
    }
    try {
      fs.renameSync(main, rotated(1))
    } catch {}
  }

  function write(level, msg, fields) {
    try {
      const extra = fields && typeof fields === 'object' ? sanitise(fields, new WeakSet(), 0) : {}
      // eslint-disable-next-line no-unused-vars
      const { t: _t, level: _l, msg: _m, ...rest } = Array.isArray(extra) ? {} : extra
      const line = JSON.stringify({ t: new Date(clock.now()).toISOString(), level, msg: String(msg), ...rest }) + '\n'
      fs.mkdirSync(dir, { recursive: true })
      let size = 0
      try {
        size = fs.statSync(main).size
      } catch {}
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate()
      fs.appendFileSync(main, line)
    } catch {
      // logging must never throw
    }
  }

  const diagnostics = (facts) => {
    const f = facts && typeof facts === 'object' ? facts : {}
    const st = f.status
    const statusValue = typeof st === 'string' ? st : st && typeof st === 'object' ? st.status : undefined
    const statusMessage = st && typeof st === 'object' ? st.message : undefined
    let status = text(statusValue, 200)
    if (typeof statusMessage === 'string' && text(statusMessage, 200) !== 'unknown') {
      status += ` - ${text(statusMessage, 200)}`
    }
    const rc = f.rowCounts && typeof f.rowCounts === 'object' ? f.rowCounts : {}
    const addon = typeof f.addonVersion === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(f.addonVersion) ? f.addonVersion : 'unknown'
    return [
      `App version: ${text(f.appVersion, 64)}`,
      `OS: ${text(f.os, 100)}`,
      `Status: ${status}`,
      `Rows: members ${num(rc.members)}, leavers ${num(rc.leavers)}, alt groups ${num(rc.altGroups)}, bans ${num(rc.bans)}`,
      `GRM addon version: ${addon}`
    ].join('\n')
  }

  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
    diagnostics
  }
}
