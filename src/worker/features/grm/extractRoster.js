/**
 * extractRoster: builds the schema 2 rows for the configured guild from the
 * parsed GRM tables (spec § 5, § 11.1, § 12.5). Pure: it reads only the
 * fields named below, never logs, and returns counts for the caller's debug
 * line. The first sections record what Steps 1 and 7 confirmed; the last
 * ("Behaviour") records how the rows are built.
 *
 * Index notation: Lua positions are 1-based (`bannedInfo[1]`); after
 * `parseTables` the same item is at JS index 0 (`bannedInfo[0]`). Both are
 * given below as "Lua [n] / JS [n-1]".
 *
 * ## Ban shape (Step 1, checked 15 November 2026, read only)
 *
 * Confirmed in both real files (GRM R1.99521), matching spec § 4.3:
 * - Every member and leaver record has `bannedInfo`, a list of exactly four
 *   items in this order and of these types:
 *   `{banned: boolean, banEpoch: number, unbanned: boolean, bannedBy: string}`.
 * - The reason is a separate string field on the same record, `reasonBanned`.
 * - Anniversary: 3,486 records hold `bannedInfo` (618 members, 2,868 leavers);
 *   25 have `bannedInfo[1]` (JS [0]) `true`, all of them leavers, with a
 *   non-empty banner; none is unbanned. Forever: 157 records, none banned or
 *   unbanned.
 * - A never-banned record is `{false, 0, false, ""}` with `reasonBanned = ""`.
 * - GRM's unban shape (`Modules/GRM_GuildSync.lua`, about lines 2600 to 2620)
 *   is `{false, unbanEpoch, true, unbannedBy}` with `reasonBanned = ""`. Neither
 *   real file holds one; both fixtures hold a made one (leaver `Una Pardonne` /
 *   `Pardonne-Thunderstrike`), see `scripts/anonymiseFixtures.js`.
 *
 * ## Key paths (Step 7, from the anonymised `fixtures/forever.lua`, the same
 * in `fixtures/anniversary.lua`)
 *
 * Members: `GRM_GuildMemberHistory_Save[guildKey][<member key>]`, where only
 * table values are member records. The key is normally the player name, but
 * the row's name always comes from the record's `name` field.
 * - guid: `.GUID` (upper-case key), `Player-<digits>-<8 hex>`.
 * - name: `.name`. Forever two words (`Rowan Greatoak`), Anniversary
 *   `Name-Thunderstrike`.
 * - rankIndex: `.rankIndex`, 0-based (0 = Guild Master). `.rankName` is
 *   GRM's copy of the name and is not read.
 * - level: `.level`. class: `.class` (upper-case token such as `MAGE`).
 *   race: `.race` (internal token such as `Scourge`, `NightElf`).
 * - altGroup: `.altGroup`, a string group ID (digits), or "" for none.
 * - history: `.joinDateHist`, newest first; each entry
 *   `{day, month, year, "YYYYMMDD", epoch, trusted, type}`: epoch Lua [5] /
 *   JS [4], trusted Lua [6] / JS [5], type Lua [7] / JS [6] (1 joined, 2 left).
 * - rank history (epoch only): `.rankHist`, each entry
 *   `{rankName, day, month, year, "YYYYMMDD", epoch, trusted, type, [ninth]}`:
 *   "YYYYMMDD" Lua [5] / JS [4], epoch Lua [6] / JS [5], trusted Lua [7] /
 *   JS [6], type Lua [8] / JS [7] (1 rank change, 3 left).
 * - bans: `.bannedInfo` and `.reasonBanned` (above).
 * - Present but never read: `note`, `officerNote`, `customNote`,
 *   `birthdayInfo`, `nickInfo`, `prof1`, `prof2`, `zone`, `timeEnteredZone`,
 *   `lastOnline`, `lastOnlineTime`, `altsAtTimeOfLeaving`,
 *   `mainAtTimeOfLeaving`, `altGroupLeft`, `faction` and the other GRM flags.
 *
 * Leavers: `GRM_PlayersThatLeftHistory_Save[guildKey][<leaver key>]`, the same
 * fields (`altGroup` is present as "" and is not read). The key can differ from
 * `.name` (fixture leaver keyed `Kit Erstvane` holds `name = "Kit Nuvane"`).
 *
 * Guild keys in the member table that are not members (all non-table values):
 * - `GRM_GuildMemberHistory_Save[guildKey].ranks`: string, rank names joined
 *   with `||`, highest first (Forever: `Officer||Officer||Officer||Raider||…`,
 *   ten names).
 * - `GRM_GuildMemberHistory_Save[guildKey].grmNumRanks`: number (10 in both).
 * - `.grmName` (string), `.grmCreationDate` (string, `d-mm-yyyy` in the real
 *   files; the fixtures hold the placeholder `1-01-2020`) and
 *   `.grmClubID` (number): skipped, never kept.
 *
 * Alt groups: `GRM_Alts[guildKey][<group ID string>]`, a table holding
 * positional member entries `{name = "...", class = "..."}` at Lua [1..n],
 * then `birthdayInfo` (not read), `main` (a name) and `timeModified` (epoch).
 * After `parseTables` a group is an object whose member entries sit under the
 * keys "1".."n".
 *
 * Settings (read for these three values only):
 * - `GRM_AddonSettings_Save.VERSION`: string, `R1.99521` in both samples.
 * - `GRM_AddonSettings_Save[guildKey].syncEnabled`: boolean.
 * - `GRM_AddonSettings_Save[guildKey].syncBanList`: boolean.
 * The real table is also keyed by other character and guild names, and the
 * guild's own table holds 129 settings in all; the fixtures keep only these
 * three values.
 *
 * Log date-and-time lists (for `scanLogTimes`, never read here):
 * `GRM_LogReport_Save[guildKey]` is a list of entries, each a list whose
 * Lua [1] is a numeric type code. The date sits at a type-dependent position
 * as a direct child of the entry, bare `{day, month, year, hour, minute}` or
 * wrapped `{displayText, "YYYYMMDD", {day, month, year, hour, minute}}`:
 * - Forever fixture: type 1 at Lua [8] (bare; its one wrapped type 1 entry is
 *   the synthetic one the anonymiser appends, because the newest 200 real
 *   entries hold no wrapped date), type 3 at [7],
 *   type 4 at [6], type 8 at [6], type 10 at [11], type 19 at [7], type 22
 *   at [5].
 * - Anniversary fixture: type 16 at Lua [5] (its newest 200 entries are all
 *   type 16), plus the made entries: wrapped type 1 at [8] and hour-24 type 3
 *   at [7].
 * - The full real logs also hold type 2 at [8], type 5 at [6], type 7 at [6],
 *   type 11 at [5], type 14 at [5], type 15 at [9] and type 23 at [5]. Type
 *   10 entries also nest a wrapped or bare date deeper inside Lua [6]; only
 *   the direct child at [11] is the entry's date.
 *
 * ## Behaviour
 *
 * Checks run in this order, and the first problem found is the result:
 * 1. `GRM_GuildMemberHistory_Save[guildKey]` is not a table: `no-guild`.
 *    Every table is read under `[guildKey]` alone (spec § 5.1); keys are
 *    looked up as own properties only, so a key such as `__proto__` or
 *    `constructor` is plain data.
 * 2. `VERSION` missing or "": `format` `addonVersion`.
 * 3. `[guildKey].syncEnabled`, then `.syncBanList`, missing or not a boolean
 *    (the guild's settings table missing counts as both missing): `format`
 *    naming it. Then the first of the two that is `false`: `sync-disabled`.
 *    `syncBanList` refuses even with `includeBans` false (spec § 12.5).
 * 4. `ranks` not a string: `format` `ranks`; `grmNumRanks` not an integer
 *    from 1 to 10: `format` `grmNumRanks`. A stale list (`parseRanks` null)
 *    gives `snapshot.ranks: null`; a fresh one with a name over 50 characters
 *    gives `format` `ranks`.
 * 5. `GRM_PlayersThatLeftHistory_Save[guildKey]` or `GRM_Alts[guildKey]` not a
 *    table (an empty `{}` parses as a list and is fine): `format` `leavers` or
 *    `altGroups`. A missing table means GRM reshaped the file; treating it as
 *    empty would remove every leaver or group on the server.
 * 6. Records. Member records are the table values of the guild table other
 *    than the five non-member keys; leaver records are the table values of
 *    the leaver table. Per record, in this order (spec § 5.5, § 12.5):
 *    a. Corrections and the level filter: a numeric `level` below `MIN_LEVEL`
 *       drops the record (counted in `belowMinimumLevel`, its name noted for
 *       alt groups); otherwise `mapHistory(joinDateHist)` and
 *       `latestEpoch(joinDateHist, rankHist)` are computed.
 *    b. GUID in both lists, among the records the filter kept: the member is
 *       built unless a leaver of that GUID has a larger epoch; the leaver is
 *       built only if its epoch is larger than every member's of that GUID.
 *    c. Field validation of the built records only, so a dropped record is
 *       never validated.
 * 7. The caps, after building: `members` > 1000, `leavers` > 5000.
 * 8. Alt groups, in `GRM_Alts` key order, then the cap `altGroups` > 1000.
 * 9. Bans, when `includeBans` is true.
 *
 * Rows are built by picking plan 2's allowed keys explicitly, in plan 2's
 * wire order; no GRM record is spread or copied.
 *
 * Member and leaver rows: `guid` (`.GUID`), `name` (`.name`, never the table
 * key), `rankIndex`, `level`, `class`, `race`, `altGroup` (members only:
 * "" becomes null, a non-negative integer becomes its `String()`),
 * `history` (`mapHistory(...).events`) and `epoch` (`latestEpoch`). A GUID
 * repeated within one list (after the both-lists rule) is `format` `guid`,
 * plan 2's `distinct`.
 *
 * Alt-group rows: `id` (the `GRM_Alts` key; a list-shaped table gives
 * "1".."n"), `main` ("" becomes null; a name of a dropped character that no
 * built row also carries becomes null; any other name is kept as written),
 * `members` (the positional `{name, class}` entries in GRM order, each name
 * resolved to a GUID among the built members first, then the built leavers,
 * by the record's `name`; a name that resolves to neither is left out) and
 * `epoch` (`timeModified`). Groups are never dropped here for size; Task 6's
 * `diffRoster` decides that.
 *
 * Ban rows (spec § 11.1, rulings R22): every member and leaver record is
 * read, including records dropped by the level filter or the both-lists
 * rule. `bannedInfo` must be a list of at least four items whose Lua [1] /
 * JS [0] (banned) and Lua [3] / JS [2] (unbanned) are booleans. When either
 * is true the record gives a ban candidate. At most one row per GUID: the
 * candidate with the larger Lua [2] / JS [1] (ban epoch) wins, the member on
 * a tie (the first seen when both are of one kind); only the winner is
 * validated. `bannedAt` is the epoch as `YYYY-MM-DDTHH:MM:SSZ` (UTC), or
 * null when it is 0; `bannedBy` is Lua [4] / JS [3], null when ""; `reason`
 * is `reasonBanned`, null when "" or when unbanned (then it is not read).
 * With `includeBans` false neither `bannedInfo` nor `reasonBanned` is read
 * and `bans` is [].
 *
 * Validation follows plan 2's rules; lengths count characters (code points),
 * as Laravel's `max` does. A required string that is "" counts as missing
 * (ruling R23). Field names in `format` results:
 * - settings and guild: `addonVersion`, `syncEnabled`, `syncBanList`,
 *   `ranks`, `grmNumRanks`;
 * - lists and caps: `members` (over 1000 rows), `leavers` (over 5000 rows, or
 *   the guild's leaver table missing), `altGroups` (over 1000 groups, or the
 *   guild's `GRM_Alts` table missing);
 * - member and leaver rows: `guid` (string, at most 40, `^Player-\d+-[0-9A-F]+$`,
 *   distinct), `name` (1 to 64), `rankIndex` (integer 0 to 9), `level`
 *   (integer 10 to 80, or missing or not a number), `class` and `race`
 *   (1 to 32), `altGroup` (at most 32, null for "");
 * - alt-group rows: `altGroups.id` (1 to 32), `altGroups.main` (at most 64,
 *   or not a string), `altGroups.members` (over 50 GUIDs), `altGroups.epoch`
 *   (`timeModified` not an integer of at least 0);
 * - ban rows: `bannedInfo` (the GRM field, malformed as above; its banned
 *   flag has no wire key), `guid`, `name` (as for members), `epoch` (not an
 *   integer from 0 to 253402300799, the last second of year 9999), `bannedBy`
 *   (at most 64, or not a string), `reason` (at most 75, or not a string).
 *
 * Never read: `lastOnline`, `lastOnlineTime`, notes, `zone`,
 * `timeEnteredZone`, professions, `birthdayInfo`, `nickInfo`, `rankName`,
 * `faction`, `altGroupLeft`, leavers' `altGroup`, and every settings key but
 * the three above.
 */
