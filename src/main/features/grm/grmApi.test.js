import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import zlib from 'node:zlib'
import { createGrmApi } from './grmApi.js'
import { RefreshUnavailableError } from '../../signIn.js'

const NOW = 1_700_000_000_000
const SERVER_TIME = Math.floor(NOW / 1000) + 2
const SYNC_ID = '9d3f6c1e-7b2a-4c5d-8e9f-0a1b2c3d4e5f'

const res = (status, body, headers = {}) =>
  new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'X-Server-Time': String(SERVER_TIME), ...headers }
  })

// A fake apiClient: records each request and answers from a queue (a Response or {networkError}).
const makeClient = (...queue) => {
  const calls = []
  return {
    calls,
    request: vi.fn(async (method, path, opts = {}) => {
      calls.push({ method, path, opts })
      const next = queue.shift()
      if (!next) throw new Error(`unexpected request ${method} ${path}`)
      return typeof next === 'function' ? next() : next
    })
  }
}

const gunzipJson = (body) => JSON.parse(zlib.gunzipSync(body).toString('utf8'))
const header = (call, name) => {
  const h = call.opts.headers ?? {}
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : h[key]
}

const openArgs = {
  gameVersion: 'forever',
  guildKey: 'Regrowth',
  baseRevision: 3,
  openTicket: 'ticket-abc',
  addonVersion: '1.99',
  fileHash: 'a'.repeat(64)
}

const stateBody = (attributes) => ({ data: { id: 'forever', type: 'roster_states', attributes } })
const fullState = {
  revision: 2,
  committedAt: '2026-11-14T10:00:00Z',
  fingerprints: {
    members: { 'Player-1-0001': 'fm1' },
    leavers: { 'Player-1-0002': 'fl1' },
    altGroups: { g1: 'fa1' },
    bans: { 'Player-1-0003': 'fb1' },
    ranks: 'fr'
  },
  banAccess: { create: true, update: false }
}

