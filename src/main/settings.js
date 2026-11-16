import crypto from 'node:crypto'
import path from 'node:path'

// Settings file (spec § 12.2, § 12.5). Holds no names, GUIDs, reasons, snapshots or tokens.
//
// `fs` is the Node `fs` module (or a fake with the same shape): the initial load and the first-run
// write use the sync API (`readFileSync`, `writeFileSync`, `renameSync`, `mkdirSync`) so `get()` can
// stay synchronous; `update()` writes through `fs.promises` (`mkdir`, `writeFile`, `rename`).
//
// `update(patch)` semantics:
//  - Allowed patch shape: `{wowFolder?, features?: {grm?: {pathOverrides?, lastHashes?, lastUploadAt?,
//    pending?, warnedAddonVersions?}}}`. Each present field is assigned explicitly; absent
//    fields and other features are untouched. Nothing is deep-merged.
//  - A keyed-map field (pathOverrides, lastHashes, lastUploadAt, pending) is REPLACED WHOLE by
//    the patch's value: callers pass the full new map. `warnedAddonVersions` is replaced whole too.
//  - `deviceId` cannot be patched. Unknown top-level, feature or grm keys throw SettingsKeyError, as do
//    `__proto__`, `constructor` and `prototype` at any depth (own keys, including JSON.parse-made ones).
//  - A pending entry must be exactly `{fileHash, filePath, attempt, dueAt}`; extra keys throw
//    SettingsKeyError, missing or mistyped ones throw TypeError. (On load, extras are stripped and bad
//    entries dropped, and forbidden prototype keys are skipped.)
//  - The roster state cache (RosterState, keyed by GUID-bearing fingerprints) is NOT a setting: it lives
//    in memory only (ruling R26). A `state` key in an old file is silently dropped on load and never
//    written back; a `state` key in a patch throws SettingsKeyError.
//  - get() returns the LIVE settings object: callers must not mutate it and must always go through
//    update(). A patch is applied in memory as soon as validation passes, before the write settles; if
//    the write fails the promise rejects, memory keeps the patch, and a later successful write
//    persists it. Writes are serialised in call order and are temp-file + rename.
//  - Load: a missing file (ENOENT), invalid JSON or a non-object yields defaults with a fresh deviceId,
//    persisted. Any other read error (EBUSY, EACCES, EPERM...) throws SettingsReadError and nothing is
//    written, so a locked file is never overwritten with defaults.
export class SettingsReadError extends Error {
  constructor(code) {
    super(`Settings file could not be read${code ? ` (${code})` : ''}`)
    this.name = 'SettingsReadError'
    this.code = code
  }
}

export class SettingsKeyError extends Error {
  constructor(key) {
    super(`Settings key not allowed: ${key}`)
    this.name = 'SettingsKeyError'
    this.key = key
  }
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])
const GRM_MAPS = ['pathOverrides', 'lastHashes', 'lastUploadAt', 'pending']
const GRM_FIELDS = [...GRM_MAPS, 'warnedAddonVersions']
const PENDING_KEYS = ['fileHash', 'filePath', 'attempt', 'dueAt']

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const dict = () => Object.create(null)

function assertNoForbiddenKeys(value) {
  if (Array.isArray(value)) return value.forEach(assertNoForbiddenKeys)
  if (!isObj(value)) return
  for (const key of Object.keys(value)) {
    if (FORBIDDEN.has(key)) throw new SettingsKeyError(key)
    assertNoForbiddenKeys(value[key])
  }
}

function checkKeys(obj, allowed, strict) {
  if (!strict) return
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) throw new SettingsKeyError(key)
}

// Deep-copies JSON data into null-prototype objects.
function toDict(value) {
  if (Array.isArray(value)) return value.map(toDict)
  if (!isObj(value)) return value
  const out = dict()
  for (const key of Object.keys(value)) if (!FORBIDDEN.has(key)) out[key] = toDict(value[key])
  return out
}

// Returns the cleaned value, or undefined when invalid (non-strict). Strict mode throws instead.
function fail(strict, msg) {
  if (strict) throw new TypeError(msg)
  return undefined
}

function cleanStringMap(value, strict, name) {
  if (!isObj(value)) return fail(strict, `${name} must be an object`)
  const out = dict()
  for (const key of Object.keys(value)) {
    if (FORBIDDEN.has(key)) continue
    if (typeof value[key] !== 'string') {
      if (strict) throw new TypeError(`${name}.${key} must be a string`)
      continue
    }
    out[key] = value[key]
  }
  return out
}

function cleanPending(entry, strict) {
  if (!isObj(entry)) return fail(strict, 'pending entry must be an object')
  checkKeys(entry, PENDING_KEYS, strict)
  const { fileHash, filePath, attempt, dueAt } = entry
  if (
    typeof fileHash !== 'string' ||
    typeof filePath !== 'string' ||
    !Number.isFinite(attempt) ||
    !Number.isFinite(dueAt)
  ) {
    return fail(strict, 'pending entry must be {fileHash, filePath, attempt, dueAt}')
  }
  const out = dict()
  Object.assign(out, { fileHash, filePath, attempt, dueAt })
  return out
}

