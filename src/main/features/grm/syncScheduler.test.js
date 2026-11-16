import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { parseTables } from '../../../worker/parseTables.js'
import { extractRoster } from '../../../worker/features/grm/extractRoster.js'
import { createSettings } from '../../settings.js'
import { hashFile as realHashFile } from '../../hashFile.js'
import { ParseTimeoutError } from '../../parseInWorker.js'
import { createSyncScheduler, COOL_DOWN_MS, TICK_INTERVAL_MS, FORMAT_FIELDS, retryDelayMs } from './syncScheduler.js'

const NOW = Date.parse('2026-11-15T12:00:00.000Z')
const MIN = 60_000
const FOREVER = { gameVersion: 'forever', guildKey: 'Regrowth', clockToleranceSeconds: 60 }
const ANNIV = { gameVersion: 'anniversary', guildKey: 'Regrowth', clockToleranceSeconds: 60 }
const FILE = 'C:/WoW/_classic_era_/WTF/Account/ONE/SavedVariables/Guild_Roster_Manager.lua'
const FILE_B = 'C:/WoW/_anniversary_/WTF/Account/ONE/SavedVariables/Guild_Roster_Manager.lua'
const SETTINGS_PATH = '/appdata/settings.json'
const iso = (ms) => new Date(ms).toISOString()
const h = (content) => `hash-${content}`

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

function secretsOf(snapshot) {
  const secrets = new Set()
  for (const row of [...snapshot.members, ...snapshot.leavers]) {
    secrets.add(row.guid)
    secrets.add(row.name)
  }
  for (const group of snapshot.altGroups) {
    if (group.main) secrets.add(group.main)
    for (const guid of group.members) secrets.add(guid)
  }
  for (const ban of snapshot.bans) for (const v of [ban.guid, ban.name, ban.reason, ban.bannedBy]) if (v) secrets.add(v)
  return secrets
}

// ---- Fakes ----

/** An in-memory fs with just what createSettings uses. */
function memoryFs(initial = {}) {
  const files = new Map(Object.entries(initial))
  const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  return {
    files,
    readFileSync: (p) => {
      if (!files.has(p)) throw enoent()
      return files.get(p)
    },
    writeFileSync: (p, data) => files.set(p, String(data)),
    renameSync: (a, b) => {
      files.set(b, files.get(a))
      files.delete(a)
    },
    mkdirSync: () => {},
    promises: {
      mkdir: async () => {},
      writeFile: async (p, data) => files.set(p, String(data)),
      rename: async (a, b) => {
        files.set(b, files.get(a))
        files.delete(a)
      },
      rm: async (p) => files.delete(p)
    }
  }
}

const snapOf = (content, over = {}) => ({
  gameVersion: 'forever',
  guildKey: 'Regrowth',
  addonVersion: 'R1.99521',
  ranks: ['GM'],
  members: [{ guid: `M-${content}` }, { guid: 'M-2' }],
  leavers: [{ guid: 'L-1' }],
  altGroups: [],
  bans: [{ guid: 'B-1' }],
  ...over
})

function setup({ contents = { [FILE]: 'v1' }, grm = {}, cache = {}, fsInit, files = [[FOREVER, FILE]] } = {}) {
  const memFs = memoryFs(
    fsInit ?? {
      [SETTINGS_PATH]: JSON.stringify({ deviceId: 'device-1', wowFolder: null, features: { grm } })
    }
  )
  const settings = createSettings({ filePath: SETTINGS_PATH, fs: memFs })
  const disk = new Map(Object.entries(contents))
  const hashFile = vi.fn(async (p) => {
    if (!disk.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return h(disk.get(p))
  })
  const parseQueue = []
  const parse = vi.fn(async ({ filePath }) => {
    if (parseQueue.length) {
      const next = parseQueue.shift()
      return typeof next === 'function' ? next() : next
    }
    return { ok: true, snapshot: snapOf(disk.get(filePath)), belowMinimumLevel: 0, repairedDates: 0 }
  })
  const syncQueue = []
  const runSync = vi.fn(async () => {
    if (syncQueue.length) {
      const next = syncQueue.shift()
      return typeof next === 'function' ? next() : next
    }
    return { kind: 'committed', revision: 7, syncId: 'sync-1' }
  })
  let n = 0
  const workArea = {
    begin: vi.fn(async () => `/tmp/regrowth-desktop/attempt-${++n}`),
    end: vi.fn(async () => {}),
    sweep: vi.fn(async () => {})
  }
  const cacheMap = new Map(Object.entries(cache))
  const stateCache = { get: (gv) => cacheMap.get(gv), set: (gv, v) => cacheMap.set(gv, v) }
  const statuses = []
  const onStatus = vi.fn((s) => statuses.push(s))
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const scheduler = createSyncScheduler({
    clock: { now: () => Date.now() },
    settings,
    hashFile,
    parse,
    runSync,
    workArea,
    stateCache,
    onStatus,
    log
  })
  scheduler.setFiles(files.map(([target, filePath]) => ({ target, filePath })))
  return {
    scheduler,
    settings,
    memFs,
    disk,
    hashFile,
    parse,
    runSync,
    workArea,
    statuses,
    onStatus,
    log,
    grm: () => settings.get().features.grm,
    queueParse: (...r) => parseQueue.push(...r),
    queueSync: (...r) => syncQueue.push(...r),
    /** Waits for the scheduler's queued work, then for the settings writes. */
    settle: async () => {
      await scheduler.idle()
      await settings.update({})
    },
    savedJson: () => memFs.files.get(SETTINGS_PATH),
    logLines: () => Object.values(log).flatMap((fn) => fn.mock.calls.map((args) => JSON.stringify(args)))
  }
}

const kinds = (statuses) => statuses.map((s) => s.status)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})

afterEach(() => {
  vi.useRealTimers()
})

// ---- Tests ----

