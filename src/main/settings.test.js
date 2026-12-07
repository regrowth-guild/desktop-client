import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSettings, SettingsKeyError, SettingsReadError } from './settings.js'

let dir, filePath
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-'))
  filePath = path.join(dir, 'settings.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const make = () => createSettings({ filePath, fs })
const pending = { fileHash: 'abc', filePath: '/w/x.lua', attempt: 1, dueAt: 5 }

describe('settings', () => {
  it('creates_a_device_id_once', () => {
    const a = make().get().deviceId
    expect(a).toMatch(/^[0-9a-f-]{36}$/)
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).deviceId).toBe(a)
    expect(make().get().deviceId).toBe(a)
  })

  it('yields defaults for a corrupt file', () => {
    fs.writeFileSync(filePath, '{not json')
    const s = make().get()
    expect(s.deviceId).toBeTruthy()
    expect(s.wowFolder).toBeNull()
    expect(s.features.grm.warnedAddonVersions).toEqual([])
    expect(Object.getPrototypeOf(s.features.grm.pending)).toBeNull()
  })

  it('persists_updates', async () => {
    const s = make()
    await s.update({ wowFolder: '/wow', features: { grm: { lastHashes: { forever: 'h' } } } })
    const again = make().get()
    expect(again.wowFolder).toBe('/wow')
    expect(again.features.grm.lastHashes.forever).toBe('h')
    expect(Object.getPrototypeOf(again.features.grm.lastHashes)).toBeNull()
    expect(fs.readdirSync(dir)).toEqual(['settings.json'])
  })

  it('serialises concurrent updates', async () => {
    const s = make()
    await Promise.all([1, 2, 3, 4].map((i) => s.update({ wowFolder: '/w' + i })))
    expect(make().get().wowFolder).toBe('/w4')
  })

  it('rejects_prototype_keys_in_settings', async () => {
    const s = make()
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const patch = JSON.parse(`{"features":{"grm":{"lastHashes":{"${key}":"x"}}}}`)
      await expect(s.update(patch)).rejects.toBeInstanceOf(SettingsKeyError)
    }
    await expect(s.update(JSON.parse('{"__proto__":{"a":1}}'))).rejects.toBeInstanceOf(SettingsKeyError)
    const deep = JSON.parse(
      '{"features":{"grm":{"state":{"forever":{"fingerprints":{"members":{"constructor":"h"}}}}}}}'
    )
    await expect(s.update(deep)).rejects.toBeInstanceOf(SettingsKeyError)
    expect({}.polluted).toBeUndefined()
  })

  it('rejects unknown keys', async () => {
    const s = make()
    await expect(s.update({ wowFolderr: 'x' })).rejects.toBeInstanceOf(SettingsKeyError)
    await expect(s.update({ deviceId: 'x' })).rejects.toBeInstanceOf(SettingsKeyError)
    await expect(s.update({ features: { other: {} } })).rejects.toBeInstanceOf(SettingsKeyError)
    await expect(s.update({ features: { grm: { lastHash: {} } } })).rejects.toBeInstanceOf(SettingsKeyError)
  })

  it('assigns_one_feature_without_touching_another', async () => {
    const s = make()
    await s.update({ features: { grm: { lastHashes: { forever: 'h1' }, lastUploadAt: { forever: 't' } } } })
    await s.update({ features: { grm: { lastHashes: { forever: 'h2' } } } })
    const g = s.get().features.grm
    expect({ ...g.lastHashes }).toEqual({ forever: 'h2' })
    expect({ ...g.lastUploadAt }).toEqual({ forever: 't' })
    expect(s.get().wowFolder).toBeNull()
  })

  it('stores_only_hash_path_attempt_and_due_time_in_pending', async () => {
    const s = make()
    await s.update({ features: { grm: { pending: { forever: pending } } } })
    expect({ ...s.get().features.grm.pending.forever }).toEqual(pending)
    await expect(
      s.update({ features: { grm: { pending: { forever: { ...pending, snapshot: { rows: [] } } } } } })
    ).rejects.toBeInstanceOf(SettingsKeyError)
    await expect(
      s.update({ features: { grm: { pending: { forever: { fileHash: 'a' } } } } })
    ).rejects.toThrow()
    // on load, extra keys are stripped
    fs.writeFileSync(
      filePath,
      JSON.stringify({ deviceId: 'd', features: { grm: { pending: { forever: { ...pending, names: ['x'] } } } } })
    )
    expect({ ...make().get().features.grm.pending.forever }).toEqual(pending)
  })

  it('drops a legacy state map on load and never writes it back', async () => {
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        deviceId: 'dev-1',
        features: { grm: { state: { forever: { revision: 1, fingerprints: { members: { 'GUID-SECRET': 'h' } } } } } }
      })
    )
    const s = make()
    expect(s.get().features.grm.state).toBeUndefined()
    await s.update({ wowFolder: '/w' })
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain('GUID-SECRET')
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain('"state"')
    await expect(s.update({ features: { grm: { state: {} } } })).rejects.toBeInstanceOf(SettingsKeyError)
  })

  it('throws on non-ENOENT read errors and leaves the file untouched', () => {
    fs.writeFileSync(filePath, '{"deviceId":"keep"}')
    for (const code of ['EBUSY', 'EACCES', 'EPERM']) {
      const bad = {
        ...fs,
        readFileSync: () => {
          throw Object.assign(new Error('x'), { code })
        }
      }
      expect(() => createSettings({ filePath, fs: bad })).toThrow(SettingsReadError)
      expect(fs.readFileSync(filePath, 'utf8')).toBe('{"deviceId":"keep"}')
    }
  })

  it('writes defaults for a missing or invalid file', () => {
    const a = make().get().deviceId
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).deviceId).toBe(a)
    fs.writeFileSync(filePath, 'garbage')
    const b = make().get().deviceId
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).deviceId).toBe(b)
    fs.writeFileSync(filePath, '[1]')
    expect(make().get().deviceId).toBeTruthy()
  })

  it('skips prototype keys in maps on load so later updates succeed', async () => {
    const bad = (v) => '{"__proto__":' + JSON.stringify(v) + ',"constructor":' + JSON.stringify(v) + ',"ok":' + JSON.stringify(v) + '}'
    fs.writeFileSync(
      filePath,
      `{"deviceId":"d","features":{"grm":{"lastHashes":${bad('h')},"pathOverrides":${bad('p')},"pending":${bad(pending)}}}}`
    )
    const s = make()
    const g = s.get().features.grm
    for (const m of [g.lastHashes, g.pathOverrides, g.pending]) {
      expect(Object.keys(m)).toEqual(['ok'])
    }
    await s.update({ features: { grm: { lastHashes: { ...g.lastHashes }, pending: { ...g.pending } } } })
  })
})
