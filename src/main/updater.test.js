import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUpdater } from './updater.js'

const FOUR_HOURS = 14_400_000

function setup({ check = () => Promise.resolve() } = {}) {
  const autoUpdater = new EventEmitter()
  // Like the real one: a failed check emits 'error' and also rejects.
  autoUpdater.checkForUpdates = vi.fn(() => {
    try {
      return Promise.resolve(check()).catch((err) => {
        autoUpdater.emit('error', err)
        throw err
      })
    } catch (err) {
      throw err
    }
  })
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const onStatus = vi.fn()
  const updater = createUpdater({ autoUpdater, log, onStatus })
  return { autoUpdater, log, onStatus, updater }
}

describe('createUpdater', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('checks_on_start_and_every_four_hours', () => {
    const { autoUpdater, updater } = setup()
    updater.start()
    expect(autoUpdater.autoDownload).toBe(true)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(FOUR_HOURS)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(FOUR_HOURS)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(3)
    updater.stop()
    vi.advanceTimersByTime(FOUR_HOURS)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('reports_a_downloaded_update', () => {
    const { autoUpdater, onStatus, updater } = setup()
    updater.start()
    autoUpdater.emit('update-available', { version: '1.2.0' })
    autoUpdater.emit('update-downloaded', { version: '1.2.0' })
    expect(onStatus).toHaveBeenNthCalledWith(1, { kind: 'available', version: '1.2.0' })
    expect(onStatus).toHaveBeenNthCalledWith(2, { kind: 'downloaded', version: '1.2.0' })
    updater.stop()
  })

  it('retries_after_a_failed_download', async () => {
    let calls = 0
    const { autoUpdater, onStatus, updater } = setup({ check: () => (++calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve()) })
    updater.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(onStatus).toHaveBeenCalledTimes(1)
    expect(onStatus).toHaveBeenCalledWith({ kind: 'error', message: 'offline' })
    await vi.advanceTimersByTimeAsync(FOUR_HOURS)
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    updater.stop()
  })

  it('never_throws_on_error', async () => {
    const { autoUpdater, log, onStatus, updater } = setup({
      check: () => {
        throw new Error('sync boom')
      }
    })
    expect(() => updater.start()).not.toThrow()
    expect(onStatus).toHaveBeenCalledWith({ kind: 'error', message: 'sync boom' })
    expect(() => autoUpdater.emit('error', new Error('download failed'))).not.toThrow()
    expect(onStatus).toHaveBeenCalledWith({ kind: 'error', message: 'download failed' })
    expect(log.error).toHaveBeenCalled()
    updater.stop()
  })

  it('reports_a_failed_check_once', async () => {
    const { onStatus, updater } = setup({ check: () => Promise.reject(new Error('offline')) })
    updater.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(onStatus.mock.calls.filter(([s]) => s.kind === 'error')).toHaveLength(1)
    updater.stop()
  })

  it('reports_a_synchronous_throw_once', () => {
    const { onStatus, updater } = setup({
      check: () => {
        throw new Error('sync boom')
      }
    })
    updater.start()
    expect(onStatus).toHaveBeenCalledTimes(1)
    updater.stop()
  })

  it('swallows_a_rejected_downloadPromise', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const { updater } = setup({ check: () => ({ downloadPromise: Promise.reject(new Error('dl')) }) })
    updater.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(10)
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    updater.stop()
  })
})