import { mapHistory, latestEpoch } from './mapHistory.js'
import { parseRanks } from './grmQuirks.js'

/** Minimum character level (spec § 5.5, `RequiresMinimumCharacterLevel::MIN_LEVEL`). */
export const MIN_LEVEL = 10

const MAX_LEVEL = 80
const MAX_RANK_INDEX = 9
const MAX_RANKS = 10
const MAX_RANK_NAME = 50
const MAX_GROUP_MEMBERS = 50
const MAX_BAN_EPOCH = 253402300799
const CAPS = { members: 1000, leavers: 5000, altGroups: 1000 }
const GUID_PATTERN = /^Player-\d+-[0-9A-F]+$/
const POSITION_KEY = /^[1-9][0-9]*$/
const NON_MEMBER_KEYS = new Set(['ranks', 'grmNumRanks', 'grmName', 'grmCreationDate', 'grmClubID'])
const SYNC_SETTINGS = ['syncEnabled', 'syncBanList']

/** Thrown internally to stop at the first format problem; never leaves this module. */
class FormatProblem {
  constructor(field) {
    this.field = field
  }
}
const fail = (field) => {
  throw new FormatProblem(field)
}

const isTable = (v) => v !== null && typeof v === 'object'
const hasOwn = (t, k) => Object.prototype.hasOwnProperty.call(t, k)
/** An own named field of a keyed table; undefined for lists and anything else. */
const own = (t, k) => (isTable(t) && !Array.isArray(t) && hasOwn(t, k) ? t[k] : undefined)
/** `[key, value]` pairs of a table; a list's keys are "1".."n". */
const entriesOf = (t) => {
  if (Array.isArray(t)) return t.map((v, i) => [String(i + 1), v])
  return isTable(t) ? Object.keys(t).map((k) => [k, t[k]]) : []
}
const chars = (s) => [...s].length
const isString = (v, max) => typeof v === 'string' && v !== '' && chars(v) <= max
const isEpoch = (v) => Number.isInteger(v) && v >= 0
const isGuid = (v) => typeof v === 'string' && chars(v) <= 40 && GUID_PATTERN.test(v)

