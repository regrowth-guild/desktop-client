import zlib from 'node:zlib'

// The GRM sync endpoints (plan 2 Tasks 6–10, plan 1 Task 6) over the feature-neutral `apiClient`.
//
// Every resolved value carries `serverTime`: the response's `X-Server-Time` in seconds, or null (network
// errors and the client's synthetic signed-out 401 have none). Calls never reject for a server or network
// problem; only a programming error (an unknown batch kind) rejects.
//
// Success shapes: getTargets resolves `{kind: 'targets', targets: Target[], serverTime}` (R29: a discriminated
// value rather than a bare array, so it can carry `serverTime` and the failure kinds like every other call);
// getState -> unchanged | state; openSync -> opened | duplicate | conflict | ticket-expired; sendBatch -> staged |
// conflict; extend -> extended | conflict; commit -> committed | ticket-expired | conflict; abandon -> abandoned |
// conflict. Any 409/410 on a sync route is `conflict` unless its body's `status` is `ticket_expired` (open, commit).
//
// Every sync body (open, batch, commit) is JSON passed through `gzip` and sent with
// `Content-Type: application/json` and `Content-Encoding: gzip`. The server skips TrimStrings and
// ConvertEmptyStringsToNull only for gzip bodies, so an uncompressed body would alter fingerprints and is
// never sent. Bodiless calls (targets, state, extend, abandon) send no body and neither header.
//
// Status mapping shared by every call (after the call's own success and 409/410 cases):
//   401 -> signed-out, 403 -> forbidden, 422 -> invalid {errors}, 400/413 -> rejected {status},
//   429/5xx/network -> retry {retryAfterSeconds}, any other status -> rejected {status},
//   a success status with an unusable body -> retry {retryAfterSeconds: null}.
//
// Logging: statuses, paths, game version slugs and syncIds. Never bodies, tickets, ETags, names or GUIDs.

const noop = () => {}
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }
const JSON_API = 'application/vnd.api+json'
const BATCH_KINDS = new Set(['members', 'leavers', 'alt-groups', 'bans'])
const DEFAULT_CLOCK_TOLERANCE_SECONDS = 60

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isNonNegativeInt = (v) => Number.isInteger(v) && v >= 0

const serverTimeOf = (res) => {
  const raw = res.headers?.get?.('x-server-time')
  return raw != null && /^\d+$/.test(raw.trim()) ? Number(raw) : null
}

const readJson = async (res) => {
  try {
    return await res.json()
  } catch {
    return null
  }
}

// Copies a fingerprint map into a prototype-less object, keeping string values only, so a `__proto__` or
// `constructor` key from the wire stays plain data.
const toMap = (v) => {
  if (!isObject(v)) return null
  const out = Object.create(null)
  for (const [k, fp] of Object.entries(v)) if (typeof fp === 'string') out[k] = fp
  return out
}

const parseState = (body) => {
  const a = body?.data?.attributes
  if (!isObject(a) || !isNonNegativeInt(a.revision) || !isObject(a.fingerprints)) return null
  const f = a.fingerprints
  const fingerprints = { members: toMap(f.members), leavers: toMap(f.leavers), altGroups: toMap(f.altGroups) }
  if (!fingerprints.members || !fingerprints.leavers || !fingerprints.altGroups) return null
  if (f.bans !== undefined) {
    const bans = toMap(f.bans)
    if (!bans) return null
    fingerprints.bans = bans
  }
  fingerprints.ranks = typeof f.ranks === 'string' ? f.ranks : null
  return {
    revision: a.revision,
    committedAt: typeof a.committedAt === 'string' ? a.committedAt : null,
    fingerprints,
    banAccess: { create: a.banAccess?.create === true, update: a.banAccess?.update === true }
  }
}

const parseTarget = (r) => {
  if (!isObject(r) || r.type !== 'targets' || typeof r.id !== 'string' || !r.id || !isObject(r.attributes)) {
    return null
  }
  const a = r.attributes
  const tolerance = a.clockToleranceSeconds
  return {
    gameVersion: r.id,
    title: a.title,
    clientFolder: a.clientFolder,
    guildKey: a.guildKey,
    clockToleranceSeconds:
      typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0
        ? tolerance
        : DEFAULT_CLOCK_TOLERANCE_SECONDS,
    savedVariablesGlob: a.savedVariablesGlob
  }
}

