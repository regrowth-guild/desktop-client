import { EventEmitter } from 'node:events'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { parseInWorker, ParseTimeoutError, unpackedPath } from './parseInWorker.js'

function fakeChild() {
  const c = new EventEmitter()
  c.postMessage = vi.fn()
  c.kill = vi.fn()
  return c
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('parseInWorker', () => {
  it('resolves_with_the_reply_and_kills_the_worker', async () => {
    const child = fakeChild()
    const fork = vi.fn(() => child)
    const p = parseInWorker({ type: 'grm:parse' }, { fork })
    expect(fork).toHaveBeenCalledWith(expect.stringMatching(/worker\.js$/), [], {
      execArgv: ['--js-flags=--max-old-space-size=1024'],
      serviceName: 'SavedVariables parser'
    })
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'grm:parse' })
    child.emit('message', { result: 1 })
    expect(await p).toEqual({ result: 1 })
    expect(child.kill).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    child.emit('exit', 0)
  })
  it('rejects_when_the_worker_exits_early', async () => {
    const child = fakeChild()
    const p = parseInWorker({}, { fork: () => child })
    child.emit('exit', 137)
    await expect(p).rejects.toThrow(/exited/)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('kills_the_worker_after_120_seconds', async () => {
    const child = fakeChild()
    const p = parseInWorker({}, { fork: () => child })
    const assertion = expect(p).rejects.toBeInstanceOf(ParseTimeoutError)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(child.kill).toHaveBeenCalled()
  })
  it('kills_a_late_child_from_an_async_fork', async () => {
    const child = fakeChild()
    let resolveFork
    const p = parseInWorker({}, { fork: () => new Promise((r) => (resolveFork = r)) })
    const assertion = expect(p).rejects.toBeInstanceOf(ParseTimeoutError)
    await vi.advanceTimersByTimeAsync(120_000)
    await assertion
    resolveFork(child)
    await vi.advanceTimersByTimeAsync(0)
    expect(child.kill).toHaveBeenCalled()
    expect(child.postMessage).not.toHaveBeenCalled()
  })
  it('works_with_an_async_fork_resolving_in_time', async () => {
    const child = fakeChild()
    const p = parseInWorker({ a: 1 }, { fork: () => Promise.resolve(child) })
    await vi.advanceTimersByTimeAsync(0)
    child.emit('message', 'ok')
    expect(await p).toBe('ok')
    expect(child.kill).toHaveBeenCalled()
  })
  it('rejects_when_fork_throws_synchronously', async () => {
    const p = parseInWorker({}, { fork: () => { throw new Error('nofork') } })
    await expect(p).rejects.toThrow('nofork')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('kills_and_rejects_at_once_when_postMessage_throws', async () => {
    const child = fakeChild()
    child.postMessage.mockImplementation(() => { throw new Error('An object could not be cloned.') })
    const p = parseInWorker({}, { fork: () => Promise.resolve(child) })
    const assertion = expect(p).rejects.toThrow(/cloned/)
    await vi.advanceTimersByTimeAsync(0)
    await assertion
    expect(child.kill).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('unpackedPath', () => {
  it('points_a_packaged_worker_at_app_asar_unpacked', () => {
    expect(unpackedPath('C:\\Apps\\resources\\app.asar\\out\\main\\worker.js')).toBe('C:\\Apps\\resources\\app.asar.unpacked\\out\\main\\worker.js')
    expect(unpackedPath('/r/app.asar/out/main/worker.js')).toBe('/r/app.asar.unpacked/out/main/worker.js')
  })
  it('leaves_dev_paths_and_already_unpacked_paths_alone', () => {
    expect(unpackedPath('/repo/out/main/worker.js')).toBe('/repo/out/main/worker.js')
    expect(unpackedPath('/r/app.asar.unpacked/out/main/worker.js')).toBe('/r/app.asar.unpacked/out/main/worker.js')
    expect(unpackedPath('/r/my.app.asarx/worker.js')).toBe('/r/my.app.asarx/worker.js')
  })
})
