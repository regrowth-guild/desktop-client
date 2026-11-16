/**
 * Anonymiser for the committed GRM fixtures (`fixtures/forever.lua`,
 * `fixtures/anniversary.lua`). Pure: takes the text of a real GRM
 * SavedVariables file and returns anonymised Lua text plus every string it
 * read, for the leak check. It never writes anything. The command-line
 * wrapper is `scripts/anonymise-fixtures.mjs`.
 *
 * The desktop-client repo is public (spec § 16.1), so nothing from a real file
 * survives except structural keys and GRM tokens (spec § 12.1):
 * - Every player name is replaced, consistently, wherever a name appears:
 *   member and leaver table keys and `name` fields, alt-group `main` fields and
 *   `{name, class}` member entries in `GRM_Alts`, leavers'
 *   `altsAtTimeOfLeaving` and `mainAtTimeOfLeaving`, and the banner in
 *   `bannedInfo[4]`. Generated names come from the fixed invented lists below
 *   (never from the originals). Ruling R18: no word of a generated name (the
 *   `-Thunderstrike` realm suffix aside, a GRM token) may equal a forbidden word
 *   (any length) or contain one of four or more letters, case-insensitive.
 *   Forbidden words are every run of letters, colour codes removed, in every
 *   double-quoted string of the WHOLE source file (all tables: keys, log text,
 *   notes, settings keys) plus the strings passed as `avoid`; the wrapper
 *   passes every string of the other real file, so both originals count.
 *   The pool skips a clashing candidate (and one equal to an original string),
 *   so it adjusts deterministically; a clashing fixed role or bank name makes
 *   the anonymiser throw, naming role ids only. No name is exempt.
 * - GUID hex parts are rewritten consistently (`Player-<server>-<8 hex>`).
 * - `note`, `officerNote`, `customNote`, `birthdayInfo`, `nickInfo`, `prof1`,
 *   `prof2` and `zone` are blanked (strings to "", numbers to 0, booleans to
 *   false), also `birthdayInfo` in `GRM_Alts` groups. Every other string the
 *   anonymiser does not rename or recognise as a GRM token becomes "". Unknown
 *   record fields are dropped.
 * - Kept as GRM tokens: class tokens, race tokens, rank names found in the
 *   guild's `ranks` string (other rank names become ""), the `ranks` string and
 *   `grmNumRanks`, the guild keys, `VERSION`, eight-digit `YYYYMMDD` strings and
 *   the placeholder `"0"`, alt-group IDs (digit strings), and every number and
 *   boolean (epochs, levels, `trusted`, `type`, `timeModified`, ...).
 *   `grmName` becomes the guild key, `grmCreationDate` the placeholder
 *   `1-01-2020` and `grmClubID` a made-up number.
 * - Ban reasons become `BAN_REASON_PLACEHOLDER`; an unbanned record's reason is "".
 * - `GRM_AddonSettings_Save` holds only `VERSION` and the guild key's
 *   `syncEnabled` and `syncBanList`.
 * - `GRM_LogReport_Save` holds only the guild key's newest 200 entries (the
 *   last 200 in GRM's append order). Every string item at any depth becomes "",
 *   except the `YYYYMMDD` item of a wrapped `{displayText, "YYYYMMDD",
 *   {d, m, y, h, mi}}` date (its display text is blanked). Numbers, booleans,
 *   nils and the date-and-time lists are kept unchanged.
 *
 * Anniversary is trimmed to 50 members and 100 leavers, chosen in file order
 * by whole alt group (so every kept group is complete, and groups of more than
 * four are taken only when a needed record is in one), after the records the
 * list below needs. Only clean records fill the trim. Forever is kept whole.
 *
 * Exactly two characters below level 10 remain in the configured guild of each
 * fixture: one member and one leaver (see `lowMember`, `lowLeaver` and
 * `level1Leaver` below). Every other character below level 10 that the
 * fixture keeps is raised to level 10, so `belowMinimumLevel` is 2 for either
 * fixture. A test that needs a low-level member in a larger alt group, or a
 * second low-level leaver, builds it in memory.
 *
 * Records the app's tests need (spec § 4.5, § 4.6, § 5.2, § 5.3, § 5.5,
 * § 5.6, § 11.1). Each is found in the original when it exists there with the
 * shape below, and otherwise made by changing a clean record. Find them by
 * the generated name in `ROLE_NAMES[flavour]` (Forever name / Anniversary
 * name; every Anniversary name ends `-Thunderstrike`), in the configured
 * guild (`Regrowth` / `Regrowth-Thunderstrike`):
 * - `guildMaster` (Rowan Greatoak / Greatoak): member, `rankIndex` 0. Also the
 *   banner and unbanner of every ban the anonymiser makes.
 * - `liane` (Liané Moonfall / Liané): member with an accented name.
 *   `pellBakewell`, `pellAshdown` (Pell Bakewell, Pell Ashdown; Forever
 *   only): members sharing the invented first name `Pell` (ruling R17: the
 *   brief's example first name is a real member's name, so it is excluded
 *   from the pools).
 * - `untrustedNewest` (Ida Unsure / Unsure): member whose `joinDateHist[1]`
 *   (the newest) is untrusted and carries an epoch larger than every trusted
 *   entry; its other entries are trusted.
 * - `noTrusted` (Nell Noproof / Noproof): member with no trusted
 *   `joinDateHist` or `rankHist` entry (all epochs 0).
 * - `trustedEpoch1` (Esme Epochone / Epochone): leaver with a trusted
 *   `joinDateHist` entry whose epoch is 1.
 * - `malformedValidate` (Mabel Skewslot / Skewslot): member whose `rankHist[1]`
 *   is the malformed `GRM_API.ValidateAllDates` shape: a number in item 5 and
 *   `true` in item 6.
 * - `impossibleDates` (Imogen Aprilday / Aprilday): member whose
 *   `joinDateHist[1]` is the trusted `{31, 4, 2026, "20260431", epoch, true, 1}`
 *   and whose `rankHist[1]` is a trusted rank entry dated
 *   `{31, 2, 2026, "20260231"}` holding the record's largest trusted epoch.
 * - `leaveMismatch` (Leo Lateleave / Lateleave): leaver with a trusted leave
 *   entry (join type 2) whose day, month and year differ from its `YYYYMMDD`.
 * - `level1Leaver` (Lowly; Anniversary only): leaver at level 1 with
 *   `rankIndex` 99 and `race` "", the real shape of three Anniversary leavers.
 *   It is Anniversary's one leaver below level 10.
 * - `guidBoth` (Rhys Rejoin / Rejoin): a member and a leaver with the same
 *   GUID and name; the member's largest trusted epoch is the larger.
 * - `keyNeName` (Kit Nuvane / Nuvane): leaver whose table key is
 *   `keyNeNameKey` (Kit Erstvane / Erstvane), not its `name`.
 * - `lowMember` (Tilly Wispling / Wispling): member at level 9 in an alt group
 *   of exactly two members, and that group's `main`. Its partner is
 *   `lowPartner` (Gus Bigsby / Bigsby), level 10 or above.
 * - `lowLeaver` (Wren Littleby; Forever only): leaver at level 9, banned. It is
 *   Forever's one leaver below level 10, so its ban is a low-level ban.
 * - `levelTen` (Tess Tenner / Tenner): member at exactly level 10.
 * - `banned` (Basil Exilio / Exilio): leaver with `bannedInfo`
 *   `{true, epoch, false, banner}` and the placeholder reason.
 * - `unbanned` (Una Pardonne / Pardonne): leaver in GRM's unban shape
 *   `{false, epoch, true, guildMaster}` with `reasonBanned` "".
 * - Alt groups of one member and of two or more exist in both fixtures (any
 *   group; `lowMember`'s group has exactly two).
 * - Log: `GRM_LogReport_Save[guildKey]` holds bare `{d, m, y, h, mi}` and
 *   wrapped `{"", "YYYYMMDD", {d, m, y, h, mi}}` dates as direct children of
 *   entries, and an entry whose time has hour 24. When the newest 200 entries
 *   lack one, a synthetic entry is appended, older than every kept entry:
 *   wrapped `{1, "", false, "", "", "", "", {"", "YYYYMMDD", {...}}}` and
 *   hour 24 `{3, "", "", 0, 0, 0, {d, m, y, 24, 30}, false, ""}`. Appending
 *   them means the newest entry is never the last one.
 * - A made-up second guild, `BANK_KEYS[flavour]` (`Regrowth Bank` /
 *   `Regrowth Bank-Thunderstrike`), in every roster table and the log: members
 *   Bex, Cy and Dot Hoardley (Hoardix, Hoardel, Hoardin), leavers Edric and
 *   Flo Hoardley (Hoardup, Hoardwyn), alt group "1" (Bex and Cy) and "2"
 *   (Dot), and
 *   two log entries newer than every Regrowth entry.
 *
 * Deterministic: the same input always gives the same output.
 */
