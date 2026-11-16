import path from 'node:path'

// The per-attempt work area (spec § 12.8): the only place sync data may be written (copied Lua files,
// parsed snapshots, gzip bodies, worker scratch files). `baseDir` is
// `path.join(app.getPath('temp'), 'regrowth-desktop')`.
//
// `fs` is the Node `fs` module (or a fake with the same `promises` shape: mkdir, mkdtemp, lstat,
// realpath, rm, readdir, unlink). `log` gets failures by error code only.
//
//  - begin(): creates `baseDir` (recursively) and a new unique directory inside it; resolves its path.
//    It rejects with WorkAreaLinkError when `baseDir` itself is a symbolic link or junction (a planted
//    `%TEMP%\regrowth-desktop` link would otherwise send sync data, and later deletions, elsewhere).
//  - end(dir): deletes `dir` recursively. Never throws. It deletes only a directory whose REAL path
//    (symlinks resolved) is strictly inside the real `baseDir`, never `baseDir` itself, so a symlink in
//    the path can never lead the deletion outside. Does nothing when `baseDir` is a link.
//  - sweep(): deletes everything directly inside `baseDir` (not `baseDir` itself). Never throws. Each
//    entry is lstat'ed: a symbolic link (or junction) is unlinked, the link only, never its target; a real
//    directory or file is removed recursively, even when its realpath cannot be read (a locked leftover
//    attempt). Does nothing when `baseDir` is a link. Run at start-up, in case a crash skipped an end().
//
// lstat and realpath are only used inside our own temp folder; no file's modified time is ever read.
export class WorkAreaLinkError extends Error {
  constructor() {
    super('The work area folder is a link; refusing to use it.')
    this.name = 'WorkAreaLinkError'
    this.code = 'EWORKAREALINK'
  }
}

const noop = () => {}
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }

export function createWorkArea({ fs, baseDir, log = NOOP_LOG }) {
  const base = path.resolve(baseDir)
  let realBase = null

  /** True when `target` is strictly inside `root` (both absolute, already resolved). */
  const isInside = (root, target) => {
    const rel = path.relative(root, target)
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
  }

  const codeOf = (err) => (typeof err?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(err.code) ? err.code : 'UNKNOWN')

  /** 'ok' | 'missing' | 'link' | 'error' for baseDir itself (lstat: a link is never followed). */
  const baseState = async () => {
    try {
      const stats = await fs.promises.lstat(base)
      return stats.isSymbolicLink() ? 'link' : 'ok'
    } catch (err) {
      if (err?.code === 'ENOENT') return 'missing'
      log.warn('Work area folder could not be checked.', { code: codeOf(err) })
      return 'error'
    }
  }

  /** The real base when baseDir exists and is not a link, else null (logged by code). */
  const usableBase = async () => {
    const state = await baseState()
    if (state === 'link') {
      log.warn('Work area folder is a link; not used.', { code: 'EWORKAREALINK' })
      return null
    }
    if (state !== 'ok') return null
    if (realBase !== null) return realBase
    try {
      realBase = await fs.promises.realpath(base)
    } catch (err) {
      log.warn('Work area folder could not be resolved.', { code: codeOf(err) })
      return null
    }
    return realBase
  }

  const quietly = async (what, fn) => {
    try {
      await fn()
    } catch (err) {
      // Best effort: the next start-up sweep tries again.
      log.warn(what, { code: codeOf(err) })
    }
  }

  return {
    async begin() {
      await fs.promises.mkdir(base, { recursive: true })
      if ((await baseState()) === 'link') {
        log.warn('Work area folder is a link; not used.', { code: 'EWORKAREALINK' })
        throw new WorkAreaLinkError()
      }
      const root = await usableBase()
      return fs.promises.mkdtemp(path.join(root ?? base, 'attempt-'))
    },

    async end(dir) {
      if (typeof dir !== 'string' || dir === '') return
      const resolved = path.resolve(dir)
      // Cheap textual check first (against the given and the real base), then the real one.
      if (!isInside(base, resolved) && !(realBase !== null && isInside(realBase, resolved))) return
      const root = await usableBase()
      if (root === null) return
      let real
      try {
        real = await fs.promises.realpath(resolved)
      } catch {
        return // already gone, or unreadable: the start-up sweep is the backstop
      }
      if (!isInside(root, real)) return
      await quietly('Work area attempt could not be removed.', () => fs.promises.rm(real, { recursive: true, force: true }))
    },

    async sweep() {
      const root = await usableBase()
      if (root === null) return
      let names
      try {
        names = await fs.promises.readdir(root)
      } catch (err) {
        log.warn('Work area folder could not be listed.', { code: codeOf(err) })
        return
      }
      for (const name of names) {
        // Directly inside the real base by construction (readdir names have no separators).
        const entry = path.join(root, name)
        let isLink = false
        try {
          isLink = (await fs.promises.lstat(entry)).isSymbolicLink()
        } catch (err) {
          if (err?.code === 'ENOENT') continue
          // Unknown kind: rm never follows a link it is given, so removing it is still safe.
          log.warn('Work area entry could not be checked.', { code: codeOf(err) })
        }
        if (isLink) {
          // The link only, never what it points to.
          await quietly('Work area link could not be removed.', () => fs.promises.unlink(entry))
        } else {
          await quietly('Work area leftover could not be removed.', () =>
            fs.promises.rm(entry, { recursive: true, force: true })
          )
        }
      }
    }
  }
}
