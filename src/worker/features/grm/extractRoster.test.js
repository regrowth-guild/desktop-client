import fs from 'node:fs'
import { describe, it, expect, beforeAll } from 'vitest'
import { parseTables } from '../../parseTables.js'
import { extractRoster, MIN_LEVEL } from './extractRoster.js'

const TABLES = ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save', 'GRM_Alts', 'GRM_AddonSettings_Save']
const FIXTURES = {
  forever: { guildKey: 'Regrowth', bankKey: 'Regrowth Bank', gameVersion: 'forever', suffix: '' },
  anniversary: {
    guildKey: 'Regrowth-Thunderstrike',
    bankKey: 'Regrowth Bank-Thunderstrike',
    gameVersion: 'anniversary',
    suffix: '-Thunderstrike',
  },
}
const ALLOWED = {
  member: ['guid', 'name', 'rankIndex', 'level', 'class', 'race', 'altGroup', 'history', 'epoch'],
  leaver: ['guid', 'name', 'rankIndex', 'level', 'class', 'race', 'history', 'epoch'],
  altGroup: ['id', 'main', 'members', 'epoch'],
  ban: ['guid', 'name', 'unbanned', 'bannedAt', 'bannedBy', 'reason', 'epoch'],
}

const sources = {}
const parsed = {}
const read = (flavour) => fs.readFileSync(new URL(`../../../../fixtures/${flavour}.lua`, import.meta.url), 'utf8')

beforeAll(() => {
  for (const flavour of Object.keys(FIXTURES)) {
    sources[flavour] = read(flavour)
    parsed[flavour] = parseTables(sources[flavour], TABLES)
  }
})

/** Deep copy that keeps null prototypes, so each test can change its own tables. */
function clone(v) {
  if (Array.isArray(v)) return v.map(clone)
  if (v && typeof v === 'object') {
    const out = Object.create(null)
    for (const k of Object.keys(v)) out[k] = clone(v[k])
    return out
  }
  return v
}

/** A fresh copy of a fixture's tables plus shortcuts into the configured guild. */
function load(flavour = 'forever') {
  const fx = FIXTURES[flavour]
  const tables = clone(parsed[flavour])
  const g = fx.guildKey
  return {
    fx,
    tables,
    guild: tables.GRM_GuildMemberHistory_Save[g],
    leaversTable: tables.GRM_PlayersThatLeftHistory_Save[g],
    alts: tables.GRM_Alts[g],
    settings: tables.GRM_AddonSettings_Save,
    run: (opts = {}) => extractRoster(tables, { guildKey: g, gameVersion: fx.gameVersion, ...opts }),
  }
}

/** Role name in the fixture's style: Forever keeps two words, Anniversary takes the surname plus the realm. */
const role = (flavour, fullName) =>
  flavour === 'forever' ? fullName : `${fullName.split(' ').at(-1)}${FIXTURES[flavour].suffix}`

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const records = (table) => Object.values(table).filter(isRecord)
const findRecord = (table, name) => records(table).find((r) => r.name === name)
const iso = (epoch) => new Date(epoch * 1000).toISOString().replace('.000Z', 'Z')
const trustedJoinEpochs = (r) => r.joinDateHist.filter((e) => e[5] === true).map((e) => e[4])
const trustedRankEpochs = (r) => r.rankHist.filter((e) => e[6] === true && typeof e[4] === 'string').map((e) => e[5])

/** Every key at any depth of a value. */
function deepKeys(v, out = []) {
  if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out))
  else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) {
      out.push(k)
      deepKeys(v[k], out)
    }
  }
  return out
}

/** The group holding a named character in GRM_Alts. */
function groupOf(alts, name) {
  return Object.entries(alts).find(([, grp]) => Object.keys(grp).some((k) => /^\d+$/.test(k) && grp[k].name === name))
}
const groupNames = (grp) =>
  Object.keys(grp)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => a - b)
    .map((k) => grp[k].name)