import { parseTables } from '../src/worker/parseTables.js'

export const GUILD_KEYS = { forever: 'Regrowth', anniversary: 'Regrowth-Thunderstrike' }
export const BANK_KEYS = { forever: 'Regrowth Bank', anniversary: 'Regrowth Bank-Thunderstrike' }
export const BAN_REASON_PLACEHOLDER = 'Placeholder ban reason'
export const CREATION_DATE_PLACEHOLDER = '1-01-2020'
export const HEADER = '-- Anonymised GRM fixture written by scripts/anonymise-fixtures.mjs. Do not edit by hand.'

const SUFFIX = { forever: '', anniversary: '-Thunderstrike' }
const LIMITS = { forever: { members: Infinity, leavers: Infinity }, anniversary: { members: 50, leavers: 100 } }
const LOG_ENTRIES = 200
const MIN_LEVEL = 10
const DAY_MS = 86400000

const TABLES = [
  'GRM_PlayersThatLeftHistory_Save',
  'GRM_GuildMemberHistory_Save',
  'GRM_LogReport_Save',
  'GRM_AddonSettings_Save',
  'GRM_Alts',
]

/** Role -> [Forever name, Anniversary base name (gets `-Thunderstrike`)]. */
const ROLE_BASES = {
  guildMaster: ['Rowan Greatoak', 'Greatoak'],
  liane: ['Liané Moonfall', 'Liané'],
  pellBakewell: ['Pell Bakewell', null],
  pellAshdown: ['Pell Ashdown', null],
  untrustedNewest: ['Ida Unsure', 'Unsure'],
  noTrusted: ['Nell Noproof', 'Noproof'],
  trustedEpoch1: ['Esme Epochone', 'Epochone'],
  malformedValidate: ['Mabel Skewslot', 'Skewslot'],
  impossibleDates: ['Imogen Aprilday', 'Aprilday'],
  leaveMismatch: ['Leo Lateleave', 'Lateleave'],
  level1Leaver: [null, 'Lowly'],
  guidBoth: ['Rhys Rejoin', 'Rejoin'],
  keyNeName: ['Kit Nuvane', 'Nuvane'],
  keyNeNameKey: ['Kit Erstvane', 'Erstvane'],
  lowMember: ['Tilly Wispling', 'Wispling'],
  lowPartner: ['Gus Bigsby', 'Bigsby'],
  lowLeaver: ['Wren Littleby', null],
  levelTen: ['Tess Tenner', 'Tenner'],
  banned: ['Basil Exilio', 'Exilio'],
  unbanned: ['Una Pardonne', 'Pardonne'],
}

const BANK_BASES = {
  members: [['Bex Hoardley', 'Hoardix'], ['Cy Hoardley', 'Hoardel'], ['Dot Hoardley', 'Hoardin']],
  leavers: [['Edric Hoardley', 'Hoardup'], ['Flo Hoardley', 'Hoardwyn']],
}

function namesFor(flavour) {
  const i = flavour === 'forever' ? 0 : 1
  const roles = {}
  for (const [role, bases] of Object.entries(ROLE_BASES)) {
    if (bases[i] !== null) roles[role] = bases[i] + SUFFIX[flavour]
  }
  return roles
}

export const ROLE_NAMES = { forever: namesFor('forever'), anniversary: namesFor('anniversary') }

const BANK_NAMES = Object.fromEntries(
  ['forever', 'anniversary'].map((f, i) => [
    f,
    {
      members: BANK_BASES.members.map((b) => b[i] + SUFFIX[f]),
      leavers: BANK_BASES.leavers.map((b) => b[i] + SUFFIX[f]),
    },
  ]),
)

// A `null` slot is a retired entry: it once held a word that matched a real
// name word, which the pool always skipped. The slot stays so that every other
// (first, last) pair keeps its position and the committed fixtures stay
// byte-identical.
const FOREVER_FIRST = [
  'Abel', 'Briar', 'Cassia', 'Dorian', 'Elowen', 'Fintan', 'Greer', 'Hollis', 'Isolde', 'Jory',
  'Kestrel', 'Linnea', 'Merrick', 'Nessa', 'Osric', 'Perrin', 'Quill', 'Rosalind', 'Sorrel', 'Tamsin',
  'Ulla', 'Vesper', 'Wilder', 'Yarrow', 'Zinnia', 'Ansel', 'Bryony', 'Corwin', 'Delphine', 'Emrys',
  'Fable', 'Garrick', null, 'Ivo', 'Juniper', 'Kip', 'Lark', 'Marigold', 'Niall', 'Oriel',
]
const FOREVER_LAST = [
  'Applewood', 'Brackenridge', 'Cindervale', 'Dunmore', 'Elderberry', 'Fairweather', 'Glenmoor',
  'Hawthorne', 'Ironside', 'Juniperhill', 'Kettleby', 'Larkspur', 'Millbrook', 'Nettlefield',
  'Oakhollow', 'Pebbleworth', 'Quarrystone', 'Ravensworth', 'Stonebridge', 'Thistledown', 'Underhill',
  'Valewood', 'Willowmere', 'Yewbank', 'Ashcombe', 'Briarwood', 'Coldbrook', 'Dewhurst', 'Emberly',
  'Foxglove', 'Greywater', 'Holloway', 'Inglewood', 'Kingsley', 'Lowther', 'Marshby', 'Northcott',
  'Oldfield', 'Penhallow', 'Redfern',
]
const ANNIVERSARY_PREFIX = [
  'Ash', 'Bram', 'Cor', 'Dun', 'Eld', 'Fen', 'Gal', 'Hal', 'Ith', 'Jas', 'Kel', 'Lor', 'Mor', 'Nim', 'Ost',
  'Pel', 'Quen', 'Ril', 'Syl', 'Tor', 'Ulf', 'Val', 'Wyn', 'Yor', 'Zan', 'Ald', 'Bel', 'Cal', 'Dar', 'Ev',
]
const ANNIVERSARY_SUFFIX = [
  'wick', 'ford', 'mere', 'dell', 'gar', 'wen', 'thorn', 'brook', 'ric', 'vyn', 'mond', 'ley', 'dor', 'wyn',
  'ion', 'ara', 'eth', 'ius', 'ane', 'orn', 'ast', 'ella', 'imir', 'oth', 'umbra', 'ix', 'ander', 'essa',
  'ulf', 'ira',
]

/** The invented pool, in a fixed order. Each (first, last) pair appears once. */
function* poolNames(flavour) {
  const [a, b, join] =
    flavour === 'forever'
      ? [FOREVER_FIRST, FOREVER_LAST, ' ']
      : [ANNIVERSARY_PREFIX, ANNIVERSARY_SUFFIX, '']
  for (let i = 0; i < a.length * b.length; i++) {
    const first = a[i % a.length]
    if (first === null) continue
    const last = b[(i % a.length + Math.floor(i / a.length)) % b.length]
    yield first + join + last + SUFFIX[flavour]
  }
}

const POOL_SETS = {
  forever: new Set(poolNames('forever')),
  anniversary: new Set(poolNames('anniversary')),
}

/** Whether `s` is a name this module can generate for the flavour. */
export function isGeneratedName(s, flavour) {
  return (
    POOL_SETS[flavour].has(s) ||
    Object.values(ROLE_NAMES[flavour]).includes(s) ||
    BANK_NAMES[flavour].members.includes(s) ||
    BANK_NAMES[flavour].leavers.includes(s)
  )
}

export const CLASSES = new Set([
  'WARRIOR', 'PALADIN', 'HUNTER', 'ROGUE', 'PRIEST', 'DEATHKNIGHT', 'SHAMAN', 'MAGE', 'WARLOCK', 'MONK',
  'DRUID', 'DEMONHUNTER', 'EVOKER',
])
export const RACES = new Set([
  'Human', 'Orc', 'Dwarf', 'NightElf', 'Scourge', 'Tauren', 'Gnome', 'Troll', 'Goblin', 'BloodElf',
  'Draenei', 'Worgen', 'Pandaren', 'Nightborne', 'HighmountainTauren', 'VoidElf', 'LightforgedDraenei',
  'ZandalariTroll', 'KulTiran', 'DarkIronDwarf', 'Vulpera', 'MagharOrc', 'Mechagnome', 'Dracthyr',
  'EarthenDwarf', 'Skyborne',
])

