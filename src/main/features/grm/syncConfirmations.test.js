import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSyncConfirmations } from './syncConfirmations.js'

function setup({ authResult = { ok: true, status: 200, json: async () => ({ auth: 'key:sig' }) } } = {}) {
  const handlers = {}
  const channelHandlers = {}
  const channel = {
    bind: vi.fn((e, fn) => {
      channelHandlers[e] = fn
    }),
    unbind: vi.fn()
  }
  const connection = {
    bind: vi.fn((e, fn) => {
      handlers[e] = fn
    }),
    unbind: vi.fn()
  }
  const client = { subscribe: vi.fn(() => channel), unsubscribe: vi.fn(), disconnect: vi.fn(), connection }
  let options
  const createClient = vi.fn((opts) => {
    options = opts
    return client
  })
  const apiClient = { request: vi.fn(async () => authResult) }
  const onConfirmed = vi.fn()
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const sc = createSyncConfirmations({ createClient, apiClient, deviceId: 'dev-1', onConfirmed, log })
  return { sc, client, channel, channelHandlers, handlers, createClient, apiClient, onConfirmed, log, options: () => options }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const CHANNEL = 'private-desktop-clients.dev-1'

describe('createSyncConfirmations', () => {
  it('subscribes_to_its_own_device_channel', () => {
    const t = setup()
    t.sc.start()
    t.sc.start()
    expect(t.createClient).toHaveBeenCalledTimes(1)
    expect(t.client.subscribe).toHaveBeenCalledWith(CHANNEL)
    expect(t.channel.bind).toHaveBeenCalledWith('SyncCommitted', expect.any(Function))
    t.sc.stop()
    expect(t.client.disconnect).toHaveBeenCalled()
    expect(t.channel.unbind).toHaveBeenCalled()
  })

  it('reports_a_confirmation_for_the_last_commit', () => {
    const t = setup()
    t.sc.start()
    const payload = { syncId: 's1', revision: 4, outcome: 'committed', startedAt: '2026-11-15T12:00:00.000Z', extra: 'x' }
    t.channelHandlers.SyncCommitted(payload)
    expect(t.onConfirmed).toHaveBeenCalledWith({
      syncId: 's1',
      revision: 4,
      outcome: 'committed',
      startedAt: '2026-11-15T12:00:00.000Z'
    })
    t.channelHandlers.SyncCommitted(null)
    expect(t.onConfirmed).toHaveBeenCalledTimes(1)
  })

  it('never_changes_status_when_the_connection_fails', async () => {
    const t = setup({ authResult: { networkError: new Error('boom') } })
    t.sc.start()
    t.handlers.error({ error: 'down' })
    t.handlers.state_change({ previous: 'connecting', current: 'unavailable' })
    expect(t.log.warn).toHaveBeenCalledTimes(1)
    const cb = vi.fn()
    await t.options().channelAuthorization.customHandler({ socketId: 's.1', channelName: CHANNEL }, cb)
    expect(cb.mock.calls[0][0]).toBeTruthy()
    expect(cb.mock.calls[0][1]).toBeNull()
    expect(t.onConfirmed).not.toHaveBeenCalled()
    expect(t.log.warn).toHaveBeenCalledTimes(1)
    t.handlers.connected()
    t.handlers.state_change({ previous: 'connecting', current: 'failed' })
    expect(t.log.warn).toHaveBeenCalledTimes(2)
    expect(t.onConfirmed).not.toHaveBeenCalled()
  })

  it('ignores_a_confirmation_for_another_sync', () => {
    const t = setup()
    t.sc.start()
    t.channelHandlers.SyncCommitted({ revision: 1 })
    t.channelHandlers.SyncCommitted('nope')
    expect(t.onConfirmed).not.toHaveBeenCalled()
  })

  it('resubscribes_with_backoff_after_a_failed_authorisation', async () => {
    const t = setup()
    t.apiClient.request
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ auth: 'k:s' }) })
    t.sc.start()
    const cb = vi.fn()
    await t.options().channelAuthorization.customHandler({ socketId: 's', channelName: CHANNEL }, cb)
    expect(cb.mock.calls[0][0]).toBeTruthy()
    expect(t.client.subscribe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.client.unsubscribe).toHaveBeenCalledWith(CHANNEL)
    expect(t.client.subscribe).toHaveBeenCalledTimes(2)
    t.channelHandlers.SyncCommitted({ syncId: 's9', revision: 1, outcome: 'committed', startedAt: 'x' })
    expect(t.onConfirmed).toHaveBeenCalledTimes(1)
    t.sc.stop()
  })

  it('backs_off_then_stops_retrying_on_401_and_on_stop', async () => {
    const t = setup({ authResult: { ok: false, status: 429, json: async () => ({}) } })
    t.sc.start()
    const auth = () => t.options().channelAuthorization.customHandler({ socketId: 's', channelName: CHANNEL }, vi.fn())
    await auth()
    await vi.advanceTimersByTimeAsync(5_000)
    await auth()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(t.client.subscribe).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.client.subscribe).toHaveBeenCalledTimes(3)
    t.apiClient.request.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })
    await auth()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(t.client.subscribe).toHaveBeenCalledTimes(3)
    t.apiClient.request.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) })
    await auth()
    t.sc.stop()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(t.client.subscribe).toHaveBeenCalledTimes(3)
  })

  it('authorises_through_apiClient', async () => {
    const t = setup()
    t.sc.start()
    const cb = vi.fn()
    await t.options().channelAuthorization.customHandler({ socketId: 's.1', channelName: CHANNEL }, cb)
    expect(t.apiClient.request).toHaveBeenCalledWith('POST', '/api/grm/broadcasting/auth', {
      body: JSON.stringify({ socket_id: 's.1', channel_name: CHANNEL }),
      headers: { 'Content-Type': 'application/json' }
    })
    expect(cb).toHaveBeenCalledWith(null, { auth: 'key:sig' })
  })

  it('reports_a_non_200_authorisation_as_an_error', async () => {
    const t = setup({ authResult: { ok: false, status: 403, json: async () => ({}) } })
    t.sc.start()
    const cb = vi.fn()
    await t.options().channelAuthorization.customHandler({ socketId: 's', channelName: 'c' }, cb)
    expect(cb.mock.calls[0][0]).toBeTruthy()
    expect(cb.mock.calls[0][1]).toBeNull()
  })

  it('start_resubscribes_after_an_auth_refusal_but_leaves_a_healthy_client_alone', async () => {
    // R44b: a 401/403 stops the retries until start(); start() must then re-arm the subscription.
    const t = setup({ authResult: { ok: false, status: 403, json: async () => ({}) } })
    t.sc.start()
    const auth = () => t.options().channelAuthorization.customHandler({ socketId: 's', channelName: CHANNEL }, vi.fn())
    await auth()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(t.client.subscribe).toHaveBeenCalledTimes(1)

    t.apiClient.request.mockResolvedValue({ ok: true, status: 200, json: async () => ({ auth: 'k:s' }) })
    t.sc.start()
    expect(t.createClient).toHaveBeenCalledTimes(1) // same client, no reconnect
    expect(t.client.disconnect).not.toHaveBeenCalled()
    expect(t.client.unsubscribe).toHaveBeenCalledWith(CHANNEL)
    expect(t.client.subscribe).toHaveBeenCalledTimes(2)
    await auth()
    t.channelHandlers['pusher:subscription_succeeded']()

    // Healthy now: further start() calls (every refresh) do nothing.
    t.sc.start()
    t.sc.start()
    expect(t.client.subscribe).toHaveBeenCalledTimes(2)
    expect(t.client.unsubscribe).toHaveBeenCalledTimes(1)
    t.sc.stop()
  })
})
