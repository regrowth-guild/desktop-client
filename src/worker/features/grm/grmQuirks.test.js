import { describe, it, expect } from 'vitest'
import { daysInMonth, repairGrmDate, historyDate, normaliseLogTime, parseRanks } from './grmQuirks.js'

describe('historyDate and repairGrmDate', () => {
  it('keeps_a_real_date_unchanged', () => {
    expect(historyDate('20260620')).toEqual({ date: '2026-06-20', repaired: false })
    expect(repairGrmDate({ year: 2028, month: 2, day: 29 })).toEqual({ year: 2028, month: 2, day: 29, repaired: false })
  })
  it('repairs_an_impossible_february_date', () => {
    expect(historyDate('20260231')).toEqual({ date: '2026-02-28', repaired: true })
    expect(historyDate('20260230')).toEqual({ date: '2026-02-27', repaired: true })
  })
  it('repairs_a_leap_year_february_by_two', () => {
    expect(historyDate('20280231')).toEqual({ date: '2028-02-29', repaired: true })
  })
  it('repairs_the_31st_of_a_30_day_month', () => {
    for (const s of ['20260431', '20260631', '20260931', '20261131']) {
      expect(historyDate(s)).toEqual({ date: `${s.slice(0, 4)}-${s.slice(4, 6)}-30`, repaired: true })
    }
  })
  it('follows_the_reduction_rule_for_29_february_in_a_non_leap_year', () => {
    expect(historyDate('20260229')).toEqual({ date: '2026-02-26', repaired: true })
  })
  it('leaves_out_a_date_that_is_still_impossible', () => {
    expect(historyDate('20260232')).toBeNull()
    expect(historyDate('20261301')).toBeNull()
    expect(historyDate('20260100')).toBeNull()
  })
  it('never_repairs_a_month_the_bug_cannot_overrun', () => {
    expect(historyDate('20260132')).toBeNull()
    expect(historyDate('20261232')).toBeNull()
  })
  it('takes_the_date_from_the_standard_date_string', () => {
    expect(historyDate(20260620)).toBeNull()
    expect(historyDate(undefined)).toBeNull()
    expect(historyDate('0')).toBeNull()
    expect(historyDate('2026062')).toBeNull()
    expect(historyDate('202606200')).toBeNull()
    expect(historyDate('2026 620')).toBeNull()
  })
  it('knows_the_days_in_a_month', () => {
    expect(daysInMonth(2, 2028)).toBe(29)
    expect(daysInMonth(2, 2026)).toBe(28)
    expect(daysInMonth(2, 1900)).toBe(28)
    expect(daysInMonth(2, 2000)).toBe(29)
    expect(daysInMonth(4, 2026)).toBe(30)
    expect(daysInMonth(12, 2026)).toBe(31)
  })
})

describe('normaliseLogTime', () => {
  it('rolls_hour_24_over_to_the_next_day', () => {
    expect(normaliseLogTime([22, 11, 2024, 24, 29])).toEqual({ year: 2024, month: 11, day: 23, hour: 0, minute: 29 })
    expect(normaliseLogTime([30, 11, 2026, 24, 5])).toEqual({ year: 2026, month: 12, day: 1, hour: 0, minute: 5 })
    expect(normaliseLogTime([31, 12, 2026, 24, 10])).toEqual({ year: 2027, month: 1, day: 1, hour: 0, minute: 10 })
    expect(normaliseLogTime([28, 2, 2028, 24, 0])).toEqual({ year: 2028, month: 2, day: 29, hour: 0, minute: 0 })
  })
  it('repairs_the_date_in_a_log_time', () => {
    expect(normaliseLogTime([31, 4, 2026, 12, 0])).toEqual({ year: 2026, month: 4, day: 30, hour: 12, minute: 0 })
  })
  it('refuses_an_out_of_range_log_time', () => {
    expect(normaliseLogTime([1, 1, 2026, 25, 0])).toBeNull()
    expect(normaliseLogTime([1, 1, 2026, 1, 60])).toBeNull()
    expect(normaliseLogTime([1, 1, 2026, 1])).toBeNull()
    expect(normaliseLogTime([1, 1, 2026, 1.5, 0])).toBeNull()
    expect(normaliseLogTime('x')).toBeNull()
    expect(normaliseLogTime([32, 1, 2026, 1, 0])).toBeNull()
  })
})

describe('parseRanks', () => {
  it('splits_the_ranks_string', () => {
    expect(parseRanks('Officer||Officer||Raider', 3)).toEqual(['Officer', 'Officer', 'Raider'])
  })
  it('returns_null_for_a_stale_rank_list', () => {
    expect(parseRanks('Officer||Officer||Raider', 4)).toBeNull()
  })
  it('drops_empty_parts_and_guards_non_strings', () => {
    expect(parseRanks('A||||B||', 2)).toEqual(['A', 'B'])
    expect(parseRanks(undefined, 1)).toBeNull()
  })
})