/** GRM record fields kept (in the original order). Anything else is dropped. */
const RECORD_FIELDS = new Set([
  'GUID', 'note', 'customNote', 'zone', 'anniversaryAnnounced', 'class', 'HC', 'bannedInfo', 'status',
  'level', 'joinDateUnknown', 'rankName', 'altsAtTimeOfLeaving', 'recommendToKick', 'prof1',
  'birthdayInfo', 'name', 'sex', 'lastOnlineTime', 'lastOnline', 'isMobile', 'recommendToPromote',
  'altGroup', 'recommendSpecial', 'prof2', 'promoteDateUnknown', 'recommendToDemote', 'rankHist',
  'reasonBanned', 'isUnknown', 'joinDateHist', 'race', 'MythicScore', 'isOnline', 'altGroupLeft',
  'timeEnteredZone', 'mainAtTimeOfLeaving', 'rankIndex', 'faction', 'officerNote', 'nickInfo',
  'guildRep', 'achievementPoints', 'birthdayUnknown', 'events',
])
const NESTED_FIELDS = [
  'isDead', 'timeOfDeath', 'date', 'timeUpdated', 'announced', 'unknown', 'nickname', 'editedDetails',
  'shareNickAmongAlts',
]
const GUILD_META = ['ranks', 'grmName', 'grmCreationDate', 'grmClubID', 'grmNumRanks']

/** Every key string the fixtures may hold apart from names, GUIDs, IDs and guild keys. */
export const STRUCTURAL_KEYS = new Set([
  ...RECORD_FIELDS, ...NESTED_FIELDS, ...GUILD_META, 'main', 'timeModified', 'birthdayInfo', 'name',
  'class', 'VERSION', 'syncEnabled', 'syncBanList',
])

const BLANKED = new Set(['note', 'officerNote', 'zone', 'customNote', 'birthdayInfo', 'nickInfo', 'prof1', 'prof2'])
const GUID_RE = /^Player-(\d+)-[0-9A-Fa-f]+$/
const NEW_GUID_RE = /^Player-\d+-[0-9A-F]{8}$/
const DATE8_RE = /^\d{8}$/
const ID_RE = /^\d{1,6}$/
const VERSION_RE = /^R?\d+(\.\d+)+$/

// ---------------------------------------------------------------------------
// Lua writer
// ---------------------------------------------------------------------------

/** A Lua table with positional items followed by explicitly keyed entries. */
export class LuaTable {
  constructor(list = [], entries = []) {
    this.list = list
    this.entries = entries
  }
}

function quote(s) {
  let out = '"'
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if (ch === '\\') out += '\\\\'
    else if (ch === '"') out += '\\"'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (c < 32 || c === 127) out += '\\' + String(c).padStart(3, '0')
    else out += ch
  }
  return out + '"'
}

function emit(v) {
  if (v === null || v === undefined) return 'nil'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('Cannot write a non-finite number')
    return String(v)
  }
  if (typeof v === 'string') return quote(v)
  let body = ''
  if (Array.isArray(v)) {
    for (const x of v) body += emit(x) + ',\n'
  } else if (v instanceof LuaTable) {
    for (const x of v.list) body += emit(x) + ',\n'
    for (const [k, x] of v.entries) body += `[${typeof k === 'number' ? k : quote(k)}] = ${emit(x)},\n`
  } else {
    for (const k of Object.keys(v)) body += `[${quote(k)}] = ${emit(v[k])},\n`
  }
  return '{\n' + body + '}'
}

/** Writes `NAME = {` tables in GRM's SavedVariables style. */
export function writeLua(tables) {
  return [HEADER, ...tables.map(([name, value]) => `${name} = ${emit(value)}`)].join('\n') + '\n'
}

// ---------------------------------------------------------------------------
// Record helpers
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isInt = Number.isInteger
const ymd = (d, m, y) => String(y).padStart(4, '0') + String(m).padStart(2, '0') + String(d).padStart(2, '0')

function realDate(d, m, y) {
  if (!isInt(d) || !isInt(m) || !isInt(y) || m < 1 || m > 12 || d < 1) return false
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate()
}

const isJoinEntry = (e) =>
  Array.isArray(e) && e.length === 7 && isInt(e[0]) && isInt(e[1]) && isInt(e[2]) &&
  typeof e[3] === 'string' && typeof e[4] === 'number' && typeof e[5] === 'boolean' && isInt(e[6])
const isRankEntry = (e) =>
  Array.isArray(e) && (e.length === 8 || e.length === 9) && typeof e[0] === 'string' && isInt(e[1]) &&
  isInt(e[2]) && isInt(e[3]) && typeof e[4] === 'string' && typeof e[5] === 'number' &&
  typeof e[6] === 'boolean' && isInt(e[7])
const isPlaceholder = (e) => e[3] === '0' && e[5] === false

const listOf = (v) => (Array.isArray(v) ? v : [])

/** Largest trusted epoch of both history lists (spec § 5.2), or 0. */
function latestEpoch(rec) {
  let max = 0
  for (const e of listOf(rec.joinDateHist)) if (isJoinEntry(e) && e[5] === true && e[4] > max) max = e[4]
  for (const e of listOf(rec.rankHist)) if (isRankEntry(e) && e[6] === true && e[5] > max) max = e[5]
  return max
}

const coreValid = (r) =>
  isInt(r.level) && r.level >= MIN_LEVEL && isInt(r.rankIndex) && r.rankIndex >= 0 && r.rankIndex <= 9 &&
  CLASSES.has(r.class) && RACES.has(r.race) && typeof r.GUID === 'string' && GUID_RE.test(r.GUID) &&
  typeof r.name === 'string' && r.name !== ''

const notBanned = (r) =>
  Array.isArray(r.bannedInfo) && r.bannedInfo[0] === false && r.bannedInfo[2] === false &&
  (r.reasonBanned === '' || r.reasonBanned === undefined)

/** A record with nothing unusual: valid fields, every history entry trusted and well formed. */
function isClean(item) {
  const r = item.rec
  if (!coreValid(r) || !notBanned(r) || item.key !== r.name) return false
  const joins = listOf(r.joinDateHist)
  const ranks = listOf(r.rankHist)
  if (!joins.length || !ranks.length) return false
  for (const e of joins) {
    if (!isJoinEntry(e) || e[5] !== true || e[4] < 2 || ![1, 2].includes(e[6])) return false
    if (!realDate(e[0], e[1], e[2]) || e[3] !== ymd(e[0], e[1], e[2])) return false
  }
  for (const e of ranks) {
    if (!isRankEntry(e) || e[6] !== true || e[5] < 2 || ![1, 3].includes(e[7])) return false
    if (!realDate(e[1], e[2], e[3]) || e[4] !== ymd(e[1], e[2], e[3])) return false
  }
  return true
}

function addDays(d, m, y, n) {
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS)
  return [t.getUTCDate(), t.getUTCMonth() + 1, t.getUTCFullYear()]
}

// ---------------------------------------------------------------------------
// Roles: the records the app's tests need (see the module docblock)
// ---------------------------------------------------------------------------

function makeBan(rec, banned, banner) {
  const epoch = (latestEpoch(rec) || 1700000000) + 3600
  rec.bannedInfo = banned ? [true, epoch, false, banner] : [false, epoch, true, banner]
  rec.reasonBanned = banned ? BAN_REASON_PLACEHOLDER : ''
}

const hasLeaveMismatch = (r) =>
  listOf(r.joinDateHist).some(
    (e) => isJoinEntry(e) && e[5] === true && e[6] === 2 && DATE8_RE.test(e[3]) && e[3] !== ymd(e[0], e[1], e[2]),
  )

const hasImpossibleDates = (r) => {
  const j = listOf(r.joinDateHist)[0]
  const k = listOf(r.rankHist)[0]
  return (
    isJoinEntry(j) && j[0] === 31 && j[1] === 4 && j[2] === 2026 && j[3] === '20260431' && j[5] === true && j[6] === 1 &&
    isRankEntry(k) && k[1] === 31 && k[2] === 2 && k[3] === 2026 && k[4] === '20260231' && k[6] === true &&
    k[5] === latestEpoch(r) && k[5] > 1
  )
}

/**
 * Role specs. `find` recognises a real record already holding the shape,
 * `make` gives a clean record the shape, `after` runs on either.
 */
