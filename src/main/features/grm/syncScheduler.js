import { ParseTimeoutError } from '../../parseInWorker.js'

// The sync scheduler (spec § 12.2 from "file changed" to the retry queue, § 12.4, § 12.7 to § 12.9).
// It decides when to hash, parse and sync each known GRM file, and turns every outcome into a status.
//
// createSyncScheduler({clock, settings, hashFile, parse, runSync, workArea, stateCache, onStatus, log,
//                      setTimeout, clearTimeout}) ->
//   {setFiles(list), fileChanged(target, filePath), tick(), start(), syncNow(), stop(), idle()}
//
// Dependencies:
//  - hashFile(filePath) -> Promise<sha256 hex>; rejects when the file cannot be read (ENOENT...).
//  - parse({filePath, target, includeBans, dir}) -> Promise<extractRoster result>; may reject with
//    ParseTimeoutError or another error. `dir` is the attempt's work area, its only scratch location.
//  - runSync({snapshot, hash, target}) -> Promise<SyncResult>. PARTIAL APPLICATION: index.js binds every
//    other runSync dependency (grmApi, stateCache, clock, log, sleep...) before passing it in, e.g.
//    `runSync: (args) => runSync({...args, grmApi, stateCache, clock, log})`. It may also throw.
//  - stateCache: the in-memory cache shared with runSync (R33); only `get(gameVersion)` is used, for
//    `includeBans` (true without an entry, else banAccess.create || banAccess.update).
//  - workArea: createWorkArea(...). settings: createSettings(...); only `features.grm` is written.
//  - setTimeout/clearTimeout: default to the globals at call time (so Vitest fake timers apply).
//
// API:
//  - setFiles([{target, filePath}]): replaces the known files without checking them. index.js (Task 11)
//    calls it with the discovered files before start(), so start() can replay pending entries. A check
//    that is queued or deferred for a path setFiles has since removed does nothing. A pending entry
//    whose version has no known file yet waits; the next tick, start() or syncNow() after setFiles picks
//    the file up.
//  - fileChanged(target, filePath): registers the pair as known (adding to setFiles' list) and checks it.
//    Called for watcher events. Resolves when the check (and any attempt it starts) has finished.
//  - tick(): re-checks every known file by re-hashing it (never by modified time). start() arms it every
//    15 minutes; it can also be called directly.
//  - start(): clears any pause, sweeps the work area, replays due pending entries (arming timers for the
//    rest), checks every known file once and arms the 15-minute tick. Call it again after signing in.
//  - syncNow() (R35 as amended): clears a forbidden or signed-out pause, the in-memory "already handled"
//    memory and any server Retry-After wait, treats EVERY pending entry as due now (re-hash: same hash
//    -> re-parse and runSync in a new work area; changed -> a normal change; missing -> dropped), then
//    re-checks every known file. Hash dedupe and the cool-down still apply.
//  - stop(): clears every timer; queued and in-flight work is ignored when it settles (the work area is
//    still cleaned). start() resumes.
//  - idle(): resolves when all queued work has finished (tests; a clean quit).
//
// Design:
//  - Every check and attempt, for every game version, runs one at a time on a single queue. That keeps
//    at most one attempt in flight per game version (and one worker in memory at a time). A check that
//    is queued but not started absorbs further requests for the same file, so a burst of change events
//    gives one check; a change arriving while an attempt runs queues a new check that runs after it,
//    where hash dedupe and the cool-down decide.
//  - Cool-down (R36): a change within 10 minutes of `lastUploadAt[gameVersion]` is deferred to the end
//    of the cool-down, one timer per game version, the latest file winning. It is never dropped. A
//    lastUploadAt in the future (clock moved back) ends the cool-down 10 minutes after the first change
//    that met it (remembered per version).
//  - Retry-After: a `retry` with `retryAfterSeconds` sets an in-memory not-before time for the version,
//    and ANY attempt for that version (a newer file too) is deferred until then, like the cool-down.
//    Across a restart, pending.dueAt carries it for the queued file. syncNow() overrides it.
//  - Retry queue: `features.grm.pending[gameVersion] = {fileHash, filePath, attempt, dueAt}` with
//    `dueAt` in epoch milliseconds (settings requires a finite number). `attempt` is 1-based: it carries
//    on (+1) while the hash stays the same and restarts at 1 for a new file. Attempt n is due after
//    1, 5, 15, then 60 minutes (repeating 60), or Retry-After when longer. One timer per game version.
//    While an entry for the same hash is not yet due, ordinary checks (tick, start, syncNow, watcher)
//    leave that content to the queue. Every outcome other than `retry` clears the version's entry: a
//    file whose hash was not saved is found again by the next check.
//  - "Already handled" memory (in memory only, cleared by syncNow and start): a file whose CONTENT was
//    refused in a way the same bytes would repeat (no-guild, parse format, a parse timeout, invalid,
//    rejected) is not parsed again on the 15-minute tick until its hash changes. Environmental failures
//    (a work area error, a worker that dies or rejects, the worker's parse `error`, which also covers a
//    locked file (R38), a runSync throw, an unknown result) warn but are NOT remembered, so the next
//    check tries again. `lastHashes` is only
//    written for committed, duplicate, ranks-stale and sync-disabled.
//  - Pauses: `forbidden` and `signed-out` pause all checks until start() or syncNow().
//
// Statuses: {status, at, message, gameVersion, problem?, rowCounts?, addonVersion?, lastCommit?}. A warning
// carries `problem`, its kind (M4): parse-timeout, parse-error, format, sync-disabled, ranks-stale,
// clock-skew, forbidden, invalid, rejected or unexpected. rowCounts and
// addonVersion come from the version's last successful parse; lastCommit = {syncId, startedAt} from
// its last committed result. `uploading` is emitted only once a parse has succeeded and runSync is
// about to run, so a no-guild skip emits no status at all and a parse failure goes straight to its
// warning. A repeated 422 for an already warned GRM version ends with `idle` rather than `warning`.
// Status text holds only allow-listed format field names, strict GRM version tokens and the worker's
// exact sanitised message shape.
//
// Logging: counts, kinds, statuses, game version slugs, syncIds, GRM versions and a 422's validation error
// keys (at most 20, e.g. `rows.12.level`). Never rows, names, GUIDs, reasons, the server's validation
// messages or a modified time.

