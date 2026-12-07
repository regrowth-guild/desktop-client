import { describe, it, expect } from 'vitest'
import { mapHistory, latestEpoch } from './mapHistory.js'

const join = (std, epoch = 1000, trusted = true, type = 1) => [1, 1, 2026, std, epoch, trusted, type]
const rank = (epoch, trusted = true, type = 1, extra = []) => ['Raider', 1, 1, 2026, '20260101', epoch, trusted, type, ...extra]

describe('mapHistory', () => {
  it('maps_joins_and_leaves', () => {
    const r = mapHistory([join('20260301', 5, true, 2), join('20250101', 4, true, 1)])
    expect(r).toEqual({
      events: [
        { type: 'left', date: '2026-03-01' },
        { type: 'joined', date: '2025-01-01' },
      ],
      repaired: 0,
    })
  })
  it('drops_placeholder_events', () => {
    expect(mapHistory([[0, 0, 0, '0', 0, false, 1]]).events).toEqual([])
  })
  it('drops_unknown_event_types', () => {
    expect(mapHistory([join('20260101', 5, true, 3), join('20260101', 5, true, 0)]).events).toEqual([])
  })
  it('keeps_the_20_newest', () => {
    const list = Array.from({ length: 25 }, (_, i) => join(`2026${String(i % 12 + 1).padStart(2, '0')}01`, 100 - i))
    const r = mapHistory(list)
    expect(r.events).toHaveLength(20)
    expect(r.events[0].date).toBe('2026-01-01')
    expect(r.events[19].date).toBe('2026-08-01')
  })
  it('drops_untrusted_events', () => {
    expect(mapHistory([join('20260101', 5, false), join('20260101', 5, 1)]).events).toEqual([])
  })
  it('keeps_trusted_events_with_epoch_0_or_1', () => {
    expect(mapHistory([join('20260101', 0), join('20260102', 1)]).events).toHaveLength(2)
  })
  it('drops_malformed_events', () => {
    const bad = [
      null,
      'x',
      {},
      [1, 1, 2026, 20260101, 5, true, 1],
      [1, 1, 2026, '20260101', 5, true],
      [1, 1, 2026, '20260101', 1.5, true, 1],
      [1, 1, 2026, '20260101', -1, true, 1],
      [1, 1, 2026, '20260101', '5', true, 1],
      [1, 1, 2026, '20260101', 5, true, '1'],
    ]
    expect(mapHistory(bad).events).toEqual([])
    expect(mapHistory(undefined)).toEqual({ events: [], repaired: 0 })
    expect(mapHistory(null).events).toEqual([])
    expect(mapHistory({}).events).toEqual([])
  })
  it('emits_no_verified_key', () => {
    const r = mapHistory([join('20260101')])
    expect(Object.keys(r.events[0]).sort()).toEqual(['date', 'type'])
  })
})

describe('mapHistory cap', () => {
  it('caps_after_filtering_invalid_entries', () => {
    const invalid = [
      join('20260101', 5, false),
      [0, 0, 0, '0', 0, false, 1],
      join('20260232', 5),
      join('20260101', 5, true, 9),
      join('20260101', 5, false),
    ]
    const valid = Array.from({ length: 22 }, (_, i) => join(`2025${String((i % 12) + 1).padStart(2, '0')}${String(i + 1).padStart(2, '0')}`, 100 - i))
    const r = mapHistory([...invalid, ...valid])
    expect(r.events).toHaveLength(20)
    expect(r.events.map((e) => e.date)).toEqual(valid.slice(0, 20).map((e) => `${e[3].slice(0, 4)}-${e[3].slice(4, 6)}-${e[3].slice(6, 8)}`))
  })
})

describe('mapHistory corrections', () => {
  it('takes_the_date_from_the_standard_date_string', () => {
    expect(mapHistory([[21, 6, 2026, '20260620', 5, true, 2]]).events).toEqual([{ type: 'left', date: '2026-06-20' }])
  })
  it('repairs_an_impossible_date_and_counts_it', () => {
    const r = mapHistory([[31, 4, 2026, '20260431', 5, true, 1]])
    expect(r.events).toEqual([{ type: 'joined', date: '2026-04-30' }])
    expect(r.repaired).toBe(1)
  })
  it('leaves_out_a_date_that_is_still_impossible', () => {
    const r = mapHistory([join('20260101'), join('20260232'), join('20260301')])
    expect(r.events.map((e) => e.date)).toEqual(['2026-01-01', '2026-03-01'])
  })
})

describe('latestEpoch', () => {
  it('takes_the_newest_trusted_join_or_rank_entry', () => {
    expect(latestEpoch([join('20260101', 100)], [rank(300)])).toBe(300)
    expect(latestEpoch([join('20260101', 500)], [rank(300)])).toBe(500)
  })
  it('ignores_untrusted_entries', () => {
    expect(latestEpoch([join('20260101', 900, false), join('20260101', 100)], [rank(800, false)])).toBe(100)
  })
  it('counts_left_entries_of_type_2_and_3', () => {
    expect(latestEpoch([join('20260101', 700, true, 2)], [rank(800, true, 3)])).toBe(800)
    expect(latestEpoch([join('20260101', 700, true, 2)], [])).toBe(700)
  })
  it('counts_a_trusted_entry_with_epoch_1', () => {
    expect(latestEpoch([join('20260101', 1)], [])).toBe(1)
  })
  it('tolerates_a_ninth_rank_item', () => {
    expect(latestEpoch([], [rank(42, true, 1, ['extra'])])).toBe(42)
  })
  it('ignores_a_malformed_entry', () => {
    const validateAll = ['Raider', 1, 1, 2026, '20260101', 99, 5, true, 1]
    const rk = (i, v) => rank(50).map((x, j) => (j === i ? v : x))
    const badRank = [
      rk(6, 1), // trusted 1
      rk(6, 'true'), // trusted 'true'
      rk(5, 50.5), // fractional epoch
      rk(5, -5), // negative epoch
      rk(5, '50'), // string epoch
      rk(0, 5), // numeric rankName
      rk(4, 20260101), // numeric YYYYMMDD
      validateAll,
      null,
      [1],
    ]
    for (const r of badRank) expect(latestEpoch([], [r])).toBe(0)
    const jn = (i, v) => join('20260101', 50).map((x, j) => (j === i ? v : x))
    const badJoin = [jn(5, 1), jn(5, 'true'), jn(4, 50.5), jn(4, -5), jn(4, '50'), jn(3, 20260101), jn(6, 3), join('20260101', 50).slice(0, 6), null, 5]
    for (const j of badJoin) expect(latestEpoch([j], [])).toBe(0)
    expect(latestEpoch(undefined, {})).toBe(0)
  })
  it('returns_zero_without_trusted_entries', () => {
    expect(latestEpoch([], [])).toBe(0)
    expect(latestEpoch([join('20260101', 5, false)], [rank(6, false)])).toBe(0)
  })
  it('counts_an_entry_with_an_impossible_date', () => {
    expect(latestEpoch([join('20260232', 321)], [])).toBe(321)
  })
  it('takes_the_largest_epoch_whatever_its_position', () => {
    expect(latestEpoch([join('20260101', 10), join('20260101', 20)], [rank(30), rank(90), rank(50)])).toBe(90)
  })
})