function roleSpecs(ctx) {
  const plain = (it) => coreValid(it.rec) && it.rec.rankIndex !== 0
  return [
    {
      id: 'guildMaster', kind: 'M',
      find: (it) => coreValid(it.rec) && it.rec.rankIndex === 0,
      make: (it) => { it.rec.rankIndex = 0 },
    },
    { id: 'liane', kind: 'M', find: (it) => isClean(it) && plain(it), make: () => {} },
    { id: 'pellBakewell', kind: 'M', only: 'forever', find: (it) => isClean(it) && plain(it), make: () => {} },
    { id: 'pellAshdown', kind: 'M', only: 'forever', find: (it) => isClean(it) && plain(it), make: () => {} },
    {
      id: 'untrustedNewest', kind: 'M',
      find: (it) => {
        const r = it.rec
        const j = listOf(r.joinDateHist)
        return plain(it) && isJoinEntry(j[0]) && !isPlaceholder(j[0]) && j[0][5] === false &&
          j.slice(1).some((e) => isJoinEntry(e) && e[5] === true) && j[0][4] > latestEpoch(r)
      },
      make: (it) => {
        const r = it.rec
        const top = r.joinDateHist[0]
        r.joinDateHist.unshift([top[0], top[1], top[2], top[3], latestEpoch(r) + 86400, false, 1])
      },
    },
    {
      id: 'noTrusted', kind: 'M',
      find: (it) => plain(it) && listOf(it.rec.joinDateHist).length > 0 &&
        !listOf(it.rec.joinDateHist).some((e) => e[5] === true) && !listOf(it.rec.rankHist).some((e) => e[6] === true),
      make: (it) => {
        for (const e of it.rec.joinDateHist) { e[4] = 0; e[5] = false }
        for (const e of it.rec.rankHist) { e[5] = 0; e[6] = false }
      },
    },
    {
      id: 'trustedEpoch1', kind: 'L',
      find: (it) => coreValid(it.rec) && listOf(it.rec.joinDateHist).some((e) => isJoinEntry(e) && e[5] === true && e[4] === 1),
      make: (it) => { it.rec.joinDateHist[it.rec.joinDateHist.length - 1][4] = 1 },
    },
    {
      id: 'malformedValidate', kind: 'M',
      find: (it) => {
        const k = listOf(it.rec.rankHist)[0]
        return plain(it) && Array.isArray(k) && typeof k[4] === 'number' && k[5] === true
      },
      make: (it) => {
        const k = it.rec.rankHist[0]
        k[4] = it.rec.joinDateHist[0][4]
        k[5] = true
      },
    },
    {
      id: 'impossibleDates', kind: 'M',
      find: (it) => plain(it) && hasImpossibleDates(it.rec),
      make: (it) => {
        const r = it.rec
        const j = r.joinDateHist[0]
        r.joinDateHist[0] = [31, 4, 2026, '20260431', j[4], true, 1]
        const k = r.rankHist[0]
        const epoch = latestEpoch(r) + 86400
        r.rankHist[0] = [k[0], 31, 2, 2026, '20260231', epoch, true, k[7], ...k.slice(8)]
      },
    },
    {
      id: 'leaveMismatch', kind: 'L',
      find: (it) => coreValid(it.rec) && notBanned(it.rec) && hasLeaveMismatch(it.rec),
      host: (it) => it.rec.joinDateHist.some((e) => e[6] === 2),
      make: (it) => {
        const e = it.rec.joinDateHist.find((x) => x[6] === 2)
        const [d, m, y] = addDays(Number(e[3].slice(6)), Number(e[3].slice(4, 6)), Number(e[3].slice(0, 4)), 1)
        e[0] = d
        e[1] = m
        e[2] = y
      },
    },
    {
      id: 'level1Leaver', kind: 'L', only: 'anniversary',
      find: (it) => it.rec.level === 1 && it.rec.rankIndex === 99 && it.rec.race === '' && notBanned(it.rec),
      make: (it) => {
        it.rec.level = 1
        it.rec.rankIndex = 99
        it.rec.race = ''
        it.rec.rankName = ''
      },
    },
    {
      id: 'keyNeName', kind: 'L',
      find: (it) => coreValid(it.rec) && notBanned(it.rec) && it.key !== it.rec.name,
      make: (it) => { it.key = ctx.keySentinel },
    },
    {
      id: 'lowLeaver', kind: 'L', only: 'forever',
      find: (it) => it.rec.level < MIN_LEVEL && isInt(it.rec.rankIndex) && it.rec.rankIndex >= 0 &&
        it.rec.rankIndex <= 9 && RACES.has(it.rec.race) && CLASSES.has(it.rec.class) && notBanned(it.rec) &&
        it.key === it.rec.name,
      make: (it) => { it.rec.level = 9 },
      after: (it) => {
        it.rec.level = 9
        makeBan(it.rec, true, ctx.bannerName)
      },
    },
    {
      id: 'levelTen', kind: 'M',
      find: (it) => isClean(it) && plain(it) && it.rec.level === MIN_LEVEL,
      make: (it) => { it.rec.level = MIN_LEVEL },
    },
    {
      id: 'banned', kind: 'L',
      find: (it) => coreValid(it.rec) && it.rec.bannedInfo?.[0] === true && it.key === it.rec.name &&
        typeof it.rec.bannedInfo[3] === 'string' && it.rec.bannedInfo[3] !== '',
      make: (it) => makeBan(it.rec, true, ctx.bannerName),
    },
    {
      id: 'unbanned', kind: 'L',
      find: (it) => coreValid(it.rec) && it.rec.bannedInfo?.[0] === false && it.rec.bannedInfo?.[2] === true,
      make: (it) => makeBan(it.rec, false, ctx.bannerName),
    },
  ]
}

function resolveRoles(ctx) {
  const { members, leavers, groups, flavour } = ctx
  const assigned = ctx.assigned
  const groupSize = (it) => groups.get(it.rec.altGroup)?.members.length ?? 0
  // Members alone in their alt group are tried first, for found and made
  // roles alike, so the multi-member groups stay intact and the trimmed
  // fixture is not filled by a few large groups.
  const memberHosts = [...members].sort((a, b) => (groupSize(a) === 1 ? 0 : 1) - (groupSize(b) === 1 ? 0 : 1))
  const take = (it, role) => {
    if (assigned.has(it)) throw new Error(`record assigned twice (${role})`)
    assigned.set(it, role)
  }

  const specs = roleSpecs(ctx)
  const run = (spec) => {
    if (spec.only && spec.only !== flavour) return
    const pool = spec.kind === 'M' ? memberHosts : leavers
    let it = pool.find((x) => !assigned.has(x) && spec.find(x))
    ctx.report[it ? 'found' : 'made'].push(spec.id)
    if (!it) {
      const hosts = spec.kind === 'M' ? memberHosts : leavers
      it = hosts.find((x) => !assigned.has(x) && isClean(x) && (!spec.host || spec.host(x)))
      if (!it) throw new Error(`No record can hold the ${spec.id} shape`)
      spec.make(it)
      if (!spec.find(it)) throw new Error(`Could not give a record the ${spec.id} shape`)
    }
    spec.after?.(it)
    take(it, spec.id)
    return it
  }

  const gm = run(specs.find((s) => s.id === 'guildMaster'))
  ctx.bannerName = gm.rec.name

  // A member at level 9 in an alt group of exactly two, as that group's main.
  const pairs = [...groups.values()].filter((g) => g.members.length === 2 && g.members.every((m) => m && !assigned.has(m)))
  let low = null
  let partner = null
  for (const g of pairs) {
    const [a, b] = g.members
    if (a.rec.level < MIN_LEVEL && coreValid({ ...a.rec, level: MIN_LEVEL }) && coreValid(b.rec)) [low, partner] = [a, b]
    else if (b.rec.level < MIN_LEVEL && coreValid({ ...b.rec, level: MIN_LEVEL }) && coreValid(a.rec)) [low, partner] = [b, a]
    if (low) break
  }
  ctx.report[low ? 'found' : 'made'].push('lowMember')
  if (!low) {
    const g = pairs.find((p) => p.members.every(isClean))
    if (!g) throw new Error('No record can hold the lowMember shape')
    ;[low, partner] = g.members
  }
  low.rec.level = 9
  groups.get(low.rec.altGroup).group.main = low.rec.name
  take(low, 'lowMember')
  take(partner, 'lowPartner')

  // A member and a leaver with the same GUID and name, the member newer.
  const memberByGuid = new Map(members.map((m) => [m.rec.GUID, m]))
  const pairOk = (m, l) => m && !assigned.has(m) && !assigned.has(l) && coreValid(m.rec) && coreValid(l.rec) &&
    notBanned(l.rec) && latestEpoch(m.rec) > latestEpoch(l.rec)
  let both =
    leavers.find((l) => pairOk(memberByGuid.get(l.rec.GUID), l) && memberByGuid.get(l.rec.GUID).rec.name === l.rec.name) ??
    leavers.find((l) => pairOk(memberByGuid.get(l.rec.GUID), l))
  let bothMember
  ctx.report[both ? 'found' : 'made'].push('guidBoth')
  if (both) {
    bothMember = memberByGuid.get(both.rec.GUID)
  } else {
    bothMember = memberHosts.find((x) => !assigned.has(x) && isClean(x) && x.rec.rankIndex !== 0)
    both = leavers.find((x) => !assigned.has(x) && isClean(x))
    if (!bothMember || !both) throw new Error('No record can hold the guidBoth shape')
    both.rec.GUID = bothMember.rec.GUID
    if (latestEpoch(bothMember.rec) <= latestEpoch(both.rec)) {
      bothMember.rec.joinDateHist[0][4] = latestEpoch(both.rec) + 86400
    }
  }
  both.rec.name = bothMember.rec.name
  both.key = bothMember.key
  take(bothMember, 'guidBoth')
  take(both, 'guidBoth')

  for (const spec of specs) if (spec.id !== 'guildMaster') run(spec)
}