describe('createGrmApi', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gzips_every_sync_body', async () => {
    const client = makeClient(
      res(201, { syncId: SYNC_ID, expiresAt: 'e', ticketExpiresAt: 't' }),
      res(200, { staged: 1 }),
      res(200, { status: 'committed', syncId: SYNC_ID, revision: 4, committedAt: 'c' })
    )
    const api = createGrmApi({ apiClient: client })
    await api.openSync(openArgs)
    await api.sendBatch(SYNC_ID, 'members', [{ guid: 'Player-1-0001', epoch: 5 }])
    await api.commit(SYNC_ID, { ranks: ['GM'], removed: { members: [] } })

    const expected = [
      { schema: 2, ...openArgs },
      { rows: [{ guid: 'Player-1-0001', epoch: 5 }] },
      { ranks: ['GM'], removed: { members: [] } }
    ]
    client.calls.forEach((call, i) => {
      expect(call.method).toBe('POST')
      expect(header(call, 'Content-Encoding')).toBe('gzip')
      expect(header(call, 'Content-Type')).toBe('application/json')
      expect(Buffer.isBuffer(call.opts.body)).toBe(true)
      expect(gunzipJson(call.opts.body)).toEqual(expected[i])
    })
  })

  it('passes_the_json_through_the_injected_gzip', async () => {
    const gzip = vi.fn((s) => Buffer.from(`gz:${s}`))
    const client = makeClient(res(200, { staged: 1 }))
    const api = createGrmApi({ apiClient: client, gzip })
    await api.sendBatch(SYNC_ID, 'bans', [{ guid: 'g' }])
    expect(gzip).toHaveBeenCalledWith(JSON.stringify({ rows: [{ guid: 'g' }] }))
    expect(client.calls[0].opts.body.toString()).toBe(`gz:${JSON.stringify({ rows: [{ guid: 'g' }] })}`)
  })

  it('sends_no_body_or_gzip_header_for_state_targets_extend_or_abandon', async () => {
    const client = makeClient(
      res(200, stateBody(fullState), { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 't1' }),
      res(200, { data: [] }),
      res(200, { ticketExpiresAt: 't' }),
      res(204)
    )
    const api = createGrmApi({ apiClient: client })
    await api.getState('forever', null)
    await api.getTargets()
    await api.extend(SYNC_ID)
    await api.abandon(SYNC_ID)

    expect(client.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/grm/rosters/forever/state',
      'GET /api/grm/targets',
      `POST /api/grm/syncs/${SYNC_ID}/extend`,
      `DELETE /api/grm/syncs/${SYNC_ID}`
    ])
    for (const call of client.calls) {
      expect(call.opts.body).toBeUndefined()
      expect(header(call, 'Content-Encoding')).toBeUndefined()
      expect(header(call, 'Content-Type')).toBeUndefined()
    }
    expect(header(client.calls[0], 'Accept')).toBe('application/vnd.api+json')
    expect(header(client.calls[1], 'Accept')).toBe('application/vnd.api+json')
  })

  it('skips_the_state_body_when_the_revision_is_current', async () => {
    const client = makeClient(
      res(200, stateBody(fullState), { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 't1' }),
      res(304, undefined, { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 't2' }),
      res(200, stateBody(fullState), { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 't3' }),
      res(200, stateBody(fullState), { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 't4' }),
      res(200, stateBody(fullState), { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 't5' })
    )
    const api = createGrmApi({ apiClient: client })

    // First fetch: no ETag known yet.
    expect((await api.getState('forever', 2)).kind).toBe('state')
    expect(header(client.calls[0], 'If-None-Match')).toBeUndefined()

    // The ETag received for revision 2 is sent back verbatim.
    const unchanged = await api.getState('forever', 2)
    expect(header(client.calls[1], 'If-None-Match')).toBe('"forever-r2-b10"')
    expect(unchanged).toEqual({ kind: 'unchanged', openTicket: 't2', serverTime: SERVER_TIME })

    // null always fetches the body.
    await api.getState('forever', null)
    expect(header(client.calls[2], 'If-None-Match')).toBeUndefined()

    // A different known revision does not reuse the stored ETag.
    await api.getState('forever', 1)
    expect(header(client.calls[3], 'If-None-Match')).toBeUndefined()

    // ETags are kept per game version.
    await api.getState('anniversary', 2)
    expect(header(client.calls[4], 'If-None-Match')).toBeUndefined()
    expect(client.calls[4].path).toBe('/api/grm/rosters/anniversary/state')
  })

  it('returns_the_open_ticket_with_200_and_304_state_responses', async () => {
    const client = makeClient(
      res(200, stateBody(fullState), { ETag: '"forever-r2-b10"', 'X-GRM-Open-Ticket': 'ticket-200' }),
      res(304, undefined, { 'X-GRM-Open-Ticket': 'ticket-304' })
    )
    const api = createGrmApi({ apiClient: client })
    const first = await api.getState('forever', null)
    expect(first.openTicket).toBe('ticket-200')
    expect(first.serverTime).toBe(SERVER_TIME)
    const second = await api.getState('forever', 2)
    expect(second).toEqual({ kind: 'unchanged', openTicket: 'ticket-304', serverTime: SERVER_TIME })
  })

  it('returns_the_ban_access_with_the_state', async () => {
    const { bans, ...noBans } = fullState.fingerprints
    void bans
    const client = makeClient(
      res(200, stateBody(fullState), { 'X-GRM-Open-Ticket': 't' }),
      res(200, stateBody({ ...fullState, fingerprints: noBans, banAccess: { create: false, update: false } }), {
        'X-GRM-Open-Ticket': 't'
      })
    )
    const api = createGrmApi({ apiClient: client })

    const withBans = await api.getState('forever', null)
    expect(withBans.kind).toBe('state')
    expect(withBans.state.revision).toBe(2)
    expect(withBans.state.committedAt).toBe('2026-11-14T10:00:00Z')
    expect(withBans.state.banAccess).toEqual({ create: true, update: false })
    expect({ ...withBans.state.fingerprints.bans }).toEqual({ 'Player-1-0003': 'fb1' })
    expect({ ...withBans.state.fingerprints.members }).toEqual({ 'Player-1-0001': 'fm1' })
    expect({ ...withBans.state.fingerprints.leavers }).toEqual({ 'Player-1-0002': 'fl1' })
    expect({ ...withBans.state.fingerprints.altGroups }).toEqual({ g1: 'fa1' })
    expect(withBans.state.fingerprints.ranks).toBe('fr')

    const without = await api.getState('forever', null)
    expect(without.state.banAccess).toEqual({ create: false, update: false })
    expect('bans' in without.state.fingerprints).toBe(false)
  })

  it('keeps_a_proto_guid_key_as_plain_data', async () => {
    const raw =
      '{"data":{"id":"forever","type":"roster_states","attributes":{"revision":1,"committedAt":null,' +
      '"fingerprints":{"members":{"__proto__":"fx","constructor":"fy"},"leavers":{},"altGroups":{},"ranks":null},' +
      '"banAccess":{"create":false,"update":false}}}}'
    const client = makeClient(res(200, raw, { 'X-GRM-Open-Ticket': 't' }))
    const api = createGrmApi({ apiClient: client })
    const { state } = await api.getState('forever', null)
    const members = state.fingerprints.members
    expect(Object.getPrototypeOf(members)).toBeNull()
    expect(Object.keys(members).sort()).toEqual(['__proto__', 'constructor'])
    expect(members.__proto__).toBe('fx')
    expect(Object.getPrototypeOf(state.fingerprints.leavers)).toBeNull()
    expect({}.fx).toBeUndefined()
  })

  it('maps_open_sync_responses', async () => {
    const client = makeClient(
      res(201, { syncId: SYNC_ID, expiresAt: '2026-11-15T11:00:00Z', ticketExpiresAt: '2026-11-15T10:05:00Z' }),
      res(200, { duplicate: true, revision: 7 }),
      res(409, { status: 'revision_conflict', revision: 8 }),
      res(409, { status: 'something_new' }),
      res(409, 'not json')
    )
    const api = createGrmApi({ apiClient: client })
    expect(await api.openSync(openArgs)).toEqual({
      kind: 'opened',
      syncId: SYNC_ID,
      expiresAt: '2026-11-15T11:00:00Z',
      ticketExpiresAt: '2026-11-15T10:05:00Z',
      serverTime: SERVER_TIME
    })
    expect(await api.openSync(openArgs)).toEqual({ kind: 'duplicate', revision: 7, serverTime: SERVER_TIME })
    expect(await api.openSync(openArgs)).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    expect(await api.openSync(openArgs)).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    expect(await api.openSync(openArgs)).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    expect(client.calls[0].path).toBe('/api/grm/syncs')
  })

  it('maps_ticket_expired_on_open_and_commit', async () => {
    const client = makeClient(
      res(409, { status: 'ticket_expired', revision: 3 }),
      res(409, { status: 'ticket_expired', revision: 3 })
    )
    const api = createGrmApi({ apiClient: client })
    expect(await api.openSync(openArgs)).toEqual({ kind: 'ticket-expired', serverTime: SERVER_TIME })
    expect(await api.commit(SYNC_ID, { removed: {} })).toEqual({ kind: 'ticket-expired', serverTime: SERVER_TIME })
  })

  it('sends_exactly_the_open_keys', async () => {
    const client = makeClient(res(201, { syncId: SYNC_ID, expiresAt: 'e', ticketExpiresAt: 't' }))
    const api = createGrmApi({ apiClient: client })
    await api.openSync({ ...openArgs, capturedAt: 1, clientTime: 2, evidence: [] })
    const body = gunzipJson(client.calls[0].opts.body)
    expect(Object.keys(body).sort()).toEqual(
      ['schema', 'gameVersion', 'guildKey', 'addonVersion', 'baseRevision', 'openTicket', 'fileHash'].sort()
    )
    expect(body).toEqual({ schema: 2, ...openArgs })
  })

  it('extends_with_no_body_and_maps_409_and_410', async () => {
    const client = makeClient(
      res(200, { ticketExpiresAt: '2026-11-15T10:09:00Z' }),
      res(409, { status: 'committed' }),
      res(410, { status: 'expired' }),
      res(409, '')
    )
    const api = createGrmApi({ apiClient: client })
    expect(await api.extend(SYNC_ID)).toEqual({
      kind: 'extended',
      ticketExpiresAt: '2026-11-15T10:09:00Z',
      serverTime: SERVER_TIME
    })
    expect(await api.extend(SYNC_ID)).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    expect(await api.extend(SYNC_ID)).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    expect(await api.extend(SYNC_ID)).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    expect(client.calls.every((c) => c.opts.body === undefined)).toBe(true)
  })

  it('flattens_the_json_api_targets', async () => {
    const attributes = {
      title: 'Forever',
      clientFolder: '_forever_',
      guildKey: 'Regrowth',
      clockToleranceSeconds: 60,
      savedVariablesGlob: '_forever_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua'
    }
    const client = makeClient(
      res(
        200,
        {
          data: [
            { id: 'forever', type: 'targets', attributes },
            { id: 'x', type: 'something_else', attributes }
          ]
        },
        { 'Content-Type': 'application/vnd.api+json' }
      )
    )
    const api = createGrmApi({ apiClient: client })
    expect(await api.getTargets()).toEqual({
      kind: 'targets',
      targets: [{ gameVersion: 'forever', ...attributes }],
      serverTime: SERVER_TIME
    })
  })

  it('returns_the_clock_tolerance_with_the_targets', async () => {
    const base = { title: 'T', clientFolder: 'f', guildKey: 'G', savedVariablesGlob: 'g' }
    const client = makeClient(
      res(200, {
        data: [
          { id: 'forever', type: 'targets', attributes: { ...base, clockToleranceSeconds: 90 } },
          { id: 'anniversary', type: 'targets', attributes: base }
        ]
      })
    )
    const api = createGrmApi({ apiClient: client })
    const { targets } = await api.getTargets()
    expect(targets.map((t) => t.clockToleranceSeconds)).toEqual([90, 60])
  })

  it('maps_batch_and_commit_conflicts', async () => {
    const client = makeClient(
      res(409, { status: 'committed' }),
      res(409, { status: 'revision_conflict' }),
      res(410, { status: 'abandoned' }),
      res(410, { status: 'expired' }),
      res(200, { staged: 2 }),
      res(409, { status: 'revision_conflict', revision: 9 }),
      res(410, { status: 'abandoned' }),
      res(410, { status: 'expired' }),
      res(200, { status: 'committed', syncId: SYNC_ID, revision: 9, committedAt: null })
    )
    const api = createGrmApi({ apiClient: client })
    for (let i = 0; i < 4; i++) {
      expect(await api.sendBatch(SYNC_ID, 'leavers', [{}])).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    }
    expect(await api.sendBatch(SYNC_ID, 'alt-groups', [{}])).toEqual({ kind: 'staged', serverTime: SERVER_TIME })
    for (let i = 0; i < 3; i++) {
      expect(await api.commit(SYNC_ID, { removed: {} })).toEqual({ kind: 'conflict', serverTime: SERVER_TIME })
    }
    expect(await api.commit(SYNC_ID, { removed: {} })).toEqual({
      kind: 'committed',
      revision: 9,
      serverTime: SERVER_TIME
    })
    expect(client.calls[4].path).toBe(`/api/grm/syncs/${SYNC_ID}/alt-groups`)
  })

  it('refuses_an_unknown_batch_kind', async () => {
    const client = makeClient()
    const api = createGrmApi({ apiClient: client })
    await expect(api.sendBatch(SYNC_ID, '../commit', [])).rejects.toThrow(TypeError)
    expect(client.calls).toHaveLength(0)
  })

  it('uses_the_uuid_sync_id_in_urls_as_given', async () => {
    const id = 'AbCdEf01-2345-6789-abcd-EF0123456789'
    const client = makeClient(
      res(200, { staged: 1 }),
      res(200, { ticketExpiresAt: 't' }),
      res(200, { revision: 1 }),
      res(204)
    )
    const api = createGrmApi({ apiClient: client })
    await api.sendBatch(id, 'members', [{}])
    await api.extend(id)
    await api.commit(id, { removed: {} })
    await api.abandon(id)
    expect(client.calls.map((c) => c.path)).toEqual([
      `/api/grm/syncs/${id}/members`,
      `/api/grm/syncs/${id}/extend`,
      `/api/grm/syncs/${id}/commit`,
      `/api/grm/syncs/${id}`
    ])
  })

  it('omits_ranks_from_the_commit_when_unchanged', async () => {
    const client = makeClient(res(200, { revision: 1 }), res(200, { revision: 2 }))
    const api = createGrmApi({ apiClient: client })
    await api.commit(SYNC_ID, { ranks: undefined, removed: { members: ['Player-1-0001'] } })
    await api.commit(SYNC_ID, { ranks: ['GM', 'Officer'], removed: {} })
    const first = gunzipJson(client.calls[0].opts.body)
    expect('ranks' in first).toBe(false)
    expect(first).toEqual({ removed: { members: ['Player-1-0001'] } })
    expect(gunzipJson(client.calls[1].opts.body)).toEqual({ ranks: ['GM', 'Officer'], removed: {} })
  })

  it('omits_null_ranks_from_the_commit', async () => {
    // The server rule is `sometimes|array`, which refuses null.
    const client = makeClient(res(200, { revision: 1 }))
    const api = createGrmApi({ apiClient: client })
    await api.commit(SYNC_ID, { ranks: null, removed: {} })
    const body = gunzipJson(client.calls[0].opts.body)
    expect('ranks' in body).toBe(false)
    expect(body).toEqual({ removed: {} })
  })

  it('maps_400_401_403_413_422_429_and_network_errors', async () => {
    const netErr = new TypeError('fetch failed')
    const refreshErr = new RefreshUnavailableError(45)
    const client = makeClient(
      res(400, { status: 'gzip_required', message: 'The request body must be gzip-compressed.' }),
      res(401, { message: 'Unauthenticated.' }),
      res(403, { message: 'Forbidden.' }),
      res(413, ''),
      res(422, { message: 'Invalid', errors: { 'rows.0.level': ['The level field must be at least 10.'] } }),
      res(429, {}),
      res(500, 'oops'),
      res(503, {}),
      { networkError: netErr },
      { networkError: refreshErr }
    )
    const api = createGrmApi({ apiClient: client })
    const T = SERVER_TIME
    expect(await api.openSync(openArgs)).toEqual({ kind: 'rejected', status: 400, serverTime: T })
    expect(await api.getTargets()).toEqual({ kind: 'signed-out', serverTime: T })
    expect(await api.getState('forever', null)).toEqual({ kind: 'forbidden', serverTime: T })
    expect(await api.sendBatch(SYNC_ID, 'members', [{}])).toEqual({ kind: 'rejected', status: 413, serverTime: T })
    expect(await api.sendBatch(SYNC_ID, 'members', [{}])).toEqual({
      kind: 'invalid',
      errors: { 'rows.0.level': ['The level field must be at least 10.'] },
      serverTime: T
    })
    const retry = { kind: 'retry', retryAfterSeconds: null, serverTime: T }
    expect(await api.commit(SYNC_ID, { removed: {} })).toEqual(retry)
    expect(await api.extend(SYNC_ID)).toEqual({ kind: 'retry', retryAfterSeconds: null, serverTime: T })
    expect(await api.getTargets()).toEqual({ kind: 'retry', retryAfterSeconds: null, serverTime: T })
    expect(await api.openSync(openArgs)).toEqual({ kind: 'retry', retryAfterSeconds: null, serverTime: null })
    expect(await api.getState('forever', 1)).toEqual({ kind: 'retry', retryAfterSeconds: 45, serverTime: null })
  })

  it('maps_a_synthetic_signed_out_401_without_server_time', async () => {
    const client = makeClient(new Response(null, { status: 401 }))
    const api = createGrmApi({ apiClient: client })
    expect(await api.getTargets()).toEqual({ kind: 'signed-out', serverTime: null })
  })

  it('reads_retry_after', async () => {
    const date = new Date(NOW + 90_000).toUTCString()
    const past = new Date(NOW - 90_000).toUTCString()
    const client = makeClient(
      res(429, {}, { 'Retry-After': '120' }),
      res(503, {}, { 'Retry-After': date }),
      res(503, {}, { 'Retry-After': past }),
      res(429, {}, { 'Retry-After': 'soon' })
    )
    const api = createGrmApi({ apiClient: client })
    expect((await api.getTargets()).retryAfterSeconds).toBe(120)
    expect((await api.getTargets()).retryAfterSeconds).toBe(90)
    expect((await api.getTargets()).retryAfterSeconds).toBe(0)
    expect((await api.getTargets()).retryAfterSeconds).toBeNull()
  })

  it('carries_server_time_on_every_resolved_value', async () => {
    const client = makeClient(
      res(200, { data: [] }, { 'X-Server-Time': '1700000123' }),
      res(200, { data: [] }, { 'X-Server-Time': '' })
    )
    const api = createGrmApi({ apiClient: client })
    expect((await api.getTargets()).serverTime).toBe(1700000123)
    expect((await api.getTargets()).serverTime).toBeNull()
  })

  it('treats_a_malformed_success_body_as_retry', async () => {
    const client = makeClient(
      res(201, { expiresAt: 'e' }),
      res(200, 'not json'),
      res(200, { data: { id: 'forever', type: 'roster_states', attributes: { revision: 'x' } } })
    )
    const api = createGrmApi({ apiClient: client })
    expect((await api.openSync(openArgs)).kind).toBe('retry')
    expect((await api.getTargets()).kind).toBe('retry')
    expect((await api.getState('forever', null)).kind).toBe('retry')
  })

  it('never_rejects_on_abandon', async () => {
    const client = makeClient(
      res(204),
      res(204),
      res(409, { status: 'committed' }),
      res(500, {}),
      { networkError: new TypeError('fetch failed') },
      () => {
        throw new Error('boom')
      }
    )
    const warn = vi.fn()
    const api = createGrmApi({ apiClient: client, log: { debug() {}, info() {}, warn, error: warn } })
    expect(await api.abandon(SYNC_ID)).toEqual({ kind: 'abandoned', serverTime: SERVER_TIME })
    expect((await api.abandon(SYNC_ID)).kind).toBe('abandoned')
    expect((await api.abandon(SYNC_ID)).kind).toBe('conflict')
    expect((await api.abandon(SYNC_ID)).kind).toBe('retry')
    expect((await api.abandon(SYNC_ID)).kind).toBe('retry')
    await expect(api.abandon(SYNC_ID)).resolves.toMatchObject({ kind: 'retry' })
    expect(warn).toHaveBeenCalled()
  })

  it('never_logs_bodies_tickets_or_guids', async () => {
    const lines = []
    const log = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((l) => [l, (...a) => lines.push(a)]))
    const client = makeClient(
      res(200, stateBody(fullState), { 'X-GRM-Open-Ticket': 'secret-ticket' }),
      res(201, { syncId: SYNC_ID, expiresAt: 'e', ticketExpiresAt: 't' }),
      res(422, { errors: { 'rows.0.name': ['Bad name Zugzug'] } }),
      res(409, { status: 'revision_conflict' })
    )
    const api = createGrmApi({ apiClient: client, log })
    await api.getState('forever', null)
    await api.openSync(openArgs)
    await api.sendBatch(SYNC_ID, 'members', [{ guid: 'Player-1-0001', name: 'Zugzug' }])
    await api.commit(SYNC_ID, { removed: { members: ['Player-1-0002'] } })
    const text = JSON.stringify(lines)
    for (const secret of ['secret-ticket', 'ticket-abc', 'Player-1-000', 'Zugzug', 'fm1', 'a'.repeat(64)]) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain(SYNC_ID)
    expect(text).toContain('forever')
  })
})