export function createGrmApi({ apiClient, gzip = zlib.gzipSync, log = NOOP_LOG, clock = { now: () => Date.now() } }) {
  // Last ETag received per game version, with the revision it was received for. The ETag carries the
  // ban-access bits ("{slug}-r{revision}-b{c}{u}"), which the app cannot know, so it is never built here.
  const etags = new Map()

  const retryAfterSeconds = (res) => {
    const raw = res.headers?.get?.('retry-after')?.trim()
    if (!raw) return null
    if (/^\d+$/.test(raw)) return Number(raw)
    const t = Date.parse(raw)
    return Number.isFinite(t) ? Math.max(0, Math.ceil((t - clock.now()) / 1000)) : null
  }

  const call = (method, path, { json, accept, headers = {} } = {}) => {
    const h = { ...headers }
    if (accept) h.Accept = accept
    if (json === undefined) return apiClient.request(method, path, { headers: h })
    h['Content-Type'] = 'application/json'
    h['Content-Encoding'] = 'gzip'
    return apiClient.request(method, path, { body: gzip(JSON.stringify(json)), headers: h })
  }

  // Shared mapping for any status the call did not handle itself.
  const failure = async (res, what) => {
    if (res.networkError) {
      log.warn('GRM request did not reach regrowth.gg.', { ...what, error: res.networkError?.name })
      return { kind: 'retry', retryAfterSeconds: res.networkError?.retryAfterSeconds ?? null, serverTime: null }
    }
    const serverTime = serverTimeOf(res)
    const { status } = res
    log.warn('GRM request failed.', { ...what, status })
    if (status === 401) return { kind: 'signed-out', serverTime }
    if (status === 403) return { kind: 'forbidden', serverTime }
    if (status === 422) {
      const body = await readJson(res)
      return { kind: 'invalid', errors: isObject(body?.errors) ? body.errors : {}, serverTime }
    }
    if (status === 429 || status >= 500) return { kind: 'retry', retryAfterSeconds: retryAfterSeconds(res), serverTime }
    return { kind: 'rejected', status, serverTime }
  }

  const malformed = (res, what) => {
    log.warn('GRM response body was not usable.', { ...what, status: res.status })
    return { kind: 'retry', retryAfterSeconds: null, serverTime: serverTimeOf(res) }
  }

  // 409/410 on a sync route. Returns the mapped value, or null when the status is neither.
  const syncConflict = async (res, { ticketExpired = false } = {}) => {
    if (res.status !== 409 && res.status !== 410) return null
    const serverTime = serverTimeOf(res)
    if (ticketExpired && res.status === 409 && (await readJson(res))?.status === 'ticket_expired') {
      return { kind: 'ticket-expired', serverTime }
    }
    return { kind: 'conflict', serverTime }
  }

  const syncPath = (syncId) => `/api/grm/syncs/${encodeURIComponent(syncId)}`

  return {
    async getTargets() {
      const what = { path: '/api/grm/targets' }
      const res = await call('GET', '/api/grm/targets', { accept: JSON_API })
      if (res.networkError || res.status !== 200) return failure(res, what)
      const body = await readJson(res)
      if (!Array.isArray(body?.data)) return malformed(res, what)
      const targets = body.data.map(parseTarget).filter(Boolean)
      log.info('GRM targets received.', { count: targets.length, gameVersions: targets.map((t) => t.gameVersion) })
      return { kind: 'targets', targets, serverTime: serverTimeOf(res) }
    },

    async getState(gameVersion, knownRevision) {
      const path = `/api/grm/rosters/${encodeURIComponent(gameVersion)}/state`
      const what = { path, gameVersion }
      const headers = {}
      const known = etags.get(gameVersion)
      if (knownRevision !== null && known && known.revision === knownRevision) headers['If-None-Match'] = known.etag
      const res = await call('GET', path, { accept: JSON_API, headers })
      if (res.networkError) return failure(res, what)
      const serverTime = serverTimeOf(res)
      const openTicket = res.headers.get('x-grm-open-ticket')
      if (res.status === 304) {
        log.debug('GRM state unchanged.', { gameVersion, revision: knownRevision })
        return { kind: 'unchanged', openTicket, serverTime }
      }
      if (res.status !== 200) return failure(res, what)
      const state = parseState(await readJson(res))
      if (!state) return malformed(res, what)
      const etag = res.headers.get('etag')
      if (etag) etags.set(gameVersion, { revision: state.revision, etag })
      else etags.delete(gameVersion)
      log.info('GRM state received.', { gameVersion, revision: state.revision })
      return { kind: 'state', state, openTicket, serverTime }
    },

    async openSync({ gameVersion, guildKey, baseRevision, openTicket, addonVersion, fileHash }) {
      const what = { path: '/api/grm/syncs', gameVersion }
      const res = await call('POST', '/api/grm/syncs', {
        json: { schema: 2, gameVersion, guildKey, addonVersion, baseRevision, openTicket, fileHash }
      })
      if (res.networkError) return failure(res, what)
      const serverTime = serverTimeOf(res)
      if (res.status === 201) {
        const body = await readJson(res)
        if (typeof body?.syncId !== 'string' || !body.syncId) return malformed(res, what)
        log.info('GRM sync opened.', { gameVersion, syncId: body.syncId })
        return {
          kind: 'opened',
          syncId: body.syncId,
          expiresAt: body.expiresAt ?? null,
          ticketExpiresAt: body.ticketExpiresAt ?? null,
          serverTime
        }
      }
      if (res.status === 200) {
        const body = await readJson(res)
        if (body?.duplicate !== true || !isNonNegativeInt(body.revision)) return malformed(res, what)
        log.info('GRM file already committed.', { gameVersion, revision: body.revision })
        return { kind: 'duplicate', revision: body.revision, serverTime }
      }
      if (res.status === 409) {
        const result = await syncConflict(res, { ticketExpired: true })
        log.info('GRM sync open refused.', { gameVersion, status: 409, kind: result.kind })
        return result
      }
      return failure(res, what)
    },

    async sendBatch(syncId, kind, rows) {
      if (!BATCH_KINDS.has(kind)) throw new TypeError(`Unknown batch kind: ${kind}`)
      const path = `${syncPath(syncId)}/${kind}`
      const what = { path: `/api/grm/syncs/{syncId}/${kind}`, syncId }
      const res = await call('POST', path, { json: { rows } })
      if (res.networkError) return failure(res, what)
      if (res.status === 200) {
        log.debug('GRM batch staged.', { syncId, kind, count: Array.isArray(rows) ? rows.length : 0 })
        return { kind: 'staged', serverTime: serverTimeOf(res) }
      }
      const conflict = await syncConflict(res)
      if (conflict) {
        log.info('GRM batch refused; the sync is closed.', { syncId, kind, status: res.status })
        return conflict
      }
      return failure(res, what)
    },

    async extend(syncId) {
      const what = { path: '/api/grm/syncs/{syncId}/extend', syncId }
      const res = await call('POST', `${syncPath(syncId)}/extend`)
      if (res.networkError) return failure(res, what)
      if (res.status === 200) {
        const body = await readJson(res)
        if (typeof body?.ticketExpiresAt !== 'string') return malformed(res, what)
        log.debug('GRM open ticket extended.', { syncId })
        return { kind: 'extended', ticketExpiresAt: body.ticketExpiresAt, serverTime: serverTimeOf(res) }
      }
      const conflict = await syncConflict(res)
      if (conflict) {
        log.info('GRM ticket extension refused; the sync is closed.', { syncId, status: res.status })
        return conflict
      }
      return failure(res, what)
    },

    async commit(syncId, { ranks, removed } = {}) {
      const what = { path: '/api/grm/syncs/{syncId}/commit', syncId }
      // `ranks` is left out when undefined or null: the server rule is `sometimes|array`, which refuses null.
      const json = ranks == null ? { removed } : { ranks, removed }
      const res = await call('POST', `${syncPath(syncId)}/commit`, { json })
      if (res.networkError) return failure(res, what)
      if (res.status === 200) {
        const body = await readJson(res)
        if (!isNonNegativeInt(body?.revision)) return malformed(res, what)
        log.info('GRM sync committed.', { syncId, revision: body.revision })
        return { kind: 'committed', revision: body.revision, serverTime: serverTimeOf(res) }
      }
      const conflict = await syncConflict(res, { ticketExpired: true })
      if (conflict) {
        log.info('GRM commit refused.', { syncId, status: res.status, kind: conflict.kind })
        return conflict
      }
      return failure(res, what)
    },

    // Best effort: logs failures and never rejects.
    async abandon(syncId) {
      const what = { path: '/api/grm/syncs/{syncId}', syncId }
      try {
        const res = await call('DELETE', syncPath(syncId))
        if (res.networkError) return await failure(res, what)
        if (res.status === 204 || res.status === 200) {
          log.debug('GRM sync abandoned.', { syncId })
          return { kind: 'abandoned', serverTime: serverTimeOf(res) }
        }
        const conflict = await syncConflict(res)
        if (conflict) {
          log.warn('GRM sync could not be abandoned.', { syncId, status: res.status })
          return conflict
        }
        return await failure(res, what)
      } catch (err) {
        log.warn('GRM sync abandon failed.', { syncId, error: err?.name })
        return { kind: 'retry', retryAfterSeconds: null, serverTime: null }
      }
    }
  }
}