// ---------------------------------------------------------------------------
// Anonymisation
// ---------------------------------------------------------------------------

function collectStrings(v, out) {
  if (typeof v === 'string') out.add(v)
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out)
  else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) {
      out.add(k)
      collectStrings(x, out)
    }
  }
}

/** Strings to "", numbers to 0, booleans to false, keeping the shape. */
function zeroDeep(v) {
  if (typeof v === 'string') return ''
  if (typeof v === 'number') return 0
  if (typeof v === 'boolean') return false
  if (Array.isArray(v)) return v.map(zeroDeep)
  if (isObj(v)) return keyedDeep(v, zeroDeep)
  return null
}

/** Strings to "", numbers and booleans kept. Unknown keys dropped. */
function blankStrings(v) {
  if (typeof v === 'string') return ''
  if (Array.isArray(v)) return v.map(blankStrings)
  if (isObj(v)) return keyedDeep(v, blankStrings)
  return v
}

function keyedDeep(obj, fn) {
  const out = Object.create(null)
  for (const [k, x] of Object.entries(obj)) if (STRUCTURAL_KEYS.has(k)) out[k] = fn(x)
  return out
}

/**
 * Every double-quoted string literal in a whole SavedVariables file, decoded
 * (Lua escapes `\"`, `\\`, `\n`, `\r`, `\t` and `\ddd` bytes, as UTF-8).
 * Covers every table, not only the ones the anonymiser reads: table keys such
 * as character names in `GRM_AddonSettings_Save`, log text, notes, backups.
 */
export function fileStrings(text) {
  const out = new Set()
  let i = 0
  const len = text.length
  for (;;) {
    const open = text.indexOf('"', i)
    if (open === -1) break
    let j = open + 1
    let escaped = false
    while (j < len && text[j] !== '"') {
      if (text[j] === '\\') {
        escaped = true
        j++
      }
      j++
    }
    const raw = text.slice(open + 1, j)
    out.add(escaped ? unescapeLua(raw) : raw)
    i = j + 1
  }
  return out
}

