import { describe, it, expect } from 'vitest'
import {
  anonymiseFixtures,
  findLeaks,
  checkShapes,
  ROLE_NAMES,
  GUILD_KEYS,
  BANK_KEYS,
  BAN_REASON_PLACEHOLDER,
  STRUCTURAL_KEYS,
  fileStrings,
  forbiddenWords,
  wordClashes,
} from './anonymiseFixtures.js'
import { parseTables } from '../src/worker/parseTables.js'
import { sliceTables } from '../src/worker/sliceTables.js'

// ---------------------------------------------------------------------------
// Inline sources. Every name, note and GUID here is invented for the test.
// The emitter below is deliberately independent of the module's serialiser.
// ---------------------------------------------------------------------------

const TABLE_NAMES = [
  'GRM_PlayersThatLeftHistory_Save',
  'GRM_GuildMemberHistory_Save',
  'GRM_LogReport_Save',
  'GRM_AddonSettings_Save',
  'GRM_Alts',
]

class Mixed {
  constructor(list, map) {
    this.list = list
    this.map = map
  }
}

function lua(v) {
  if (v === null) return 'nil'
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v !== 'object') return String(v)
  if (Array.isArray(v)) return '{\n' + v.map((x) => lua(x) + ',\n').join('') + '}'
  if (v instanceof Mixed) {
    return '{\n' + v.list.map((x) => lua(x) + ',\n').join('') +
      Object.entries(v.map).map(([k, x]) => `[${JSON.stringify(k)}] = ${lua(x)},\n`).join('') + '}'
  }
  return '{\n' + Object.entries(v).map(([k, x]) => `[${JSON.stringify(k)}] = ${lua(x)},\n`).join('') + '}'
}

const FIRSTS = [
  'Agatha', 'Barnaby', 'Cuthbert', 'Dorcas', 'Ebenezer', 'Florizel', 'Gertrude', 'Horatio', 'Ignatius',
  'Jemima', 'Lavinia', 'Mortimer', 'Octavia', 'Prudence', 'Quentin', 'Rupert', 'Seraphina',
  'Thaddeus', 'Ursuline', 'Valentine', 'Winifred', 'Xavier', 'Yolanda', 'Zachariah', 'Ambrose', 'Beatrix',
  'Clement', 'Drusilla', 'Erasmus',
]

function inventedName(i, flavour) {
  const base = FIRSTS[i % FIRSTS.length] + (i >= FIRSTS.length ? 'x' + Math.floor(i / FIRSTS.length) : '')
  return flavour === 'forever' ? `${base} Origname` : `${base}origname-Thunderstrike`
}

const guid = (i) => `Player-1111-${(0xaaaa0000 + i).toString(16).toUpperCase()}`
// Ten invented rank lists, `Officer` three times in Forever and twice in
// Anniversary, as in the real files (spec § 4.2).
const RANKS = {
  forever: 'Officer||Officer||Officer||Veteran||Member||Initiate||Recruit||Social||Altkeeper||Inactive',
  anniversary: 'Officer||Officer||Warden||Veteran||Member||Initiate||Recruit||Social||Altkeeper||Inactive',
}
const rankList = (flavour) => RANKS[flavour].split('||')

function record(i, flavour, o = {}) {
  const epoch = 1760000000 + i * 1000
  const rankIndex = o.rankIndex ?? (i === 0 ? 0 : 4)
  const r = {
    GUID: guid(i),
    note: `SECRET public note number ${i}`,
    customNote: [true, 3, inventedName(i, flavour), `SECRET custom note ${i}`],
    zone: 'Secret Zone Of Testing',
    class: o.class ?? 'MAGE',
    HC: { isDead: false, timeOfDeath: [0, 0, 0, 0, 0, false] },
    bannedInfo: o.bannedInfo ?? [false, 0, false, ''],
    level: o.level ?? 40,
    rankName: rankList(flavour)[rankIndex] ?? '',
    altsAtTimeOfLeaving: o.altsAtTimeOfLeaving ?? [],
    prof1: [171, 300],
    birthdayInfo: { date: [14, 2], timeUpdated: 1700000000, announced: false, unknown: false },
    name: inventedName(i, flavour),
    lastOnlineTime: [0, 1, 2, 3],
    lastOnline: 12,
    altGroup: o.altGroup ?? '',
    prof2: [],
    rankHist: o.rankHist ?? [[rankList(flavour)[rankIndex] ?? '', 3, 3, 2026, '20260303', epoch + 500, true, 1, 0]],
    reasonBanned: o.reasonBanned ?? '',
    joinDateHist: o.joinDateHist ?? [[2, 2, 2026, '20260202', epoch, true, 1]],
    race: o.race ?? 'Human',
    rankIndex,
    officerNote: `SECRET officer note ${i}`,
    nickInfo: { nickname: `Secretnick${i}`, editedDetails: [inventedName(i, flavour), [1, 2, 2026], 1700000000], shareNickAmongAlts: false },
    mainAtTimeOfLeaving: o.mainAtTimeOfLeaving ?? [],
    timeEnteredZone: 99,
  }
  return r
}