describe('createSyncScheduler', () => {
  it('uploads_once_for_two_quick_writes', async () => {
    const t = setup()
    t.scheduler.fileChanged(FOREVER, FILE)
    t.disk.set(FILE, 'v2')
    t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.runSync.mock.calls[0][0].hash).toBe(h('v2'))
    expect(t.grm().lastHashes[FILE]).toBe(h('v2'))

    // Nothing more after the cool-down and the next safety poll.
    await t.scheduler.start()
    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
  })

  it('defers_a_write_during_an_attempt_to_the_end_of_the_cool_down', async () => {
    const t = setup()
    let release
    t.queueSync(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ kind: 'committed', revision: 7, syncId: 'sync-1' })
        })
    )
    t.scheduler.fileChanged(FOREVER, FILE)
    await vi.advanceTimersByTimeAsync(0)
    expect(t.runSync).toHaveBeenCalledTimes(1)

    // A second write arrives while the first attempt is in flight: it is remembered, not dropped.
    t.disk.set(FILE, 'v2')
    t.scheduler.fileChanged(FOREVER, FILE)
    release()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)

    // A third write during the cool-down: the latest content wins, once.
    t.disk.set(FILE, 'v3')
    await vi.advanceTimersByTimeAsync(MIN)
    t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(COOL_DOWN_MS - MIN)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v3'))
  })

  it('skips_an_unchanged_hash_without_parsing', async () => {
    const t = setup({ grm: { lastHashes: { [FILE]: h('v1') } } })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.hashFile).toHaveBeenCalledWith(FILE)
    expect(t.parse).not.toHaveBeenCalled()
    expect(t.workArea.begin).not.toHaveBeenCalled()
    expect(t.runSync).not.toHaveBeenCalled()
  })

  it('pauses_on_forbidden', async () => {
    const t = setup()
    t.queueSync({ kind: 'forbidden' })
    await t.scheduler.start()
    await t.settle()

    expect(t.statuses.at(-1)).toMatchObject({
      status: 'warning',
      message: 'Your regrowth.gg account can no longer upload GRM data.'
    })
    expect(t.grm().lastHashes[FILE]).toBeUndefined()

    t.disk.set(FILE, 'v2')
    await t.scheduler.fileChanged(FOREVER, FILE)
    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)

    await t.scheduler.syncNow()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v2'))
  })

  it('waits_for_the_cool_down', async () => {
    const t = setup({ grm: { lastUploadAt: { forever: iso(NOW - 4 * MIN) } } })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.parse).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(6 * MIN - 1)
    await t.settle()
    expect(t.parse).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)
    expect(t.runSync).toHaveBeenCalledTimes(1)
  })

  it('only_cools_down_per_game_version', async () => {
    const t = setup({
      contents: { [FILE]: 'v1', [FILE_B]: 'b1' },
      grm: { lastUploadAt: { forever: iso(NOW - MIN) } },
      files: [[FOREVER, FILE], [ANNIV, FILE_B]]
    })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.scheduler.fileChanged(ANNIV, FILE_B)
    await t.settle()

    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.runSync.mock.calls[0][0].target).toBe(ANNIV)
  })

  it('retries_a_clock_refusal_on_the_next_tick', async () => {
    const t = setup()
    t.queueSync({ kind: 'clock-skew', seconds: -75 })
    await t.scheduler.start()
    await t.settle()

    expect(t.statuses.at(-1)).toMatchObject({
      status: 'warning',
      message: 'Your PC clock is 75 seconds out from regrowth.gg. Correct the clock, and the app will try again.'
    })
    expect(t.grm().lastHashes[FILE]).toBeUndefined()
    expect(t.grm().pending.forever).toBeUndefined()

    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v1'))
    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
  })

  it('records_the_attempt_start_time_as_last_upload_at', async () => {
    const t = setup()
    t.queueSync(() => {
      vi.setSystemTime(NOW + 90_000)
      return { kind: 'committed', revision: 8, syncId: 'sync-42' }
    })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.grm().lastUploadAt.forever).toBe(iso(NOW))
    expect(typeof t.grm().lastUploadAt.forever).toBe('string')
    expect(t.statuses.at(-1)).toMatchObject({
      status: 'uploaded',
      gameVersion: 'forever',
      lastCommit: { syncId: 'sync-42', startedAt: iso(NOW) },
      rowCounts: { members: 2, leavers: 1, altGroups: 0, bans: 1 },
      addonVersion: 'R1.99521'
    })
    expect(t.statuses.at(-1).at).toBe(iso(NOW + 90_000))
  })

  it('records_a_duplicate_as_uploaded', async () => {
    const t = setup()
    t.queueSync({ kind: 'duplicate', revision: 7 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
    expect(t.grm().lastUploadAt.forever).toBe(iso(NOW))
    expect(t.statuses.at(-1).status).toBe('uploaded')
    expect(t.statuses.at(-1).lastCommit).toBeUndefined()
  })

  it('sets_uploading_while_the_attempt_runs', async () => {
    const t = setup()
    t.queueSync(() => {
      expect(t.statuses.at(-1)).toMatchObject({ status: 'uploading', gameVersion: 'forever' })
      return { kind: 'committed', revision: 7, syncId: 'sync-1' }
    })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(kinds(t.statuses)).toEqual(['uploading', 'uploaded'])
  })

  it('never_stores_the_open_ticket', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(Object.keys(t.grm().pending.forever).sort()).toEqual(['attempt', 'dueAt', 'fileHash', 'filePath'])
    expect(t.savedJson()).not.toMatch(/ticket/i)
  })

  it('refuses_to_sync_when_grm_sync_is_disabled', async () => {
    const t = setup()
    t.queueParse({ ok: false, reason: 'sync-disabled', setting: 'syncBanList', addonVersion: 'R1.99521' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.runSync).not.toHaveBeenCalled()
    const last = t.statuses.at(-1)
    expect(last.status).toBe('warning')
    expect(last.message).toContain(
      "GRM sync is turned off. Turn on syncing and ban list syncing in GRM's options, then log out or /reload."
    )
    expect(last.message).toContain('syncBanList')
    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
    expect(t.workArea.end).toHaveBeenCalledTimes(1)
  })

  it('warns_and_waits_for_a_new_file_on_a_stale_rank_list', async () => {
    const t = setup()
    t.queueSync({ kind: 'ranks-stale' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
    expect(t.statuses.at(-1)).toMatchObject({
      status: 'warning',
      message: "GRM's rank list in this file is out of date. Log out or /reload in game, and the app will sync the new file."
    })

    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)

    t.disk.set(FILE, 'v2')
    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v2'))
  })

  it('logs_only_the_count_of_repaired_dates', async () => {
    const t = setup()
    t.queueParse({ ok: true, snapshot: snapOf('v1'), belowMinimumLevel: 0, repairedDates: 3 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    const repaired = t.log.debug.mock.calls.filter(([msg]) => /repaired/i.test(msg))
    expect(repaired).toEqual([['GRM dates repaired.', { count: 3 }]])
    expect(t.log.debug.mock.calls.filter(([msg]) => /level/i.test(msg))).toEqual([])
  })

  it('logs_only_a_debug_count_for_characters_below_level_10', async () => {
    const t = setup()
    t.queueParse({ ok: true, snapshot: snapOf('v1'), belowMinimumLevel: 4, repairedDates: 0 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    const below = t.log.debug.mock.calls.filter(([msg]) => /level 10/i.test(msg))
    expect(below).toEqual([['GRM characters below level 10 left out.', { count: 4 }]])
    expect(kinds(t.statuses)).toEqual(['uploading', 'uploaded'])
    expect(t.log.warn).not.toHaveBeenCalled()
  })

  it('schedules_retries_at_1_5_15_and_60_minutes', async () => {
    const t = setup()
    const retry = { kind: 'retry', retryAfterSeconds: null }
    for (let i = 0; i < 6; i += 1) t.queueSync(retry)
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    const delays = [1, 5, 15, 60, 60]
    let calls = 1
    for (const [i, minutes] of delays.entries()) {
      const entry = t.grm().pending.forever
      expect(entry).toEqual({ fileHash: h('v1'), filePath: FILE, attempt: i + 1, dueAt: Date.now() + minutes * MIN })
      await vi.advanceTimersByTimeAsync(minutes * MIN - 1)
      await t.settle()
      expect(t.runSync).toHaveBeenCalledTimes(calls)
      await vi.advanceTimersByTimeAsync(1)
      await t.settle()
      calls += 1
      expect(t.runSync).toHaveBeenCalledTimes(calls)
    }
    expect(t.grm().pending.forever.attempt).toBe(6)
    expect(t.statuses.at(-1).status).toBe('idle')
    expect(retryDelayMs(1, null)).toBe(MIN)
    expect(retryDelayMs(9, null)).toBe(60 * MIN)
  })

  it('honours_a_longer_retry_after', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: 600 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.grm().pending.forever.dueAt).toBe(NOW + 600_000)

    // A shorter Retry-After keeps the schedule's delay.
    t.queueSync({ kind: 'retry', retryAfterSeconds: 30 })
    await vi.advanceTimersByTimeAsync(600_000)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.grm().pending.forever).toMatchObject({ attempt: 2, dueAt: NOW + 600_000 + 5 * MIN })
  })

  it('reaches_a_very_long_retry_after_in_steps', async () => {
    const t = setup()
    const days = 3
    t.queueSync({ kind: 'retry', retryAfterSeconds: days * 24 * 3600 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    await vi.advanceTimersByTimeAsync(days * 24 * 60 * MIN - 1)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
  })

  it('keeps_only_the_newest_pending_entry_per_version', async () => {
    const t = setup({ contents: { [FILE]: 'v1', [FILE_B]: 'b1' }, files: [[FOREVER, FILE], [ANNIV, FILE_B]] })
    const retry = { kind: 'retry', retryAfterSeconds: null }
    t.queueSync(retry, retry, retry)
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.scheduler.fileChanged(ANNIV, FILE_B)
    await t.settle()
    expect(t.grm().pending.forever).toMatchObject({ fileHash: h('v1'), attempt: 1 })

    t.disk.set(FILE, 'v2')
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(Object.keys(t.grm().pending).sort()).toEqual(['anniversary', 'forever'])
    expect(t.grm().pending.forever).toEqual({ fileHash: h('v2'), filePath: FILE, attempt: 1, dueAt: NOW + MIN })
    expect(t.grm().pending.anniversary.fileHash).toBe(h('b1'))
  })

  it('stores_no_snapshot_in_the_retry_queue', async () => {
    const t = setup()
    t.queueParse({ ok: true, snapshot: forever, belowMinimumLevel: 2, repairedDates: 1 })
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(Object.keys(t.grm().pending.forever).sort()).toEqual(['attempt', 'dueAt', 'fileHash', 'filePath'])
    const saved = t.savedJson()
    const secrets = secretsOf(forever)
    expect(secrets.size).toBeGreaterThan(100)
    for (const secret of secrets) expect(saved.includes(secret), `settings hold "${secret}"`).toBe(false)
    for (const line of t.logLines()) {
      for (const secret of secrets) expect(line.includes(secret), `log line holds "${secret}"`).toBe(false)
    }
    for (const s of t.statuses) {
      const text = JSON.stringify(s)
      for (const secret of secrets) expect(text.includes(secret), `status holds "${secret}"`).toBe(false)
    }
  })

  it('reparses_the_file_on_retry', async () => {
    const t = setup()
    const first = snapOf('v1')
    const second = snapOf('v1')
    t.queueParse(
      { ok: true, snapshot: first, belowMinimumLevel: 0, repairedDates: 0 },
      { ok: true, snapshot: second, belowMinimumLevel: 0, repairedDates: 0 }
    )
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    await vi.advanceTimersByTimeAsync(MIN)
    await t.settle()

    expect(t.parse).toHaveBeenCalledTimes(2)
    expect(t.parse.mock.calls[1][0].dir).toBe('/tmp/regrowth-desktop/attempt-2')
    expect(t.runSync.mock.calls[1][0].snapshot).toBe(second)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v1'))
    expect(t.grm().pending.forever).toBeUndefined()
    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
  })

  it('a_changed_file_supersedes_the_queued_entry', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    t.disk.set(FILE, 'v2')
    await vi.advanceTimersByTimeAsync(MIN)
    await t.settle()

    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v2'))
    expect(t.grm().pending.forever).toBeUndefined()
    expect(t.grm().lastHashes[FILE]).toBe(h('v2'))
  })

  it('drops_a_queued_entry_whose_file_is_gone', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    t.disk.delete(FILE)
    await vi.advanceTimersByTimeAsync(MIN)
    await t.settle()

    expect(t.parse).toHaveBeenCalledTimes(1)
    expect(t.grm().pending.forever).toBeUndefined()
  })

  const outcomes = [
    ['committed', { sync: { kind: 'committed', revision: 7, syncId: 'sync-1' } }],
    ['duplicate', { sync: { kind: 'duplicate', revision: 7 } }],
    ['ranks-stale', { sync: { kind: 'ranks-stale' } }],
    ['clock-skew', { sync: { kind: 'clock-skew', seconds: 90 } }],
    ['invalid (abandoned)', { sync: { kind: 'invalid', errors: { 'members.0.name': ['bad'] } } }],
    ['rejected', { sync: { kind: 'rejected', status: 400 } }],
    ['retry', { sync: { kind: 'retry', retryAfterSeconds: null } }],
    ['signed-out', { sync: { kind: 'signed-out' } }],
    ['forbidden', { sync: { kind: 'forbidden' } }],
    ['a thrown runSync error', { sync: () => { throw new TypeError('boom') } }],
    ['a parse timeout', { parse: () => Promise.reject(new ParseTimeoutError()) }],
    ['a thrown parse error', { parse: () => Promise.reject(new Error('worker exited')) }],
    ['a no-guild parse', { parse: { ok: false, reason: 'no-guild' } }],
    ['a format parse', { parse: { ok: false, reason: 'format', field: 'guid', addonVersion: 'R1.99521' } }]
  ]
  it.each(outcomes)('cleans_up_the_work_area_after_every_outcome: %s', async (_name, { sync, parse }) => {
    const t = setup()
    if (sync) t.queueSync(sync)
    if (parse) t.queueParse(parse)
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.workArea.begin).toHaveBeenCalledTimes(1)
    const dir = await t.workArea.begin.mock.results[0].value
    expect(t.workArea.end).toHaveBeenCalledTimes(1)
    expect(t.workArea.end).toHaveBeenCalledWith(dir)
    expect(t.parse.mock.calls[0][0].dir).toBe(dir)
    // Every outcome leaves the tray off "uploading".
    expect(t.statuses.at(-1)?.status).not.toBe('uploading')
  })

  it('cleans_up_when_the_parse_throws_with_status_warnings', async () => {
    const t = setup()
    t.queueParse(() => Promise.reject(new ParseTimeoutError()))
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1)).toMatchObject({
      status: 'warning',
      message: 'Reading the GRM file took too long and was stopped.'
    })

    t.disk.set(FILE, 'v2')
    t.queueParse({ ok: false, reason: 'format', field: 'rankIndex', addonVersion: 'R1.99600' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1).status).toBe('warning')
    expect(t.statuses.at(-1).message).toContain('rankIndex')
    expect(t.statuses.at(-1).message).toContain('R1.99600')

    t.disk.set(FILE, 'v3')
    t.queueParse({ ok: false, reason: 'error', message: 'Could not read the GRM file (SyntaxError)' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1)).toMatchObject({
      status: 'warning',
      message: 'Could not read the GRM file (SyntaxError). The app will try again on the next check.'
    })
    expect(t.runSync).not.toHaveBeenCalled()
    // A failed parse never showed "uploading".
    expect(kinds(t.statuses)).not.toContain('uploading')
  })

  it('shows_the_worker_message_only_in_its_sanitised_shape', async () => {
    const t = setup()
    t.queueParse({ ok: false, reason: 'error', message: 'Could not read C:/Users/Secretname/x.lua (Error)' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1).message).toBe('The GRM file could not be read. The app will try again on the next check.')
    for (const text of [...t.logLines(), JSON.stringify(t.statuses)]) expect(text).not.toContain('Secretname')
  })

  it('names_only_known_format_fields_and_strict_addon_versions', async () => {
    const t = setup()
    t.queueParse({ ok: false, reason: 'format', field: 'Secretname', addonVersion: 'R1 <Secretname>' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    const { message } = t.statuses.at(-1)
    expect(message).toContain('a field')
    expect(message).toContain('GRM version unknown')
    for (const text of [...t.logLines(), JSON.stringify(t.statuses)]) expect(text).not.toContain('Secretname')

    t.disk.set(FILE, 'v2')
    t.queueParse({ ok: false, reason: 'format', field: 'altGroups.members', addonVersion: 'R1.99521' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1).message).toContain('the field "altGroups.members" (GRM version R1.99521)')
  })

  it('keeps_the_format_field_allowlist_in_step_with_extract_roster', () => {
    const source = fs.readFileSync(new URL('../../../worker/features/grm/extractRoster.js', import.meta.url), 'utf8')
    const fields = new Set([...source.matchAll(/fail\('([^']+)'\)/g)].map((m) => m[1]))
    const settingsList = source.match(/SYNC_SETTINGS = \[([^\]]*)\]/)[1]
    for (const m of settingsList.matchAll(/'([^']+)'/g)) fields.add(m[1])
    expect(fields.size).toBeGreaterThan(15)
    for (const field of fields) expect(FORMAT_FIELDS.has(field), field).toBe(true)
  })

  it('does_not_remember_transient_failures', async () => {
    const t = setup()
    // Work area failure, then a worker that dies, then an unexpected runSync throw: each warns, and the
    // next check tries the same content again.
    t.workArea.begin.mockRejectedValueOnce(Object.assign(new Error('no space'), { code: 'ENOSPC' }))
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1).status).toBe('warning')
    expect(t.parse).not.toHaveBeenCalled()

    t.queueParse(() => Promise.reject(new Error('worker exited')))
    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)
    expect(t.statuses.at(-1).status).toBe('warning')

    t.queueSync(() => {
      throw new TypeError('boom')
    })
    await t.scheduler.tick()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.statuses.at(-1).status).toBe('warning')

    await t.scheduler.tick()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
    expect(t.workArea.end.mock.calls.length).toBe(t.workArea.begin.mock.calls.length - 1)
  })

  it('retries_a_worker_parse_error_on_the_next_tick', async () => {
    // R38: the worker's `error` also covers a readFile failure (EBUSY/EPERM while WoW holds the file),
    // so it is not remembered as refused content.
    const t = setup()
    t.queueParse({ ok: false, reason: 'error', message: 'Could not read the GRM file (Error)' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1).status).toBe('warning')

    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.grm().lastHashes[FILE]).toBe(h('v1'))
  })

  it('start_and_sync_now_clear_the_handled_memory', async () => {
    const t = setup()
    t.queueSync({ kind: 'rejected', status: 400 }, { kind: 'rejected', status: 400 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)

    await t.scheduler.syncNow()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)

    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)

    await t.scheduler.start()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(3)
  })

  it('sync_now_retries_every_queued_entry_at_once', async () => {
    const t = setup()
    const retry = { kind: 'retry', retryAfterSeconds: null }
    t.queueSync(retry, retry)
    await t.scheduler.fileChanged(FOREVER, FILE)
    await vi.advanceTimersByTimeAsync(MIN)
    await t.settle()
    // Attempt 2 failed too: the entry now waits 5 minutes.
    expect(t.grm().pending.forever).toMatchObject({ attempt: 2, dueAt: NOW + MIN + 5 * MIN })

    // Same hash: re-parsed in a new work area and synced now.
    await t.scheduler.syncNow()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(3)
    expect(t.parse.mock.calls[2][0].dir).toBe('/tmp/regrowth-desktop/attempt-3')
    expect(t.runSync.mock.calls[2][0].hash).toBe(h('v1'))
    expect(t.grm().pending.forever).toBeUndefined()
  })

  it('sync_now_supersedes_or_drops_a_queued_entry_and_keeps_the_cool_down', async () => {
    const pendingFor = (dueAt) => ({ forever: { fileHash: h('v1'), filePath: FILE, attempt: 3, dueAt } })

    // Changed file: a normal change.
    const changed = setup({ contents: { [FILE]: 'v2' }, grm: { pending: pendingFor(NOW + 30 * MIN) } })
    await changed.scheduler.syncNow()
    await changed.settle()
    expect(changed.runSync).toHaveBeenCalledTimes(1)
    expect(changed.runSync.mock.calls[0][0].hash).toBe(h('v2'))
    expect(changed.grm().pending.forever).toBeUndefined()

    // Missing file: dropped.
    const missing = setup({ contents: {}, grm: { pending: pendingFor(NOW + 30 * MIN) } })
    await missing.scheduler.syncNow()
    await missing.settle()
    expect(missing.parse).not.toHaveBeenCalled()
    expect(missing.grm().pending.forever).toBeUndefined()

    // Cool-down still defers.
    const cooling = setup({ grm: { pending: pendingFor(NOW + 30 * MIN), lastUploadAt: { forever: iso(NOW - MIN) } } })
    await cooling.scheduler.syncNow()
    await cooling.settle()
    expect(cooling.runSync).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(9 * MIN)
    await cooling.settle()
    expect(cooling.runSync).toHaveBeenCalledTimes(1)
    expect(cooling.runSync.mock.calls[0][0].hash).toBe(h('v1'))
  })

  it('ends_a_cool_down_from_a_future_last_upload_at_10_minutes_after_the_change', async () => {
    const t = setup({ grm: { lastUploadAt: { forever: iso(NOW + 2 * 60 * MIN) } } })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.parse).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5 * MIN)
    t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    await vi.advanceTimersByTimeAsync(5 * MIN - 1)
    await t.settle()
    expect(t.parse).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
  })

  it('writes_no_settings_after_stop_when_a_retry_hash_fails', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    let reject
    t.hashFile.mockImplementationOnce(() => new Promise((_resolve, r) => { reject = r }))
    await vi.advanceTimersByTimeAsync(MIN)
    expect(reject).toBeTypeOf('function')
    t.scheduler.stop()
    reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
    await t.settle()

    expect(t.grm().pending.forever).toMatchObject({ fileHash: h('v1'), attempt: 1 })
  })

  it('skips_a_queued_or_deferred_check_for_a_path_set_files_removed', async () => {
    const t = setup({ grm: { lastUploadAt: { forever: iso(NOW - MIN) } } })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.hashFile).toHaveBeenCalledTimes(1)
    t.scheduler.setFiles([])
    await vi.advanceTimersByTimeAsync(COOL_DOWN_MS)
    await t.settle()
    expect(t.parse).not.toHaveBeenCalled()
    expect(t.hashFile).toHaveBeenCalledTimes(1)

    // Queued but not started yet.
    const q = setup()
    const done = q.scheduler.fileChanged(FOREVER, FILE)
    q.scheduler.setFiles([])
    await done
    await q.settle()
    expect(q.hashFile).not.toHaveBeenCalled()
  })

  it('honours_retry_after_for_a_newer_file_of_the_version', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: 3600 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.grm().pending.forever.dueAt).toBe(NOW + 60 * MIN)

    await vi.advanceTimersByTimeAsync(2 * MIN)
    t.disk.set(FILE, 'v2')
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(58 * MIN - 1)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v2'))
    expect(t.grm().pending.forever).toBeUndefined()
  })

  it('sync_now_overrides_a_retry_after', async () => {
    const t = setup()
    t.queueSync({ kind: 'retry', retryAfterSeconds: 3600 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    t.disk.set(FILE, 'v2')
    await t.scheduler.syncNow()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v2'))
  })

  it('a_pending_entry_waits_for_set_files_and_is_dropped_when_superseded', async () => {
    const entry = { fileHash: h('v1'), filePath: FILE, attempt: 2, dueAt: NOW - 1000 }

    // Unknown at start(): it waits, then carries on once the file is known.
    const t = setup({ files: [], grm: { pending: { forever: entry } } })
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.start()
    await t.settle()
    expect(t.hashFile).not.toHaveBeenCalled()
    expect(t.grm().pending.forever).toEqual(entry)
    t.scheduler.setFiles([{ target: FOREVER, filePath: FILE }])
    await t.scheduler.tick()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.grm().pending.forever).toMatchObject({ attempt: 3 })

    // Another file is now this version's file: the entry is dropped and that file synced on its own.
    const other = 'C:/WoW/_classic_era_/WTF/Account/TWO/SavedVariables/Guild_Roster_Manager.lua'
    const s = setup({ contents: { [FILE]: 'v1', [other]: 'o1' }, files: [[FOREVER, other]], grm: { pending: { forever: entry } } })
    await s.scheduler.start()
    await s.settle()
    expect(s.grm().pending.forever).toBeUndefined()
    expect(s.runSync).toHaveBeenCalledTimes(1)
    expect(s.runSync.mock.calls[0][0].hash).toBe(h('o1'))
  })

  it('skips_a_file_without_regrowth_data_silently', async () => {
    const t = setup()
    t.queueParse({ ok: false, reason: 'no-guild' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.runSync).not.toHaveBeenCalled()
    // Silent: no status at all for the version, not even "uploading".
    expect(t.statuses.filter((s) => s.gameVersion === 'forever')).toEqual([])
    expect(t.onStatus).not.toHaveBeenCalled()

    // The same content is not parsed again on the next poll.
    await t.scheduler.tick()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)
  })

  it('sweeps_leftovers_on_start', async () => {
    const t = setup()
    const order = []
    t.workArea.sweep.mockImplementation(async () => order.push('sweep'))
    t.workArea.begin.mockImplementation(async () => {
      order.push('begin')
      return '/tmp/regrowth-desktop/attempt-1'
    })
    await t.scheduler.start()
    await t.settle()

    expect(t.workArea.sweep).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['sweep', 'begin'])
  })

  it('passes_include_bans_from_the_cached_ban_access', async () => {
    const cases = [
      [{}, true],
      [{ forever: { revision: 3, fingerprints: {}, banAccess: { create: false, update: false } } }, false],
      [{ forever: { revision: 3, fingerprints: {}, banAccess: { create: true, update: false } } }, true],
      [{ forever: { revision: 3, fingerprints: {}, banAccess: { create: false, update: true } } }, true]
    ]
    for (const [cache, includeBans] of cases) {
      const t = setup({ cache })
      await t.scheduler.fileChanged(FOREVER, FILE)
      await t.settle()
      expect(t.parse).toHaveBeenCalledWith({ filePath: FILE, target: FOREVER, includeBans, dir: expect.any(String) })
    }
  })

  it('queues_a_retry_after_three_conflicts', async () => {
    const t = setup()
    // runSync gives up after its three conflict attempts with a plain retry.
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.grm().pending.forever).toEqual({ fileHash: h('v1'), filePath: FILE, attempt: 1, dueAt: NOW + MIN })
    expect(t.grm().lastHashes[FILE]).toBeUndefined()
  })

  it('resumes_the_queue_after_restart', async () => {
    // First run: a retry is queued, then the app quits.
    const first = setup()
    first.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await first.scheduler.fileChanged(FOREVER, FILE)
    await first.settle()
    first.scheduler.stop()
    const savedFile = first.memFs.files.get(SETTINGS_PATH)
    expect(JSON.parse(savedFile).features.grm.pending.forever.attempt).toBe(1)

    // The PC sleeps past the due time; a new process loads the saved settings.
    vi.setSystemTime(NOW + 30 * MIN)
    const t = setup({ fsInit: { [SETTINGS_PATH]: savedFile } })
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.start()
    await t.settle()

    // Replayed once (not again by the start-up check of the same file), and the counter carried on.
    expect(t.parse).toHaveBeenCalledTimes(1)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.runSync.mock.calls[0][0].hash).toBe(h('v1'))
    expect(t.grm().pending.forever).toMatchObject({ attempt: 2, dueAt: NOW + 35 * MIN })

    // A not-yet-due entry waits for its time after a restart.
    t.scheduler.stop()
    const again = setup({ fsInit: { [SETTINGS_PATH]: t.memFs.files.get(SETTINGS_PATH) } })
    await again.scheduler.start()
    await again.settle()
    expect(again.runSync).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5 * MIN)
    await again.settle()
    expect(again.runSync).toHaveBeenCalledTimes(1)
    expect(again.grm().pending.forever).toBeUndefined()
  })

  // M4: every warning names its problem kind, so notifications can be de-duplicated by kind and version.
  it('names_the_problem_kind_on_every_warning', async () => {
    const t = setup()
    t.queueSync({ kind: 'clock-skew', seconds: -75 }, { kind: 'clock-skew', seconds: -76 })
    await t.scheduler.start()
    await t.settle()
    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
    await t.settle()
    const warnings = t.statuses.filter((s) => s.status === 'warning')
    expect(warnings.map((s) => s.message)).toHaveLength(2)
    expect(warnings[0].message).not.toBe(warnings[1].message)
    expect(warnings.map((s) => [s.problem, s.gameVersion])).toEqual([['clock-skew', 'forever'], ['clock-skew', 'forever']])

    const cases = [
      [{ sync: { kind: 'ranks-stale' } }, 'ranks-stale'],
      [{ sync: { kind: 'forbidden' } }, 'forbidden'],
      [{ sync: { kind: 'invalid', errors: {} } }, 'invalid'],
      [{ sync: { kind: 'rejected', status: 400 } }, 'rejected'],
      [{ sync: { kind: 'mystery' } }, 'unexpected'],
      [{ sync: () => Promise.reject(new Error('x')) }, 'unexpected'],
      [{ parse: () => Promise.reject(new ParseTimeoutError()) }, 'parse-timeout'],
      [{ parse: { ok: false, reason: 'format', field: 'rankIndex', addonVersion: 'R1.99600' } }, 'format'],
      [{ parse: { ok: false, reason: 'sync-disabled', setting: 'syncEnabled', addonVersion: 'R1.99600' } }, 'sync-disabled'],
      [{ parse: { ok: false, reason: 'error', message: 'Could not read the GRM file (SyntaxError)' } }, 'parse-error']
    ]
    for (const [{ sync, parse }, problem] of cases) {
      const c = setup()
      if (sync) c.queueSync(sync)
      if (parse) c.queueParse(parse)
      await c.scheduler.fileChanged(FOREVER, FILE)
      await c.settle()
      expect(c.statuses.at(-1), problem).toMatchObject({ status: 'warning', problem, gameVersion: 'forever' })
    }
  })

  it('logs_at_most_20_safe_validation_error_keys_and_never_their_messages', async () => {
    const t = setup()
    const errors = { 'rows.12.level': ['The level Secretvalue is too high.'], 'bans.3.reason': ['Secretreason'] }
    errors['rows.Player-1111-0A000001.name'] = ['keyed by a GUID'] // not a safe key: counted, not listed
    errors['rows.0.extra'] = ['x'.repeat(10)]
    for (let i = 0; i < 30; i++) errors[`members.${i}.class`] = ['Secret class message']
    t.queueSync({ kind: 'invalid', errors })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    const call = t.log.warn.mock.calls.find(([, meta]) => meta?.errorKeys)
    expect(call).toBeDefined()
    const [, meta] = call
    expect(meta.errorKeyCount).toBe(34)
    expect(meta.errorKeys).toHaveLength(20)
    expect(meta.errorKeys.slice(0, 2)).toEqual(['rows.12.level', 'bans.3.reason'])
    for (const key of meta.errorKeys) expect(key).toMatch(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/)
    const text = t.logLines().join('\n')
    for (const secret of ['Secretvalue', 'Secretreason', 'Secret class message', 'Player-1111', 'keyed by a GUID']) {
      expect(text).not.toContain(secret)
    }
  })

  it('warns_once_per_addon_version_on_422', async () => {
    const t = setup()
    const errors = { 'members.0.name': ['The name Secretname is too long.'] }
    t.queueSync({ kind: 'invalid', errors }, { kind: 'invalid', errors }, { kind: 'invalid', errors })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    expect(t.statuses.at(-1).status).toBe('warning')
    expect(t.statuses.at(-1).message).toContain('R1.99521')
    expect(t.grm().warnedAddonVersions).toEqual(['R1.99521'])

    t.disk.set(FILE, 'v2')
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(kinds(t.statuses).filter((k) => k === 'warning')).toHaveLength(1)
    expect(t.statuses.at(-1)).toMatchObject({ status: 'idle', gameVersion: 'forever' })
    expect(t.statuses.at(-1).message).toContain('R1.99521')

    t.disk.set(FILE, 'v3')
    t.queueParse({ ok: true, snapshot: snapOf('v3', { addonVersion: 'R1.99600' }), belowMinimumLevel: 0, repairedDates: 0 })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(kinds(t.statuses).filter((k) => k === 'warning')).toHaveLength(2)
    expect(t.grm().warnedAddonVersions).toEqual(['R1.99521', 'R1.99600'])

    for (const text of [...t.logLines(), ...t.statuses.map((s) => JSON.stringify(s)), t.savedJson()]) {
      expect(text).not.toContain('Secretname')
    }
    // M10: the log names the validation error keys, never their messages; statuses and settings name neither.
    for (const text of [...t.statuses.map((s) => JSON.stringify(s)), t.savedJson()]) expect(text).not.toContain('members.0.name')
    expect(t.log.warn).toHaveBeenCalledWith(expect.any(String), {
      gameVersion: 'forever',
      addonVersion: 'R1.99521',
      errorKeys: ['members.0.name'],
      errorKeyCount: 1
    })

    // The same refused content is not uploaded again on the next poll.
    await t.scheduler.tick()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(3)
  })

  it('does_not_retry_a_rejected_file', async () => {
    const t = setup()
    t.queueSync({ kind: 'rejected', status: 413 })
    await t.scheduler.start()
    await t.settle()
    expect(t.statuses.at(-1).status).toBe('warning')
    expect(t.statuses.at(-1).message).toContain('413')
    expect(t.grm().pending.forever).toBeUndefined()

    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(1)
  })

  it('stops_on_signed_out', async () => {
    const t = setup()
    t.queueSync({ kind: 'signed-out' })
    await t.scheduler.start()
    await t.settle()
    expect(t.statuses.at(-1).status).toBe('signed-out')

    t.disk.set(FILE, 'v2')
    await t.scheduler.fileChanged(FOREVER, FILE)
    await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)

    // After signing in again, index.js restarts the scheduler.
    await t.scheduler.start()
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(t.runSync.mock.calls[1][0].hash).toBe(h('v2'))
  })

  it('detects_missed_changes_on_the_15_minute_tick', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regrowth-tick-test-'))
    try {
      const file = path.join(dir, 'Guild_Roster_Manager.lua')
      fs.writeFileSync(file, 'GRM = { one }')
      const t = setup({ files: [[FOREVER, file]], contents: {} })
      t.hashFile.mockImplementation((p) => realHashFile(p, { createReadStream: fs.createReadStream }))
      t.parse.mockImplementation(async () => ({ ok: true, snapshot: snapOf('x'), belowMinimumLevel: 0, repairedDates: 0 }))
      await t.scheduler.start()
      await t.settle()
      expect(t.runSync).toHaveBeenCalledTimes(1)

      // Only the modified time changes: the hash is the same, so nothing is parsed.
      const later = new Date(NOW + 60 * MIN)
      fs.utimesSync(file, later, later)
      await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
      await t.settle()
      expect(t.parse).toHaveBeenCalledTimes(1)

      // The content changes with no watcher event: the next poll syncs it by its new hash.
      fs.writeFileSync(file, 'GRM = { two }')
      await vi.advanceTimersByTimeAsync(TICK_INTERVAL_MS)
      await t.settle()
      expect(t.parse).toHaveBeenCalledTimes(2)
      expect(t.runSync).toHaveBeenCalledTimes(2)
      expect(t.runSync.mock.calls[1][0].hash).not.toBe(t.runSync.mock.calls[0][0].hash)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('serialises_attempts_and_rechecks_a_change_that_arrives_mid_attempt', async () => {
    const t = setup({ contents: { [FILE]: 'v1', [FILE_B]: 'b1' }, files: [[FOREVER, FILE], [ANNIV, FILE_B]] })
    let inFlight = 0
    let maxInFlight = 0
    t.runSync.mockImplementation(async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await Promise.resolve()
      inFlight -= 1
      return { kind: 'duplicate', revision: 1 }
    })
    t.scheduler.fileChanged(FOREVER, FILE)
    t.scheduler.fileChanged(ANNIV, FILE_B)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
    expect(maxInFlight).toBe(1)
  })

  it('sync_now_clears_a_pause_and_rechecks_files_but_keeps_dedupe_and_cool_down', async () => {
    const t = setup()
    t.queueSync({ kind: 'committed', revision: 7, syncId: 'sync-1' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()

    // Unchanged hash: dedupe still applies.
    await t.scheduler.syncNow()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)

    // Changed within the cool-down: deferred, not run now.
    t.disk.set(FILE, 'v2')
    await t.scheduler.syncNow()
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(COOL_DOWN_MS)
    await t.settle()
    expect(t.parse).toHaveBeenCalledTimes(2)
  })

  it('stop_clears_every_timer_and_ignores_late_results', async () => {
    const t = setup()
    let release
    t.queueSync({ kind: 'retry', retryAfterSeconds: null })
    await t.scheduler.start()
    await t.settle()
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    t.disk.set(FILE, 'v2')
    t.queueSync(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ kind: 'committed', revision: 9, syncId: 'sync-late' })
        })
    )
    t.scheduler.syncNow()
    await vi.advanceTimersByTimeAsync(0)
    const before = t.statuses.length
    t.scheduler.stop()
    expect(vi.getTimerCount()).toBe(0)

    release()
    await t.settle()
    expect(t.workArea.end).toHaveBeenCalledTimes(t.workArea.begin.mock.calls.length)
    expect(t.statuses.length).toBe(before)
    expect(t.grm().lastHashes[FILE]).toBeUndefined()

    await vi.advanceTimersByTimeAsync(2 * TICK_INTERVAL_MS)
    await t.settle()
    expect(t.runSync).toHaveBeenCalledTimes(2)
  })
})