/**
 * @param {Record<string, unknown>} tables parseTables output for the three
 *   roster tables and GRM_AddonSettings_Save
 * @param {{guildKey: string, gameVersion: string, includeBans?: boolean}} options
 */
export function extractRoster(tables, { guildKey, gameVersion, includeBans = true }) {
  const guild = own(own(tables, 'GRM_GuildMemberHistory_Save'), guildKey)
  if (!isTable(guild)) return { ok: false, reason: 'no-guild' }
  const settings = own(tables, 'GRM_AddonSettings_Save')
  const version = own(settings, 'VERSION')
  const addonVersion = typeof version === 'string' && version !== '' ? version : null
  try {
    return build({ tables, guild, settings, guildKey, gameVersion, includeBans, addonVersion })
  } catch (e) {
    if (e instanceof FormatProblem) return { ok: false, reason: 'format', field: e.field, addonVersion }
    throw e
  }
}

function build({ tables, guild, settings, guildKey, gameVersion, includeBans, addonVersion }) {
  if (addonVersion === null) fail('addonVersion')

  const guildSettings = own(settings, guildKey)
  for (const setting of SYNC_SETTINGS) if (typeof own(guildSettings, setting) !== 'boolean') fail(setting)
  for (const setting of SYNC_SETTINGS) {
    if (own(guildSettings, setting) === false) return { ok: false, reason: 'sync-disabled', setting, addonVersion }
  }

  const ranks = readRanks(guild)

  const leaverTable = own(own(tables, 'GRM_PlayersThatLeftHistory_Save'), guildKey)
  if (!isTable(leaverTable)) fail('leavers')
  const altTable = own(own(tables, 'GRM_Alts'), guildKey)
  if (!isTable(altTable)) fail('altGroups')

  const all = []
  for (const [key, rec] of entriesOf(guild)) {
    if (!NON_MEMBER_KEYS.has(key) && isTable(rec)) all.push({ kind: 'member', rec })
  }
  for (const [, rec] of entriesOf(leaverTable)) if (isTable(rec)) all.push({ kind: 'leaver', rec })

  // a. Corrections and the minimum-level filter.
  let belowMinimumLevel = 0
  const droppedNames = new Set()
  const kept = []
  for (const c of all) {
    const level = own(c.rec, 'level')
    if (typeof level === 'number' && level < MIN_LEVEL) {
      belowMinimumLevel += 1
      const name = own(c.rec, 'name')
      if (typeof name === 'string') droppedNames.add(name)
      continue
    }
    const joinDateHist = own(c.rec, 'joinDateHist')
    kept.push({
      kind: c.kind,
      rec: c.rec,
      history: mapHistory(joinDateHist),
      epoch: latestEpoch(joinDateHist, own(c.rec, 'rankHist')),
    })
  }

  // b. A GUID in both lists: the larger epoch wins, the member on a tie.
  const largest = { member: new Map(), leaver: new Map() }
  for (const c of kept) {
    const guid = own(c.rec, 'GUID')
    if (typeof guid !== 'string') continue
    const seen = largest[c.kind]
    if (!seen.has(guid) || c.epoch > seen.get(guid)) seen.set(guid, c.epoch)
  }
  const wins = (c) => {
    const guid = own(c.rec, 'GUID')
    if (typeof guid !== 'string') return true
    if (c.kind === 'member') return !(largest.leaver.has(guid) && largest.leaver.get(guid) > c.epoch)
    return !(largest.member.has(guid) && largest.member.get(guid) >= c.epoch)
  }

  // c. Field validation of the built records only.
  const members = []
  const leavers = []
  const guids = { member: new Set(), leaver: new Set() }
  let repairedDates = 0
  for (const c of kept) {
    if (!wins(c)) continue
    const row = characterRow(c)
    if (guids[c.kind].has(row.guid)) fail('guid')
    guids[c.kind].add(row.guid)
    repairedDates += c.history.repaired
    ;(c.kind === 'member' ? members : leavers).push(row)
  }
  if (members.length > CAPS.members) fail('members')
  if (leavers.length > CAPS.leavers) fail('leavers')

  const altGroups = buildAltGroups(altTable, members, leavers, droppedNames)
  const bans = includeBans ? buildBans(all) : []

  return {
    ok: true,
    snapshot: { gameVersion, guildKey, addonVersion, ranks, members, leavers, altGroups, bans },
    belowMinimumLevel,
    repairedDates,
  }
}

