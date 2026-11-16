import { describe, it, expect, vi } from 'vitest'
import { CHANNELS } from '../shared/ipcChannels.js'
import { registerIpc, isGameVersion, isPathOrNull } from './ipc.js'

const NOOP_LOG = { debug() {}, info() {}, warn: vi.fn(), error: vi.fn() }

function setup({ trusted = true, actions = {} } = {}) {
  const handlers = {}
  const handle = vi.fn((channel, fn) => {
    handlers[channel] = fn
  })
  const all = {
    getState: vi.fn(() => ({ status: 'idle' })),
    chooseWowFolder: vi.fn(async () => '/wow'),
    setPathOverride: vi.fn(async () => ({ ok: true })),
    syncNow: vi.fn(() => ({ ok: true })),
    signIn: vi.fn(() => ({ ok: true })),
    cancelSignIn: vi.fn(() => ({ ok: true })),
    copyDiagnostics: vi.fn(() => ({ ok: true })),
    ...actions
  }
  const log = { ...NOOP_LOG, warn: vi.fn(), error: vi.fn() }
  registerIpc({ handle, isTrustedSender: () => trusted, actions: all, log })
  const call = (channel, ...args) => handlers[channel]({ sender: {} }, ...args)
  return { handlers, call, actions: all, log }
}

describe('registerIpc', () => {
  it('registers_one_handler_per_request_channel', () => {
    const { handlers } = setup()
    expect(Object.keys(handlers).sort()).toEqual(
      [
        CHANNELS.getState,
        CHANNELS.chooseWowFolder,
        CHANNELS.setPathOverride,
        CHANNELS.syncNow,
        CHANNELS.signIn,
        CHANNELS.cancelSignIn,
        CHANNELS.copyDiagnostics
      ].sort()
    )
    expect(Object.keys(handlers)).not.toContain(CHANNELS.state)
  })

  it('routes_calls_to_the_actions', async () => {
    const { call, actions } = setup()
    expect(await call(CHANNELS.getState)).toEqual({ status: 'idle' })
    expect(await call(CHANNELS.chooseWowFolder)).toBe('/wow')
    expect(await call(CHANNELS.setPathOverride, 'classic_era', null)).toEqual({ ok: true })
    expect(actions.setPathOverride).toHaveBeenCalledWith('classic_era', null)
    await call(CHANNELS.syncNow, 'ignored', 'extra')
    expect(actions.syncNow).toHaveBeenCalledWith()
    await call(CHANNELS.signIn)
    await call(CHANNELS.cancelSignIn)
    await call(CHANNELS.copyDiagnostics)
    expect(actions.signIn).toHaveBeenCalled()
    expect(actions.cancelSignIn).toHaveBeenCalled()
    expect(actions.copyDiagnostics).toHaveBeenCalled()
  })

  it('refuses_bad_set_path_override_arguments', async () => {
    const { call, actions } = setup()
    for (const args of [
      [42, null],
      ['', null],
      ['../x', null],
      ['__proto__', null],
      ['a'.repeat(65), null],
      ['classic', 7],
      ['classic', ''],
      ['classic', 'a\u0000b'],
      ['classic', 'x'.repeat(1025)],
      ['classic', { toString: () => 'x' }],
      ['classic']
    ]) {
      const r = await call(CHANNELS.setPathOverride, ...args)
      expect(r).toMatchObject({ ok: false, reason: 'invalid-argument' })
    }
    expect(actions.setPathOverride).not.toHaveBeenCalled()
  })

  it('refuses_an_untrusted_sender', async () => {
    const { call, actions, log } = setup({ trusted: false })
    expect(await call(CHANNELS.getState)).toBeNull()
    expect(await call(CHANNELS.chooseWowFolder)).toBeNull()
    expect(await call(CHANNELS.signIn)).toMatchObject({ ok: false, reason: 'untrusted-sender' })
    expect(actions.getState).not.toHaveBeenCalled()
    expect(actions.signIn).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalled()
  })

  it('returns_a_safe_failure_when_an_action_throws', async () => {
    const secret = new Error('C:\\Users\\Someone\\secret token abc')
    const { call, log } = setup({ actions: { syncNow: vi.fn(() => { throw secret }), chooseWowFolder: vi.fn(async () => { throw secret }) } })
    const r = await call(CHANNELS.syncNow)
    expect(r).toEqual({ ok: false, reason: 'error', message: 'Something went wrong. Please try again.' })
    expect(await call(CHANNELS.chooseWowFolder)).toBeNull()
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('secret')
  })
})

describe('argument checks', () => {
  it('accepts_slug_game_versions_only', () => {
    expect(isGameVersion('classic_era')).toBe(true)
    expect(isGameVersion('tbc-anniversary.2')).toBe(true)
    for (const v of ['', '.x', '-x', 'a/b', 'a b', '__proto__', 'constructor', 'prototype', null, 1, 'a'.repeat(65)]) {
      expect(isGameVersion(v)).toBe(false)
    }
  })
  it('accepts_null_or_a_bounded_path', () => {
    expect(isPathOrNull(null)).toBe(true)
    expect(isPathOrNull('_classic_era_/WTF/Account/*/SavedVariables/Guild_Roster_Manager.lua')).toBe(true)
    for (const v of [undefined, '', 'a\nb', 'a\u0000b', 5, 'x'.repeat(1025)]) expect(isPathOrNull(v)).toBe(false)
  })
})
