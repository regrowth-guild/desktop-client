import { watch as chokidarWatch } from 'chokidar'

// Watches the GRM SavedVariables files (spec § 12.4). chokidar waits for the size to be stable for 2 s
// before reporting a write, and WoW's `.bak` and temporary files are ignored.
//
// `onChange(filePath)` is called for a changed file and for a file that appears after the watch starts
// (`ignoreInitial` keeps the files that already exist quiet; the scheduler checks those at start-up).
// Only the path is passed on: chokidar's stats (and their modified time) never reach the app's code.
//
// Returns:
//  - add(paths): watches more paths. Task 11 uses this to watch a `WTF/Account` folder for a
//    Guild_Roster_Manager.lua that does not exist yet (the "GRM not found" case), then filters the
//    reported paths itself.
//  - close(): stops watching; resolves when chokidar has released its handles.
//
// `watch` is injectable for tests; `onError` receives watcher errors (permission problems and the like).
export const WATCH_OPTIONS = Object.freeze({
  awaitWriteFinish: Object.freeze({ stabilityThreshold: 2000, pollInterval: 200 }),
  ignored: /\.(bak|tmp)$/,
  ignoreInitial: true
})

export function watchFiles(paths, onChange, { watch = chokidarWatch, onError = () => {} } = {}) {
  const watcher = watch(paths, {
    awaitWriteFinish: { ...WATCH_OPTIONS.awaitWriteFinish },
    ignored: WATCH_OPTIONS.ignored,
    ignoreInitial: WATCH_OPTIONS.ignoreInitial
  })
  watcher.on('change', (filePath) => onChange(filePath))
  watcher.on('add', (filePath) => onChange(filePath))
  watcher.on('error', (err) => onError(err))
  return {
    add: (more) => {
      watcher.add(more)
    },
    close: () => watcher.close()
  }
}