describe('extractRoster', () => {
  it('exports_the_minimum_level', () => {
    expect(MIN_LEVEL).toBe(10)
  })

  it('stringifies_numeric_alt_group_ids', () => {
    const { tables, guild, fx, run } = load()
    const gus = findRecord(guild, 'Gus Bigsby')
    gus.altGroup = 16
    // A GRM_Alts guild table keyed [1], [2] parses as a list.
    const [first, second] = Object.values(tables.GRM_Alts[fx.guildKey])
    tables.GRM_Alts[fx.guildKey] = [first, second]
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.snapshot.members.find((m) => m.name === 'Gus Bigsby').altGroup).toBe('16')
    expect(r.snapshot.altGroups.map((a) => a.id)).toEqual(['1', '2'])
  })

  it('refuses_a_snapshot_without_an_addon_version', () => {
    const { settings, run } = load()
    delete settings.VERSION
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'addonVersion', addonVersion: null })
  })

  it('extracts_the_forever_roster', () => {
    const { run } = load()
    const r = run()
    expect(r.ok).toBe(true)
    const { snapshot } = r
    expect(snapshot.gameVersion).toBe('forever')
    expect(snapshot.guildKey).toBe('Regrowth')
    // 141 members less the level-9 member; 16 leavers less the level-9 leaver and the older Rhys Rejoin.
    expect(snapshot.members).toHaveLength(140)
    expect(snapshot.leavers).toHaveLength(14)
    const gm = snapshot.members.find((m) => m.name === 'Rowan Greatoak')
    expect(gm.rankIndex).toBe(0)
    expect(snapshot.members.find((m) => m.name === 'Pell Bakewell')).toBeDefined()
    expect(snapshot.altGroups).toHaveLength(99)
    expect(snapshot.altGroups.filter((a) => typeof a.main === 'string').length).toBeGreaterThan(90)
    expect(r.belowMinimumLevel).toBe(2)
  })

  it('extracts_the_anniversary_roster_with_realm_suffixes', () => {
    const { run } = load('anniversary')
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.snapshot.guildKey).toBe('Regrowth-Thunderstrike')
    expect(r.snapshot.members).toHaveLength(49)
    expect(r.snapshot.leavers).toHaveLength(98)
    for (const row of [...r.snapshot.members, ...r.snapshot.leavers]) expect(row.name).toMatch(/-Thunderstrike$/)
    expect(r.snapshot.members.find((m) => m.name === 'Liané-Thunderstrike')).toBeDefined()
  })

  it('returns_no_guild_for_an_unknown_key', () => {
    const { tables } = load()
    expect(extractRoster(tables, { guildKey: 'Nowhere', gameVersion: 'forever' })).toEqual({ ok: false, reason: 'no-guild' })
    expect(extractRoster({}, { guildKey: 'Regrowth', gameVersion: 'forever' })).toEqual({ ok: false, reason: 'no-guild' })
  })

  it('reports_a_missing_field_with_the_addon_version', () => {
    const { guild, run } = load()
    delete findRecord(guild, 'Gus Bigsby').GUID
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'guid', addonVersion: 'R1.99521' })
  })

  it('extracts_bans_with_the_banner_and_reason', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { leaversTable, run } = load(flavour)
      const rec = findRecord(leaversTable, role(flavour, 'Basil Exilio'))
      const [, epoch, , banner] = rec.bannedInfo
      const ban = run().snapshot.bans.find((b) => b.guid === rec.GUID)
      expect(ban).toEqual({
        guid: rec.GUID,
        name: rec.name,
        unbanned: false,
        bannedAt: iso(epoch),
        bannedBy: banner,
        reason: 'Placeholder ban reason',
        epoch,
      })
    }
  })

  it('extracts_an_unbanned_player_as_an_unbanned_ban_row', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { leaversTable, run } = load(flavour)
      const rec = findRecord(leaversTable, role(flavour, 'Una Pardonne'))
      const ban = run().snapshot.bans.find((b) => b.guid === rec.GUID)
      expect(ban).toEqual({
        guid: rec.GUID,
        name: rec.name,
        unbanned: true,
        bannedAt: iso(rec.bannedInfo[1]),
        bannedBy: role(flavour, 'Rowan Greatoak'),
        reason: null,
        epoch: rec.bannedInfo[1],
      })
    }
  })

  it('omits_players_never_banned_from_bans', () => {
    const { guild, run } = load()
    const { bans } = run().snapshot
    // Forever: Basil Exilio, Una Pardonne and the level-9 Wren Littleby.
    expect(bans.map((b) => b.name).sort()).toEqual(['Basil Exilio', 'Una Pardonne', 'Wren Littleby'])
    expect(bans.find((b) => b.guid === findRecord(guild, 'Gus Bigsby').GUID)).toBeUndefined()
  })

  it('adds_epoch_to_every_row', () => {
    const { guild, alts, leaversTable, run } = load()
    const { snapshot } = run()
    for (const row of [...snapshot.members, ...snapshot.leavers, ...snapshot.altGroups, ...snapshot.bans]) {
      expect(Number.isInteger(row.epoch)).toBe(true)
      expect(row.epoch).toBeGreaterThanOrEqual(0)
    }
    const gus = findRecord(guild, 'Gus Bigsby')
    expect(snapshot.members.find((m) => m.guid === gus.GUID).epoch).toBe(
      Math.max(...trustedJoinEpochs(gus), ...trustedRankEpochs(gus)),
    )
    const leo = findRecord(leaversTable, 'Leo Lateleave')
    expect(snapshot.leavers.find((l) => l.guid === leo.GUID).epoch).toBe(
      Math.max(...trustedJoinEpochs(leo), ...trustedRankEpochs(leo)),
    )
    expect(snapshot.altGroups.find((a) => a.id === '3').epoch).toBe(alts['3'].timeModified)
    const basil = findRecord(leaversTable, 'Basil Exilio')
    expect(snapshot.bans.find((b) => b.guid === basil.GUID).epoch).toBe(basil.bannedInfo[1])
  })

  it('sends_only_trusted_history_events', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { guild, run } = load(flavour)
      const rec = findRecord(guild, role(flavour, 'Ida Unsure'))
      expect(rec.joinDateHist[0][5]).toBe(false)
      const row = run().snapshot.members.find((m) => m.guid === rec.GUID)
      const trusted = rec.joinDateHist.filter((e) => e[5] === true)
      expect(row.history).toHaveLength(trusted.length)
      expect(row.epoch).toBe(Math.max(...trustedJoinEpochs(rec), ...trustedRankEpochs(rec)))
      expect(row.epoch).toBeLessThan(rec.joinDateHist[0][4])
    }
  })

  it('still_sends_a_row_with_no_trusted_dates_with_epoch_0', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { guild, run } = load(flavour)
      const rec = findRecord(guild, role(flavour, 'Nell Noproof'))
      const row = run().snapshot.members.find((m) => m.guid === rec.GUID)
      expect(row.history).toEqual([])
      expect(row.epoch).toBe(0)
    }
  })

  it('drops_a_malformed_history_entry_without_refusing_the_file', () => {
    const { guild, run } = load()
    const before = run().snapshot.members.find((m) => m.name === 'Gus Bigsby')
    findRecord(guild, 'Gus Bigsby').joinDateHist.unshift(['x', 1], [1, 1, 2026, 20260101, 5, true, 1])
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.snapshot.members.find((m) => m.name === 'Gus Bigsby')).toEqual(before)
    // The fixture's malformed ValidateAllDates rank entry does not refuse the file either.
    expect(r.snapshot.members.find((m) => m.name === 'Mabel Skewslot')).toBeDefined()
  })

  it('sends_a_repaired_date_from_a_real_sample_entry', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { guild, run } = load(flavour)
      const rec = findRecord(guild, role(flavour, 'Imogen Aprilday'))
      const r = run()
      expect(r.ok).toBe(true)
      const row = r.snapshot.members.find((m) => m.guid === rec.GUID)
      expect(row.history[0]).toEqual({ type: 'joined', date: '2026-04-30' })
      // The rank entry dated 20260231 holds the record's largest trusted epoch.
      expect(rec.rankHist[0][4]).toBe('20260231')
      expect(row.epoch).toBe(rec.rankHist[0][5])
      expect(r.repairedDates).toBeGreaterThanOrEqual(1)
    }
  })

  it('sends_the_standard_date_for_a_leave_entry', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { leaversTable, run } = load(flavour)
      const rec = findRecord(leaversTable, role(flavour, 'Leo Lateleave'))
      const leave = rec.joinDateHist.find((e) => e[6] === 2 && e[5] === true)
      const std = leave[3]
      expect(`${leave[2]}${String(leave[1]).padStart(2, '0')}${String(leave[0]).padStart(2, '0')}`).not.toBe(std)
      const row = run().snapshot.leavers.find((l) => l.guid === rec.GUID)
      expect(row.history).toContainEqual({ type: 'left', date: `${std.slice(0, 4)}-${std.slice(4, 6)}-${std.slice(6)}` })
    }
  })

  it('skips_the_guild_keys_that_are_not_members', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { guild, run } = load(flavour)
      for (const k of ['ranks', 'grmNumRanks', 'grmName', 'grmCreationDate', 'grmClubID']) expect(guild[k]).toBeDefined()
      const r = run()
      expect(r.ok).toBe(true)
      const memberRecords = records(guild).length
      expect(r.snapshot.members.length).toBe(memberRecords - 1)
      const json = JSON.stringify(r.snapshot.members)
      expect(json).not.toContain('1-01-2020')
      expect(json).not.toContain('900000001')
    }
  })

  it('reads_the_ranks_string_in_order', () => {
    const { guild, run } = load()
    const { ranks } = run().snapshot
    expect(ranks).toHaveLength(10)
    expect(ranks.filter((n) => n === 'Officer')).toHaveLength(3)
    expect(ranks).toEqual(guild.ranks.split('||'))
  })

  it('leaves_out_a_stale_rank_list', () => {
    const { guild, run } = load()
    guild.grmNumRanks = 9
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.snapshot.ranks).toBeNull()
    expect(r.snapshot.members).toHaveLength(140)
    expect(r.snapshot.leavers).toHaveLength(14)
    expect(r.snapshot.altGroups).toHaveLength(99)
    expect(r.snapshot.bans).toHaveLength(3)
  })

  it('refuses_a_malformed_rank_count_as_a_format_problem', () => {
    for (const bad of ['10', 11, 0, 9.5, undefined]) {
      const { guild, run } = load()
      if (bad === undefined) delete guild.grmNumRanks
      else guild.grmNumRanks = bad
      expect(run()).toEqual({ ok: false, reason: 'format', field: 'grmNumRanks', addonVersion: 'R1.99521' })
    }
  })

  it('refuses_a_ranks_value_that_is_not_a_string_or_has_an_over_long_name', () => {
    const a = load()
    delete a.guild.ranks
    expect(a.run()).toMatchObject({ ok: false, reason: 'format', field: 'ranks' })
    const b = load()
    b.guild.ranks = b.guild.ranks.replace('Inactive', 'x'.repeat(51))
    expect(b.run()).toMatchObject({ ok: false, reason: 'format', field: 'ranks' })
  })

  it('rows_carry_no_trusted_flag', () => {
    const { snapshot } = load('anniversary').run()
    const keys = deepKeys(snapshot)
    expect(keys).not.toContain('trusted')
    expect(keys).not.toContain('verified')
    for (const row of [...snapshot.members, ...snapshot.leavers]) {
      for (const e of row.history) expect(Object.keys(e)).toEqual(['type', 'date'])
    }
  })

  it('never_puts_a_capture_time_or_modified_time_in_the_snapshot', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { snapshot } = load(flavour).run()
      for (const k of deepKeys(snapshot)) {
        expect(['capturedAt', 'evidence', 'epochDate']).not.toContain(k)
        expect(k).not.toMatch(/mtime|modified/i)
      }
      expect(Object.keys(snapshot).sort()).toEqual(
        ['addonVersion', 'altGroups', 'bans', 'gameVersion', 'guildKey', 'leavers', 'members', 'ranks'].sort(),
      )
    }
  })

  it('holds_exactly_the_allowed_keys_on_every_row', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { snapshot } = load(flavour).run()
      for (const row of snapshot.members) expect(Object.keys(row)).toEqual(ALLOWED.member)
      for (const row of snapshot.leavers) expect(Object.keys(row)).toEqual(ALLOWED.leaver)
      for (const row of snapshot.altGroups) expect(Object.keys(row)).toEqual(ALLOWED.altGroup)
      for (const row of snapshot.bans) expect(Object.keys(row)).toEqual(ALLOWED.ban)
      expect(snapshot.bans.length).toBeGreaterThan(0)
    }
  })

  it('builds_rows_that_pass_plan_2_validation', () => {
    const GUID = /^Player-\d+-[0-9A-F]+$/
    const len = (s) => [...s].length
    for (const flavour of Object.keys(FIXTURES)) {
      const { snapshot } = load(flavour).run()
      for (const row of [...snapshot.members, ...snapshot.leavers]) {
        expect(row.guid).toMatch(GUID)
        expect(len(row.guid)).toBeLessThanOrEqual(40)
        expect(len(row.name)).toBeGreaterThan(0)
        expect(len(row.name)).toBeLessThanOrEqual(64)
        expect(row.rankIndex).toBeGreaterThanOrEqual(0)
        expect(row.rankIndex).toBeLessThanOrEqual(9)
        expect(row.level).toBeGreaterThanOrEqual(10)
        expect(row.level).toBeLessThanOrEqual(80)
        expect(row.history.length).toBeLessThanOrEqual(20)
        for (const e of row.history) expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      }
      for (const row of snapshot.members) expect(row.altGroup === null || typeof row.altGroup === 'string').toBe(true)
      for (const row of snapshot.altGroups) for (const g of row.members) expect(g).toMatch(GUID)
      for (const row of snapshot.bans) {
        expect(row.bannedAt === null || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(row.bannedAt)).toBe(true)
      }
      const guids = (rows) => rows.map((r) => r.guid)
      expect(new Set(guids(snapshot.members)).size).toBe(snapshot.members.length)
      expect(new Set(guids(snapshot.leavers)).size).toBe(snapshot.leavers.length)
      expect(new Set(guids(snapshot.bans)).size).toBe(snapshot.bans.length)
    }
  })

  it('extracts_only_the_configured_guild_from_a_multi_guild_file', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { tables, fx, run } = load(flavour)
      const bankMembers = records(tables.GRM_GuildMemberHistory_Save[fx.bankKey])
      const bankLeavers = records(tables.GRM_PlayersThatLeftHistory_Save[fx.bankKey])
      expect(bankMembers.length).toBeGreaterThan(0)
      expect(bankLeavers.length).toBeGreaterThan(0)
      expect(Object.keys(tables.GRM_Alts[fx.bankKey]).length).toBeGreaterThan(0)
      const json = JSON.stringify(run().snapshot)
      for (const rec of [...bankMembers, ...bankLeavers]) {
        expect(json).not.toContain(rec.GUID)
        expect(json).not.toContain(rec.name)
      }
      expect(json).not.toContain('Hoard')
      expect(json).not.toContain(fx.bankKey)
    }
  })

  it('refuses_a_malformed_guid_as_a_format_problem', () => {
    for (const bad of ['Player-6939-0a000001', 'Player-6939-', 'Creature-1-0A', `Player-1-${'A'.repeat(40)}`, 42]) {
      const { guild, run } = load()
      findRecord(guild, 'Gus Bigsby').GUID = bad
      expect(run()).toEqual({ ok: false, reason: 'format', field: 'guid', addonVersion: 'R1.99521' })
    }
  })

  it('refuses_an_over_long_name_as_a_format_problem', () => {
    const { guild, run } = load()
    findRecord(guild, 'Gus Bigsby').name = 'x'.repeat(65)
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'name', addonVersion: 'R1.99521' })
    // 64 characters, counted as characters and not UTF-16 units, are allowed.
    const ok = load()
    findRecord(ok.guild, 'Gus Bigsby').name = '😀'.repeat(64)
    expect(ok.run().ok).toBe(true)
  })

  it('refuses_a_ban_reason_over_75_characters_as_a_format_problem', () => {
    const { leaversTable, run } = load()
    findRecord(leaversTable, 'Basil Exilio').reasonBanned = 'r'.repeat(76)
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'reason', addonVersion: 'R1.99521' })
    const ok = load()
    findRecord(ok.leaversTable, 'Basil Exilio').reasonBanned = 'é'.repeat(75)
    const r = ok.run()
    expect(r.ok).toBe(true)
    expect(r.snapshot.bans.find((b) => b.name === 'Basil Exilio').reason).toBe('é'.repeat(75))
  })

  it('ignores_prototype_keys', () => {
    const fx = FIXTURES.forever
    const gameVersion = fx.gameVersion
    const baseline = load().run()
    const hostile = sources.forever
      .replace(
        'GRM_GuildMemberHistory_Save = {\n["Regrowth"] = {\n',
        'GRM_GuildMemberHistory_Save = {\n["__proto__"] = { ["polluted"] = true },\n["Regrowth"] = {\n' +
          '["__proto__"] = "polluted",\n["constructor"] = 1,\n["prototype"] = false,\n',
      )
      .replace(
        '["name"] = "Gus Bigsby",\n',
        '["name"] = "Gus Bigsby",\n["__proto__"] = { ["polluted"] = true },\n["constructor"] = { ["prototype"] = { ["polluted"] = true } },\n',
      )
      .replace(
        'GRM_AddonSettings_Save = {\n',
        'GRM_AddonSettings_Save = {\n["__proto__"] = { ["polluted"] = true },\n["constructor"] = { ["prototype"] = { ["polluted"] = true } },\n',
      )
      .replace('GRM_Alts = {\n["Regrowth"] = {\n', 'GRM_Alts = {\n["Regrowth"] = {\n["__proto__"] = "polluted",\n["constructor"] = 2,\n')
    expect(hostile.match(/polluted/g).length).toBe(7)
    const tables = parseTables(hostile, TABLES)
    const r = extractRoster(tables, { guildKey: fx.guildKey, gameVersion })
    expect(Object.prototype.polluted).toBeUndefined()
    expect({}.polluted).toBeUndefined()
    expect(Object.getPrototypeOf({})).toBe(Object.prototype)
    expect(r).toEqual(baseline)
    expect(JSON.stringify(r)).not.toContain('polluted')
    // Prototype names as the guild key are plain data too: `constructor` is not
    // inherited, and the file's `__proto__` table is read like any other guild.
    expect(extractRoster(tables, { guildKey: 'constructor', gameVersion })).toEqual({ ok: false, reason: 'no-guild' })
    expect(extractRoster(tables, { guildKey: '__proto__', gameVersion })).toEqual({
      ok: false,
      reason: 'format',
      field: 'syncEnabled',
      addonVersion: 'R1.99521',
    })
    expect(Object.prototype.polluted).toBeUndefined()
  })

  it('reads_the_addon_version_from_the_settings_table', () => {
    const a = load()
    expect(a.run().snapshot.addonVersion).toBe('R1.99521')
    const b = load()
    b.settings.VERSION = 'R2.00001'
    expect(b.run().snapshot.addonVersion).toBe('R2.00001')
    const c = load()
    c.settings.VERSION = ''
    expect(c.run()).toEqual({ ok: false, reason: 'format', field: 'addonVersion', addonVersion: null })
  })

  it('refuses_when_sync_is_disabled', () => {
    const a = load()
    a.settings.Regrowth.syncEnabled = false
    expect(a.run()).toEqual({ ok: false, reason: 'sync-disabled', setting: 'syncEnabled', addonVersion: 'R1.99521' })
    const b = load()
    b.settings.Regrowth.syncBanList = false
    expect(b.run()).toEqual({ ok: false, reason: 'sync-disabled', setting: 'syncBanList', addonVersion: 'R1.99521' })
    const c = load()
    c.settings.Regrowth.syncEnabled = false
    c.settings.Regrowth.syncBanList = false
    expect(c.run()).toMatchObject({ reason: 'sync-disabled', setting: 'syncEnabled' })
    // Bans are not needed, but GRM's ban sync setting still refuses.
    const d = load()
    d.settings.Regrowth.syncBanList = false
    expect(d.run({ includeBans: false })).toMatchObject({ reason: 'sync-disabled', setting: 'syncBanList' })
  })

  it('reports_a_missing_sync_setting_as_a_format_problem', () => {
    const a = load()
    delete a.settings.Regrowth.syncEnabled
    expect(a.run()).toEqual({ ok: false, reason: 'format', field: 'syncEnabled', addonVersion: 'R1.99521' })
    const b = load()
    delete b.settings.Regrowth.syncBanList
    expect(b.run()).toEqual({ ok: false, reason: 'format', field: 'syncBanList', addonVersion: 'R1.99521' })
    const c = load()
    c.settings.Regrowth.syncBanList = 1
    expect(c.run()).toMatchObject({ reason: 'format', field: 'syncBanList' })
    const d = load()
    delete d.settings.Regrowth
    expect(d.run()).toMatchObject({ reason: 'format', field: 'syncEnabled' })
  })

  it('ignores_other_keys_in_the_settings_table', () => {
    const baseline = load().run()
    const { settings, run } = load()
    const other = Object.create(null)
    other.syncEnabled = false
    other.secret = 'SENTINEL-OTHER-KEY'
    settings['Somechar-Realm'] = other
    settings['Regrowth Bank'] = other
    settings.Regrowth.extra = 'SENTINEL-GUILD-SETTING'
    settings.someGlobal = 'SENTINEL-GLOBAL'
    const r = run()
    expect(r).toEqual(baseline)
    expect(JSON.stringify(r)).not.toContain('SENTINEL')
  })

  it('never_sends_last_online', () => {
    const { guild, leaversTable, run } = load()
    for (const rec of [...records(guild), ...records(leaversTable)]) {
      rec.lastOnline = 987654.25
      rec.lastOnlineTime = [9, 8, 7, 6]
    }
    const json = JSON.stringify(run().snapshot)
    expect(json).not.toContain('lastOnline')
    expect(json).not.toContain('987654')
  })

  it('drops_characters_below_level_10_silently', () => {
    const { guild, leaversTable, run } = load('anniversary')
    const lowMember = findRecord(guild, 'Wispling-Thunderstrike')
    const lowLeaver = findRecord(leaversTable, 'Lowly-Thunderstrike')
    expect(lowMember.level).toBe(9)
    expect(lowLeaver.level).toBe(1)
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.belowMinimumLevel).toBe(2)
    expect(r.snapshot.members.find((m) => m.guid === lowMember.GUID)).toBeUndefined()
    expect(r.snapshot.leavers.find((l) => l.guid === lowLeaver.GUID)).toBeUndefined()
    expect(r.snapshot.members.find((m) => m.name === 'Tenner-Thunderstrike').level).toBe(10)
    const json = JSON.stringify(r.snapshot)
    for (const s of ['Wispling', 'Lowly', lowMember.GUID, lowLeaver.GUID]) expect(json).not.toContain(s)
    expect(deepKeys(r.snapshot).some((k) => /below|dropped/i.test(k))).toBe(false)
  })

  it('drops_low_level_characters_from_alt_groups', () => {
    const { alts, guild, run } = load()
    const [id, grp] = groupOf(alts, 'Tilly Wispling')
    expect(groupNames(grp)).toHaveLength(2)
    const partner = groupNames(grp).find((n) => n !== 'Tilly Wispling')
    const r = run()
    expect(r.snapshot.altGroups.find((a) => a.id === id).members).toEqual([findRecord(guild, partner).GUID])

    // In memory: a level-9 character in a group of three or more loses only that member.
    const big = load()
    const [bigId, bigGroup] = Object.entries(big.alts).find(([, g]) => groupNames(g).length >= 3)
    const names = groupNames(bigGroup)
    const resolve = (n) => (findRecord(big.guild, n) ?? findRecord(big.leaversTable, n)).GUID
    const lowered = findRecord(big.guild, names[1]) ?? findRecord(big.leaversTable, names[1])
    lowered.level = 9
    const rb = big.run()
    expect(rb.belowMinimumLevel).toBe(3)
    expect(rb.snapshot.altGroups.find((a) => a.id === bigId).members).toEqual(
      names.filter((n) => n !== names[1]).map(resolve),
    )
  })

  it('nulls_the_main_when_it_was_dropped', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const { alts, run } = load(flavour)
      const lowName = role(flavour, 'Tilly Wispling')
      const [id, grp] = groupOf(alts, lowName)
      expect(grp.main).toBe(lowName)
      const row = run().snapshot.altGroups.find((a) => a.id === id)
      expect(row.main).toBeNull()
      expect(row.members).toHaveLength(1)
    }
  })

  it('keeps_the_main_name_of_a_kept_character', () => {
    const { alts, run } = load()
    const row = run().snapshot.altGroups.find((a) => a.id === '3')
    expect(row.main).toBe(alts['3'].main)
  })

  it('drops_a_low_level_leaver_before_validating_it', () => {
    const { leaversTable, run } = load('anniversary')
    const rec = findRecord(leaversTable, 'Lowly-Thunderstrike')
    expect(rec.rankIndex).toBe(99)
    expect(rec.race).toBe('')
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.belowMinimumLevel).toBe(2)
    expect(r.snapshot.leavers.find((l) => l.guid === rec.GUID)).toBeUndefined()
    // Even a dropped record with no GUID is never validated.
    const b = load('anniversary')
    delete findRecord(b.leaversTable, 'Lowly-Thunderstrike').GUID
    expect(b.run().ok).toBe(true)
  })

  it('still_refuses_a_bad_field_on_a_kept_record', () => {
    const { guild, run } = load()
    const gus = findRecord(guild, 'Gus Bigsby')
    gus.level = 20
    gus.rankIndex = 99
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'rankIndex', addonVersion: 'R1.99521' })
  })

  it('refuses_each_bad_field_of_a_kept_record_by_its_wire_key', () => {
    const cases = [
      ['level', (r) => (r.level = 81)],
      ['level', (r) => (r.level = 10.5)],
      ['level', (r) => (r.level = '20')],
      ['level', (r) => delete r.level],
      ['rankIndex', (r) => (r.rankIndex = -1)],
      ['rankIndex', (r) => (r.rankIndex = 1.5)],
      ['name', (r) => (r.name = '')],
      ['name', (r) => delete r.name],
      ['class', (r) => (r.class = '')],
      ['class', (r) => (r.class = 'C'.repeat(33))],
      ['race', (r) => (r.race = '')],
      ['race', (r) => (r.race = 7)],
      ['altGroup', (r) => (r.altGroup = 'g'.repeat(33))],
      ['altGroup', (r) => (r.altGroup = true)],
      ['altGroup', (r) => delete r.altGroup],
    ]
    for (const [field, change] of cases) {
      const { guild, run } = load()
      change(findRecord(guild, 'Gus Bigsby'))
      expect(run(), field).toEqual({ ok: false, reason: 'format', field, addonVersion: 'R1.99521' })
    }
    // A leaver's race counts too; its altGroup is never read.
    const l = load()
    const basil = findRecord(l.leaversTable, 'Basil Exilio')
    basil.race = ''
    expect(l.run()).toMatchObject({ reason: 'format', field: 'race' })
    const m = load()
    findRecord(m.leaversTable, 'Basil Exilio').altGroup = { not: 'read' }
    expect(m.run().ok).toBe(true)
  })

  it('sends_an_empty_alt_group_as_null', () => {
    const { guild, run } = load()
    const rec = findRecord(guild, 'Gus Bigsby')
    rec.altGroup = ''
    const row = run().snapshot.members.find((m) => m.guid === rec.GUID)
    expect(row.altGroup).toBeNull()
  })

  it('builds_only_the_newer_record_for_a_guid_in_both_lists', () => {
    for (const flavour of Object.keys(FIXTURES)) {
      const name = role(flavour, 'Rhys Rejoin')
      const a = load(flavour)
      const member = findRecord(a.guild, name)
      const leaver = findRecord(a.leaversTable, name)
      expect(member.GUID).toBe(leaver.GUID)
      const ra = a.run().snapshot
      expect(ra.members.filter((m) => m.guid === member.GUID)).toHaveLength(1)
      expect(ra.leavers.filter((l) => l.guid === member.GUID)).toHaveLength(0)

      // Reversed: the leaver's newest trusted entry is now the larger.
      const b = load(flavour)
      findRecord(b.leaversTable, name).joinDateHist.unshift([1, 1, 2027, '20270101', 1999999999, true, 2])
      const rb = b.run().snapshot
      expect(rb.members.filter((m) => m.guid === member.GUID)).toHaveLength(0)
      expect(rb.leavers.filter((l) => l.guid === member.GUID)).toHaveLength(1)

      // Equal epochs keep the member.
      const c = load(flavour)
      findRecord(c.guild, name).joinDateHist.unshift([1, 1, 2027, '20270101', 1999999999, true, 1])
      findRecord(c.leaversTable, name).joinDateHist.unshift([1, 1, 2027, '20270101', 1999999999, true, 2])
      const rc = c.run().snapshot
      expect(rc.members.filter((m) => m.guid === member.GUID)).toHaveLength(1)
      expect(rc.leavers.filter((l) => l.guid === member.GUID)).toHaveLength(0)
    }
  })

  it('never_validates_the_older_record_of_a_guid_in_both_lists', () => {
    const { leaversTable, run } = load()
    findRecord(leaversTable, 'Rhys Rejoin').rankIndex = 99
    expect(run().ok).toBe(true)
  })

  it('refuses_a_guid_repeated_within_one_list', () => {
    const { guild, run } = load()
    findRecord(guild, 'Gus Bigsby').GUID = findRecord(guild, 'Rowan Greatoak').GUID
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'guid', addonVersion: 'R1.99521' })
  })

  it('resolves_alt_group_names_to_guids_in_grm_order', () => {
    const { guild, leaversTable, alts, run } = load()
    const gus = findRecord(guild, 'Gus Bigsby')
    const leo = findRecord(leaversTable, 'Leo Lateleave')
    const basil = findRecord(leaversTable, 'Basil Exilio')
    // A leaver sharing a member's name resolves to the member.
    basil.name = 'Rowan Greatoak'
    const rowan = findRecord(guild, 'Rowan Greatoak')
    const entry = (name) => {
      const e = Object.create(null)
      e.name = name
      e.class = 'MAGE'
      return e
    }
    const grp = alts['3']
    grp['1'] = entry('Leo Lateleave')
    grp['2'] = entry('Nobody Known')
    grp['3'] = entry('Gus Bigsby')
    grp['4'] = entry('Rowan Greatoak')
    const r = run()
    expect(r.ok).toBe(true)
    expect(r.snapshot.altGroups.find((a) => a.id === '3').members).toEqual([leo.GUID, gus.GUID, rowan.GUID])
  })

  it('refuses_an_alt_group_over_50_members', () => {
    const { alts, run } = load()
    const grp = alts['3']
    for (let i = 1; i <= 51; i++) {
      const e = Object.create(null)
      e.name = 'Gus Bigsby'
      e.class = 'TROLL'
      grp[String(i)] = e
    }
    expect(run()).toEqual({ ok: false, reason: 'format', field: 'altGroups.members', addonVersion: 'R1.99521' })
  })

  it('refuses_a_bad_alt_group_field_by_name', () => {
    const a = load()
    a.alts['3'].timeModified = -1
    expect(a.run()).toMatchObject({ reason: 'format', field: 'altGroups.epoch' })
    const b = load()
    b.alts['3'].main = 'm'.repeat(65)
    expect(b.run()).toMatchObject({ reason: 'format', field: 'altGroups.main' })
    const c = load()
    c.alts['g'.repeat(33)] = c.alts['3']
    expect(c.run()).toMatchObject({ reason: 'format', field: 'altGroups.id' })
  })

  it('refuses_more_rows_than_plan_2_caps', () => {
    const a = load()
    const gus = findRecord(a.guild, 'Gus Bigsby')
    for (let i = 0; i < 1000; i++) {
      const copy = clone(gus)
      copy.GUID = `Player-1-${(0x10000 + i).toString(16).toUpperCase()}`
      a.guild[`Copy ${i}`] = copy
    }
    expect(a.run()).toMatchObject({ reason: 'format', field: 'members' })

    const b = load()
    const leo = findRecord(b.leaversTable, 'Leo Lateleave')
    for (let i = 0; i < 5000; i++) {
      const copy = clone(leo)
      copy.GUID = `Player-1-${(0x10000 + i).toString(16).toUpperCase()}`
      b.leaversTable[`Copy ${i}`] = copy
    }
    expect(b.run()).toMatchObject({ reason: 'format', field: 'leavers' })

    const c = load()
    for (let i = 0; i < 1000; i++) c.alts[`c${i}`] = clone(c.alts['3'])
    expect(c.run()).toMatchObject({ reason: 'format', field: 'altGroups' })
  })

  it('takes_the_name_from_the_record_not_the_table_key', () => {
    const { leaversTable, run } = load()
    expect(leaversTable['Kit Erstvane'].name).toBe('Kit Nuvane')
    const r = run()
    expect(r.snapshot.leavers.find((l) => l.guid === leaversTable['Kit Erstvane'].GUID).name).toBe('Kit Nuvane')
    expect(JSON.stringify(r.snapshot)).not.toContain('Erstvane')
  })

  it('keeps_bans_of_low_level_characters', () => {
    const { leaversTable, run } = load()
    const wren = findRecord(leaversTable, 'Wren Littleby')
    expect(wren.level).toBe(9)
    expect(wren.bannedInfo[0]).toBe(true)
    const r = run()
    expect(r.snapshot.leavers.find((l) => l.guid === wren.GUID)).toBeUndefined()
    expect(r.snapshot.bans.find((b) => b.guid === wren.GUID)).toMatchObject({
      name: 'Wren Littleby',
      unbanned: false,
      epoch: wren.bannedInfo[1],
    })
  })

  it('keeps_one_ban_row_per_guid', () => {
    // Both of Rhys Rejoin's records carry a ban: the larger ban epoch wins, the member on a tie.
    const setBan = (rec, epoch, reason) => {
      rec.bannedInfo = [true, epoch, false, 'Rowan Greatoak']
      rec.reasonBanned = reason
    }
    const a = load()
    setBan(findRecord(a.guild, 'Rhys Rejoin'), 100, 'member ban')
    setBan(findRecord(a.leaversTable, 'Rhys Rejoin'), 200, 'leaver ban')
    const bansA = a.run().snapshot.bans.filter((b) => b.name === 'Rhys Rejoin')
    expect(bansA.map((b) => b.reason)).toEqual(['leaver ban'])
    const b = load()
    setBan(findRecord(b.guild, 'Rhys Rejoin'), 200, 'member ban')
    setBan(findRecord(b.leaversTable, 'Rhys Rejoin'), 200, 'leaver ban')
    expect(b.run().snapshot.bans.filter((x) => x.name === 'Rhys Rejoin').map((x) => x.reason)).toEqual(['member ban'])
  })

  it('maps_ban_fields_to_null_when_empty', () => {
    const { leaversTable, run } = load()
    const basil = findRecord(leaversTable, 'Basil Exilio')
    basil.bannedInfo = [true, 0, false, '']
    basil.reasonBanned = ''
    expect(run().snapshot.bans.find((b) => b.guid === basil.GUID)).toMatchObject({
      bannedAt: null,
      bannedBy: null,
      reason: null,
      epoch: 0,
    })
  })

  it('refuses_malformed_ban_data_by_field', () => {
    const cases = [
      ['bannedBy', (r) => (r.bannedInfo[3] = 'b'.repeat(65))],
      ['bannedBy', (r) => (r.bannedInfo[3] = 5)],
      ['epoch', (r) => (r.bannedInfo[1] = -5)],
      ['epoch', (r) => (r.bannedInfo[1] = 1.5)],
      ['epoch', (r) => (r.bannedInfo[1] = 1e15)],
      ['reason', (r) => (r.reasonBanned = 5)],
      ['bannedInfo', (r) => (r.bannedInfo = 'banned')],
      ['bannedInfo', (r) => (r.bannedInfo[2] = 'yes')],
      ['guid', (r) => (r.GUID = 'bad')],
    ]
    for (const [field, change] of cases) {
      const { leaversTable, run } = load()
      change(findRecord(leaversTable, 'Wren Littleby'))
      expect(run(), field).toEqual({ ok: false, reason: 'format', field, addonVersion: 'R1.99521' })
    }
  })

  it('skips_bans_when_include_bans_is_false', () => {
    const { guild, leaversTable, run } = load()
    for (const rec of [...records(guild), ...records(leaversTable)]) {
      for (const key of ['bannedInfo', 'reasonBanned']) {
        Object.defineProperty(rec, key, {
          enumerable: true,
          get() {
            throw new Error(`read ${key}`)
          },
        })
      }
    }
    const r = run({ includeBans: false })
    expect(r.ok).toBe(true)
    expect(r.snapshot.bans).toEqual([])
    expect(r.snapshot.members).toHaveLength(140)
  })

  it('never_includes_excluded_fields', () => {
    const EXCLUDED = [
      'note',
      'officerNote',
      'customNote',
      'birthdayInfo',
      'nickInfo',
      'prof1',
      'prof2',
      'zone',
      'timeEnteredZone',
      'lastOnline',
      'lastOnlineTime',
      'lastOnlineHours',
      'trusted',
      'verified',
      'bannedInfo',
      'reasonBanned',
      'rankHist',
      'joinDateHist',
      'rankName',
      'faction',
    ]
    for (const flavour of Object.keys(FIXTURES)) {
      const fx = FIXTURES[flavour]
      const tables = parseTables(sources[flavour], [...TABLES, 'GRM_LogReport_Save'])
      expect(tables.GRM_LogReport_Save).toBeDefined()
      const r = extractRoster(tables, { guildKey: fx.guildKey, gameVersion: fx.gameVersion })
      expect(r.ok).toBe(true)
      const keys = deepKeys(r)
      for (const k of EXCLUDED) expect(keys).not.toContain(k)
      expect(keys).not.toContain('GRM_LogReport_Save')
      expect(JSON.stringify(r)).not.toContain('GRM_LogReport_Save')
    }
  })

  it('returns_counts_for_the_debug_line', () => {
    const r = load('anniversary').run()
    expect(Object.keys(r).sort()).toEqual(['belowMinimumLevel', 'ok', 'repairedDates', 'snapshot'])
    expect(Number.isInteger(r.repairedDates)).toBe(true)
    expect(r.repairedDates).toBeGreaterThanOrEqual(1)
  })
})
