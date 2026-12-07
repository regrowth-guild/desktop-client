import { describe, it, expect } from 'vitest'
import { initialAppState, reduceAppState } from './appState.js'
import { TRAY_ICONS, trayIconName, trayStatusLine, trayMenuItems } from './trayModel.js'

const linked = (extra = {}) => ({
  ...reduceAppState(initialAppState, { type: 'linked' }),
  wowFolder: '/wow',
  targets: [{ gameVersion: 'a', title: 'A', filePath: '/wow/a.lua', lastUploadAt: null, pathOverride: null }],
  ...extra
})
const formatTime = (d) => d.toISOString().slice(11, 16)

describe('trayIconName', () => {
  it('maps_every_state_to_a_known_icon', () => {
    expect(trayIconName(initialAppState)).toBe('signed-out')
    expect(trayIconName({ ...initialAppState, status: 'signed-out' })).toBe('signed-out')
    expect(trayIconName(linked())).toBe('idle')
    expect(trayIconName(linked({ status: 'uploading' }))).toBe('uploading')
    expect(trayIconName(linked({ status: 'uploaded' }))).toBe('uploaded')
    expect(trayIconName(linked({ status: 'synced' }))).toBe('synced')
    expect(trayIconName(linked({ status: 'warning' }))).toBe('warning')
    expect(trayIconName(linked({ status: 'needs-setup', wowFolder: null }))).toBe('needs-setup')
    for (const s of ['idle', 'uploading', 'warning', 'needs-setup']) expect(TRAY_ICONS).toContain(trayIconName(linked({ status: s })))
  })
  it('warns_when_a_target_has_no_grm_file', () => {
    const s = linked({ targets: [{ gameVersion: 'a', title: 'A', filePath: null, lastUploadAt: null, pathOverride: null }] })
    expect(trayIconName(s)).toBe('warning')
    expect(trayStatusLine(s)).toBe('GRM not found')
  })
})

describe('trayStatusLine', () => {
  it('shows_the_upload_time_for_uploaded_and_synced', () => {
    expect(trayStatusLine(linked({ status: 'uploaded', statusAt: '2026-11-15T10:42:00Z' }), { formatTime })).toBe('Uploaded at 10:42')
    expect(trayStatusLine(linked({ status: 'synced', statusAt: '2026-11-15T10:42:00Z' }), { formatTime })).toBe('Synced at 10:42')
    expect(trayStatusLine(linked({ status: 'uploaded', statusAt: null }), { formatTime })).toBe('Uploaded')
  })
  it('describes_sign_in_setup_and_warnings', () => {
    expect(trayStatusLine({ ...initialAppState, status: 'signed-out' })).toBe('Signed out')
    expect(trayStatusLine({ ...initialAppState, signingIn: true })).toBe('Signing in…')
    expect(trayStatusLine(linked({ status: 'needs-setup', wowFolder: null }))).toMatch(/^Needs setup/)
    const long = trayStatusLine(linked({ status: 'warning', message: 'x'.repeat(300) }))
    expect(long.length).toBeLessThanOrEqual(100)
    expect(long.startsWith('Warning: x')).toBe(true)
    expect(trayStatusLine(linked({ status: 'idle', message: '' }))).toBe('Watching for GRM changes.')
  })
})

describe('a start-up whose targets failed (no folder known yet)', () => {
  // startup.js: forbidden -> warning; offline -> idle with a retry message. locate() never ran, so wowFolder is null.
  const forbidden = linked({ status: 'warning', message: 'Your regrowth.gg account cannot upload GRM data.', wowFolder: null, targets: [] })
  const offline = linked({ status: 'idle', message: 'regrowth.gg could not be reached. The app will try again in 1 minute.', wowFolder: null, targets: [] })

  it('forbidden_start_up_shows_a_warning_not_needs_setup_and_keeps_sync_now', () => {
    expect(trayIconName(forbidden)).toBe('warning')
    expect(trayStatusLine(forbidden)).toBe('Warning: Your regrowth.gg account cannot upload GRM data.')
    expect(trayMenuItems(forbidden).find((i) => i.action === 'sync-now').enabled).toBe(true)
  })
  it('offline_start_up_shows_its_message_not_needs_setup_and_keeps_sync_now', () => {
    expect(trayIconName(offline)).toBe('idle')
    expect(trayStatusLine(offline)).toBe(offline.message)
    expect(trayMenuItems(offline).find((i) => i.action === 'sync-now').enabled).toBe(true)
  })
  it('needs_setup_only_for_the_needs_setup_status', () => {
    const setup = linked({ status: 'needs-setup', message: 'Choose your World of Warcraft folder', wowFolder: null })
    expect(trayIconName(setup)).toBe('needs-setup')
    expect(trayStatusLine(setup)).toMatch(/^Needs setup/)
    expect(trayMenuItems(setup).find((i) => i.action === 'sync-now').enabled).toBe(true)
  })
})

describe('trayMenuItems', () => {
  it('holds_the_status_line_open_sync_now_copy_diagnostics_and_quit', () => {
    const items = trayMenuItems(linked())
    expect(items.map((i) => i.label ?? i.type)).toEqual([
      'Watching for GRM changes.',
      'separator',
      'Open Regrowth Desktop',
      'Sync now',
      'Copy diagnostics',
      'separator',
      'Quit'
    ])
    expect(items[0].enabled).toBe(false)
    expect(items.find((i) => i.action === 'sync-now').enabled).toBe(true)
    expect(trayMenuItems(initialAppState).find((i) => i.action === 'sync-now').enabled).toBe(false)
  })
})

describe('trayMenuItems restart to update', () => {
  it('shows_restart_to_update_only_when_a_version_is_downloaded', () => {
    expect(trayMenuItems(linked()).some((i) => i.action === 'restart-to-update')).toBe(false)
    const items = trayMenuItems(linked(), { updateVersion: '1.2.0' })
    const item = items.find((i) => i.action === 'restart-to-update')
    expect(item.label).toBe('Restart to update to v1.2.0')
    expect(items.indexOf(item)).toBeLessThan(items.findIndex((i) => i.action === 'quit'))
  })
})
