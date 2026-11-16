import { describe, it, expect } from 'vitest'
import { reduceAppState, initialAppState } from './appState.js'

const r = (s, e) => reduceAppState(s, e)

describe('reduceAppState', () => {
  it('signed_out_clears_linked_and_shows_window', () => {
    const s = r({ ...initialAppState, linked: true }, { type: 'signed-out' })
    expect(s.linked).toBe(false)
    expect(s.status).toBe('signed-out')
    expect(s.showWindow).toBe(true)
  })
  it('sign_in_started_sets_signing_in', () => {
    const s = r({ ...initialAppState, signInError: 'timeout', signInMessage: 'x' }, { type: 'sign-in-started' })
    expect(s.signingIn).toBe(true)
    expect(s.signInError).toBeNull()
    expect(s.signInMessage).toBeNull()
  })
  it('sign_in_failed_records_the_reason_and_shows_window', () => {
    const s = r({ ...initialAppState, signingIn: true }, { type: 'sign-in-failed', reason: 'too-many-clients', message: 'Too many' })
    expect(s.signingIn).toBe(false)
    expect(s.signInError).toBe('too-many-clients')
    expect(s.signInMessage).toBe('Too many')
    expect(s.showWindow).toBe(true)
  })
  it('targets_without_files_report_grm_not_found', () => {
    let s = r(initialAppState, { type: 'linked' })
    s = r(s, { type: 'targets-loaded', targets: [{ gameVersion: 'classic', title: 'Classic' }] })
    expect(s.targets).toEqual([{ gameVersion: 'classic', title: 'Classic', clientFolder: null, filePath: null, lastUploadAt: null, pathOverride: null }])
    s = r(s, { type: 'folder-set', wowFolder: '/wow' })
    s = r(s, { type: 'file-found', gameVersion: 'classic', filePath: null })
    expect(s.message).toBe('GRM not found')
    expect(s.showWindow).toBe(false)
    s = r(s, { type: 'file-found', gameVersion: 'classic', filePath: '/wow/x.lua' })
    expect(s.targets[0].filePath).toBe('/wow/x.lua')
  })
  it('keeps_a_targets_client_folder_for_the_override_hint', () => {
    const s = r(initialAppState, { type: 'targets-loaded', targets: [{ gameVersion: 'a', title: 'A', clientFolder: '_anniversary_' }, { gameVersion: 'b', title: 'B', clientFolder: 7 }] })
    expect(s.targets.map((t) => t.clientFolder)).toEqual(['_anniversary_', null])
  })
  it('missing_folder_needs_setup', () => {
    const s = r({ ...initialAppState, linked: true, wowFolder: '/wow' }, { type: 'folder-set', wowFolder: null })
    expect(s.status).toBe('needs-setup')
    expect(s.wowFolder).toBeNull()
    expect(s.showWindow).toBe(true)
  })
  it('status_updates_target_and_never_mutates', () => {
    const base = r(r(initialAppState, { type: 'linked' }), { type: 'targets-loaded', targets: [{ gameVersion: 'a', title: 'A' }] })
    const frozen = JSON.parse(JSON.stringify(base))
    const s = r(base, { type: 'status', status: 'idle', message: 'ok', gameVersion: 'a', lastUploadAt: '2026-01-01T00:00:00Z' })
    expect(base).toEqual(frozen)
    expect(s.status).toBe('idle')
    expect(s.targets[0].lastUploadAt).toBe('2026-01-01T00:00:00Z')
    expect(r(s, { type: 'bogus' })).toBe(s)
  })
  it('linked_keeps_needs_setup_without_a_folder', () => {
    const setup = r({ ...initialAppState, signInError: 'timeout' }, { type: 'folder-set', wowFolder: null })
    const s = r(setup, { type: 'linked' })
    expect(s.status).toBe('needs-setup')
    expect(s.showWindow).toBe(true)
    expect(s.signInError).toBeNull()
    const withFolder = r({ ...setup, wowFolder: '/wow' }, { type: 'linked' })
    expect(withFolder.status).toBe('idle')
  })
  it('sign_in_failed_without_a_reason_defaults_to_exchange', () => {
    for (const reason of [null, undefined]) {
      const s = r({ ...initialAppState, signingIn: true }, { type: 'sign-in-failed', reason })
      expect(s.signInError).toBe('exchange')
      expect(s.showWindow).toBe(true)
    }
  })
  it('clears_grm_not_found_once_every_target_has_a_file', () => {
    let s = r(initialAppState, { type: 'linked' })
    s = r(s, { type: 'targets-loaded', targets: [{ gameVersion: 'a', title: 'A' }, { gameVersion: 'b', title: 'B' }] })
    s = r(s, { type: 'folder-set', wowFolder: '/wow' })
    s = r(s, { type: 'file-found', gameVersion: 'a', filePath: null })
    s = r(s, { type: 'file-found', gameVersion: 'b', filePath: '/wow/b.lua' })
    expect(s.message).toBe('GRM not found')
    s = r(s, { type: 'file-found', gameVersion: 'a', filePath: '/wow/a.lua' })
    expect(s.message).toBe('')
  })
  it('keeps_upload_times_path_overrides_and_status_time', () => {
    let s = r(initialAppState, { type: 'linked' })
    s = r(s, {
      type: 'targets-loaded',
      targets: [{ gameVersion: 'a', title: 'A', lastUploadAt: '2026-01-01T00:00:00Z', pathOverride: 'x/WTF' }, { gameVersion: 'b', title: 'B', lastUploadAt: 5 }]
    })
    expect(s.targets[0]).toEqual({ gameVersion: 'a', title: 'A', clientFolder: null, filePath: null, lastUploadAt: '2026-01-01T00:00:00Z', pathOverride: 'x/WTF' })
    expect(s.targets[1]).toEqual({ gameVersion: 'b', title: 'B', clientFolder: null, filePath: null, lastUploadAt: null, pathOverride: null })
    s = r(s, { type: 'path-override-set', gameVersion: 'b', pathOverride: 'y/WTF' })
    expect(s.targets[1].pathOverride).toBe('y/WTF')
    s = r(s, { type: 'status', status: 'uploaded', message: 'm', at: '2026-01-02T00:00:00Z' })
    expect(s.statusAt).toBe('2026-01-02T00:00:00Z')
    s = r(s, { type: 'status', status: 'idle', message: 'm' })
    expect(s.statusAt).toBeNull()
  })
})
