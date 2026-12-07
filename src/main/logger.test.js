import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createLogger } from './logger.js'
import { parseTables } from '../worker/parseTables.js'
import { extractRoster } from '../worker/features/grm/extractRoster.js'

const TABLES = ['GRM_GuildMemberHistory_Save', 'GRM_PlayersThatLeftHistory_Save', 'GRM_Alts', 'GRM_AddonSettings_Save']
const NOW = Date.UTC(2026, 10, 15, 12, 0, 0)
const clock = { now: () => NOW }

let dir
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logger-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const make = (over = {}) => createLogger({ dir, fs, clock, ...over })
const lines = (name = 'app.log') =>
  fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

describe('logger', () => {
  it('writes_debug_lines', () => {
    const log = make()
    log.debug('hello', { code: 'E1' })
    expect(lines()).toEqual([{ t: '2026-11-15T12:00:00.000Z', level: 'debug', msg: 'hello', code: 'E1' }])
  })

  it('masks_token_fields', () => {
    const log = make()
    const circ = { name: 'x' }
    circ.self = circ
    log.info('x', {
      accessToken: 'AAA',
      nested: { refresh_token: 'BBB', list: [{ Authorization: 'Bearer CCC' }], 'X-GRM-Open-Ticket': 'DDD' },
      circ,
      err: Object.assign(new Error('secret file text'), { code: 'ENOENT' })
    })
    const raw = fs.readFileSync(path.join(dir, 'app.log'), 'utf8')
    for (const s of ['AAA', 'BBB', 'CCC', 'DDD', 'secret file text']) expect(raw).not.toContain(s)
    const [l] = lines()
    expect(l.accessToken).toBe('[masked]')
    expect(l.nested.refresh_token).toBe('[masked]')
    expect(l.err).toEqual({ name: 'Error', code: 'ENOENT' })
  })

  it('rotates_at_the_size_limit', () => {
    const log = make({ maxBytes: 300 })
    for (let i = 0; i < 30; i++) log.info(`line ${i}`)
    const files = fs.readdirSync(dir).sort()
    expect(files).toEqual(['app.1.log', 'app.2.log', 'app.3.log', 'app.log'])
    for (const f of files) expect(fs.statSync(path.join(dir, f)).size).toBeLessThanOrEqual(300)
    expect(lines().at(-1).msg).toBe('line 29')
    expect(lines('app.1.log').at(-1).msg).not.toBe('line 29')
  })

  it('diagnostics_contains_only_the_whitelisted_fields', () => {
    const out = make().diagnostics({
      appVersion: '1.2.3',
      os: 'darwin 25.0',
      status: { status: 'ok', message: 'Up to date.', at: 5 },
      rowCounts: { members: 10, leavers: 2, altGroups: 3, bans: 1 },
      addonVersion: '3.4.5'
    })
    expect(out).toBe(
      'App version: 1.2.3\nOS: darwin 25.0\nStatus: ok - Up to date.\nRows: members 10, leavers 2, alt groups 3, bans 1\nGRM addon version: 3.4.5'
    )
  })

  it('diagnostics_never_includes_names_guids_reasons_or_settings', () => {
    const read = (f) => fs.readFileSync(new URL(`../../fixtures/${f}.lua`, import.meta.url), 'utf8')
    const snap = extractRoster(parseTables(read('forever'), TABLES), { guildKey: 'Regrowth', gameVersion: 'forever' }).snapshot
    let ban = snap.bans.find((b) => b.reason)
    if (!ban) {
      const a = extractRoster(parseTables(read('anniversary'), TABLES), {
        guildKey: 'Regrowth-Thunderstrike',
        gameVersion: 'anniversary'
      }).snapshot
      ban = a.bans.find((b) => b.reason)
    }
    const { name, guid } = snap.members[0]
    const reason = ban.reason
    expect(reason).toBeTruthy()
    const token = 'tok-SECRET-123'
    const skew = 987654321
    const log = make()
    log.info('seen', { name, guid, reason, accessToken: token })
    const out = log.diagnostics({
      appVersion: '1.0.0',
      os: 'win32',
      status: { status: 'ok', message: 'Done.', at: 1 },
      rowCounts: { members: 1, leavers: 0, altGroups: 0, bans: 0 },
      addonVersion: '3.4.5',
      name,
      guid,
      reason,
      note: reason,
      settings: { wowFolder: 'C:/secret' },
      accessToken: token,
      clockSkew: skew
    })
    for (const s of [name, guid, reason, token, String(skew), 'secret', 'wowFolder']) expect(out).not.toContain(s)
    expect(out.split('\n')).toHaveLength(5)
  })
})
