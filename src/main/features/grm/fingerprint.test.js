import fs from 'node:fs'
import { describe, it, expect } from 'vitest'
import { fingerprint, canonicalJson, fingerprintSnapshot } from './fingerprint.js'

const fixture = JSON.parse(
  fs.readFileSync(new URL('../../../../fixtures/fingerprints.json', import.meta.url), 'utf8')
)
const KIND = { member: 'member', leaver: 'leaver', alt_group: 'altGroup', ban: 'ban', ranks: 'ranks' }

const member = {
  guid: 'Player-1-A',
  name: 'Mira',
  rankIndex: 3,
  level: 60,
  class: 'MAGE',
  race: 'Gnome',
  altGroup: null,
  history: [
    { type: 'left', date: '2026-10-01' },
    { type: 'joined', date: '2026-08-10' }
  ],
  epoch: 5
}

describe('fingerprint', () => {
  it('matches_the_shared_fixture', () => {
    expect(fixture.vectors).toHaveLength(9)
    for (const v of fixture.vectors) {
      const kind = KIND[v.kind]
      expect(canonicalJson(kind, v.row)).toBe(v.canonical)
      expect(fingerprint(kind, v.row)).toBe(v.fingerprint)
    }
  })

  it('ignores_key_order_in_the_input_row', () => {
    const reordered = Object.fromEntries(Object.entries(member).reverse())
    reordered.history = member.history.map((h) => ({ date: h.date, type: h.type }))
    expect(fingerprint('member', reordered)).toBe(fingerprint('member', member))
  })

  it('keeps_history_in_grm_order', () => {
    const swapped = { ...member, history: [...member.history].reverse() }
    expect(fingerprint('member', swapped)).not.toBe(fingerprint('member', member))
  })

  it('ignores_the_epoch', () => {
    expect(fingerprint('member', { ...member, epoch: 999 })).toBe(fingerprint('member', member))
  })

  it('includes_unbanned_and_reason_in_the_ban_fingerprint', () => {
    const ban = { guid: 'g', name: 'n', unbanned: false, bannedAt: null, bannedBy: null, reason: 'a', epoch: 0 }
    expect(fingerprint('ban', { ...ban, unbanned: true })).not.toBe(fingerprint('ban', ban))
    expect(fingerprint('ban', { ...ban, reason: 'b' })).not.toBe(fingerprint('ban', ban))
  })

  it('gives_a_null_ranks_hash_for_a_stale_rank_list', () => {
    expect(fingerprint('ranks', null)).toBeNull()
    const fp = fingerprintSnapshot({ ranks: null, members: [], leavers: [], altGroups: [], bans: [] })
    expect(fp.ranks).toBeNull()
  })

  it('escapes_u2028_and_u2029_like_php', () => {
    const out = canonicalJson('ranks', ['a\u2028b\u2029c'])
    expect(out).toBe('["a\\u2028b\\u2029c"]')
    expect(out.includes('\u2028') || out.includes('\u2029')).toBe(false)
  })

  it('fingerprints_every_kind_in_a_snapshot', () => {
    const fp = fingerprintSnapshot({
      ranks: ['GM'],
      members: [member],
      leavers: [],
      altGroups: [{ id: '1', main: null, members: [], epoch: 0 }],
      bans: []
    })
    expect(fp.members['Player-1-A']).toBe(fingerprint('member', member))
    expect(fp.altGroups['1']).toHaveLength(64)
    expect(fp.ranks).toBe(fingerprint('ranks', ['GM']))
  })
})