/**
 * Builds a GRM-shaped source: `members` current members (in alt groups of the
 * sizes given), `leavers` leavers, a log and settings. Members 0..n.
 */
function buildSource(flavour, { members = 20, leavers = 12, groupSizes = [2, 3, 2, 1], extraLeaverRefs = true } = {}) {
  const gk = GUILD_KEYS[flavour]
  const mem = {}
  const alts = {}
  let gid = 7
  let mi = 0
  const sizes = [...groupSizes]
  while (mi < members) {
    const size = Math.min(sizes.shift() ?? 1, members - mi)
    const id = String(gid++)
    const list = []
    for (let k = 0; k < size; k++) {
      const r = record(mi, flavour, { altGroup: id })
      mem[r.name] = r
      list.push({ name: r.name, class: r.class })
      mi++
    }
    alts[id] = new Mixed(list, {
      birthdayInfo: { date: [9, 9], timeUpdated: 1700000001, announced: true, unknown: false },
      main: list[0].name,
      timeModified: 1700000100 + gid,
    })
  }
  const memberTable = {
    grmName: gk,
    grmCreationDate: '7-07-2019',
    grmClubID: 4242424242,
    grmNumRanks: 10,
    ranks: RANKS[flavour],
    ...mem,
  }
  const left = {}
  for (let j = 0; j < leavers; j++) {
    const i = 100 + j
    const epoch = 1750000000 + j * 1000
    const o = {
      joinDateHist: [
        [5, 5, 2026, '20260505', epoch + 900, true, 2],
        [1, 1, 2026, '20260101', epoch, true, 1],
      ],
      rankHist: [
        ['Member', 5, 5, 2026, '20260505', epoch + 900, true, 3],
        ['Member', 1, 1, 2026, '20260101', epoch, true, 1, 0],
      ],
    }
    if (extraLeaverRefs && j === 0) {
      o.altsAtTimeOfLeaving = [[inventedName(0, flavour), 'MAGE', guid(0), 3]]
      o.mainAtTimeOfLeaving = [inventedName(0, flavour), guid(0), 'MAGE']
    }
    if (j === 1) {
      o.bannedInfo = [true, 1755555555, false, inventedName(0, flavour)]
      o.reasonBanned = 'SECRET ban reason text'
    }
    const r = record(i, flavour, o)
    left[r.name] = r
  }
  const log = []
  for (let k = 0; k < 6; k++) {
    log.push([3, `|cff00ff00${inventedName(k, flavour)}|r SECRET promoted`, 'SECRET', 1, 2, 3, [10 + k, 10, 2026, 12, 30], false, 'SECRET'])
  }
  log.push([1, 'SECRET wrapped', true, 'SECRET a', 'SECRET b', 'SECRET c', 'SECRET d', ['SECRET display text', '20260920', [20, 9, 2026, 8, 15]]])
  log.push([22, 'SECRET x', 'SECRET y', 4, [1, 11, 2026, 9, 0], ['SECRET nested']])
  const settings = {
    VERSION: 'R1.99521',
    [gk]: { syncEnabled: true, syncBanList: true, SECRETsetting: 'SECRET setting value' },
    [inventedName(29, flavour)]: { SECRETcharacterSetting: 'SECRET per-character value' },
  }
  return [
    `GRM_PlayersThatLeftHistory_Save = ${lua({ [gk]: left })}`,
    `GRM_GuildMemberHistory_Save = ${lua({ [gk]: memberTable })}`,
    `GRM_LogReport_Save = ${lua({ [gk]: log })}`,
    `GRM_AddonSettings_Save = ${lua(settings)}`,
    `GRM_Alts = ${lua({ [gk]: alts })}`,
    `GRM_Misc = ${lua({ SECRETmisc: 'SECRET misc value' })}`,
  ].join('\n') + '\n'
}