/** The guild's rank names, or null when stale (spec § 4.3, § 5.6). */
function readRanks(guild) {
  const raw = own(guild, 'ranks')
  if (typeof raw !== 'string') fail('ranks')
  const count = own(guild, 'grmNumRanks')
  if (!Number.isInteger(count) || count < 1 || count > MAX_RANKS) fail('grmNumRanks')
  const ranks = parseRanks(raw, count)
  if (ranks && ranks.some((name) => chars(name) > MAX_RANK_NAME)) fail('ranks')
  return ranks
}

/** A validated member or leaver row, picked field by field. */
function characterRow({ kind, rec, history, epoch }) {
  const guid = own(rec, 'GUID')
  if (!isGuid(guid)) fail('guid')
  const name = own(rec, 'name')
  if (!isString(name, 64)) fail('name')
  const rankIndex = own(rec, 'rankIndex')
  if (!Number.isInteger(rankIndex) || rankIndex < 0 || rankIndex > MAX_RANK_INDEX) fail('rankIndex')
  const level = own(rec, 'level')
  if (!Number.isInteger(level) || level < MIN_LEVEL || level > MAX_LEVEL) fail('level')
  const cls = own(rec, 'class')
  if (!isString(cls, 32)) fail('class')
  const race = own(rec, 'race')
  if (!isString(race, 32)) fail('race')
  if (kind === 'leaver') return { guid, name, rankIndex, level, class: cls, race, history: history.events, epoch }
  const altGroup = altGroupOf(own(rec, 'altGroup'))
  return { guid, name, rankIndex, level, class: cls, race, altGroup, history: history.events, epoch }
}

