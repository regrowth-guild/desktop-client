import path from 'node:path'
import { savedVariablesAccountDir } from './findSavedVariables.js'
import { normaliseWowFolder } from '../../wowFolder.js'

// Finds one GRM file per target and watches them (spec § 12.2 "Find Guild_Roster_Manager.lua under each
// target flavour and account" to "Watch files", § 12.3). No Electron import.
//
// createDiscovery({findFile, watchFiles, onFileFound, onFilesChanged, onFileChanged, log, platform}) ->
//   {run({wowFolder, targets, overrides}), rediscoverMissing(), recheck(), close()}
//
//  - findFile({wowFolder, target, override, current?}) -> Promise<string|null>: findSavedVariables with its
//    probe bound. A recheck passes `current`, the file chosen before.
//  - watchFiles(paths, onChange) -> {add(paths), close()}.
//  - onFileFound(gameVersion, filePath|null): called for every target after each search, and again when a
//    missing file turns up.
//  - onFilesChanged([{target, filePath}]): a recheck chose another file for a target; the full found list
//    (the scheduler's setFiles), called before onFileChanged for the new file.
//  - onFileChanged(target, filePath): a watched file changed, or a missing file appeared, or a recheck chose
//    another file (the scheduler's fileChanged).
//
// run() searches every target in turn, then watches each found file. For a target with no file ("GRM not
// found"), it also watches that target's `WTF/Account` folder and searches again for the missing targets
// whenever a Guild_Roster_Manager.lua appears or changes under it. run() resolves the found
// [{target, filePath}] list, or null when a newer run() or close() superseded it.
//
// recheck() (I3, M9; start-up calls it every 15 minutes) makes the account choice again for every target
// with a file: an officer with two accounts who switches is synced without a restart. When the choice
// changes, the new file is watched and handed to the scheduler, and onFileFound reports it. A search that
// finds nothing keeps the current file. It then searches again for every target without a file, as a
// backstop for a missing file that appeared without a watcher event. rediscoverMissing() and recheck() run
// one at a time; a newer run() or close() makes a recheck in progress stop at its next await.
//
// Logging: game version slugs, counts and error codes only, never a path (M2).

const FILE_NAME = 'guild_roster_manager.lua'

const noop = () => {}
// An error's code (or name) only: fs error messages and `path` fields hold absolute paths (M2).
const codeOf = (err) => String(err?.code ?? err?.name ?? 'UNKNOWN')
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }

// The WoW install folder for a folder the officer picked: a game folder (`_forever_`, `_anniversary_`,
// `_retail_`, `_classic_era_`, any `_name_` segment or a target's clientFolder) is taken as its parent.
export { normaliseWowFolder }