const parse = (text) => parseTables(text, TABLE_NAMES)

function stringLiterals(text) {
  const out = []
  const re = /"((?:[^"\\]|\\.)*)"/g
  let m
  while ((m = re.exec(text))) out.push(JSON.parse(`"${m[1].replace(/\\(\d{1,3})/g, (_, d) => `\\u${Number(d).toString(16).padStart(4, '0')}`)}"`))
  return out
}

const records = (t, table, gk) => Object.entries(t[table][gk]).filter(([, v]) => v && typeof v === 'object')
const byName = (t, table, gk, name) => records(t, table, gk).find(([, r]) => r.name === name)?.[1]

describe.each(['forever', 'anniversary'])('anonymiseFixtures (%s)', (flavour) => {
  const gk = GUILD_KEYS[flavour]
  const source = buildSource(flavour)
  const { lua: out, originalStrings } = anonymiseFixtures(source, { flavour })
  const t = parse(out)
  const roles = ROLE_NAMES[flavour]
  const original = parse(source)

  // Map an original member name to its generated name via the GUID chain:
  // the member's generated record holds the same position in GRM_Alts.
  const generatedNameOfMember0 = () => {
    const altsOut = Object.values(t.GRM_Alts[gk])
    // member 0 is the main and first entry of the first group in the source
    const first = Object.entries(original.GRM_Alts[gk])[0][0]
    return t.GRM_Alts[gk][first]['1'].name ?? altsOut[0]['1'].name
  }

  it('leaves_no_original_string_in_the_output', () => {
    expect(originalStrings.size).toBeGreaterThan(50)
    expect(originalStrings.has(inventedName(0, flavour))).toBe(true)
    expect(originalStrings.has('SECRET ban reason text')).toBe(true)

    const generated = new Set(Object.values(roles).concat(Object.values(ROLE_NAMES[flavour])))
    const ranks = new Set(rankList(flavour).concat([RANKS[flavour]]))
    const tokens = new Set([
      '', '0', gk, BANK_KEYS[flavour], 'R1.99521', 'MAGE', 'Human', BAN_REASON_PLACEHOLDER, ...STRUCTURAL_KEYS, ...ranks,
    ])
    const isToken = (s) => tokens.has(s) || /^\d{8}$/.test(s) || /^\d{1,6}$/.test(s)
    const allMemberNames = new Set()
    for (const table of ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save']) {
      for (const key of Object.keys(t[table])) for (const [k, r] of records(t, table, key)) {
        allMemberNames.add(k)
        allMemberNames.add(r.name)
      }
    }
    for (const s of stringLiterals(out)) {
      const ok =
        tokens.has(s) ||
        generated.has(s) ||
        allMemberNames.has(s) ||
        /^\d{8}$/.test(s) ||
        /^\d{1,6}$/.test(s) ||
        /^Player-\d+-[0-9A-F]{8}$/.test(s) ||
        /^\d{1,2}-\d{2}-\d{4}$/.test(s)
      expect(ok, `unexpected literal kind (length ${s.length})`).toBe(true)
      expect(originalStrings.has(s) && !isToken(s), 'an original string survived as a literal').toBe(false)
    }
    // Generated player names never come from the originals.
    for (const n of allMemberNames) expect(originalStrings.has(n)).toBe(false)
    for (const s of originalStrings) {
      if (isToken(s)) continue
      expect(out.includes(s), 'an original string appears in the output').toBe(false)
    }
    expect(findLeaks(out, originalStrings, { flavour }).count).toBe(0)
  })

  it('renames_alts_at_time_of_leaving_and_main_at_time_of_leaving', () => {
    const member0 = generatedNameOfMember0()
    const leaver = records(t, 'GRM_PlayersThatLeftHistory_Save', gk).find(([, r]) => r.altsAtTimeOfLeaving.length)?.[1]
    expect(leaver).toBeDefined()
    expect(leaver.altsAtTimeOfLeaving[0][0]).toBe(member0)
    expect(leaver.mainAtTimeOfLeaving[0]).toBe(member0)
    const member = byName(t, 'GRM_GuildMemberHistory_Save', gk, member0)
    expect(leaver.altsAtTimeOfLeaving[0][2]).toBe(member.GUID)
    expect(leaver.mainAtTimeOfLeaving[1]).toBe(member.GUID)
    expect(leaver.altsAtTimeOfLeaving[0][1]).toBe('MAGE')
    expect(leaver.altsAtTimeOfLeaving[0][3]).toBe(3)
    expect(member.GUID).not.toBe(guid(0))
  })

  it('renames_the_names_inside_grm_alts_member_entries', () => {
    const memberNames = new Set(records(t, 'GRM_GuildMemberHistory_Save', gk).map(([, r]) => r.name))
    let entries = 0
    for (const group of Object.values(t.GRM_Alts[gk])) {
      for (const [k, m] of Object.entries(group)) {
        if (!/^\d+$/.test(k)) continue
        entries++
        expect(memberNames.has(m.name)).toBe(true)
        expect(originalStrings.has(m.name)).toBe(false)
        expect(m.class).toBe('MAGE')
      }
      expect(memberNames.has(group.main)).toBe(true)
    }
    expect(entries).toBe(20)
  })

  it('renames_each_player_consistently_across_tables', () => {
    const name = generatedNameOfMember0()
    const memberEntry = records(t, 'GRM_GuildMemberHistory_Save', gk).find(([, r]) => r.name === name)
    expect(memberEntry[0]).toBe(name) // table key
    const groupId = memberEntry[1].altGroup
    expect(t.GRM_Alts[gk][groupId].main).toBe(name)
    expect(t.GRM_Alts[gk][groupId]['1'].name).toBe(name)
    const leavers = records(t, 'GRM_PlayersThatLeftHistory_Save', gk).map(([, r]) => r)
    expect(leavers.some((r) => r.altsAtTimeOfLeaving.some((a) => a[0] === name))).toBe(true)
    // the source's banned leaver was banned by member 0
    const banned = leavers.filter((r) => r.bannedInfo[0] === true && r.name === roles.banned)
    expect(banned).toHaveLength(1)
    expect(banned[0].bannedInfo[3]).toBe(name)
    expect(banned[0].reasonBanned).toBe(BAN_REASON_PLACEHOLDER)
  })

  it('blanks_notes_and_free_text', () => {
    for (const table of ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save']) {
      for (const key of Object.keys(t[table])) {
        for (const [, r] of records(t, table, key)) {
          expect(r.note).toBe('')
          expect(r.officerNote).toBe('')
          expect(r.zone).toBe('')
          expect(r.customNote.filter((x) => typeof x === 'string')).toEqual(['', ''])
          expect(r.customNote[1]).toBe(0)
          expect(r.nickInfo.nickname).toBe('')
          expect(r.nickInfo.editedDetails[0]).toBe('')
          expect(r.nickInfo.editedDetails[2]).toBe(0)
          expect(r.birthdayInfo.date).toEqual([0, 0])
          expect(r.birthdayInfo.timeUpdated).toBe(0)
          expect(r.prof1.every((x) => x === 0)).toBe(true)
          expect(r.prof2.every((x) => x === 0)).toBe(true)
        }
      }
    }
    for (const key of Object.keys(t.GRM_Alts)) {
      for (const g of Object.values(t.GRM_Alts[key])) {
        expect(g.birthdayInfo.date).toEqual([0, 0])
        expect(g.birthdayInfo.timeUpdated).toBe(0)
      }
    }
    // Settings keep only VERSION and the guild key's two sync booleans.
    expect(Object.keys(t.GRM_AddonSettings_Save).sort()).toEqual(['VERSION', gk].sort())
    expect({ ...t.GRM_AddonSettings_Save[gk] }).toEqual({ syncEnabled: true, syncBanList: true })
    expect(out).not.toContain('SECRET')
    expect(out).not.toContain('Secretnick')
    expect(out).not.toContain('origname')
    expect(out).not.toContain('Origname')
  })

  it('blanks_every_string_in_the_log', () => {
    const log = t.GRM_LogReport_Save[gk]
    const walk = (v, path) => {
      if (Array.isArray(v)) {
        const wrapped = v.length === 3 && typeof v[1] === 'string' && /^\d{8}$/.test(v[1]) && Array.isArray(v[2])
        v.forEach((x, i) => {
          if (wrapped && i === 1) return
          walk(x, path + '/' + i)
        })
      } else if (typeof v === 'string') {
        expect(v, `log string at ${path}`).toBe('')
      }
    }
    log.forEach((e, i) => walk(e, String(i)))
    // numbers, booleans and the date lists are unchanged
    const src = original.GRM_LogReport_Save[gk]
    const promoted = log.find((e) => e[0] === 3 && e[6][0] === 10)
    expect(promoted).toEqual([3, '', '', 1, 2, 3, [10, 10, 2026, 12, 30], false, ''])
    const wrapped = log.find((e) => e[0] === 1 && Array.isArray(e[7]) && e[7][1] === '20260920')
    expect(wrapped[7]).toEqual(['', '20260920', [20, 9, 2026, 8, 15]])
    const nested = log.find((e) => e[0] === 22)
    expect(nested).toEqual([22, '', '', 4, [1, 11, 2026, 9, 0], ['']])
    expect(src.length).toBe(8)
    // the made-up second guild's log holds a newer time than Regrowth's
    expect(t.GRM_LogReport_Save[BANK_KEYS[flavour]].length).toBeGreaterThan(0)
    expect(out).not.toContain('|c')
  })

  it('keeps_the_shapes_the_app_tests_need', () => {
    expect(checkShapes(out, { flavour })).toEqual([])
    // spot-check a few directly
    const m = (n) => byName(t, 'GRM_GuildMemberHistory_Save', gk, n)
    const l = (n) => byName(t, 'GRM_PlayersThatLeftHistory_Save', gk, n)
    expect(m(roles.guildMaster).rankIndex).toBe(0)
    expect(m(roles.impossibleDates).joinDateHist).toContainEqual(expect.arrayContaining([31, 4, 2026, '20260431', true, 1]))
    expect(m(roles.lowMember).level).toBe(9)
    expect(m(roles.levelTen).level).toBe(10)
    expect(m(roles.guidBoth).GUID).toBe(l(roles.guidBoth).GUID)
    expect(t.GRM_PlayersThatLeftHistory_Save[gk][roles.keyNeNameKey].name).toBe(roles.keyNeName)
    expect(l(roles.unbanned).bannedInfo).toEqual([false, expect.any(Number), true, roles.guildMaster])
    expect(l(roles.unbanned).reasonBanned).toBe('')
    if (flavour === 'forever') {
      expect(m(roles.liane)).toBeDefined()
      expect(m(roles.pellBakewell)).toBeDefined()
      expect(m(roles.pellAshdown)).toBeDefined()
      expect(roles.pellBakewell.split(' ')[0]).toBe(roles.pellAshdown.split(' ')[0])
      expect(l(roles.lowLeaver).level).toBe(9)
    } else {
      expect(m(roles.liane)).toBeDefined()
      expect(l(roles.level1Leaver)).toMatchObject({ level: 1, rankIndex: 99, race: '' })
    }
  })

  it('writes_lua_that_parses_back_and_slices_every_table', () => {
    const sliced = sliceTables(out, TABLE_NAMES)
    expect([...sliced.keys()].sort()).toEqual([...TABLE_NAMES].sort())
    expect(Object.keys(t).sort()).toEqual([...TABLE_NAMES].sort())
    for (const table of ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save', 'GRM_Alts', 'GRM_LogReport_Save']) {
      expect(Object.keys(t[table]).sort()).toEqual([gk, BANK_KEYS[flavour]].sort())
    }
    expect(t.GRM_GuildMemberHistory_Save[gk].ranks).toBe(RANKS[flavour])
    expect(t.GRM_GuildMemberHistory_Save[gk].grmNumRanks).toBe(10)
    expect(t.GRM_AddonSettings_Save.VERSION).toBe('R1.99521')
    expect(out).not.toContain('GRM_Misc')
  })

  it('generates_names_in_the_flavours_format', () => {
    const shape = flavour === 'forever' ? /^\S+ \S+$/ : /^[^\s-]+-Thunderstrike$/
    const names = new Set()
    for (const table of ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save']) {
      for (const key of Object.keys(t[table])) {
        for (const [k, r] of records(t, table, key)) {
          names.add(k)
          names.add(r.name)
          if (r.bannedInfo[3]) names.add(r.bannedInfo[3])
          for (const a of r.altsAtTimeOfLeaving) names.add(a[0])
          if (r.mainAtTimeOfLeaving.length) names.add(r.mainAtTimeOfLeaving[0])
        }
      }
    }
    for (const key of Object.keys(t.GRM_Alts)) {
      for (const g of Object.values(t.GRM_Alts[key])) {
        names.add(g.main)
        for (const [k, m] of Object.entries(g)) if (/^\d+$/.test(k)) names.add(m.name)
      }
    }
    expect(names.size).toBeGreaterThan(30)
    for (const n of names) expect(n).toMatch(shape)
    for (const n of Object.values(roles)) expect(n).toMatch(shape)
  })

  it('is_deterministic', () => {
    expect(anonymiseFixtures(source, { flavour }).lua).toBe(out)
  })
})

