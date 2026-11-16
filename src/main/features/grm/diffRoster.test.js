import { describe, it, expect } from 'vitest'
import { fingerprintSnapshot } from './fingerprint.js'
import { diffRoster } from './diffRoster.js'

const m = (guid, name = guid) => ({
  guid, name, rankIndex: 1, level: 60, class: 'MAGE', race: 'Gnome', altGroup: null, history: [], epoch: 0
})
const l = (guid) => ({ guid, name: guid, rankIndex: 1, level: 60, class: 'MAGE', race: 'Gnome', history: [], epoch: 0 })
const g = (id, members) => ({ id, main: null, members, epoch: 0 })
const b = (guid, reason = null) => ({
  guid, name: guid, unbanned: false, bannedAt: null, bannedBy: null, reason, epoch: 0
})

function snap(over = {}) {
  return {
    ranks: ['GM', 'Officer'],
    members: [m('M1'), m('M2')],
    leavers: [l('L1')],
    altGroups: [g('A1', ['M1', 'M2'])],
    bans: [b('B1')],
    ...over
  }
}
const run = (s, state, access) => diffRoster(s, fingerprintSnapshot(s), state, access)
const ids = (rows) => rows.map((r) => r.guid ?? r.id)

describe('diffRoster', () => {
  it('treats_every_row_as_changed_without_a_state', () => {
    const d = run(snap(), null)
    expect(ids(d.members)).toEqual(['M1', 'M2'])
    expect(ids(d.leavers)).toEqual(['L1'])
    expect(ids(d.altGroups)).toEqual(['A1'])
    expect(ids(d.bans)).toEqual(['B1'])
    expect(d.ranks).toEqual(['GM', 'Officer'])
    expect(d.removed).toEqual({ members: [], leavers: [], altGroups: [], bans: [] })
    expect(d.isEmpty).toBe(false)
  })

  it('skips_rows_with_matching_fingerprints', () => {
    const s = snap()
    const d = run(s, fingerprintSnapshot(s))
    expect(d.members).toEqual([])
    expect(d.leavers).toEqual([])
    expect(d.altGroups).toEqual([])
    expect(d.bans).toEqual([])
  })

  it('flags_a_changed_row_of_each_kind', () => {
    const state = fingerprintSnapshot(snap())
    const s2 = snap({
      members: [m('M1', 'Renamed'), m('M2')],
      leavers: [{ ...l('L1'), level: 61 }],
      altGroups: [g('A1', ['M2', 'M1'])],
      bans: [b('B1', 'why')],
      ranks: ['GM', 'Raider']
    })
    const d = run(s2, state)
    expect(ids(d.members)).toEqual(['M1'])
    expect(ids(d.leavers)).toEqual(['L1'])
    expect(ids(d.altGroups)).toEqual(['A1'])
    expect(ids(d.bans)).toEqual(['B1'])
    expect(d.ranks).toEqual(['GM', 'Raider'])
    expect(d.isEmpty).toBe(false)
  })

  it('lists_removed_keys_per_kind', () => {
    const state = fingerprintSnapshot(snap())
    const d = run(snap({ members: [m('M1')], leavers: [], altGroups: [], bans: [] }), state)
    expect(d.removed).toEqual({ members: ['M2'], leavers: ['L1'], altGroups: ['A1'], bans: ['B1'] })
    expect(d.isEmpty).toBe(false)
  })

  it('omits_ranks_when_the_fingerprint_matches', () => {
    const s = snap()
    expect('ranks' in run(s, fingerprintSnapshot(s))).toBe(false)
  })

  it('omits_ranks_for_a_stale_rank_list', () => {
    const s = snap({ ranks: null })
    const state = fingerprintSnapshot(snap())
    expect('ranks' in run(s, state)).toBe(false)
    expect('ranks' in run(s, null)).toBe(false)
  })

  it('sends_a_one_member_group_the_state_holds', () => {
    const state = fingerprintSnapshot(snap())
    const d = run(snap({ altGroups: [g('A1', ['M1'])] }), state)
    expect(d.altGroups).toEqual([g('A1', ['M1'])])
    expect(d.removed.altGroups).toEqual([])
    expect(d.omittedAltGroups).toEqual([])
  })

  it('sends_an_empty_group_the_state_holds', () => {
    const state = fingerprintSnapshot(snap())
    const d = run(snap({ altGroups: [g('A1', [])] }), state)
    expect(d.altGroups).toEqual([g('A1', [])])
    expect(d.isEmpty).toBe(false)
  })

  it('omits_a_one_member_group_the_state_lacks', () => {
    const state = fingerprintSnapshot(snap({ altGroups: [] }))
    const d = run(snap({ altGroups: [g('A9', ['M1'])] }), state)
    expect(d.altGroups).toEqual([])
    expect(d.removed.altGroups).toEqual([])
    expect(d.omittedAltGroups).toEqual(['A9'])
    expect(run(snap({ altGroups: [g('A9', ['M1'])] }), null).omittedAltGroups).toEqual(['A9'])
  })

  it('reports_an_empty_diff', () => {
    const s = snap()
    const d = run(s, fingerprintSnapshot(s))
    expect(d.isEmpty).toBe(true)
    expect(d.omittedAltGroups).toEqual([])
    const st = fingerprintSnapshot(snap({ altGroups: [] }))
    expect(run(snap({ altGroups: [g('A9', ['M1'])] }), st).isEmpty).toBe(true)
  })

  it('drops_every_ban_change_without_ban_access', () => {
    const none = { create: false, update: false }
    const state = fingerprintSnapshot(snap())
    const d1 = run(snap({ bans: [b('B1', 'changed'), b('B2')] }), state, none)
    expect(d1.bans).toEqual([])
    expect(d1.removed.bans).toEqual([])
    const noBansKey = { ...state }
    delete noBansKey.bans
    const d2 = run(snap({ bans: [b('B2')] }), noBansKey, none)
    expect(d2.bans).toEqual([])
    expect(d2.removed.bans).toEqual([])
    const d3 = run(snap({ bans: [] }), state, none)
    expect(d3.removed.bans).toEqual([])
    expect(d3.isEmpty).toBe(true)
  })

  it('sends_only_new_bans_with_create_only', () => {
    const state = fingerprintSnapshot(snap())
    const access = { create: true, update: false }
    const d = run(snap({ bans: [b('B1', 'changed'), b('B2')] }), state, access)
    expect(ids(d.bans)).toEqual(['B2'])
    expect(d.removed.bans).toEqual([])
    const d2 = run(snap({ bans: [] }), state, access)
    expect(d2.removed.bans).toEqual([])
    expect(d2.isEmpty).toBe(true)
  })

  it('sends_only_existing_bans_and_removals_with_update_only', () => {
    const state = fingerprintSnapshot(snap())
    const access = { create: false, update: true }
    const d = run(snap({ bans: [b('B1', 'changed'), b('B2')] }), state, access)
    expect(ids(d.bans)).toEqual(['B1'])
    const d2 = run(snap({ bans: [] }), state, access)
    expect(d2.removed.bans).toEqual(['B1'])
  })

  it('treats_a_proto_guid_as_plain_data', () => {
    const s = snap({ members: [m('__proto__')] })
    const fp = fingerprintSnapshot(s)
    expect(Object.getPrototypeOf(fp.members)).toBeNull()
    expect(Object.keys(fp.members)).toEqual(['__proto__'])
    expect(run(s, fp).members).toEqual([])
    expect(ids(run(s, null).members)).toEqual(['__proto__'])
    expect(run(snap({ members: [] }), fp).removed.members).toEqual(['__proto__'])
  })
})