function unescapeLua(raw) {
  const bytes = []
  const simple = { n: 10, r: 13, t: 9, '"': 34, "'": 39, '\\': 92 }
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'))
      continue
    }
    const n = raw[i + 1]
    const digits = /^\d{1,3}/.exec(raw.slice(i + 1))
    if (digits) {
      bytes.push(Number(digits[0]) & 255)
      i += digits[0].length
    } else {
      bytes.push(...(n in simple ? [simple[n]] : Buffer.from(n ?? '', 'utf8')))
      i++
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

const COLOUR_RE = /\|c[0-9A-Fa-f]{8}|\|r/g
const LETTERS_RE = /\p{L}+/gu

/**
 * The forbidden word set: every run of letters in every given string, lower
 * cased, after removing WoW colour codes (`|cAARRGGBB`, `|r`), so a name inside
 * a log message is still split out. This is a superset of splitting names on
 * spaces and `-`.
 */
export function forbiddenWords(strings) {
  const words = new Set()
  for (const s of strings) {
    if (typeof s !== 'string' || s === '') continue
    for (const m of s.replace(COLOUR_RE, ' ').matchAll(LETTERS_RE)) words.add(m[0].toLowerCase())
  }
  return words
}

/**
 * Whether one word of a generated name clashes with the forbidden words: it
 * equals one (any length, case-insensitive) or contains one of four or more
 * letters as a case-insensitive substring.
 */
export function wordClashes(word, words) {
  const w = word.toLowerCase()
  if (words.has(w)) return true
  for (let a = 0; a + 4 <= w.length; a++) {
    for (let b = a + 4; b <= w.length; b++) if (words.has(w.slice(a, b))) return true
  }
  return false
}

/** The words of a generated name: two for Forever, the base before the realm suffix for Anniversary. */
export function nameWords(name) {
  return name.replace(/-Thunderstrike$/, '').split(/[\s-]+/).filter(Boolean)
}

/** Whether any word of a generated name clashes (the realm suffix is a GRM token, exempt). */
export function nameClashes(name, words) {
  return nameWords(name).some((w) => wordClashes(w, words))
}

function createNamer(ctx) {
  const pool = poolNames(ctx.flavour)
  const used = new Set(ctx.names.values())
  ctx.mapName = (orig) => {
    if (typeof orig !== 'string' || orig === '') return ''
    let n = ctx.names.get(orig)
    if (n) return n
    for (;;) {
      const next = pool.next()
      if (next.done) throw new Error('The invented name pool is exhausted')
      if (!used.has(next.value) && !ctx.originals.has(next.value) && !nameClashes(next.value, ctx.realWords)) {
        n = next.value
        break
      }
    }
    used.add(n)
    ctx.names.set(orig, n)
    return n
  }
  let counter = 0
  ctx.newGuid = (server) => {
    for (;;) {
      const g = `Player-${server}-${(0x0a000001 + counter++).toString(16).toUpperCase().padStart(8, '0')}`
      if (!ctx.originals.has(g)) return g
    }
  }
  ctx.mapGuid = (orig) => {
    const m = typeof orig === 'string' ? GUID_RE.exec(orig) : null
    if (!m) return ''
    let g = ctx.guids.get(orig)
    if (!g) {
      g = ctx.newGuid(m[1])
      ctx.guids.set(orig, g)
    }
    return g
  }
}

function sanitiseRecord(rec, ctx) {
  const out = Object.create(null)
  const banned = Array.isArray(rec.bannedInfo) && rec.bannedInfo[0] === true
  const keepRank = (s) => (typeof s === 'string' && ctx.rankNames.has(s) ? s : '')
  const keepClass = (s) => (CLASSES.has(s) ? s : '')
  for (const [field, v] of Object.entries(rec)) {
    if (!RECORD_FIELDS.has(field)) continue
    if (BLANKED.has(field)) {
      out[field] = zeroDeep(v)
      continue
    }
    switch (field) {
      case 'GUID': out[field] = ctx.mapGuid(v); break
      case 'name': out[field] = ctx.mapName(v); break
      case 'class': out[field] = keepClass(v); break
      case 'race': out[field] = RACES.has(v) ? v : ''; break
      case 'rankName': out[field] = keepRank(v); break
      case 'altGroup': out[field] = typeof v === 'string' && ID_RE.test(v) ? v : ''; break
      case 'reasonBanned': out[field] = banned && v !== '' ? BAN_REASON_PLACEHOLDER : ''; break
      case 'bannedInfo':
        out[field] = listOf(v).map((x, i) => (i === 3 ? ctx.mapName(x) : typeof x === 'string' ? '' : x))
        break
      case 'altsAtTimeOfLeaving':
        out[field] = listOf(v).map((a) =>
          listOf(a).map((x, i) => (i === 0 ? ctx.mapName(x) : i === 1 ? keepClass(x) : i === 2 ? ctx.mapGuid(x) : blankStrings(x))),
        )
        break
      case 'mainAtTimeOfLeaving':
        out[field] = listOf(v).map((x, i) => (i === 0 ? ctx.mapName(x) : i === 1 ? ctx.mapGuid(x) : i === 2 ? keepClass(x) : blankStrings(x)))
        break
      case 'joinDateHist':
        out[field] = listOf(v).map((e) =>
          listOf(e).map((x, i) => (i === 3 && typeof x === 'string' ? (DATE8_RE.test(x) || x === '0' ? x : '') : blankStrings(x))),
        )
        break
      case 'rankHist':
        out[field] = listOf(v).map((e) =>
          listOf(e).map((x, i) =>
            i === 0 ? keepRank(x) : i === 4 && typeof x === 'string' ? (DATE8_RE.test(x) || x === '0' ? x : '') : blankStrings(x),
          ),
        )
        break
      default:
        out[field] = blankStrings(v)
    }
  }
  return out
}

function sanitiseGroup(group, ctx) {
  const list = []
  const entries = []
  for (const [k, v] of Object.entries(group)) {
    if (/^\d+$/.test(k)) {
      list[Number(k) - 1] = isObj(v) ? { name: ctx.mapName(v.name), class: CLASSES.has(v.class) ? v.class : '' } : null
    } else if (k === 'main') entries.push([k, ctx.mapName(v)])
    else if (k === 'timeModified') entries.push([k, typeof v === 'number' ? v : 0])
    else if (k === 'birthdayInfo') entries.push([k, zeroDeep(v)])
  }
  return new LuaTable(list.filter((x) => x !== undefined), entries)
}

// --- log ---------------------------------------------------------------------

const isTime = (v) => Array.isArray(v) && v.length === 5 && v.every(isInt)
const isWrapped = (v) => Array.isArray(v) && v.length === 3 && typeof v[1] === 'string' && DATE8_RE.test(v[1]) && isTime(v[2])

function blankLog(v) {
  if (Array.isArray(v)) return isWrapped(v) ? ['', v[1], [...v[2]]] : v.map(blankLog)
  if (typeof v === 'string') return ''
  if (isObj(v)) return []
  return v
}

/** The entry's first direct child date list, bare or wrapped. */
function entryTime(e) {
  for (const x of listOf(e)) {
    if (isTime(x)) return x
    if (isWrapped(x)) return x[2]
  }
  return null
}

const timeMs = ([d, m, y, h, mi]) => Date.UTC(y, m - 1, d, h, mi)
function msToTime(ms) {
  const t = new Date(ms)
  return [t.getUTCDate(), t.getUTCMonth() + 1, t.getUTCFullYear(), t.getUTCHours(), t.getUTCMinutes()]
}

function buildLog(source) {
  const entries = listOf(source).slice(-LOG_ENTRIES).map(blankLog)
  const times = entries.map(entryTime).filter(Boolean).map(timeMs)
  const oldest = times.length ? Math.min(...times) : Date.UTC(2026, 0, 15, 12, 0)
  const newest = times.length ? Math.max(...times) : oldest
  const hasWrapped = entries.some((e) => e.some(isWrapped))
  const hasHour24 = entries.some((e) => entryTime(e)?.[3] === 24)
  if (!hasWrapped) {
    const t = msToTime(oldest - DAY_MS)
    entries.push([1, '', false, '', '', '', '', ['', ymd(t[0], t[1], t[2]), t]])
  }
  if (!hasHour24) {
    const [d, m, y] = msToTime(oldest - 2 * DAY_MS)
    entries.push([3, '', '', 0, 0, 0, [d, m, y, 24, 30], false, ''])
  }
  return { entries, newest }
}

// --- made-up second guild ----------------------------------------------------

function buildBank(ctx, memberTemplate, leaverTemplate, ranksMeta, newestLogMs) {
  const names = BANK_NAMES[ctx.flavour]
  const server = GUID_RE.exec(memberTemplate.GUID)?.[1] ?? '1'
  const clone = (r) => structuredClone({ ...r })
  const members = Object.create(null)
  names.members.forEach((name, i) => {
    const r = clone(memberTemplate)
    Object.assign(r, {
      GUID: ctx.newGuid(server), name, level: 20 + i, rankIndex: 1, rankName: ctx.rankList[1] ?? '',
      altGroup: i < 2 ? '1' : '2', bannedInfo: [false, 0, false, ''], reasonBanned: '',
      altsAtTimeOfLeaving: [], mainAtTimeOfLeaving: [],
    })
    members[name] = r
  })
  const leavers = Object.create(null)
  names.leavers.forEach((name, i) => {
    const r = clone(leaverTemplate)
    Object.assign(r, {
      GUID: ctx.newGuid(server), name, level: 30 + i, rankIndex: 2, rankName: ctx.rankList[2] ?? '',
      altGroup: '', bannedInfo: [false, 0, false, ''], reasonBanned: '', altsAtTimeOfLeaving: [], mainAtTimeOfLeaving: [],
    })
    leavers[name] = r
  })
  const birthday = { date: [0, 0], timeUpdated: 0, announced: false, unknown: false }
  const alts = new LuaTable([], [
    ['1', new LuaTable(
      names.members.slice(0, 2).map((n) => ({ name: n, class: members[n].class })),
      [['birthdayInfo', birthday], ['main', names.members[0]], ['timeModified', 1700000000]],
    )],
    ['2', new LuaTable(
      [{ name: names.members[2], class: members[names.members[2]].class }],
      [['birthdayInfo', birthday], ['main', names.members[2]], ['timeModified', 1700000000]],
    )],
  ])
  const t1 = msToTime(newestLogMs + DAY_MS)
  const t2 = msToTime(newestLogMs + DAY_MS + 3600000)
  const log = [
    [3, '', '', 0, 0, 0, t1, false, ''],
    [3, '', '', 0, 0, 0, t2, false, ''],
  ]
  return {
    members: { ...ranksMeta, grmName: ctx.bankKey, ...members },
    leavers,
    alts,
    log,
  }
}

/**
 * @param {string} source text of a real GRM SavedVariables file
 * @param {{flavour: 'forever'|'anniversary'}} options
 * @returns {{lua: string, originalStrings: Set<string>, report: {found: string[], made: string[],
 *   members: number, leavers: number, raisedToLevel10: number}}} `report` holds role ids and
 *   counts only, for the wrapper's summary line
 */
export function anonymiseFixtures(source, { flavour, avoid = [] }) {
  if (!GUILD_KEYS[flavour]) throw new Error(`Unknown flavour: ${flavour}`)
  const gk = GUILD_KEYS[flavour]
  const t = parseTables(source, TABLES)
  for (const name of ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save', 'GRM_Alts', 'GRM_AddonSettings_Save']) {
    if (!isObj(t[name])) throw new Error(`Missing table ${name}`)
  }
  const originalStrings = new Set()
  for (const name of TABLES) if (t[name] !== undefined) collectStrings(t[name], originalStrings)
  for (const str of fileStrings(source)) originalStrings.add(str)

  const memberTable = t.GRM_GuildMemberHistory_Save[gk]
  const leaverTable = t.GRM_PlayersThatLeftHistory_Save[gk]
  if (!isObj(memberTable) || leaverTable === undefined) throw new Error(`Missing guild key for ${flavour}`)
  const altTable = isObj(t.GRM_Alts[gk]) ? t.GRM_Alts[gk] : Object.create(null)

  const members = Object.entries(memberTable).filter(([, v]) => isObj(v)).map(([key, rec]) => ({ key, rec, kind: 'M' }))
  const leavers = (isObj(leaverTable) ? Object.entries(leaverTable) : [])
    .filter(([, v]) => isObj(v)).map(([key, rec]) => ({ key, rec, kind: 'L' }))
  const memberByName = new Map(members.map((m) => [m.rec.name, m]))
  const groups = new Map()
  for (const [id, group] of Object.entries(altTable)) {
    if (!isObj(group)) continue
    const entries = Object.entries(group).filter(([k]) => /^\d+$/.test(k)).map(([, v]) => v)
    groups.set(id, { id, group, members: entries.map((e) => (isObj(e) ? memberByName.get(e.name) : undefined)) })
  }

  const ranks = typeof memberTable.ranks === 'string' ? memberTable.ranks : ''
  const ctx = {
    flavour, gk, bankKey: BANK_KEYS[flavour], members, leavers, groups,
    originals: originalStrings, names: new Map(), guids: new Map(), assigned: new Map(),
    keySentinel: '\u0001keyNeName', report: { found: [], made: [], members: 0, leavers: 0, raisedToLevel10: 0 }, rankList: ranks.split('||').filter(Boolean),
  }
  ctx.rankNames = new Set(ctx.rankList)
  ctx.realWords = forbiddenWords([...originalStrings, ...avoid])

  resolveRoles(ctx)

  // Role names first, so the pool never hands them out.
  const roleNames = ROLE_NAMES[flavour]
  for (const [it, role] of ctx.assigned) {
    const want = roleNames[role]
    const prev = ctx.names.get(it.rec.name)
    if (prev && prev !== want) throw new Error(`Two roles share a record name (${role})`)
    ctx.names.set(it.rec.name, want)
    if (role === 'keyNeName') ctx.names.set(it.key, roleNames.keyNeNameKey)
  }
  // Reported by role id only: a clashing name may equal a real one.
  const fixed = [
    ...Object.entries(roleNames),
    ...BANK_NAMES[flavour].members.map((n, i) => [`bankMember${i + 1}`, n]),
    ...BANK_NAMES[flavour].leavers.map((n, i) => [`bankLeaver${i + 1}`, n]),
  ]
  const clashing = fixed
    .filter(([, n]) => originalStrings.has(n) || nameClashes(n, ctx.realWords))
    .map(([id]) => id)
  if (clashing.length) {
    throw new Error(`The fixed invented names for ${clashing.join(', ')} contain a real name word; choose others`)
  }
  createNamer(ctx)

  // Selection: Forever whole, Anniversary trimmed by whole alt group.
  const limits = LIMITS[flavour]
  const unitOf = (it) => {
    const g = groups.get(it.rec.altGroup)
    return g && g.members.every(Boolean) ? g.members : [it]
  }
  let keptMembers
  let keptLeavers
  if (members.length <= limits.members && leavers.length <= limits.leavers) {
    keptMembers = new Set(members)
    keptLeavers = new Set(leavers)
  } else {
    const leaverGuids = new Set(leavers.map((l) => l.rec.GUID))
    const memberGuids = new Set(members.map((m) => m.rec.GUID))
    keptMembers = new Set()
    for (const it of members) if (ctx.assigned.has(it)) for (const u of unitOf(it)) keptMembers.add(u)
    for (const it of members) {
      if (keptMembers.size >= limits.members) break
      if (keptMembers.has(it)) continue
      const unit = unitOf(it)
      // Groups of up to four only, so a few large groups do not fill the trim.
      if (unit.length > 4 || keptMembers.size + unit.length > limits.members) continue
      if (unit.some((u) => keptMembers.has(u) || ctx.assigned.has(u) || !isClean(u) || leaverGuids.has(u.rec.GUID))) continue
      for (const u of unit) keptMembers.add(u)
    }
    keptLeavers = new Set(leavers.filter((it) => ctx.assigned.has(it)))
    for (const it of leavers) {
      if (keptLeavers.size >= limits.leavers) break
      if (keptLeavers.has(it) || !isClean(it) || memberGuids.has(it.rec.GUID)) continue
      keptLeavers.add(it)
    }
    if (keptMembers.size > limits.members || keptLeavers.size > limits.leavers) {
      throw new Error('The records the tests need do not fit the trimmed fixture')
    }
  }

  // Exactly two characters below level 10 stay below it.
  const lowRoles = new Set(['lowMember', 'lowLeaver', 'level1Leaver'])
  for (const it of [...keptMembers, ...keptLeavers]) {
    if (!lowRoles.has(ctx.assigned.get(it)) && isInt(it.rec.level) && it.rec.level < MIN_LEVEL) {
      it.rec.level = MIN_LEVEL
      ctx.report.raisedToLevel10++
    }
  }

  // Build the main guild, in file order.
  const outMembers = Object.create(null)
  for (const [key, v] of Object.entries(memberTable)) {
    if (isObj(v)) continue
    if (key === 'ranks') outMembers.ranks = ranks
    else if (key === 'grmNumRanks') outMembers.grmNumRanks = typeof v === 'number' ? v : 0
    else if (key === 'grmName') outMembers.grmName = gk
    else if (key === 'grmCreationDate') outMembers.grmCreationDate = CREATION_DATE_PLACEHOLDER
    else if (key === 'grmClubID') outMembers.grmClubID = 900000001
  }
  const metaKeys = Object.keys(outMembers)
  const ordered = Object.create(null)
  for (const [key, v] of Object.entries(memberTable)) {
    if (!isObj(v)) {
      if (metaKeys.includes(key)) ordered[key] = outMembers[key]
      continue
    }
    const it = members.find((m) => m.key === key)
    if (keptMembers.has(it)) ordered[ctx.mapName(it.key)] = sanitiseRecord(it.rec, ctx)
  }
  const outLeavers = Object.create(null)
  for (const it of leavers) if (keptLeavers.has(it)) outLeavers[ctx.mapName(it.key)] = sanitiseRecord(it.rec, ctx)

  const keptGroupIds = new Set([...keptMembers].map((m) => m.rec.altGroup))
  const outAlts = new LuaTable()
  for (const [id, g] of groups) {
    if (!ID_RE.test(id) || !keptGroupIds.has(id)) continue
    outAlts.entries.push([id, sanitiseGroup(g.group, ctx)])
  }

  const log = buildLog(t.GRM_LogReport_Save?.[gk])

  const settings = t.GRM_AddonSettings_Save
  if (typeof settings.VERSION !== 'string' || !VERSION_RE.test(settings.VERSION)) throw new Error('Missing or unexpected VERSION')
  const guildSettings = isObj(settings[gk]) ? settings[gk] : {}
  const sync = Object.create(null)
  for (const k of ['syncEnabled', 'syncBanList']) if (typeof guildSettings[k] === 'boolean') sync[k] = guildSettings[k]

  const memberTemplate = ordered[ROLE_NAMES[flavour].levelTen]
  const leaverTemplate = Object.values(outLeavers).find((r) => !Object.values(roleNames).includes(r.name)) ?? Object.values(outLeavers)[0]
  const ranksMeta = { ...outMembers, grmClubID: 900000002 }
  delete ranksMeta.grmName
  const bank = buildBank(ctx, memberTemplate, leaverTemplate, ranksMeta, log.newest)

  const lua = writeLua([
    ['GRM_PlayersThatLeftHistory_Save', new LuaTable([], [[gk, outLeavers], [ctx.bankKey, bank.leavers]])],
    ['GRM_GuildMemberHistory_Save', new LuaTable([], [[gk, ordered], [ctx.bankKey, bank.members]])],
    ['GRM_LogReport_Save', new LuaTable([], [[gk, log.entries], [ctx.bankKey, bank.log]])],
    ['GRM_AddonSettings_Save', new LuaTable([], [['VERSION', settings.VERSION], [gk, sync]])],
    ['GRM_Alts', new LuaTable([], [[gk, outAlts], [ctx.bankKey, bank.alts]])],
  ])
  ctx.report.members = keptMembers.size
  ctx.report.leavers = keptLeavers.size
  return { lua, originalStrings, report: ctx.report }
}

// ---------------------------------------------------------------------------
// Checks shared by the tests and the wrapper
// ---------------------------------------------------------------------------

function literals(lua) {
  const lits = []
  let rest = ''
  let i = 0
  const text = lua.startsWith(HEADER) ? lua.slice(HEADER.length) : lua
  while (i < text.length) {
    const c = text[i]
    if (c !== '"') {
      rest += c
      i++
      continue
    }
    let s = ''
    i++
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') {
        const n = text[i + 1]
        if (n === 'n') s += '\n'
        else if (n === 'r') s += '\r'
        else if (/\d/.test(n)) {
          const d = /^\d{1,3}/.exec(text.slice(i + 1))[0]
          s += String.fromCharCode(Number(d))
          i += d.length - 1
        } else s += n
        i += 2
      } else s += text[i++]
    }
    i++
    lits.push(s)
    rest += '""'
  }
  return { lits, rest }
}