describe('anonymiseFixtures (shared behaviour)', () => {
  it.each(['forever', 'anniversary'])('keeps_an_accented_name_round_trip (%s)', (flavour) => {
    const { lua: out } = anonymiseFixtures(buildSource(flavour), { flavour })
    const t = parse(out)
    const name = ROLE_NAMES[flavour].liane
    expect(name).toMatch(/é/)
    expect(byName(t, 'GRM_GuildMemberHistory_Save', GUILD_KEYS[flavour], name)).toBeDefined()
    expect(out).toContain(name)
  })

  it('trims_anniversary_to_50_members_and_100_leavers', () => {
    const source = buildSource('anniversary', { members: 70, leavers: 130, groupSizes: [2, 3, 2, 1, 4] })
    const { lua: out, originalStrings } = anonymiseFixtures(source, { flavour: 'anniversary' })
    const t = parse(out)
    const gk = GUILD_KEYS.anniversary
    expect(records(t, 'GRM_GuildMemberHistory_Save', gk)).toHaveLength(50)
    expect(records(t, 'GRM_PlayersThatLeftHistory_Save', gk)).toHaveLength(100)
    expect(checkShapes(out, { flavour: 'anniversary' })).toEqual([])
    expect(findLeaks(out, originalStrings, { flavour: 'anniversary' }).count).toBe(0)
    // every alt group entry resolves to a kept member
    const names = new Set(records(t, 'GRM_GuildMemberHistory_Save', gk).map(([, r]) => r.name))
    for (const g of Object.values(t.GRM_Alts[gk])) {
      for (const [k, m] of Object.entries(g)) if (/^\d+$/.test(k)) expect(names.has(m.name)).toBe(true)
    }
  })

  it('keeps_the_forever_fixture_whole', () => {
    const source = buildSource('forever', { members: 30, leavers: 14 })
    const t = parse(anonymiseFixtures(source, { flavour: 'forever' }).lua)
    expect(records(t, 'GRM_GuildMemberHistory_Save', 'Regrowth')).toHaveLength(30)
    expect(records(t, 'GRM_PlayersThatLeftHistory_Save', 'Regrowth')).toHaveLength(14)
  })

  it('find_leaks_reports_a_planted_original_string', () => {
    const source = buildSource('forever')
    const { lua: out, originalStrings } = anonymiseFixtures(source, { flavour: 'forever' })
    const planted = out.replace('["note"] = ""', '["note"] = "Agatha Origname"')
    expect(planted).not.toBe(out)
    expect(findLeaks(planted, originalStrings, { flavour: 'forever' }).count).toBeGreaterThan(0)
    const planted2 = out.replace('["note"] = ""', '["note"] = "some invented free text"')
    expect(findLeaks(planted2, originalStrings, { flavour: 'forever' }).count).toBeGreaterThan(0)
  })

  it('never_uses_a_name_word_found_anywhere_in_the_file', () => {
    // The pool's first Forever names start with these invented words; put them
    // in a table the anonymiser does not otherwise read, and in `avoid`.
    const source = buildSource('forever').replace(
      'GRM_Misc = {',
      'GRM_Misc = {\n["Elowen"] = "Briar-Cassia",',
    )
    const { lua: out, originalStrings } = anonymiseFixtures(source, { flavour: 'forever', avoid: ['Dorian x'] })
    expect(originalStrings.has('Briar-Cassia')).toBe(true)
    const t = parse(out)
    const words = new Set()
    for (const table of ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save']) {
      for (const key of Object.keys(t[table])) for (const [, r] of records(t, table, key)) for (const w of r.name.split(' ')) words.add(w)
    }
    for (const banned of ['Elowen', 'Briar', 'Cassia', 'Dorian']) expect(words.has(banned)).toBe(false)
    expect(findLeaks(out, originalStrings, { flavour: 'forever' }).count).toBe(0)
  })

  it('never_uses_a_name_containing_a_forbidden_word_of_four_letters', () => {
    const { lua: out } = anonymiseFixtures(buildSource('forever'), { flavour: 'forever', avoid: ['wood', 'Elm'] })
    const names = stringLiterals(out).filter((s) => / /.test(s))
    expect(names.some((n) => /wood/i.test(n))).toBe(false)
    expect(names.some((n) => n.split(' ').some((w) => w.toLowerCase() === 'elm'))).toBe(false)
    // a three-letter word only blocks an equal name word, not a containing one
    expect(wordClashes('Helmsby', forbiddenWords(['Elm']))).toBe(false)
    expect(wordClashes('Elm', forbiddenWords(['elm']))).toBe(true)
    expect(wordClashes('Applewood', forbiddenWords(['|cff00ff00Wood|r joined']))).toBe(true)
  })

  it('refuses_a_fixed_name_that_clashes_naming_only_the_role', () => {
    expect(() => anonymiseFixtures(buildSource('forever'), { flavour: 'forever', avoid: ['Greatoak'] })).toThrow(
      /guildMaster/,
    )
    try {
      anonymiseFixtures(buildSource('forever'), { flavour: 'forever', avoid: ['Greatoak'] })
    } catch (e) {
      expect(e.message).not.toContain('Greatoak')
    }
  })

  it('find_leaks_counts_a_generated_word_found_in_the_originals', () => {
    const source = buildSource('forever')
    const { lua: out, originalStrings } = anonymiseFixtures(source, { flavour: 'forever' })
    const generated = parse(out).GRM_GuildMemberHistory_Save.Regrowth
    const name = Object.values(generated).find((r) => r && typeof r === 'object' && !Object.values(ROLE_NAMES.forever).includes(r.name)).name
    const withWord = new Set([...originalStrings, `note about ${name.split(' ')[1]}`])
    const leaks = findLeaks(out, withWord, { flavour: 'forever' })
    expect(leaks.word).toBeGreaterThan(0)
    expect(leaks.count).toBeGreaterThan(0)
  })

  it('reads_every_string_literal_in_the_file', () => {
    const strings = fileStrings('X = { ["a b"] = "say \\"hi\\"", c = "line\\none", d = "\\195\\169" }\nY = { "z" }')
    expect([...strings].sort()).toEqual(['a b', 'é', 'line\none', 'say "hi"', 'z'].sort())
  })

  it('refuses_a_source_without_the_guild_key', () => {
    const source = buildSource('forever').replaceAll('"Regrowth"', '"Elsewhere"')
    expect(() => anonymiseFixtures(source, { flavour: 'forever' })).toThrow(/guild key/)
  })
})

describe('checkShapes guards the guild rank list and non-member keys', () => {
  const { lua: out } = anonymiseFixtures(buildSource('forever'), { flavour: 'forever' })

  it('flags_a_rank_list_without_ten_names_or_three_officers', () => {
    const fewer = out.replace(RANKS.forever, 'Officer||Officer||Officer||Veteran||Member||Initiate||Recruit||Social||Altkeeper')
    expect(checkShapes(fewer, { flavour: 'forever' })).toContain('ranks')
    const twoOfficers = out.replace(RANKS.forever, RANKS.anniversary)
    expect(checkShapes(twoOfficers, { flavour: 'forever' })).toContain('ranks')
  })

  it('flags_a_wrong_rank_count', () => {
    expect(checkShapes(out.replace('["grmNumRanks"] = 10', '["grmNumRanks"] = 9'), { flavour: 'forever' })).toContain('grmNumRanks')
  })

  it('flags_a_missing_non_member_key', () => {
    const lines = out.split('\n')
    lines.splice(lines.findIndex((l) => l.startsWith('["grmClubID"]')), 1)
    expect(checkShapes(lines.join('\n'), { flavour: 'forever' })).toContain('nonMemberKeys')
  })
})