/** A comparison key for a path: resolved, and lower-cased on Windows. */
export function pathKey(p, platform = process.platform) {
  const resolved = path.resolve(p)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function createDiscovery({
  findFile,
  watchFiles,
  onFileFound = noop,
  onFilesChanged = noop,
  onFileChanged = noop,
  log = NOOP_LOG,
  platform = process.platform
}) {
  let files = new Map() // gameVersion -> {target, filePath|null}
  let wowFolder = null
  let overrides = {}
  let watcher = null
  let generation = 0
  let rediscovering = null
  let againMissing = false
  let againChosen = false

  const patternFor = (target) => overrides[target.gameVersion] ?? target.savedVariablesGlob

  // `current` (a recheck only): the file chosen before, left only on a definitive result (I3 concern 1).
  async function find(target, current) {
    const args = { wowFolder, target, override: overrides[target.gameVersion] ?? undefined }
    if (current !== undefined) args.current = current
    try {
      return (await findFile(args)) ?? null
    } catch (err) {
      log.warn('GRM file search failed.', { gameVersion: target.gameVersion, code: codeOf(err) })
      return null
    }
  }

  async function closeWatcher() {
    const w = watcher
    watcher = null
    if (!w) return
    try {
      await w.close()
    } catch {
      // closing a watcher must not break discovery
    }
  }

  function onEvent(changedPath) {
    if (typeof changedPath !== 'string') return
    const key = pathKey(changedPath, platform)
    for (const { target, filePath } of files.values()) {
      if (filePath !== null && pathKey(filePath, platform) === key) {
        onFileChanged(target, filePath)
        return
      }
    }
    if (path.basename(changedPath).toLowerCase() === FILE_NAME) {
      rediscoverMissing().catch(noop)
    }
  }

  function startWatching() {
    const paths = new Set()
    for (const { target, filePath } of files.values()) {
      if (filePath !== null) {
        paths.add(filePath)
      } else {
        // The same rule findSavedVariables applies (R44c): a pattern it would refuse is not watched.
        const dir = savedVariablesAccountDir(wowFolder, patternFor(target), platform)
        if (dir !== null) paths.add(dir)
      }
    }
    if (paths.size === 0) return
    try {
      watcher = watchFiles([...paths], onEvent)
    } catch (err) {
      log.error('Could not watch the GRM files.', { code: codeOf(err) })
      watcher = null
    }
  }

  const foundList = () =>
    [...files.values()].filter((f) => f.filePath !== null).map(({ target, filePath }) => ({ target, filePath }))

  // I3: the account choice again, for every target that has a file.
  async function scanChosen(gen) {
    const switched = []
    for (const [gameVersion, entry] of files) {
      if (entry.filePath === null) continue
      const filePath = await find(entry.target, entry.filePath)
      if (gen !== generation) return
      if (filePath === null || pathKey(filePath, platform) === pathKey(entry.filePath, platform)) continue
      files.set(gameVersion, { target: entry.target, filePath })
      switched.push({ target: entry.target, filePath })
    }
    if (switched.length === 0) return
    for (const { target, filePath } of switched) {
      log.info('GRM file changed to another account folder.', { gameVersion: target.gameVersion })
      onFileFound(target.gameVersion, filePath)
      try {
        watcher?.add([filePath])
      } catch {
        // the account folder watch and the 15-minute tick still cover it
      }
    }
    onFilesChanged(foundList())
    for (const { target, filePath } of switched) onFileChanged(target, filePath)
  }

  async function scanMissing(gen) {
    for (const [gameVersion, entry] of files) {
      if (entry.filePath !== null) continue
      const filePath = await find(entry.target)
      if (gen !== generation) return
      if (filePath === null) continue
      files.set(gameVersion, { target: entry.target, filePath })
      log.info('GRM file found.', { gameVersion })
      onFileFound(gameVersion, filePath)
      try {
        watcher?.add([filePath])
      } catch {
        // the account folder watch still covers it
      }
      onFileChanged(entry.target, filePath)
    }
  }

  // Serialised: a call during a pass queues one more pass (a recheck pass also scans the missing targets).
  function maintain(chosen) {
    againMissing = true
    if (chosen) againChosen = true
    if (rediscovering) return rediscovering
    rediscovering = (async () => {
      while (againMissing || againChosen) {
        const doChosen = againChosen
        againMissing = false
        againChosen = false
        const gen = generation
        if (doChosen) await scanChosen(gen)
        if (gen !== generation) continue
        await scanMissing(gen)
      }
    })().finally(() => {
      rediscovering = null
    })
    return rediscovering
  }

  /** Searches again for every target without a file. */
  const rediscoverMissing = () => maintain(false)

  /** Makes the account choice again for every target with a file, then searches for the missing ones. */
  const recheck = () => maintain(true)

  async function run({ wowFolder: folder, targets, overrides: given }) {
    const gen = ++generation
    await closeWatcher()
    if (gen !== generation) return null
    wowFolder = folder
    overrides = given ?? {}
    files = new Map()
    for (const target of targets) {
      const filePath = await find(target)
      if (gen !== generation) return null
      files.set(target.gameVersion, { target, filePath })
      onFileFound(target.gameVersion, filePath)
    }
    startWatching()
    const found = foundList()
    log.info('GRM file search finished.', {
      targets: files.size,
      found: found.length,
      missing: [...files.entries()].filter(([, f]) => f.filePath === null).map(([gameVersion]) => gameVersion)
    })
    return found
  }

  async function close() {
    generation += 1
    files = new Map()
    await closeWatcher()
  }

  return { run, rediscoverMissing, recheck, close }
}
