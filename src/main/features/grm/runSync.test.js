import fs from 'node:fs'
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { parseTables } from '../../../worker/parseTables.js'
import { extractRoster } from '../../../worker/features/grm/extractRoster.js'
import { fingerprintSnapshot } from './fingerprint.js'
import { diffRoster } from './diffRoster.js'
import { runSync } from './runSync.js'

const NOW = 1_800_000_000_000
const NOW_S = Math.floor(NOW / 1000)
const HASH = 'f'.repeat(64)
const TARGET = { gameVersion: 'forever', guildKey: 'Regrowth', clockToleranceSeconds: 60 }
const ALL_ACCESS = { create: true, update: true }
const NO_ACCESS = { create: false, update: false }

// ---- Rows in the schema 2 wire shape (the shape extractRoster builds) ----

const m = (guid, name = guid) => ({
  guid, name, rankIndex: 1, level: 60, class: 'MAGE', race: 'Gnome', altGroup: null, history: [], epoch: 0
})
const l = (guid) => ({ guid, name: guid, rankIndex: 1, level: 60, class: 'MAGE', race: 'Gnome', history: [], epoch: 0 })
const g = (id, members) => ({ id, main: null, members, epoch: 0 })
const b = (guid, reason = null) => ({ guid, name: guid, unbanned: false, bannedAt: null, bannedBy: null, reason, epoch: 0 })

function snap(over = {}) {
  return {
    gameVersion: 'forever',
    guildKey: 'Regrowth',
    addonVersion: 'R1.99521',
    ranks: ['GM', 'Officer'],
    members: [m('M1'), m('M2')],
    leavers: [l('L1')],
    altGroups: [g('A1', ['M1', 'M2'])],
    bans: [b('B1')],
    ...over
  }
}

const manyMembers = (n) => Array.from({ length: n }, (_, i) => m(`M${i + 1}`))

/** A state object as grmApi's getState resolves it. */
function stateOf({ revision = 5, fingerprints, banAccess = ALL_ACCESS } = {}) {
  return {
    revision,
    committedAt: null,
    fingerprints: fingerprints ?? { members: {}, leavers: {}, altGroups: {}, bans: {}, ranks: null },
    banAccess
  }
}
const stateRes = (state, openTicket = 'ticket-1', serverTime = NOW_S) => ({ kind: 'state', state, openTicket, serverTime })
const unchangedRes = (openTicket = 'ticket-1', serverTime = NOW_S) => ({ kind: 'unchanged', openTicket, serverTime })
const openedRes = (syncId = 'sync-1') => ({ kind: 'opened', syncId, expiresAt: null, ticketExpiresAt: null, serverTime: NOW_S })

// ---- Fakes ----

/** A fake grmApi answering from per-method queues, then from defaults. */
function fakeApi() {
  const queues = { getState: [], openSync: [], sendBatch: [], extend: [], commit: [] }
  const defaults = {
    getState: () => stateRes(stateOf()),
    openSync: () => openedRes(),
    sendBatch: () => ({ kind: 'staged', serverTime: NOW_S }),
    extend: () => ({ kind: 'extended', ticketExpiresAt: '2027-01-01T00:00:00Z', serverTime: NOW_S }),
    commit: () => ({ kind: 'committed', revision: 6, serverTime: NOW_S })
  }
  const api = {}
  for (const name of Object.keys(queues)) {
    api[name] = vi.fn(async (...args) => {
      const next = queues[name].length ? queues[name].shift() : defaults[name]
      return typeof next === 'function' ? next(...args) : next
    })
  }
  api.abandon = vi.fn(async () => ({ kind: 'abandoned', serverTime: NOW_S }))
  api.queue = (name, ...results) => {
    queues[name].push(...results)
    return api
  }
  return api
}

function fakeCache(initial = {}) {
  const map = new Map(Object.entries(initial))
  return { map, get: vi.fn((gv) => map.get(gv)), set: vi.fn((gv, state) => map.set(gv, state)) }
}

const spyLog = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })

function setup({ snapshot = snap(), api = fakeApi(), cache = {}, ...over } = {}) {
  const stateCache = fakeCache(cache)
  const log = spyLog()
  const sleep = vi.fn(async () => {})
  const clock = { now: () => NOW }
  const run = () =>
    runSync({
      snapshot, hash: HASH, target: TARGET, grmApi: api, stateCache, fingerprintSnapshot, diffRoster, clock, log, sleep, ...over
    })
  return { run, api, stateCache, log, sleep, snapshot }
}

const batchesOf = (api, kind) => api.sendBatch.mock.calls.filter((c) => c[1] === kind).map((c) => c[2])
const rowsOf = (api, kind) => batchesOf(api, kind).flat()
const keys = (rows) => rows.map((r) => r.guid ?? r.id)
const commitBody = (api, i = 0) => api.commit.mock.calls[i][1]

