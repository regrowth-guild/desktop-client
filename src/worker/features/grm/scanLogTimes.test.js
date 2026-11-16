import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { sliceTables } from '../../sliceTables.js'
import { scanLogTimes } from './scanLogTimes.js'

const log = (guildBody, key = 'G') => `{\n["${key}"] = {\n${guildBody}\n},\n}`
const bare = (d, m, y, h, mi) => `{3,"","",0,{${d},${m},${y},${h},${mi},},false,"",},`
const wrapped = (d, m, y, h, mi) => `{1,"x",false,{"text","${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}",{${d},${m},${y},${h},${mi},},},},`

describe('scanLogTimes', () => {
  it('finds_the_newest_bare_date_list', () => {
    const r = scanLogTimes(log(bare(1, 2, 2026, 3, 4) + bare(5, 6, 2026, 7, 8)), 'G')
    expect(r).toEqual({ latestLog: '2026-06-05 07:08', entries: 2 })
  })
  it('finds_the_newest_wrapped_date_list', () => {
    const r = scanLogTimes(log(bare(1, 2, 2026, 3, 4) + wrapped(9, 10, 2026, 11, 5)), 'G')
    expect(r).toEqual({ latestLog: '2026-10-09 11:05', entries: 2 })
  })
  it('compares_by_value_not_by_position', () => {
    const r = scanLogTimes(log(bare(1, 1, 2026, 1, 1) + bare(1, 12, 2026, 1, 1) + bare(1, 3, 2026, 1, 1)), 'G')
    expect(r.latestLog).toBe('2026-12-01 01:01')
  })
  it('reads_only_the_given_guild_key', () => {
    const text = `{["Regrowth Bank"] = {${bare(1, 1, 2030, 0, 0)}},\n["Regrowth"] = {${bare(1, 1, 2026, 0, 0)}},}`
    expect(scanLogTimes(text, 'Regrowth')).toEqual({ latestLog: '2026-01-01 00:00', entries: 1 })
    expect(scanLogTimes(text, 'Regrowth Bank').latestLog).toBe('2030-01-01 00:00')
  })
  it('ignores_out_of_range_dates', () => {
    const r = scanLogTimes(log(bare(32, 1, 2026, 1, 1) + bare(1, 13, 2026, 1, 1) + bare(1, 1, 2026, 25, 1) + bare(1, 1, 2026, 1, 60) + bare(2, 1, 2026, 1, 1)), 'G')
    expect(r).toEqual({ latestLog: '2026-01-02 01:01', entries: 1 })
  })
  it('rolls_hour_24_over_to_the_next_day', () => {
    const r = scanLogTimes(log(bare(22, 11, 2024, 24, 29) + bare(23, 11, 2024, 0, 24)), 'G')
    expect(r.latestLog).toBe('2024-11-23 00:29')
  })
  it('returns_null_without_a_guild_log', () => {
    expect(scanLogTimes(log(bare(1, 1, 2026, 1, 1)), 'Other')).toEqual({ latestLog: null, entries: 0 })
    expect(scanLogTimes(log(''), 'G')).toEqual({ latestLog: null, entries: 0 })
  })
  it('ignores_braces_and_numbers_inside_strings', () => {
    const body = `{3,"a \\" {1, 2, 3, 4, 5} \\\\","{1, 2, 3, 4, 5}",{1,2,2026,3,4,},},-- {9,9,2099,9,9}\n`
    const r = scanLogTimes(log(body), 'G')
    expect(r).toEqual({ latestLog: '2026-02-01 03:04', entries: 1 })
    const only = scanLogTimes(log(`{3,"{1, 2, 3, 4, 5}",},`), 'G')
    expect(only).toEqual({ latestLog: null, entries: 0 })
  })
  it('scan_log_times_never_returns_log_text', () => {
    const r = scanLogTimes(log(`{3,"SENTINEL-LOG-TEXT",{1,2,2026,3,4,},},`), 'G')
    expect(r.latestLog).toBe('2026-02-01 03:04')
    expect(JSON.stringify(r)).not.toContain('SENTINEL-LOG-TEXT')
  })
  it('skips_block_comments_and_keyed_entries', () => {
    const text = log(`--[[ {9,9,2099,9,9} ]]\n[1] = {3, ["d"] = {1,2,2026,3,4},},`)
    expect(scanLogTimes(text, 'G').latestLog).toBe('2026-02-01 03:04')
  })
})

describe('scanLogTimes on the fixtures', () => {
  const read = (name) => fs.readFileSync(new URL(`../../../../fixtures/${name}.lua`, import.meta.url), 'utf8')
  const cases = [
    ['forever', 'Regrowth', 'Regrowth Bank', '2026-11-12 22:23'],
    ['anniversary', 'Regrowth-Thunderstrike', 'Regrowth Bank-Thunderstrike', '2026-11-13 00:11'],
  ]
  for (const [name, key, bank, newest] of cases) {
    it(`reads_only_the_given_guild_key (${name})`, () => {
      const src = sliceTables(read(name), ['GRM_LogReport_Save']).get('GRM_LogReport_Save')
      const main = scanLogTimes(src, key)
      const other = scanLogTimes(src, bank)
      expect(main.entries).toBeGreaterThan(100)
      expect(main.latestLog).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)
      expect(other).toEqual({ latestLog: newest, entries: 2 })
      expect(main.latestLog < other.latestLog).toBe(true)
    })
  }
})