/** A member's `altGroup`: "" is none, a number is a numeric group ID. */
function altGroupOf(value) {
  if (value === '') return null
  if (Number.isInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && chars(value) <= 32) return value
  return fail('altGroup')
}

function buildAltGroups(altTable, members, leavers, droppedNames) {
  const memberGuids = new Map()
  const leaverGuids = new Map()
  for (const row of members) if (!memberGuids.has(row.name)) memberGuids.set(row.name, row.guid)
  for (const row of leavers) if (!leaverGuids.has(row.name)) leaverGuids.set(row.name, row.guid)
  const builtNames = new Set([...memberGuids.keys(), ...leaverGuids.keys()])

  const groups = []
  for (const [id, grp] of entriesOf(altTable)) {
    if (!isTable(grp)) continue
    if (!isString(id, 32)) fail('altGroups.id')
    const epoch = own(grp, 'timeModified')
    if (!isEpoch(epoch)) fail('altGroups.epoch')

    const rawMain = own(grp, 'main')
    if (typeof rawMain !== 'string') fail('altGroups.main')
    let main = rawMain
    if (rawMain === '' || (droppedNames.has(rawMain) && !builtNames.has(rawMain))) main = null
    else if (chars(rawMain) > 64) fail('altGroups.main')

    const resolved = []
    const positions = entriesOf(grp)
      .filter(([k]) => POSITION_KEY.test(k))
      .sort(([a], [b]) => Number(a) - Number(b))
    for (const [, entry] of positions) {
      const name = own(entry, 'name')
      if (typeof name !== 'string') continue
      const guid = memberGuids.get(name) ?? leaverGuids.get(name)
      if (guid !== undefined) resolved.push(guid)
    }
    if (resolved.length > MAX_GROUP_MEMBERS) fail('altGroups.members')
    groups.push({ id, main, members: resolved, epoch })
  }
  if (groups.length > CAPS.altGroups) fail('altGroups')
  return groups
}

