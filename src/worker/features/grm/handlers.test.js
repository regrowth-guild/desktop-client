import fs from 'node:fs'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { handleGrmRequest } from './handlers.js'
import * as parseMod from '../../parseTables.js'
import * as extract from './extractRoster.js'

const SOURCE = fs.readFileSync(new URL('../../../../fixtures/forever.lua', import.meta.url), 'utf8')
const EXPECTED_LOG = '2026-11-11 21:23'
const base = { type: 'grm:parse', filePath: '/x.lua', guildKey: 'Regrowth', gameVersion: 'forever', includeBans: true }
const deps = (text = SOURCE) => ({ readFile: vi.fn().mockResolvedValue(text), stat: vi.fn() })

afterEach(() => vi.restoreAllMocks())

describe('handleGrmRequest grm:parse', () => {
  it('returns_the_snapshot', async () => {
    const d = deps()
    const { result } = await handleGrmRequest(base, d)
    expect(d.readFile).toHaveBeenCalledWith('/x.lua', 'utf8')
    expect(result.ok).toBe(true)
    expect(result.snapshot).toBeTypeOf('object')
  })
  it('never_reads_the_file_modified_time', async () => {
    const d = deps()
    const s1 = vi.spyOn(fs, 'stat')
    const s2 = vi.spyOn(fs.promises, 'stat')
    const { result } = await handleGrmRequest(base, d)
    expect(d.stat).not.toHaveBeenCalled()
    expect(s1).not.toHaveBeenCalled()
    expect(s2).not.toHaveBeenCalled()
    expect(result.snapshot).not.toHaveProperty('capturedAt')
    expect(Object.keys(result.snapshot).some((k) => /mtime/i.test(k))).toBe(false)
  })
  it('wraps_exceptions', async () => {
    const SENTINEL = 'SENTINEL_SECRET_NAME'
    const { result } = await handleGrmRequest(base, deps(`GRM_Alts = { ${SENTINEL} = = }\n`))
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('error')
    expect(result.message).not.toContain(SENTINEL)
    expect(result.message).toMatch(/Could not read the GRM file/)
    const r2 = await handleGrmRequest(base, { readFile: vi.fn().mockRejectedValue(new Error(SENTINEL)) })
    expect(JSON.stringify(r2)).not.toContain(SENTINEL)
    expect(r2.result.ok).toBe(false)
  })
  it('passes_include_bans_to_extract_roster', async () => {
    const spy = vi.spyOn(extract, 'extractRoster')
    await handleGrmRequest({ ...base, includeBans: false }, deps())
    expect(spy).toHaveBeenCalledWith(expect.any(Object), { guildKey: 'Regrowth', gameVersion: 'forever', includeBans: false })
  })
})

describe('handleGrmRequest grm:has-guild', () => {
  const req = { type: 'grm:has-guild', filePath: '/x.lua', guildKey: 'Regrowth' }
  it('answers_has_guild_without_a_full_parse', async () => {
    const parseSpy = vi.spyOn(parseMod, 'parseTables')
    const reply = await handleGrmRequest(req, deps())
    expect(parseSpy).not.toHaveBeenCalled()
    expect(reply.hasGuild).toBe(true)
    expect(reply.latestLog).toBe(EXPECTED_LOG)
  })
  it('matches_only_the_exact_top_level_key', async () => {
    const t = (body) => `GRM_GuildMemberHistory_Save = ${body}\n`
    const has = async (body) => (await handleGrmRequest(req, deps(t(body)))).hasGuild
    expect(await has('{["Other"] = {["Regrowth"] = {}}}')).toBe(false)
    expect(await has('{["Other"] = {["n"] = "x [\\"Regrowth\\"] = y"}, ["Q"] = "[\\"Regrowth\\"] ="}')).toBe(false)
    expect(await has('{["Other"] = {["note"] = "smile :{"}, ["Regrowth"] = {}}')).toBe(true)
    expect(await has('{["Other"] = {["n"] = "}", ["Regrowth"] = {}}}')).toBe(false)
    expect(await has(`{["Q"] = '["Regrowth"] = 1'}`)).toBe(false)
    expect(await has('{-- ["Regrowth"] = 1\n["Regrowth Bank"] = {}}')).toBe(false)
    expect(await has('{["Regrowth Bank"] = {}, ["Regrowth"]  = {}}')).toBe(true)
  })
  it('is_false_for_a_prefix_key_and_reads_the_log', async () => {
    const text =
      'GRM_GuildMemberHistory_Save = {\n["Regrowth Bank"] = {},\n}\nGRM_LogReport_Save = {\n["Regrowth"] = {\n{3,"","",0,{1,2,2026,3,4,},false,"",},\n},\n}'
    const reply = await handleGrmRequest(req, deps(text))
    expect(reply.hasGuild).toBe(false)
    expect(reply.latestLog).toBe('2026-02-01 03:04')
    expect(await handleGrmRequest(req, deps('x = 1'))).toEqual({ hasGuild: false, latestLog: null })
  })
})
