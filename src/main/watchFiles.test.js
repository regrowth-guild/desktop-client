import { EventEmitter } from 'node:events'
import { describe, it, expect, vi } from 'vitest'
import { watchFiles, WATCH_OPTIONS } from './watchFiles.js'

function fakeWatch() {
  const watcher = new EventEmitter()
  watcher.add = vi.fn()
  watcher.close = vi.fn(async () => {})
  const watch = vi.fn(() => watcher)
  return { watch, watcher }
}

describe('watchFiles', () => {
  it('watches_with_a_2_second_stability_window_ignoring_bak_and_tmp_files', () => {
    const { watch } = fakeWatch()
    watchFiles(['a.lua'], () => {}, { watch })

    expect(watch).toHaveBeenCalledWith(['a.lua'], {
      awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 200 },
      ignored: /\.(bak|tmp)$/,
      ignoreInitial: true
    })
    expect(WATCH_OPTIONS.ignored.test('Guild_Roster_Manager.lua.bak')).toBe(true)
    expect(WATCH_OPTIONS.ignored.test('Guild_Roster_Manager.lua.tmp')).toBe(true)
    expect(WATCH_OPTIONS.ignored.test('Guild_Roster_Manager.lua')).toBe(false)
  })

  it('reports_changed_and_added_files_and_nothing_else', () => {
    const { watch, watcher } = fakeWatch()
    const onChange = vi.fn()
    watchFiles(['a.lua'], onChange, { watch })

    watcher.emit('change', 'a.lua', { mtimeMs: 1 })
    watcher.emit('add', 'b.lua', { mtimeMs: 1 })
    watcher.emit('unlink', 'a.lua')
    watcher.emit('addDir', 'dir')

    // Only the path is passed on, never chokidar's stats.
    expect(onChange.mock.calls).toEqual([['a.lua'], ['b.lua']])
  })

  it('adds_paths_and_closes', async () => {
    const { watch, watcher } = fakeWatch()
    const onError = vi.fn()
    const handle = watchFiles(['a.lua'], () => {}, { watch, onError })

    handle.add(['WTF/Account'])
    expect(watcher.add).toHaveBeenCalledWith(['WTF/Account'])

    watcher.emit('error', new Error('EPERM'))
    expect(onError).toHaveBeenCalledTimes(1)

    await handle.close()
    expect(watcher.close).toHaveBeenCalledTimes(1)
  })
})