/** At most one sync per game version every 10 minutes (spec § 12.4). */
export const COOL_DOWN_MS = 10 * 60_000
/** The safety poll re-hashes every known file every 15 minutes (spec § 12.4). */
export const TICK_INTERVAL_MS = 15 * 60_000
/** Retry delays in minutes, repeating the last (spec § 12.7). */
export const RETRY_DELAYS_MINUTES = Object.freeze([1, 5, 15, 60])

export const MESSAGES = Object.freeze({
  idle: 'Watching for GRM changes.',
  uploading: 'Uploading GRM data to regrowth.gg.',
  committed: 'Uploaded GRM data to regrowth.gg.',
  synced: 'Synced',
  duplicate: 'regrowth.gg already has this GRM file.',
  clockSkew: (seconds) =>
    `Your PC clock is ${Math.abs(seconds)} seconds out from regrowth.gg. Correct the clock, and the app will try again.`,
  ranksStale:
    "GRM's rank list in this file is out of date. Log out or /reload in game, and the app will sync the new file.",
  syncDisabled: (setting) =>
    "GRM sync is turned off. Turn on syncing and ban list syncing in GRM's options, then log out or /reload." +
    (setting ? ` (Turned off: ${setting}.)` : ''),
  forbidden: 'Your regrowth.gg account can no longer upload GRM data.',
  signedOut: 'Sign in to regrowth.gg to keep syncing GRM data.',
  parseTimeout: 'Reading the GRM file took too long and was stopped.',
  format: (field, addonVersion) =>
    `The GRM file is not in the format the app expects: ${field ? `the field "${field}"` : 'a field'} ` +
    `(GRM version ${addonVersion}). The app will try again when the file changes.`,
  parseError: (workerMessage) =>
    `${workerMessage ?? 'The GRM file could not be read'}. The app will try again on the next check.`,
  invalid: (addonVersion) =>
    `regrowth.gg refused the data from GRM version ${addonVersion}. The app will try again when the file changes.`,
  rejected: (status) => `regrowth.gg refused the GRM upload (HTTP ${status}). The app will not retry this file.`,
  retry: (minutes) =>
    `regrowth.gg could not be reached. The app will try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  invalidAgain: (addonVersion) =>
    `regrowth.gg still refuses the data from GRM version ${addonVersion}. The app will try again when the file changes.`,
  unexpected: 'Something went wrong while syncing GRM data. The app will try again on the next check.'
})

// Node fires a timer longer than 2^31 - 1 ms at once; a long Retry-After is reached in steps instead
// (processPending re-arms an entry that is not yet due).
const MAX_TIMER_MS = 24 * 60 * 60_000

const KNOWN_SETTINGS = new Set(['syncEnabled', 'syncBanList'])
/**
 * Every field name extractRoster can report as a `format` problem (its `fail(...)` calls, plus the two
 * sync settings). Anything else is shown as "a field". syncScheduler.test.js keeps this list in step
 * with extractRoster.js.
 */
export const FORMAT_FIELDS = Object.freeze(
  new Set([
    'addonVersion', 'syncEnabled', 'syncBanList', 'ranks', 'grmNumRanks', 'members', 'leavers', 'guid',
    'name', 'rankIndex', 'level', 'class', 'race', 'altGroup', 'altGroups', 'altGroups.id', 'altGroups.epoch',
    'altGroups.main', 'altGroups.members', 'bannedInfo', 'epoch', 'bannedBy', 'reason'
  ])
)
// GRM versions look like `R1.99521`.
const VERSION_TOKEN = /^[A-Za-z0-9._-]{1,32}$/
const versionToken = (value) => (typeof value === 'string' && VERSION_TOKEN.test(value) ? value : 'unknown')
// The worker's own sanitised failure text: the error class name only (worker/features/grm/handlers.js).
const WORKER_MESSAGE = /^Could not read the GRM file \([A-Za-z]+\)$/
const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/
// A validation error key such as `rows.12.level` (M10, spec § 12.6 "log the errors"). Dots join plain
// segments; no hyphen, so a GUID-shaped segment (`Player-1111-...`) is never logged.
const ERROR_KEY = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/
const MAX_ERROR_KEYS = 20

/** The 422 body's error keys only: at most 20 safe keys, plus the total count. Never the messages. */
function errorKeysOf(errors) {
  const keys = errors !== null && typeof errors === 'object' && !Array.isArray(errors) ? Object.keys(errors) : []
  return {
    errorKeys: keys.filter((key) => key.length <= 100 && ERROR_KEY.test(key)).slice(0, MAX_ERROR_KEYS),
    errorKeyCount: keys.length
  }
}
const safeToken = (value) => (typeof value === 'string' && SAFE_TOKEN.test(value) ? value : 'unknown')

const noop = () => {}
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }

/** Delay before retry attempt `attempt` (1-based), or Retry-After when that is longer. */
export function retryDelayMs(attempt, retryAfterSeconds) {
  const index = Math.min(Math.max(attempt, 1) - 1, RETRY_DELAYS_MINUTES.length - 1)
  const scheduled = RETRY_DELAYS_MINUTES[index] * 60_000
  const serverMs =
    typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? retryAfterSeconds * 1000
      : 0
  return Math.max(scheduled, serverMs)
}

const countRows = (snapshot) => ({
  members: snapshot.members?.length ?? 0,
  leavers: snapshot.leavers?.length ?? 0,
  altGroups: snapshot.altGroups?.length ?? 0,
  bans: snapshot.bans?.length ?? 0
})

export function createSyncScheduler({
  clock,
  settings,
  hashFile,
  parse,
  runSync,
  workArea,
  stateCache,
  onStatus = noop,
  log = NOOP_LOG,
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearTimer = (timer) => globalThis.clearTimeout(timer)
}) {
  const known = new Map() // filePath -> target
  const handled = new Map() // filePath -> hash whose content should not be retried until it changes
  const deferrals = new Map() // gameVersion -> {timer, target, filePath}
  const retryTimers = new Map() // gameVersion -> timer
  const lastParse = new Map() // gameVersion -> {rowCounts, addonVersion}
  const lastCommits = new Map() // gameVersion -> {syncId, startedAt}
  const early = new Map() // syncId -> clock ms, for confirmations that arrived before their commit settled
  const EARLY_MAX = 16
  const EARLY_TTL_MS = 10 * 60_000
  const awaiting = new Map() // gameVersion -> syncId, while that commit's "Uploaded" is still the current status
  const queued = new Map() // job key -> {promise, opts}, for jobs not yet started
  const coolDowns = new Map() // gameVersion -> {lastUploadAt, endsAt} for a lastUploadAt in the future
  const notBefore = new Map() // gameVersion -> epoch ms from a server Retry-After (in memory only)
  let tickTimer = null
  let paused = null // null | 'forbidden' | 'signed-out'
  let stopped = false
  let generation = 0
  let chain = Promise.resolve()

  const grm = () => settings.get().features.grm
  const isoAt = (ms) => new Date(ms).toISOString()
  const live = (gen) => !stopped && gen === generation

  // ---- Settings (read-modify-write with no await in between, so no update is lost) ----

  function persist(build) {
    let patch
    try {
      patch = build(grm())
    } catch (err) {
      log.error('GRM settings patch could not be built.', { error: err?.name })
      return
    }
    settings.update({ features: { grm: patch } }).catch((err) => {
      log.error('GRM settings could not be saved.', { error: err?.name })
    })
  }

  const withHash = (g, filePath, hash) => ({ ...g.lastHashes, [filePath]: hash })
  const withoutPending = (g, gameVersion) => {
    const pending = { ...g.pending }
    delete pending[gameVersion]
    return pending
  }

  function clearPending(gameVersion) {
    disarmRetry(gameVersion)
    if (grm().pending[gameVersion] === undefined) return
    persist((g) => ({ pending: withoutPending(g, gameVersion) }))
  }

  // ---- Status ----

  function emit(status, message, gameVersion, at = isoAt(clock.now()), problem = null) {
    awaiting.delete(gameVersion)
    const value = { status, at, message, gameVersion }
    if (problem !== null) value.problem = problem
    const parsed = lastParse.get(gameVersion)
    if (parsed) {
      value.rowCounts = { ...parsed.rowCounts }
      value.addonVersion = parsed.addonVersion
    }
    const commit = lastCommits.get(gameVersion)
    if (commit) value.lastCommit = { ...commit }
    onStatus(value)
  }

  // M4: a warning names its problem kind, so notifications are de-duplicated by kind and game version
  // (the text can change, e.g. the clock-skew seconds drift between ticks).
  const warning = (problem, message, gameVersion) => emit('warning', message, gameVersion, undefined, problem)

  // ---- The queue ----

  // A job queued but not started absorbs later requests with the same key; their options are merged
  // (`force` sticks once any request asked for it).
  function enqueue(key, job, opts = {}) {
    const existing = queued.get(key)
    if (existing) {
      if (opts.force) existing.opts.force = true
      return existing.promise
    }
    const gen = generation
    const entry = { opts: { ...opts } }
    entry.promise = chain.then(async () => {
      if (queued.get(key) === entry) queued.delete(key)
      if (!live(gen)) return
      try {
        await job(gen, entry.opts)
      } catch (err) {
        log.error('GRM sync scheduler job failed.', { error: safeToken(err?.name) })
      }
    })
    queued.set(key, entry)
    chain = entry.promise
    return entry.promise
  }

  const enqueueCheck = (filePath, opts = {}) =>
    enqueue(`check:${filePath}`, (gen, merged) => check(filePath, gen, merged), opts)
  const enqueuePending = (gameVersion, opts = {}) =>
    enqueue(`pending:${gameVersion}`, (gen, merged) => processPending(gameVersion, gen, merged), opts)

  // ---- Timers ----

  function armTick() {
    if (tickTimer !== null) clearTimer(tickTimer)
    tickTimer = setTimer(() => {
      tickTimer = null
      if (stopped) return
      tick()
      armTick()
    }, TICK_INTERVAL_MS)
  }

  function armRetry(gameVersion, dueAt) {
    disarmRetry(gameVersion)
    if (stopped) return
    const timer = setTimer(
      () => {
        if (retryTimers.get(gameVersion) === timer) retryTimers.delete(gameVersion)
        enqueuePending(gameVersion)
      },
      Math.min(MAX_TIMER_MS, Math.max(0, dueAt - clock.now()))
    )
    retryTimers.set(gameVersion, timer)
  }

  function disarmRetry(gameVersion) {
    const timer = retryTimers.get(gameVersion)
    if (timer === undefined) return
    clearTimer(timer)
    retryTimers.delete(gameVersion)
  }

  // `force` (a queued retry being run now by syncNow or its timer) survives the deferral, so the
  // deferred check is not skipped as "waiting for its queued retry".
  function defer(target, filePath, endsAt, force) {
    const gameVersion = target.gameVersion
    const existing = deferrals.get(gameVersion)
    if (existing) clearTimer(existing.timer)
    if (stopped) return
    const entry = { target, filePath, force: Boolean(force || (existing && existing.filePath === filePath && existing.force)) }
    entry.timer = setTimer(
      () => {
        if (deferrals.get(gameVersion) === entry) deferrals.delete(gameVersion)
        enqueueCheck(entry.filePath, { force: entry.force })
      },
      Math.max(0, endsAt - clock.now())
    )
    deferrals.set(gameVersion, entry)
    log.info('GRM change waits for the cool-down or Retry-After.', {
      gameVersion,
      waitSeconds: Math.ceil((endsAt - clock.now()) / 1000)
    })
  }

  function coolDownEndsAt(gameVersion) {
    const stamp = grm().lastUploadAt[gameVersion]
    const last = Date.parse(stamp ?? '')
    if (!Number.isFinite(last)) return 0
    const now = clock.now()
    if (last <= now) return last + COOL_DOWN_MS
    // A lastUploadAt in the future (the PC clock went back): the cool-down ends 10 minutes after the
    // first change that met it, remembered per version, never at lastUploadAt + 10 minutes.
    const remembered = coolDowns.get(gameVersion)
    if (remembered && remembered.lastUploadAt === stamp) return remembered.endsAt
    const endsAt = now + COOL_DOWN_MS
    coolDowns.set(gameVersion, { lastUploadAt: stamp, endsAt })
    return endsAt
  }

  /** When the next attempt for the version may start: the cool-down and any server Retry-After. */
  const waitEndsAt = (gameVersion) => Math.max(coolDownEndsAt(gameVersion), notBefore.get(gameVersion) ?? 0)

  // ---- Checks ----

  async function check(filePath, gen, { force = false } = {}) {
    if (paused) return
    // A path setFiles has removed since this check was queued or deferred is no longer synced.
    const target = known.get(filePath)
    if (target === undefined) return
    let hash
    try {
      hash = await hashFile(filePath)
    } catch (err) {
      log.info('GRM file could not be hashed.', { gameVersion: target.gameVersion, code: safeToken(err?.code) })
      return
    }
    if (!live(gen) || paused) return
    await evaluate(target, filePath, hash, gen, { fromPending: force })
  }

  // `force` (syncNow, R35 amended) treats the entry as due now.
  async function processPending(gameVersion, gen, { force = false } = {}) {
    if (paused) return
    const entry = grm().pending[gameVersion]
    if (!entry) return
    if (!force && entry.dueAt > clock.now()) {
      armRetry(gameVersion, entry.dueAt)
      return
    }
    const target = known.get(entry.filePath)
    if (!target || target.gameVersion !== gameVersion) {
      if ([...known.values()].some((t) => t.gameVersion === gameVersion)) {
        // Another file is now this version's file; it is checked on its own.
        log.info('GRM retry entry dropped: its file is no longer watched.', { gameVersion })
        clearPending(gameVersion)
      } else {
        log.debug('GRM retry entry waits for its target.', { gameVersion })
      }
      return
    }
    let hash
    try {
      hash = await hashFile(entry.filePath)
    } catch (err) {
      if (!live(gen)) return
      log.info('GRM retry entry dropped: the file could not be read.', { gameVersion, code: safeToken(err?.code) })
      clearPending(gameVersion)
      return
    }
    if (!live(gen) || paused) return
    if (hash !== entry.fileHash) {
      log.info('GRM retry entry dropped: the file has changed.', { gameVersion })
      clearPending(gameVersion)
      await evaluate(target, entry.filePath, hash, gen, { fromPending: false })
      return
    }
    await evaluate(target, entry.filePath, hash, gen, { fromPending: true })
  }

  async function evaluate(target, filePath, hash, gen, { fromPending }) {
    const gameVersion = target.gameVersion
    const g = grm()
    if (g.lastHashes[filePath] === hash) {
      log.debug('GRM file unchanged.', { gameVersion })
      if (g.pending[gameVersion]?.fileHash === hash) clearPending(gameVersion)
      return
    }
    if (handled.get(filePath) === hash) {
      log.debug('GRM file already handled.', { gameVersion })
      return
    }
    const pending = g.pending[gameVersion]
    if (!fromPending && pending && pending.fileHash === hash && pending.dueAt > clock.now()) {
      log.debug('GRM file waits for its queued retry.', { gameVersion })
      return
    }
    const endsAt = waitEndsAt(gameVersion)
    if (endsAt > clock.now()) {
      defer(target, filePath, endsAt, fromPending)
      return
    }
    await attempt(target, filePath, hash, gen)
  }

  // ---- One attempt: work area -> parse -> runSync -> outcome ----

  async function attempt(target, filePath, hash, gen) {
    const gameVersion = target.gameVersion
    const startedAt = isoAt(clock.now())
    const cached = stateCache.get(gameVersion)
    const includeBans = cached === undefined ? true : Boolean(cached.banAccess?.create || cached.banAccess?.update)

    let outcome
    let dir = null
    try {
      dir = await workArea.begin()
      outcome = await parseAndSync({ target, filePath, hash, includeBans, dir, gen })
    } catch (err) {
      outcome = { kind: 'thrown', error: err }
    } finally {
      if (dir !== null) {
        try {
          await workArea.end(dir)
        } catch {
          // end() never throws by contract; the start-up sweep is the backstop.
        }
      }
    }
    if (!live(gen) || outcome.kind === 'stopped') return
    settle(outcome, { target, filePath, hash, startedAt })
  }

  async function parseAndSync({ target, filePath, hash, includeBans, dir, gen }) {
    const gameVersion = target.gameVersion
    let parsed
    try {
      parsed = await parse({ filePath, target, includeBans, dir })
    } catch (err) {
      if (err instanceof ParseTimeoutError || err?.name === 'ParseTimeoutError') return { kind: 'parse-timeout' }
      return { kind: 'thrown', error: err }
    }
    if (!live(gen)) return { kind: 'stopped' }
    if (!parsed || parsed.ok !== true) return { kind: 'parse-failed', parsed: parsed ?? { reason: 'error' } }

    if (parsed.belowMinimumLevel > 0) log.debug('GRM characters below level 10 left out.', { count: parsed.belowMinimumLevel })
    if (parsed.repairedDates > 0) log.debug('GRM dates repaired.', { count: parsed.repairedDates })

    const { snapshot } = parsed
    const addonVersion = versionToken(snapshot.addonVersion)
    lastParse.set(gameVersion, { rowCounts: countRows(snapshot), addonVersion })
    // Only now is a sync going to run; a skipped or refused file never shows "uploading".
    emit('uploading', MESSAGES.uploading, gameVersion)
    const result = await runSync({ snapshot, hash, target })
    return { kind: 'synced', result, addonVersion }
  }

  function settle(outcome, { target, filePath, hash, startedAt }) {
    const gameVersion = target.gameVersion
    const refuse = (problem, message) => {
      handled.set(filePath, hash)
      clearPending(gameVersion)
      warning(problem, message, gameVersion)
    }

    if (outcome.kind === 'parse-timeout') {
      log.warn('GRM file parse timed out.', { gameVersion })
      return refuse('parse-timeout', MESSAGES.parseTimeout)
    }
    if (outcome.kind === 'thrown') {
      // Environmental or transient (work area EPERM/ENOSPC, worker death, an unexpected runSync throw):
      // warn, but do not mark the content handled, so the next check tries it again.
      log.error('GRM sync attempt failed unexpectedly.', { gameVersion, error: safeToken(outcome.error?.name) })
      clearPending(gameVersion)
      return warning('unexpected', MESSAGES.unexpected, gameVersion)
    }
    if (outcome.kind === 'parse-failed') return settleParseFailure(outcome.parsed, { target, filePath, hash, refuse })

    const { result, addonVersion } = outcome
    log.info('GRM sync attempt finished.', { gameVersion, kind: result?.kind ?? null, syncId: result?.syncId ?? null })
    switch (result?.kind) {
      case 'committed':
      case 'duplicate': {
        disarmRetry(gameVersion)
        notBefore.delete(gameVersion)
        persist((g) => ({
          lastHashes: withHash(g, filePath, hash),
          lastUploadAt: { ...g.lastUploadAt, [gameVersion]: startedAt },
          pending: withoutPending(g, gameVersion)
        }))
        if (result.kind === 'committed') {
          lastCommits.set(gameVersion, { syncId: result.syncId, startedAt })
          emit('uploaded', MESSAGES.committed, gameVersion)
          awaiting.set(gameVersion, result.syncId)
          if (early.has(result.syncId) && clock.now() - early.get(result.syncId) <= EARLY_TTL_MS) {
            early.delete(result.syncId)
            emit('synced', MESSAGES.synced, gameVersion, startedAt)
          }
          return
        }
        return emit('uploaded', MESSAGES.duplicate, gameVersion)
      }
      case 'ranks-stale':
        disarmRetry(gameVersion)
        persist((g) => ({ lastHashes: withHash(g, filePath, hash), pending: withoutPending(g, gameVersion) }))
        return warning('ranks-stale', MESSAGES.ranksStale, gameVersion)
      case 'clock-skew':
        clearPending(gameVersion)
        return warning('clock-skew', MESSAGES.clockSkew(Number(result.seconds) || 0), gameVersion)
      case 'signed-out':
        paused = 'signed-out'
        clearPending(gameVersion)
        return emit('signed-out', MESSAGES.signedOut, gameVersion)
      case 'forbidden':
        paused = 'forbidden'
        clearPending(gameVersion)
        return warning('forbidden', MESSAGES.forbidden, gameVersion)
      case 'invalid': {
        // The error keys only (M10): the messages can echo row values.
        const version = addonVersion
        log.warn('regrowth.gg refused the GRM data as invalid (422).', {
          gameVersion,
          addonVersion: version,
          ...errorKeysOf(result.errors)
        })
        handled.set(filePath, hash)
        clearPending(gameVersion)
        if (grm().warnedAddonVersions.includes(version)) return emit('idle', MESSAGES.invalidAgain(version), gameVersion)
        persist((g) => ({ warnedAddonVersions: [...g.warnedAddonVersions, version] }))
        return warning('invalid', MESSAGES.invalid(version), gameVersion)
      }
      case 'rejected': {
        const status = Number.isInteger(result.status) ? result.status : 'unknown'
        log.warn('regrowth.gg rejected the GRM upload.', { gameVersion, status })
        return refuse('rejected', MESSAGES.rejected(status))
      }
      case 'retry': {
        const previousEntry = grm().pending[gameVersion]
        const attemptNo = previousEntry && previousEntry.fileHash === hash ? previousEntry.attempt + 1 : 1
        const delay = retryDelayMs(attemptNo, result.retryAfterSeconds)
        const dueAt = clock.now() + delay
        const serverSeconds = result.retryAfterSeconds
        if (typeof serverSeconds === 'number' && Number.isFinite(serverSeconds) && serverSeconds > 0) {
          // Honoured for any newer file of this version too, not only the queued one.
          notBefore.set(gameVersion, clock.now() + serverSeconds * 1000)
        }
        persist((g) => ({
          pending: { ...g.pending, [gameVersion]: { fileHash: hash, filePath, attempt: attemptNo, dueAt } }
        }))
        armRetry(gameVersion, dueAt)
        log.info('GRM sync queued for a retry.', { gameVersion, attempt: attemptNo, delaySeconds: delay / 1000 })
        return emit('idle', MESSAGES.retry(Math.ceil(delay / 60_000)), gameVersion)
      }
      default:
        log.error('GRM sync returned an unknown result.', { gameVersion })
        clearPending(gameVersion)
        return warning('unexpected', MESSAGES.unexpected, gameVersion)
    }
  }

  function settleParseFailure(parsed, { target, filePath, hash, refuse }) {
    const gameVersion = target.gameVersion
    switch (parsed.reason) {
      case 'no-guild':
        // Silent: no status at all.
        log.info('No Regrowth data in this GRM file; skipped.', { gameVersion })
        handled.set(filePath, hash)
        clearPending(gameVersion)
        return undefined
      case 'sync-disabled': {
        const setting = KNOWN_SETTINGS.has(parsed.setting) ? parsed.setting : null
        log.warn('GRM sync is turned off in GRM; not syncing.', {
          gameVersion,
          setting,
          addonVersion: versionToken(parsed.addonVersion)
        })
        disarmRetry(gameVersion)
        persist((g) => ({ lastHashes: withHash(g, filePath, hash), pending: withoutPending(g, gameVersion) }))
        return warning('sync-disabled', MESSAGES.syncDisabled(setting), gameVersion)
      }
      case 'format': {
        const field = FORMAT_FIELDS.has(parsed.field) ? parsed.field : null
        const addonVersion = versionToken(parsed.addonVersion)
        log.warn('GRM file is not in the expected format.', { gameVersion, field, addonVersion })
        return refuse('format', MESSAGES.format(field, addonVersion))
      }
      default: {
        // The worker's `error` covers both a parse failure and a readFile failure (EBUSY/EPERM while WoW
        // holds the file), so it is NOT remembered (R38): warn and let the next check try again. Its
        // message is shown only in the worker's exact sanitised shape (an error class name).
        const message = typeof parsed.message === 'string' && WORKER_MESSAGE.test(parsed.message) ? parsed.message : null
        log.warn('GRM file could not be parsed.', { gameVersion, message })
        clearPending(gameVersion)
        return warning('parse-error', MESSAGES.parseError(message), gameVersion)
      }
    }
  }

  // ---- API ----

  function setFiles(list) {
    known.clear()
    for (const item of list ?? []) {
      if (item && typeof item.filePath === 'string' && typeof item.target?.gameVersion === 'string') {
        known.set(item.filePath, item.target)
      }
    }
  }

  function fileChanged(target, filePath) {
    if (typeof filePath !== 'string' || typeof target?.gameVersion !== 'string') return Promise.resolve()
    known.set(filePath, target)
    if (stopped) return Promise.resolve()
    return enqueueCheck(filePath)
  }

  function tick() {
    if (stopped) return Promise.resolve()
    return Promise.all([...known.keys()].map((filePath) => enqueueCheck(filePath))).then(noop)
  }

  /** Queues the due pending entries now and arms a timer for each of the rest. */
  function schedulePending() {
    const jobs = []
    const now = clock.now()
    for (const [gameVersion, entry] of Object.entries(grm().pending)) {
      if (entry.dueAt <= now) jobs.push(enqueuePending(gameVersion))
      else armRetry(gameVersion, entry.dueAt)
    }
    return jobs
  }

  function start() {
    stopped = false
    paused = null
    handled.clear()
    armTick()
    const jobs = [
      enqueue('sweep', async () => {
        try {
          await workArea.sweep()
        } catch {
          // sweep() never throws by contract.
        }
      })
    ]
    jobs.push(...schedulePending())
    for (const filePath of known.keys()) jobs.push(enqueueCheck(filePath))
    return Promise.all(jobs).then(noop)
  }

  // R35 (amended): every pending entry is treated as due now, and a server Retry-After is overridden.
  // Hash dedupe and the cool-down still apply.
  function syncNow() {
    if (stopped) return Promise.resolve()
    paused = null
    handled.clear()
    notBefore.clear()
    const jobs = Object.keys(grm().pending).map((gameVersion) => enqueuePending(gameVersion, { force: true }))
    for (const filePath of known.keys()) jobs.push(enqueueCheck(filePath))
    return Promise.all(jobs).then(noop)
  }

  function stop() {
    stopped = true
    generation += 1
    queued.clear()
    if (tickTimer !== null) clearTimer(tickTimer)
    tickTimer = null
    for (const gameVersion of [...retryTimers.keys()]) disarmRetry(gameVersion)
    for (const entry of deferrals.values()) clearTimer(entry.timer)
    deferrals.clear()
  }

  // A server confirmation (SyncCommitted). Applies only while the last commit's "Uploaded" is still the
  // version's current status and syncId matches exactly; any other sync, a late one or a stopped scheduler is
  // ignored. The status time is the attempt's start time.
  // A confirmation that finds no match is buffered (last 16, 10-minute TTL) because the broadcast can beat
  // the scheduler's own settle of the commit; the committed branch consumes it. R39: outcome 'failed' never
  // marks Synced.
  function confirm({ syncId, outcome } = {}) {
    if (stopped || typeof syncId !== 'string') return
    if (typeof outcome === 'string' && outcome.toLowerCase() === 'failed') {
      log.warn('GRM sync confirmation reported a failed sync.', { syncId, outcome })
      return
    }
    for (const [gameVersion, awaited] of awaiting) {
      if (awaited !== syncId) continue
      emit('synced', MESSAGES.synced, gameVersion, lastCommits.get(gameVersion).startedAt)
      return
    }
    const now = clock.now()
    for (const [id, at] of early) if (now - at > EARLY_TTL_MS) early.delete(id)
    early.delete(syncId)
    early.set(syncId, now)
    while (early.size > EARLY_MAX) early.delete(early.keys().next().value)
  }

  return { setFiles, fileChanged, tick, start, syncNow, stop, confirm, idle: () => chain }
}