describe('confirm', () => {
  async function committed() {
    const t = setup()
    t.queueSync({ kind: 'committed', revision: 7, syncId: 'sync-9' })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    return t
  }

  it('sets_synced_only_for_the_last_commit', async () => {
    const t = await committed()
    const n = t.statuses.length
    t.scheduler.confirm({ syncId: 'other', revision: 7, outcome: 'committed', startedAt: iso(NOW) })
    expect(t.statuses.length).toBe(n)
    t.scheduler.confirm({ syncId: 'sync-9', revision: 7, outcome: 'committed', startedAt: iso(NOW) })
    expect(t.statuses.length).toBe(n + 1)
    expect(t.statuses.at(-1)).toMatchObject({
      status: 'synced', message: 'Synced', gameVersion: 'forever', at: iso(NOW), lastCommit: { syncId: 'sync-9' }
    })
  })

  it('ignores_a_late_confirmation_after_a_newer_status', async () => {
    const t = await committed()
    t.queueSync({ kind: 'ranks-stale' })
    t.disk.set(FILE, 'v2')
    vi.setSystemTime(NOW + COOL_DOWN_MS + MIN)
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(t.statuses.at(-1).status).toBe('warning')
    const n = t.statuses.length
    t.scheduler.confirm({ syncId: 'sync-9', revision: 7, outcome: 'committed', startedAt: iso(NOW) })
    expect(t.statuses.length).toBe(n)
  })

  it('ignores_a_confirmation_for_a_failed_outcome', async () => {
    const t = await committed()
    const n = t.statuses.length
    t.scheduler.confirm({ syncId: 'sync-9', revision: 7, outcome: 'Failed', startedAt: iso(NOW) })
    expect(t.statuses.length).toBe(n)
    expect(t.logLines().join('')).toContain('failed sync')
  })

  it('applies_a_confirmation_that_arrives_before_the_commit_settles', async () => {
    const t = setup()
    t.queueSync(() => {
      t.scheduler.confirm({ syncId: 'sync-9', revision: 7, outcome: 'committed', startedAt: iso(NOW) })
      return { kind: 'committed', revision: 7, syncId: 'sync-9' }
    })
    await t.scheduler.fileChanged(FOREVER, FILE)
    await t.settle()
    expect(kinds(t.statuses).slice(-2)).toEqual(['uploaded', 'synced'])
  })
})
