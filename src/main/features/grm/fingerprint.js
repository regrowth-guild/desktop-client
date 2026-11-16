import crypto from 'node:crypto'

// Canonical fingerprint payload keys per kind (plan 2 `fingerprintPayload()`). `epoch` is never included.
const FIELDS = {
  member: ['altGroup', 'class', 'guid', 'history', 'level', 'name', 'race', 'rankIndex'],
  leaver: ['class', 'guid', 'history', 'level', 'name', 'race', 'rankIndex'],
  altGroup: ['id', 'main', 'members'],
  ban: ['bannedAt', 'bannedBy', 'guid', 'name', 'reason', 'unbanned']
}
const EVENT_FIELDS = ['date', 'type']

// PHP json_encode with JSON_UNESCAPED_UNICODE still escapes U+2028 and U+2029; JSON.stringify does not.
function encodeString(s) {
  return JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

function encode(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return encodeString(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']'
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return '{' + keys.map((k) => encodeString(k) + ':' + encode(value[k])).join(',') + '}'
}

function pick(row, fields) {
  const out = {}
  for (const f of fields) out[f] = row[f] === undefined ? null : row[f]
  return out
}

function payload(kind, row) {
  if (kind === 'ranks') return row
  const fields = FIELDS[kind]
  if (!fields) throw new Error(`Unknown fingerprint kind: ${kind}`)
  const out = pick(row, fields)
  if (kind === 'member' || kind === 'leaver') {
    out.history = (row.history ?? []).map((e) => pick(e, EVENT_FIELDS))
  }
  return out
}

/** The canonical JSON string for a row (PHP `ComputeFingerprint` form). */
export function canonicalJson(kind, row) {
  return encode(payload(kind, row))
}

/** Lower-case hex SHA-256 of the canonical JSON; null for a stale (null) rank list. */
export function fingerprint(kind, row) {
  if (kind === 'ranks' && row == null) return null
  return crypto.createHash('sha256').update(canonicalJson(kind, row), 'utf8').digest('hex')
}

function hashMap(rows, kind, key) {
  const map = new Map()
  for (const row of rows) map.set(row[key], fingerprint(kind, row))
  const out = Object.create(null)
  for (const [k, v] of map) out[k] = v
  return out
}

export function fingerprintSnapshot(snapshot) {
  return {
    members: hashMap(snapshot.members, 'member', 'guid'),
    leavers: hashMap(snapshot.leavers, 'leaver', 'guid'),
    altGroups: hashMap(snapshot.altGroups, 'altGroup', 'id'),
    bans: hashMap(snapshot.bans, 'ban', 'guid'),
    ranks: snapshot.ranks == null ? null : fingerprint('ranks', snapshot.ranks)
  }
}