/** Ban rows, at most one per GUID (spec § 11.1, ruling R22). */
function buildBans(all) {
  const chosen = new Map()
  const unkeyed = []
  for (const { kind, rec } of all) {
    const info = own(rec, 'bannedInfo')
    if (!Array.isArray(info) || info.length < 4 || typeof info[0] !== 'boolean' || typeof info[2] !== 'boolean') {
      fail('bannedInfo')
    }
    if (!info[0] && !info[2]) continue
    const candidate = { kind, rec, info, epoch: typeof info[1] === 'number' ? info[1] : -1 }
    const guid = own(rec, 'GUID')
    if (typeof guid !== 'string') {
      unkeyed.push(candidate)
      continue
    }
    const current = chosen.get(guid)
    if (
      !current ||
      candidate.epoch > current.epoch ||
      (candidate.epoch === current.epoch && kind === 'member' && current.kind === 'leaver')
    ) {
      chosen.set(guid, candidate)
    }
  }
  // A record with no string GUID can never be a valid row: validating it refuses the file.
  return [...chosen.values(), ...unkeyed].map(banRow)
}

function banRow({ rec, info }) {
  const guid = own(rec, 'GUID')
  if (!isGuid(guid)) fail('guid')
  const name = own(rec, 'name')
  if (!isString(name, 64)) fail('name')
  const unbanned = info[2]
  const epoch = info[1]
  if (!isEpoch(epoch) || epoch > MAX_BAN_EPOCH) fail('epoch')
  const bannedAt = epoch === 0 ? null : new Date(epoch * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const banner = info[3]
  if (typeof banner !== 'string' || chars(banner) > 64) fail('bannedBy')
  const bannedBy = banner === '' ? null : banner
  let reason = null
  if (!unbanned) {
    const raw = own(rec, 'reasonBanned')
    if (typeof raw !== 'string' || chars(raw) > 75) fail('reason')
    reason = raw === '' ? null : raw
  }
  return { guid, name, unbanned, bannedAt, bannedBy, reason, epoch }
}