function cleanMap(value, field, strict) {
  if (field === 'pathOverrides' || field === 'lastHashes' || field === 'lastUploadAt') {
    return cleanStringMap(value, strict, field)
  }
  if (!isObj(value)) return fail(strict, `${field} must be an object`)
  const out = dict()
  for (const key of Object.keys(value)) {
    if (FORBIDDEN.has(key)) continue
    const entry = cleanPending(value[key], strict)
    if (entry !== undefined) out[key] = entry
  }
  return out
}

function cleanGrm(raw, strict) {
  const out = {
    pathOverrides: dict(),
    lastHashes: dict(),
    lastUploadAt: dict(),
    pending: dict(),
    warnedAddonVersions: []
  }
  if (!isObj(raw)) return out
  checkKeys(raw, GRM_FIELDS, strict)
  for (const field of GRM_MAPS) {
    if (raw[field] === undefined) continue
    const v = cleanMap(raw[field], field, strict)
    if (v !== undefined) out[field] = v
  }
  if (raw.warnedAddonVersions !== undefined) {
    if (Array.isArray(raw.warnedAddonVersions) && raw.warnedAddonVersions.every((x) => typeof x === 'string')) {
      out.warnedAddonVersions = [...raw.warnedAddonVersions]
    } else if (strict) throw new TypeError('warnedAddonVersions must be an array of strings')
  }
  return out
}

function buildSettings(raw, deviceId) {
  const r = isObj(raw) ? raw : {}
  const grmRaw = isObj(r.features) ? r.features.grm : undefined
  return {
    deviceId,
    wowFolder: typeof r.wowFolder === 'string' ? r.wowFolder : null,
    features: { grm: cleanGrm(grmRaw, false) }
  }
}

export function createSettings({ filePath, fs }) {
  let current
  let chain = Promise.resolve()

  const serialise = (settings) => JSON.stringify(settings, null, 2)
  const tmpPath = () => `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`

  function load() {
    let raw = null
    let text = null
    try {
      text = fs.readFileSync(filePath, 'utf8')
    } catch (err) {
      if (err?.code !== 'ENOENT') throw new SettingsReadError(err?.code)
    }
    if (text !== null) {
      try {
        raw = JSON.parse(text)
      } catch {
        raw = null
      }
    }
    const hasId = isObj(raw) && typeof raw.deviceId === 'string' && raw.deviceId.length > 0
    // JSON.parse can create an own `__proto__` key; buildSettings only reads named fields.
    const settings = buildSettings(raw, hasId ? raw.deviceId : crypto.randomUUID())
    if (!hasId) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        const tmp = tmpPath()
        fs.writeFileSync(tmp, serialise(settings))
        fs.renameSync(tmp, filePath)
      } catch {
        // Not persisting here is survivable; the next update() writes the file.
      }
    }
    return settings
  }

  current = load()

  async function write(settings) {
    const data = serialise(settings)
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
    const tmp = tmpPath()
    try {
      await fs.promises.writeFile(tmp, data)
      await fs.promises.rename(tmp, filePath)
    } catch (err) {
      await fs.promises.rm?.(tmp, { force: true }).catch(() => {})
      throw err
    }
  }

  function applyPatch(patch) {
    if (!isObj(patch)) throw new TypeError('patch must be an object')
    assertNoForbiddenKeys(patch)
    checkKeys(patch, ['wowFolder', 'features'], true)
    const next = {
      deviceId: current.deviceId,
      wowFolder: current.wowFolder,
      features: { grm: { ...current.features.grm } }
    }
    if (patch.wowFolder !== undefined) {
      if (patch.wowFolder !== null && typeof patch.wowFolder !== 'string') {
        throw new TypeError('wowFolder must be a string or null')
      }
      next.wowFolder = patch.wowFolder
    }
    if (patch.features !== undefined) {
      if (!isObj(patch.features)) throw new TypeError('features must be an object')
      checkKeys(patch.features, ['grm'], true)
      if (patch.features.grm !== undefined) {
        const g = patch.features.grm
        if (!isObj(g)) throw new TypeError('features.grm must be an object')
        checkKeys(g, GRM_FIELDS, true)
        const cleaned = cleanGrm(g, true)
        for (const field of GRM_FIELDS) if (g[field] !== undefined) next.features.grm[field] = cleaned[field]
      }
    }
    return next
  }

  return {
    get: () => current,
    update(patch) {
      let next
      try {
        next = applyPatch(patch)
      } catch (err) {
        return Promise.reject(err)
      }
      current = next
      const run = chain.then(() => write(next))
      chain = run.catch(() => {})
      return run.then(() => next)
    }
  }
}