// ---- The Task 4 Forever snapshot ----

let forever
beforeAll(() => {
  const text = fs.readFileSync(new URL('../../../../fixtures/forever.lua', import.meta.url), 'utf8')
  const tables = parseTables(text, [
    'GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save', 'GRM_Alts', 'GRM_AddonSettings_Save'
  ])
  const r = extractRoster(tables, { guildKey: 'Regrowth', gameVersion: 'forever' })
  if (!r.ok) throw new Error('Forever fixture did not extract')
  forever = r.snapshot
})

afterEach(() => {
  vi.useRealTimers()
})

describe('runSync', () => {
  it('sends_every_row_on_the_first_sync', async () => {
    const api = fakeApi().queue('getState', stateRes(stateOf({ revision: 0 })))
    const { run } = setup({ snapshot: forever, api })

    expect(await run()).toEqual({ kind: 'committed', revision: 6, syncId: 'sync-1' })

    expect(rowsOf(api, 'members')).toEqual(forever.members)
    expect(rowsOf(api, 'leavers')).toEqual(forever.leavers)
    // One-member groups the state lacks are never sent (spec § 5.5); every other group is.
    expect(rowsOf(api, 'alt-groups')).toEqual(forever.altGroups.filter((x) => x.members.length >= 2))
    expect(rowsOf(api, 'bans')).toEqual(forever.bans)
    // The rows are the snapshot's own rows, carrying no fingerprint field (R34).
    expect(rowsOf(api, 'members')[0]).toBe(forever.members[0])
    expect(Object.keys(rowsOf(api, 'members')[0]).sort()).toEqual(Object.keys(forever.members[0]).sort())
    // Kinds go in order: members, leavers, alt groups, bans.
    const kinds = [...new Set(api.sendBatch.mock.calls.map((c) => c[1]))]
    expect(kinds).toEqual(['members', 'leavers', 'alt-groups', 'bans'])
    expect(commitBody(api)).toEqual({
      ranks: forever.ranks,
      removed: { members: [], leavers: [], altGroups: [], bans: [] }
    })
  })

  it('sends_batches_of_at_most_250_rows', async () => {
    const snapshot = snap({ members: manyMembers(600), altGroups: [], ranks: ['GM'] })
    const { run, api } = setup({ snapshot })

    await run()

    expect(batchesOf(api, 'members').map((rows) => rows.length)).toEqual([250, 250, 100])
    expect(rowsOf(api, 'members')).toEqual(snapshot.members)
    for (const call of api.sendBatch.mock.calls) expect(call[2].length).toBeLessThanOrEqual(250)
  })

  it('commits_removed_keys_and_ranks_only_when_changed', async () => {
    const before = snap({ members: [m('M1'), m('M2'), m('M3')], bans: [b('B1'), b('B2')] })
    const now = snap()
    const { run, api } = setup({
      snapshot: now,
      api: fakeApi().queue('getState', stateRes(stateOf({ fingerprints: fingerprintSnapshot(before) })))
    })
    await run()
    expect(commitBody(api)).toEqual({ removed: { members: ['M3'], leavers: [], altGroups: [], bans: ['B2'] } })
    expect('ranks' in commitBody(api)).toBe(false)

    const renamed = snap({ ranks: ['GM', 'Raider'] })
    const second = setup({
      snapshot: renamed,
      api: fakeApi().queue('getState', stateRes(stateOf({ fingerprints: fingerprintSnapshot(now) })))
    })
    await second.run()
    expect(commitBody(second.api)).toEqual({
      ranks: ['GM', 'Raider'],
      removed: { members: [], leavers: [], altGroups: [], bans: [] }
    })
  })

  it('does_not_store_fingerprints_for_omitted_alt_groups', async () => {
    const snapshot = snap({ altGroups: [g('A1', ['M1', 'M2']), g('A2', ['M3'])] })
    const { run, api, stateCache } = setup({ snapshot })

    await run()

    expect(keys(rowsOf(api, 'alt-groups'))).toEqual(['A1'])
    const stored = stateCache.map.get('forever')
    expect(Object.keys(stored.fingerprints.altGroups)).toEqual(['A1'])
    // The next diff against the stored state still leaves the one-member group out.
    const next = diffRoster(snapshot, fingerprintSnapshot(snapshot), stored.fingerprints, stored.banAccess)
    expect(next.omittedAltGroups).toEqual(['A2'])
    expect(next.altGroups).toEqual([])
  })

  it('commits_without_ranks_for_a_stale_rank_list_and_keeps_the_state_ranks_hash', async () => {
    const snapshot = snap({ ranks: null })
    const fingerprints = { ...fingerprintSnapshot(snap()), ranks: 'state-ranks-hash' }
    const { run, api, stateCache } = setup({
      snapshot,
      api: fakeApi().queue('getState', stateRes(stateOf({ revision: 5, fingerprints })))
    })

    expect((await run()).kind).toBe('committed')

    expect('ranks' in commitBody(api)).toBe(false)
    expect(stateCache.map.get('forever').fingerprints.ranks).toBe('state-ranks-hash')
  })

  it('waits_for_a_fresh_rank_list_before_the_first_commit', async () => {
    const { run, api } = setup({
      snapshot: snap({ ranks: null }),
      api: fakeApi().queue('getState', stateRes(stateOf({ revision: 0 })))
    })

    expect(await run()).toEqual({ kind: 'ranks-stale' })
    expect(api.openSync).not.toHaveBeenCalled()
    expect(api.abandon).not.toHaveBeenCalled()
  })

  it('reuses_the_cached_state_when_unchanged', async () => {
    const snapshot = snap({ members: [m('M1'), m('M2', 'Renamed')] })
    const cached = { revision: 5, fingerprints: fingerprintSnapshot(snap()), banAccess: ALL_ACCESS }
    const { run, api, stateCache } = setup({
      snapshot,
      cache: { forever: cached },
      api: fakeApi().queue('getState', unchangedRes())
    })

    await run()

    expect(api.getState).toHaveBeenCalledWith('forever', 5)
    expect(keys(rowsOf(api, 'members'))).toEqual(['M2'])
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.openSync.mock.calls[0][0].baseRevision).toBe(5)
    // The cache is written only once, by the commit.
    expect(stateCache.set).toHaveBeenCalledTimes(1)
    expect(stateCache.set.mock.calls[0][1].revision).toBe(6)
  })

  it('stores_the_committed_revision_and_fingerprints', async () => {
    const access = { create: true, update: true }
    const api = fakeApi()
      .queue('getState', stateRes(stateOf({ revision: 0, banAccess: access })))
      .queue('commit', { kind: 'committed', revision: 1, serverTime: NOW_S })
    const { run, stateCache } = setup({ snapshot: forever, api })

    await run()

    const fp = fingerprintSnapshot(forever)
    const sentGroups = new Set(forever.altGroups.filter((x) => x.members.length >= 2).map((x) => x.id))
    const altGroups = Object.fromEntries(Object.entries(fp.altGroups).filter(([id]) => sentGroups.has(id)))
    expect(stateCache.set).toHaveBeenLastCalledWith('forever', {
      revision: 1,
      fingerprints: { members: fp.members, leavers: fp.leavers, altGroups, bans: fp.bans, ranks: fp.ranks },
      banAccess: access
    })
    const stored = stateCache.map.get('forever')
    expect(Object.getPrototypeOf(stored.fingerprints.members)).toBe(null)
    // The stored state diffs empty against the same snapshot.
    expect(diffRoster(forever, fp, stored.fingerprints, stored.banAccess).isEmpty).toBe(true)
  })

  // M6: an unchanged revision (NoChanges, or every row skipped) means the server still holds the state it
  // sent, and the next getState answers 304 for it, so the cache keeps the server's fingerprints.
  it('keeps_the_servers_fingerprints_when_the_commit_leaves_the_revision_unchanged', async () => {
    const serverState = stateOf({ revision: 5 }) // the server holds none of the snapshot's rows
    const api = fakeApi()
      .queue('getState', stateRes(serverState))
      .queue('commit', { kind: 'committed', revision: 5, serverTime: NOW_S })
    const { run, stateCache } = setup({ api })

    expect(await run()).toEqual({ kind: 'committed', revision: 5, syncId: 'sync-1' })
    const stored = stateCache.map.get('forever')
    expect(stored).toEqual({ revision: 5, fingerprints: serverState.fingerprints, banAccess: serverState.banAccess })
    // The rows the server skipped are still sent on the next sync.
    const snapshot = snap()
    const again = diffRoster(snapshot, fingerprintSnapshot(snapshot), stored.fingerprints, stored.banAccess)
    expect(again.members.length).toBe(2)
  })

  it('commits_an_empty_sync_for_a_new_file_with_no_changes', async () => {
    const snapshot = snap()
    const { run, api } = setup({
      snapshot,
      api: fakeApi().queue('getState', stateRes(stateOf({ fingerprints: fingerprintSnapshot(snapshot) })))
    })

    expect(await run()).toEqual({ kind: 'committed', revision: 6, syncId: 'sync-1' })
    expect(api.openSync).toHaveBeenCalledTimes(1)
    expect(api.sendBatch).not.toHaveBeenCalled()
    expect(commitBody(api)).toEqual({ removed: { members: [], leavers: [], altGroups: [], bans: [] } })
  })

  it('returns_duplicate_for_an_already_committed_file', async () => {
    const { run, api } = setup({
      api: fakeApi().queue('openSync', { kind: 'duplicate', revision: 4, serverTime: NOW_S })
    })

    expect(await run()).toEqual({ kind: 'duplicate', revision: 4 })
    expect(api.sendBatch).not.toHaveBeenCalled()
    expect(api.commit).not.toHaveBeenCalled()
    expect(api.abandon).not.toHaveBeenCalled()
  })

  it('refetches_and_rediffs_on_revision_conflict', async () => {
    const snapshot = snap({ members: [m('M1'), m('M2'), m('M3')] })
    // Another officer committed M1 and M2 between our state fetch and our open.
    const theirs = fingerprintSnapshot(snap({ members: [m('M1'), m('M2')] }))
    const api = fakeApi()
      .queue(
        'getState',
        stateRes(stateOf({ revision: 5 }), 'ticket-1'),
        stateRes(stateOf({ revision: 6, fingerprints: theirs }), 'ticket-2')
      )
      .queue('openSync', { kind: 'conflict', serverTime: NOW_S }, openedRes('sync-2'))
      .queue('commit', { kind: 'committed', revision: 7, serverTime: NOW_S })
    const { run } = setup({
      snapshot,
      api,
      cache: { forever: { revision: 5, fingerprints: stateOf().fingerprints, banAccess: ALL_ACCESS } }
    })

    expect(await run()).toEqual({ kind: 'committed', revision: 7, syncId: 'sync-2' })

    expect(api.getState.mock.calls).toEqual([['forever', 5], ['forever', null]])
    expect(api.openSync.mock.calls[1][0]).toMatchObject({ baseRevision: 6, openTicket: 'ticket-2' })
    expect(keys(rowsOf(api, 'members'))).toEqual(['M3'])
    expect(api.abandon).not.toHaveBeenCalled()
  })

  it('restarts_with_a_new_sync_after_a_batch_conflict', async () => {
    const api = fakeApi()
      .queue('openSync', openedRes('sync-1'), openedRes('sync-2'))
      .queue('sendBatch', { kind: 'conflict', serverTime: NOW_S })
    const { run } = setup({ api })

    expect(await run()).toEqual({ kind: 'committed', revision: 6, syncId: 'sync-2' })

    expect(api.abandon).toHaveBeenCalledWith('sync-1')
    expect(api.getState).toHaveBeenCalledTimes(2)
    expect(api.getState.mock.calls[1]).toEqual(['forever', null])
    expect(api.commit).toHaveBeenCalledTimes(1)
    expect(api.commit.mock.calls[0][0]).toBe('sync-2')
    // The new sync re-sends from a fresh diff, starting again with members.
    const secondSync = api.sendBatch.mock.calls.filter((c) => c[0] === 'sync-2').map((c) => c[1])
    expect(secondSync).toEqual(['members', 'leavers', 'alt-groups', 'bans'])
  })

  it('returns_retry_after_three_conflicts', async () => {
    const conflict = { kind: 'conflict', serverTime: NOW_S }
    const api = fakeApi().queue('openSync', conflict, conflict, conflict, openedRes())
    const { run } = setup({ api })

    expect(await run()).toEqual({ kind: 'retry', retryAfterSeconds: null })
    expect(api.getState).toHaveBeenCalledTimes(3)
    expect(api.openSync).toHaveBeenCalledTimes(3)
    expect(api.commit).not.toHaveBeenCalled()
  })

  it('counts_conflicts_at_open_batch_and_commit_towards_the_same_bound', async () => {
    const api = fakeApi()
      .queue('openSync', { kind: 'conflict', serverTime: NOW_S }, openedRes('sync-2'), openedRes('sync-3'))
      .queue('sendBatch', { kind: 'conflict', serverTime: NOW_S })
      .queue('commit', { kind: 'conflict', serverTime: NOW_S })
    const { run } = setup({ api })

    expect(await run()).toEqual({ kind: 'retry', retryAfterSeconds: null })
    expect(api.abandon.mock.calls).toEqual([['sync-2'], ['sync-3']])
    expect(api.getState).toHaveBeenCalledTimes(3)
  })

  it('abandons_the_sync_when_a_batch_is_invalid', async () => {
    const errors = { 'rows.0.level': ['too low'] }
    const api = fakeApi().queue('sendBatch', { kind: 'invalid', errors, serverTime: NOW_S })
    const { run } = setup({ api })

    expect(await run()).toEqual({ kind: 'invalid', errors })
    expect(api.abandon).toHaveBeenCalledWith('sync-1')
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.commit).not.toHaveBeenCalled()
  })

  it.each([
    [{ kind: 'signed-out', serverTime: null }, { kind: 'signed-out' }],
    [{ kind: 'forbidden', serverTime: NOW_S }, { kind: 'forbidden' }],
    [{ kind: 'rejected', status: 413, serverTime: NOW_S }, { kind: 'rejected', status: 413 }]
  ])('abandons_and_returns_any_other_failure_after_open %#', async (failure, expected) => {
    const api = fakeApi().queue('sendBatch', failure)
    const { run } = setup({ api })

    expect(await run()).toEqual(expected)
    expect(api.abandon).toHaveBeenCalledWith('sync-1')
    expect(api.commit).not.toHaveBeenCalled()
  })

  it('returns_a_failure_before_open_without_abandoning', async () => {
    const api = fakeApi().queue('getState', { kind: 'retry', retryAfterSeconds: 30, serverTime: null })
    const { run } = setup({ api })

    expect(await run()).toEqual({ kind: 'retry', retryAfterSeconds: 30 })
    expect(api.openSync).not.toHaveBeenCalled()
    expect(api.abandon).not.toHaveBeenCalled()

    const open = fakeApi().queue('openSync', { kind: 'invalid', errors: { guildKey: ['bad'] }, serverTime: NOW_S })
    const second = setup({ api: open })
    expect(await second.run()).toEqual({ kind: 'invalid', errors: { guildKey: ['bad'] } })
    expect(open.abandon).not.toHaveBeenCalled()
  })

  it('never_commits_while_a_batch_is_pending_or_failed', async () => {
    let settle
    const pending = new Promise((resolve) => {
      settle = resolve
    })
    const api = fakeApi().queue('sendBatch', () => pending)
    const { run } = setup({ api })

    const result = run()
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.commit).not.toHaveBeenCalled()

    settle({ kind: 'rejected', status: 400, serverTime: NOW_S })
    expect(await result).toEqual({ kind: 'rejected', status: 400 })
    expect(api.sendBatch).toHaveBeenCalledTimes(1)
    expect(api.commit).not.toHaveBeenCalled()
    expect(api.abandon).toHaveBeenCalledWith('sync-1')
  })

  it('retries_a_failed_batch_in_place_before_committing', async () => {
    const api = fakeApi().queue('sendBatch', { kind: 'retry', retryAfterSeconds: null, serverTime: null })
    const { run, sleep } = setup({ api })

    expect((await run()).kind).toBe('committed')

    const [first, second] = api.sendBatch.mock.calls
    expect(second).toEqual(first)
    expect(second[0]).toBe('sync-1')
    expect(sleep.mock.calls).toEqual([[2000]])
    expect(api.openSync).toHaveBeenCalledTimes(1)
    expect(api.abandon).not.toHaveBeenCalled()
    expect(api.commit).toHaveBeenCalledTimes(1)
    expect(api.commit.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...api.sendBatch.mock.invocationCallOrder))
  })

  it('abandons_after_a_batchs_retries_are_exhausted', async () => {
    const retry = (s) => ({ kind: 'retry', retryAfterSeconds: s, serverTime: null })
    const api = fakeApi().queue('sendBatch', retry(null), retry(null), retry(30))
    const { run, sleep } = setup({ api })

    expect(await run()).toEqual({ kind: 'retry', retryAfterSeconds: 30 })

    expect(api.sendBatch).toHaveBeenCalledTimes(3)
    const rows = api.sendBatch.mock.calls.map((c) => c[2])
    expect(rows[1]).toEqual(rows[0])
    expect(rows[2]).toEqual(rows[0])
    expect(sleep.mock.calls).toEqual([[2000], [10000]])
    expect(api.abandon).toHaveBeenCalledWith('sync-1')
    expect(api.commit).not.toHaveBeenCalled()
  })

  it('sends_the_ticket_from_the_latest_state_response', async () => {
    const cached = { revision: 5, fingerprints: stateOf().fingerprints, banAccess: ALL_ACCESS }
    const api = fakeApi()
      .queue('getState', unchangedRes('ticket-unchanged'), stateRes(stateOf({ revision: 6 }), 'ticket-fresh'))
      .queue('openSync', { kind: 'conflict', serverTime: NOW_S }, openedRes('sync-2'))
    const { run } = setup({ api, cache: { forever: cached } })

    await run()

    expect(api.openSync.mock.calls.map((c) => c[0].openTicket)).toEqual(['ticket-unchanged', 'ticket-fresh'])
  })

  it('refetches_state_on_an_expired_ticket', async () => {
    const snapshot = snap({ members: [m('M1'), m('M2'), m('M3')] })
    const partly = fingerprintSnapshot(snap({ members: [m('M1')] }))
    const mostly = fingerprintSnapshot(snap({ members: [m('M1'), m('M2')] }))
    const expired = { kind: 'ticket-expired', serverTime: NOW_S }
    const api = fakeApi()
      .queue(
        'getState',
        stateRes(stateOf({ revision: 5 }), 'ticket-1'),
        stateRes(stateOf({ revision: 5, fingerprints: partly }), 'ticket-2'),
        stateRes(stateOf({ revision: 6, fingerprints: mostly }), 'ticket-3')
      )
      .queue('openSync', expired, openedRes('sync-2'), openedRes('sync-3'))
      .queue('commit', expired, { kind: 'committed', revision: 7, serverTime: NOW_S })
    const { run } = setup({ snapshot, api })

    expect(await run()).toEqual({ kind: 'committed', revision: 7, syncId: 'sync-3' })

    expect(api.getState.mock.calls).toEqual([['forever', null], ['forever', null], ['forever', null]])
    expect(api.openSync.mock.calls.map((c) => c[0].openTicket)).toEqual(['ticket-1', 'ticket-2', 'ticket-3'])
    expect(api.openSync.mock.calls.map((c) => c[0].baseRevision)).toEqual([5, 5, 6])
    expect(api.abandon.mock.calls).toEqual([['sync-2']])
    // Each sync was re-diffed against its own state.
    const membersFor = (syncId) =>
      keys(api.sendBatch.mock.calls.filter((c) => c[0] === syncId && c[1] === 'members').flatMap((c) => c[2]))
    expect(membersFor('sync-2')).toEqual(['M2', 'M3'])
    expect(membersFor('sync-3')).toEqual(['M3'])
  })

  it('renews_the_ticket_every_four_minutes_until_commit', async () => {
    vi.useFakeTimers({ now: NOW })
    const clock = { now: () => Date.now() }
    // Nine batches of members, each taking one minute: issued at 0, batches at 0..8 min, commit at 9 min.
    const api = fakeApi().queue(
      'getState',
      () => stateRes(stateOf(), 'ticket-1', Math.floor(Date.now() / 1000))
    )
    api.sendBatch.mockImplementation(async () => {
      vi.advanceTimersByTime(60_000)
      return { kind: 'staged', serverTime: null }
    })
    const extendedAt = []
    api.extend.mockImplementation(async () => {
      extendedAt.push(Date.now() - NOW)
      return { kind: 'extended', ticketExpiresAt: 'x', serverTime: null }
    })
    const snapshot = snap({ members: manyMembers(2250), altGroups: [], leavers: [], bans: [] })
    const { run } = setup({ snapshot, api, clock })

    expect((await run()).kind).toBe('committed')

    expect(api.sendBatch).toHaveBeenCalledTimes(9)
    expect(api.extend).toHaveBeenCalledTimes(2)
    expect(api.extend.mock.calls).toEqual([['sync-1'], ['sync-1']])
    expect(extendedAt).toEqual([240_000, 480_000])
    expect(Math.max(...api.extend.mock.invocationCallOrder)).toBeLessThan(api.commit.mock.invocationCallOrder[0])
  })

  it('renews_the_ticket_before_the_commit_and_never_after_it', async () => {
    vi.useFakeTimers({ now: NOW })
    const clock = { now: () => Date.now() }
    const api = fakeApi()
    api.sendBatch.mockImplementation(async () => {
      vi.advanceTimersByTime(250_000)
      return { kind: 'staged', serverTime: null }
    })
    api.commit.mockImplementation(async () => {
      vi.advanceTimersByTime(600_000)
      return { kind: 'committed', revision: 6, serverTime: null }
    })
    const snapshot = snap({ members: [m('M1')], leavers: [], altGroups: [], bans: [] })
    const { run } = setup({ snapshot, api, clock })

    await run()

    expect(api.extend).toHaveBeenCalledTimes(1)
    expect(api.extend.mock.invocationCallOrder[0]).toBeLessThan(api.commit.mock.invocationCallOrder[0])
  })

  it('restarts_after_an_extend_conflict_and_abandons_on_any_other_extend_failure', async () => {
    vi.useFakeTimers({ now: NOW })
    const clock = { now: () => Date.now() }
    const slowBatches = (api) =>
      api.sendBatch.mockImplementation(async () => {
        vi.advanceTimersByTime(250_000)
        return { kind: 'staged', serverTime: null }
      })
    const fresh = () => stateRes(stateOf(), 'ticket', Math.floor(Date.now() / 1000))

    const api = fakeApi()
      .queue('getState', fresh, fresh)
      .queue('openSync', openedRes('sync-1'), openedRes('sync-2'))
      .queue('extend', { kind: 'conflict', serverTime: null })
    slowBatches(api)
    const { run } = setup({ api, clock })
    expect(await run()).toMatchObject({ kind: 'committed', syncId: 'sync-2' })
    expect(api.abandon).toHaveBeenCalledWith('sync-1')
    expect(api.getState.mock.calls[1]).toEqual(['forever', null])

    const other = fakeApi().queue('getState', fresh).queue('extend', { kind: 'forbidden', serverTime: null })
    slowBatches(other)
    const second = setup({ api: other, clock })
    expect(await second.run()).toEqual({ kind: 'forbidden' })
    expect(other.abandon).toHaveBeenCalledWith('sync-1')
    expect(other.commit).not.toHaveBeenCalled()
  })

  it('refuses_to_open_when_the_pc_clock_is_out', async () => {
    const at = (offset) => fakeApi().queue('getState', stateRes(stateOf(), 'ticket-1', NOW_S + offset))

    const ahead = setup({ api: at(61) })
    expect(await ahead.run()).toEqual({ kind: 'clock-skew', seconds: 61 })
    expect(ahead.api.openSync).not.toHaveBeenCalled()

    const behind = setup({ api: at(-61) })
    expect(await behind.run()).toEqual({ kind: 'clock-skew', seconds: -61 })
    expect(behind.api.openSync).not.toHaveBeenCalled()

    for (const offset of [60, -60]) {
      const ok = setup({ api: at(offset) })
      expect((await ok.run()).kind).toBe('committed')
      expect(ok.api.openSync).toHaveBeenCalledTimes(1)
    }
  })

  it('checks_the_pc_clock_even_for_an_empty_diff', async () => {
    const snapshot = snap()
    const api = fakeApi().queue('getState', stateRes(stateOf({ fingerprints: fingerprintSnapshot(snapshot) }), 't', NOW_S + 90))
    const { run } = setup({ snapshot, api })
    expect(await run()).toEqual({ kind: 'clock-skew', seconds: 90 })
    expect(api.openSync).not.toHaveBeenCalled()
  })

  it('does_not_refuse_when_the_state_response_has_no_server_time', async () => {
    const api = fakeApi().queue('getState', stateRes(stateOf(), 'ticket-1', null))
    const { run } = setup({ api })
    expect((await run()).kind).toBe('committed')
  })

  it('uses_the_targets_clock_tolerance', async () => {
    const at = (offset) => fakeApi().queue('getState', stateRes(stateOf(), 'ticket-1', NOW_S + offset))
    const target = { ...TARGET, clockToleranceSeconds: 120 }

    const within = setup({ api: at(100), target })
    expect((await within.run()).kind).toBe('committed')

    const beyond = setup({ api: at(121), target })
    expect(await beyond.run()).toEqual({ kind: 'clock-skew', seconds: 121 })

    const strict = setup({ api: at(5), target: { ...TARGET, clockToleranceSeconds: 0 } })
    expect(await strict.run()).toEqual({ kind: 'clock-skew', seconds: 5 })

    // A target without a tolerance falls back to 60 seconds.
    const { clockToleranceSeconds, ...bare } = TARGET
    expect(clockToleranceSeconds).toBe(60)
    expect((await setup({ api: at(60), target: bare }).run()).kind).toBe('committed')
    expect(await setup({ api: at(61), target: bare }).run()).toEqual({ kind: 'clock-skew', seconds: 61 })
  })

  it('sends_the_guild_key_and_no_capture_time', async () => {
    const { run, api } = setup()

    await run()

    expect(api.openSync).toHaveBeenCalledWith({
      gameVersion: 'forever',
      guildKey: 'Regrowth',
      baseRevision: 5,
      openTicket: 'ticket-1',
      addonVersion: 'R1.99521',
      fileHash: HASH
    })
  })

  it('passes_the_state_ban_access_to_the_diff', async () => {
    const fingerprints = { ...stateOf().fingerprints, bans: { 'B-gone': 'h' } }
    const api = fakeApi().queue('getState', stateRes(stateOf({ fingerprints, banAccess: NO_ACCESS })))
    const { run, log } = setup({ api })

    expect((await run()).kind).toBe('committed')

    expect(batchesOf(api, 'bans')).toEqual([])
    expect(commitBody(api).removed.bans).toEqual([])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('fails_closed_when_the_state_has_no_ban_access', async () => {
    const { banAccess, ...state } = stateOf()
    const api = fakeApi().queue('getState', stateRes(state))
    const { run, stateCache } = setup({ api })

    expect((await run()).kind).toBe('committed')
    expect(batchesOf(api, 'bans')).toEqual([])
    expect(stateCache.map.get('forever').banAccess).toEqual(NO_ACCESS)
  })

  it('stores_the_state_ban_map_with_only_the_sent_ban_changes', async () => {
    const snapshot = snap({ bans: [b('B1', 'changed'), b('B2')] })
    const fp = fingerprintSnapshot(snapshot)
    const stateBans = { B1: 'old-b1', B9: 'old-b9' }
    const withBans = (banAccess) =>
      fakeApi().queue('getState', stateRes(stateOf({ fingerprints: { ...stateOf().fingerprints, bans: stateBans }, banAccess })))

    // Create only: the new B2 is sent and stored; the changed B1 and the removed B9 keep the state's hashes.
    const create = setup({ snapshot, api: withBans({ create: true, update: false }) })
    await create.run()
    expect(keys(rowsOf(create.api, 'bans'))).toEqual(['B2'])
    expect(create.stateCache.map.get('forever').fingerprints.bans).toEqual({ B1: 'old-b1', B9: 'old-b9', B2: fp.bans.B2 })

    // Update only: the changed B1 is sent and B9 is removed; the new B2 is not stored.
    const update = setup({ snapshot, api: withBans({ create: false, update: true }) })
    await update.run()
    expect(keys(rowsOf(update.api, 'bans'))).toEqual(['B1'])
    expect(commitBody(update.api).removed.bans).toEqual(['B9'])
    expect(update.stateCache.map.get('forever').fingerprints.bans).toEqual({ B1: fp.bans.B1 })

    // The state's own map is never changed.
    expect(stateBans).toEqual({ B1: 'old-b1', B9: 'old-b9' })

    // Without a bans map in the state, the stored state has none either.
    const { bans, ...noBans } = stateOf().fingerprints
    const noBansState = stateOf({ fingerprints: noBans, banAccess: NO_ACCESS })
    const none = setup({ snapshot, api: fakeApi().queue('getState', stateRes(noBansState)) })
    await none.run()
    expect('bans' in none.stateCache.map.get('forever').fingerprints).toBe(false)
  })

  it('refetches_fresh_state_when_unchanged_arrives_without_a_cache', async () => {
    const cached = { revision: 5, fingerprints: stateOf().fingerprints, banAccess: ALL_ACCESS }
    const api = fakeApi().queue('getState', stateRes(stateOf({ revision: 6 }), 't-2'))
    const { run, stateCache } = setup({ api, cache: { forever: cached } })
    // The cache entry disappears while the state request is in flight.
    api.getState.mockImplementationOnce(async () => {
      stateCache.map.delete('forever')
      return unchangedRes('t-1')
    })

    expect((await run()).kind).toBe('committed')
    expect(api.getState.mock.calls).toEqual([['forever', 5], ['forever', null]])
    expect(api.openSync.mock.calls[0][0]).toMatchObject({ baseRevision: 6, openTicket: 't-2' })
  })

  it('abandons_and_rethrows_when_a_call_throws_after_open', async () => {
    const api = fakeApi()
    api.sendBatch.mockRejectedValueOnce(new TypeError('boom'))
    const { run } = setup({ api })

    await expect(run()).rejects.toThrow('boom')
    expect(api.abandon).toHaveBeenCalledWith('sync-1')
  })

  it('never_logs_row_data', async () => {
    const api = fakeApi()
      .queue('getState', stateRes(stateOf({ revision: 0 })), stateRes(stateOf({ revision: 0 })))
      .queue('openSync', { kind: 'conflict', serverTime: NOW_S }, openedRes('sync-2'))
      .queue('sendBatch', { kind: 'retry', retryAfterSeconds: null, serverTime: null })
    const { run, log } = setup({ snapshot: forever, api })

    expect((await run()).kind).toBe('committed')

    const lines = Object.values(log).flatMap((fn) => fn.mock.calls.map((args) => JSON.stringify(args)))
    expect(lines.length).toBeGreaterThan(0)
    const secrets = new Set()
    for (const row of [...forever.members, ...forever.leavers]) {
      secrets.add(row.guid)
      secrets.add(row.name)
    }
    for (const group of forever.altGroups) {
      if (group.main) secrets.add(group.main)
      for (const guid of group.members) secrets.add(guid)
    }
    for (const ban of forever.bans) {
      for (const v of [ban.guid, ban.name, ban.reason, ban.bannedBy]) if (v) secrets.add(v)
    }
    expect(secrets.size).toBeGreaterThan(100)
    for (const line of lines) {
      for (const secret of secrets) expect(line.includes(secret), `log line holds "${secret}"`).toBe(false)
    }
  })
})