const SYNTAX_RE = /\s+|[{}[\]=,]|""|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|nil|[A-Za-z_]\w*/y

/**
 * Leak check, the same check as the test `leaves_no_original_string_in_the_output`
 * ("no original string appears anywhere in the output"), with these exemptions:
 * - E1: GRM tokens the spec allows (§ 12.1), exactly: structural keys, class
 *   and race tokens, rank names and the `ranks` string, the guild keys,
 *   `VERSION`, the placeholders, "" and "0".
 * - E2: eight-digit dates and alt-group ID digits (1 to 6 digits).
 * - E3: an occurrence only inside an E1/E2 literal or in Lua syntax (numbers,
 *   booleans, nil, punctuation, the five table names). The `syntax` count
 *   proves nothing else sits outside string literals.
 * - E4: originals shorter than four characters inside a generated name or GUID
 *   (single letters and short fragments occur in any name). The `word` count
 *   separately proves no generated name word equals any real word.
 * - E5: the `-Thunderstrike` realm suffix and the GUID `Player-<server>-`
 *   prefix, which the brief keeps (GRM token and structure).
 * Counts, never strings:
 * - `syntax`: anything outside string literals other than Lua syntax;
 * - `literal`: a literal that is neither a token nor a generated name or GUID;
 * - `collision`: a generated name or GUID equal to an original string;
 * - `substring`: an original string of four or more characters, not a token,
 *   found inside a generated name (realm suffix aside) or GUID hex part;
 * - `word`: a generated name word that breaks the R18 rule (`wordClashes`).
 * `originalStrings` should be every string of both real files; `words`
 * defaults to `forbiddenWords(originalStrings)`.
 */
export function findLeaks(lua, originalStrings, { flavour, words }) {
  const leaks = { syntax: 0, literal: 0, collision: 0, substring: 0, word: 0 }
  const forbidden = words ?? forbiddenWords(originalStrings)
  const { lits, rest } = literals(lua)
  for (let i = 0; i < rest.length;) {
    SYNTAX_RE.lastIndex = i
    const m = SYNTAX_RE.exec(rest)
    if (!m) {
      leaks.syntax++
      i++
      continue
    }
    if (/^[A-Za-z_]/.test(m[0]) && !['true', 'false', 'nil', ...TABLES].includes(m[0])) leaks.syntax++
    i += m[0].length
  }

  let rankStrings = []
  try {
    const t = parseTables(lua, ['GRM_GuildMemberHistory_Save'])
    rankStrings = Object.values(t.GRM_GuildMemberHistory_Save ?? {}).map((g) => g?.ranks).filter((r) => typeof r === 'string')
  } catch {
    leaks.syntax++
  }
  const tokens = new Set([
    '', '0', GUILD_KEYS[flavour], BANK_KEYS[flavour], BAN_REASON_PLACEHOLDER, CREATION_DATE_PLACEHOLDER,
    ...STRUCTURAL_KEYS, ...CLASSES, ...RACES, ...rankStrings, ...rankStrings.flatMap((r) => r.split('||')),
  ])
  const isToken = (s) => tokens.has(s) || DATE8_RE.test(s) || ID_RE.test(s) || VERSION_RE.test(s)

  const generatedParts = []
  for (const s of new Set(lits)) {
    if (isToken(s)) continue
    const isName = isGeneratedName(s, flavour)
    if (!isName && !NEW_GUID_RE.test(s)) {
      leaks.literal++
      continue
    }
    if (originalStrings.has(s)) leaks.collision++
    if (isName) {
      if (nameClashes(s, forbidden)) leaks.word++
      generatedParts.push(s.replace(/-Thunderstrike$/, ''))
    } else {
      generatedParts.push(s.split('-')[2])
    }
  }
  const pieces = new Set()
  for (const g of generatedParts) {
    for (let a = 0; a + 4 <= g.length; a++) for (let b = a + 4; b <= g.length; b++) pieces.add(g.slice(a, b))
  }
  for (const s of originalStrings) {
    if (s.length >= 4 && !isToken(s) && pieces.has(s)) leaks.substring++
  }
  return { count: leaks.syntax + leaks.literal + leaks.collision + leaks.substring + leaks.word, ...leaks }
}

/**
 * Checks that the anonymised output still holds every record the app's tests
 * need (see the module docblock). Returns the ids of missing shapes.
 */
export function checkShapes(lua, { flavour }) {
  const missing = []
  const need = (ok, id) => { if (!ok) missing.push(id) }
  const gk = GUILD_KEYS[flavour]
  const bank = BANK_KEYS[flavour]
  const names = ROLE_NAMES[flavour]
  let t
  try {
    t = parseTables(lua, TABLES)
  } catch {
    return ['parse']
  }
  const recs = (table, key) => Object.entries(t[table]?.[key] ?? {}).filter(([, v]) => isObj(v))
  const M = recs('GRM_GuildMemberHistory_Save', gk)
  const L = recs('GRM_PlayersThatLeftHistory_Save', gk)
  const m = (n) => M.find(([, r]) => r.name === n)?.[1]
  const l = (n) => L.find(([, r]) => r.name === n)?.[1]
  const alts = t.GRM_Alts?.[gk] ?? {}
  const groupMembers = (g) => Object.entries(g).filter(([k]) => /^\d+$/.test(k)).map(([, v]) => v.name)

  const guild = t.GRM_GuildMemberHistory_Save?.[gk] ?? {}
  const rankList = typeof guild.ranks === 'string' ? guild.ranks.split('||').filter(Boolean) : []
  need(rankList.length === 10 && rankList.filter((n) => n === 'Officer').length === (flavour === 'forever' ? 3 : 2), 'ranks')
  need(guild.grmNumRanks === 10, 'grmNumRanks')
  const nonMemberKeys = Object.entries(guild).filter(([, v]) => !isObj(v)).map(([k]) => k).sort()
  need(nonMemberKeys.join() === [...GUILD_META].sort().join(), 'nonMemberKeys')
  need(m(names.guildMaster)?.rankIndex === 0, 'guildMaster')
  need(m(names.liane), 'liane')
  if (flavour === 'forever') {
    need(m(names.pellBakewell), 'pellBakewell')
    need(m(names.pellAshdown), 'pellAshdown')
  }
  const un = m(names.untrustedNewest)
  need(un && un.joinDateHist[0][5] === false && un.joinDateHist.slice(1).some((e) => e[5] === true) &&
    un.joinDateHist[0][4] > latestEpoch(un), 'untrustedNewest')
  const nt = m(names.noTrusted)
  need(nt && !nt.joinDateHist.some((e) => e[5] === true) && !nt.rankHist.some((e) => e[6] === true), 'noTrusted')
  need(l(names.trustedEpoch1)?.joinDateHist.some((e) => e[5] === true && e[4] === 1), 'trustedEpoch1')
  const mv = m(names.malformedValidate)
  need(mv && typeof mv.rankHist[0][4] === 'number' && mv.rankHist[0][5] === true, 'malformedValidate')
  need(m(names.impossibleDates) && hasImpossibleDates(m(names.impossibleDates)), 'impossibleDates')
  need(l(names.leaveMismatch) && hasLeaveMismatch(l(names.leaveMismatch)), 'leaveMismatch')
  if (flavour === 'anniversary') {
    const lo = l(names.level1Leaver)
    need(lo && lo.level === 1 && lo.rankIndex === 99 && lo.race === '', 'level1Leaver')
  } else {
    const lo = l(names.lowLeaver)
    need(lo && lo.level === 9 && lo.bannedInfo[0] === true, 'lowLeaver')
  }
  const gm = m(names.guidBoth)
  const gl = l(names.guidBoth)
  need(gm && gl && gm.GUID === gl.GUID && latestEpoch(gm) > latestEpoch(gl), 'guidBoth')
  need(t.GRM_PlayersThatLeftHistory_Save?.[gk]?.[names.keyNeNameKey]?.name === names.keyNeName, 'keyNeName')
  const lm = m(names.lowMember)
  const lg = lm && alts[lm.altGroup]
  need(lm && lm.level === 9 && lg && groupMembers(lg).length === 2 && lg.main === names.lowMember &&
    groupMembers(lg).includes(names.lowPartner) && m(names.lowPartner)?.level >= MIN_LEVEL, 'lowMember')
  need(M.filter(([, r]) => r.level < MIN_LEVEL).length === 1 && L.filter(([, r]) => r.level < MIN_LEVEL).length === 1, 'exactlyTwoBelowLevel10')
  need(m(names.levelTen)?.level === MIN_LEVEL, 'levelTen')
  const b = l(names.banned)
  need(b && b.bannedInfo[0] === true && b.bannedInfo[2] === false && typeof b.bannedInfo[1] === 'number' &&
    b.bannedInfo[1] > 0 && b.bannedInfo[3] !== '' && b.reasonBanned === BAN_REASON_PLACEHOLDER, 'banned')
  const u = l(names.unbanned)
  need(u && u.bannedInfo[0] === false && u.bannedInfo[2] === true && u.bannedInfo[1] > 0 &&
    u.bannedInfo[3] === names.guildMaster && u.reasonBanned === '', 'unbanned')
  const sizes = Object.values(alts).map((g) => groupMembers(g).length)
  need(sizes.includes(1), 'oneMemberAltGroup')
  need(sizes.some((n) => n >= 2), 'multiMemberAltGroup')
  const log = listOf(t.GRM_LogReport_Save?.[gk])
  need(log.some((e) => listOf(e).some(isTime)), 'bareLogDate')
  need(log.some((e) => listOf(e).some(isWrapped)), 'wrappedLogDate')
  need(log.some((e) => entryTime(e)?.[3] === 24), 'hour24LogTime')
  need(log.length <= LOG_ENTRIES + 2, 'logTrimmed')
  const newest = Math.max(...log.map(entryTime).filter(Boolean).map(timeMs))
  const bankLog = listOf(t.GRM_LogReport_Save?.[bank])
  need(bankLog.length && bankLog.every((e) => timeMs(entryTime(e)) > newest), 'bankLogNewer')
  need(recs('GRM_GuildMemberHistory_Save', bank).length >= 2 && recs('GRM_PlayersThatLeftHistory_Save', bank).length >= 1 &&
    Object.values(t.GRM_Alts?.[bank] ?? {}).some((g) => groupMembers(g).length >= 2), 'bankGuild')
  const s = t.GRM_AddonSettings_Save ?? {}
  need(Object.keys(s).sort().join() === ['VERSION', gk].sort().join() &&
    Object.keys(s[gk] ?? {}).sort().join() === 'syncBanList,syncEnabled', 'settings')
  if (flavour === 'anniversary') {
    need(M.length <= LIMITS.anniversary.members && L.length <= LIMITS.anniversary.leavers, 'anniversaryTrim')
  }
  return missing
}
