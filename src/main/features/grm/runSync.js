import { fingerprintSnapshot as defaultFingerprintSnapshot } from './fingerprint.js'
import { diffRoster as defaultDiffRoster } from './diffRoster.js'
import { NOOP_LOG } from '../../logger.js'

// Uses the global setTimeout, so vi.useFakeTimers() can drive it.
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// One delta sync run for one parsed snapshot of one game version (spec § 8.4 to § 8.8, § 12.6):
// state -> ranks check -> PC clock check -> diff -> open -> batches (with ticket renewal) -> commit,
// going back to a fresh state on a conflict or an expired ticket, at most `maxAttempts` times.
//
// SyncResult:
//   {kind: 'committed', revision, syncId} | {kind: 'duplicate', revision} | {kind: 'ranks-stale'} |
//   {kind: 'clock-skew', seconds} | a grmApi failure without its serverTime:
//   {kind: 'signed-out'} | {kind: 'forbidden'} | {kind: 'invalid', errors} | {kind: 'rejected', status} |
//   {kind: 'retry', retryAfterSeconds}.
//
// `stateCache` (R26/R33) is an in-memory cache: get(gameVersion) -> {revision, fingerprints, banAccess} |
// undefined, and set(gameVersion, state). The open ticket lives in this run only and is never stored.
//
// Logging: counts, kinds, statuses, game version slugs, revisions and syncIds. Never rows, names, GUIDs,
// ban reasons, tickets or the server's validation errors.

/** At most 250 rows per batch request (spec § 8.5). */
export const BATCH_SIZE = 250

const DEFAULT_CLOCK_TOLERANCE_SECONDS = 60
// Snapshot/diff key -> batch route kind, in the order they are sent.
const BATCH_KINDS = [
  ['members', 'members'],
  ['leavers', 'leavers'],
  ['altGroups', 'alt-groups'],
  ['bans', 'bans']
]
// A state without banAccess (the endpoint always sends one) fails closed: no ban changes are sent.
const NO_BAN_ACCESS = Object.freeze({ create: false, update: false })
// Results that send the run back to step 2 with a fresh state, counting an attempt.
const REFETCH_KINDS = new Set(['conflict', 'ticket-expired'])


/** A grmApi failure as a SyncResult: the same value without its `serverTime`. */
const asResult = ({ serverTime, ...rest }) => rest

/** A prototype-less copy of a fingerprint map, optionally keeping only some keys. */
function copyMap(map, keep = () => true) {
  const out = Object.create(null)
  if (map != null) for (const key of Object.keys(map)) if (keep(key)) out[key] = map[key]
  return out
}

const countOf = (diff) => ({
  members: diff.members.length,
  leavers: diff.leavers.length,
  altGroups: diff.altGroups.length,
  bans: diff.bans.length,
  removedMembers: diff.removed.members.length,
  removedLeavers: diff.removed.leavers.length,
  removedAltGroups: diff.removed.altGroups.length,
  removedBans: diff.removed.bans.length,
  omittedAltGroups: diff.omittedAltGroups.length,
  ranks: 'ranks' in diff
})

/**
 * @returns {Promise<object>} a SyncResult
 */
export async function runSync({
  snapshot,
  hash,
  target,
  grmApi,
  stateCache,
  fingerprintSnapshot = defaultFingerprintSnapshot,
  diffRoster = defaultDiffRoster,
  clock = { now: () => Date.now() },
  log = NOOP_LOG,
  sleep = defaultSleep,
  maxAttempts = 3,
  batchRetryDelays = [2000, 10000],
  ticketRenewAfterMs = 240_000
}) {
  const gameVersion = target.gameVersion
  const tolerance =
    typeof target.clockToleranceSeconds === 'number' && Number.isFinite(target.clockToleranceSeconds)
      ? target.clockToleranceSeconds
      : DEFAULT_CLOCK_TOLERANCE_SECONDS

  // Step 1: fingerprint the snapshot once. Every attempt re-diffs these against its own fresh state.
  const snapshotFingerprints = fingerprintSnapshot(snapshot)

  let attempts = 0
  // After a conflict or an expired ticket, state is fetched without the cached revision, so a 200 with a
  // new ticket comes back rather than a 304 (spec § 12.6 step 7).
  let forceFresh = false

  const finish = (result) => {
    log.info('GRM sync run finished.', { gameVersion, kind: result.kind, syncId: result.syncId ?? null })
    return result
  }

  /** Counts an attempt; returns a result when the bound is reached, otherwise null (go back to step 2). */
  const refetch = (kind, syncId) => {
    attempts += 1
    forceFresh = true
    log.info('GRM sync must restart from fresh state.', { gameVersion, syncId, kind, attempt: attempts })
    if (attempts < maxAttempts) return null
    log.warn('GRM sync gave up after repeated conflicts.', { gameVersion, attempts })
    return { kind: 'retry', retryAfterSeconds: null }
  }

  /** Step 7: the state the server now holds, as far as this app can know it. */
  const committedState = (revision, state, banAccess, diff) => {
    const omitted = new Set(diff.omittedAltGroups)
    const fingerprints = {
      members: copyMap(snapshotFingerprints.members),
      leavers: copyMap(snapshotFingerprints.leavers),
      // The server never received the omitted one-member groups, so they stay out of the stored map.
      altGroups: copyMap(snapshotFingerprints.altGroups, (id) => !omitted.has(id)),
      // A stale rank list sent no ranks, so the server kept its own list.
      ranks: snapshotFingerprints.ranks ?? state.fingerprints?.ranks ?? null
    }
    // Ban changes follow the ban permissions, so the server holds its own map plus what was sent.
    const stateBans = state.fingerprints?.bans
    if (stateBans != null) {
      const bans = copyMap(stateBans)
      for (const row of diff.bans) bans[row.guid] = snapshotFingerprints.bans[row.guid]
      for (const guid of diff.removed.bans) delete bans[guid]
      fingerprints.bans = bans
    }
    return { revision, fingerprints, banAccess }
  }

  // One attempt. Resolves {result} to finish, or {again: true} to go back to step 2.
  const attempt = async () => {
    // Step 2: state.
    const cachedRevision = stateCache.get(gameVersion)?.revision
    const knownRevision = forceFresh ? null : (cachedRevision ?? null)
    const stateResponse = await grmApi.getState(gameVersion, knownRevision)
    const ticketIssuedAt = clock.now()
    let state
    if (stateResponse.kind === 'state') {
      const { revision, fingerprints, banAccess } = stateResponse.state
      state = { revision, fingerprints, banAccess }
      stateCache.set(gameVersion, state)
    } else if (stateResponse.kind === 'unchanged') {
      state = stateCache.get(gameVersion)
      if (!state) {
        // The cache emptied while the request was in flight. Refetch without a revision; this is not a
        // conflict, so no attempt is counted. A 304 to a request without a revision cannot be used at all.
        if (knownRevision === null) {
          log.warn('GRM state was unchanged with no cached state.', { gameVersion })
          return { result: { kind: 'retry', retryAfterSeconds: null } }
        }
        log.info('GRM state was unchanged but the cache is empty; refetching.', { gameVersion })
        forceFresh = true
        return { again: true }
      }
    } else {
      return { result: asResult(stateResponse) }
    }
    const openTicket = stateResponse.openTicket ?? null

    // Step 2a: plan 2's first commit needs `ranks` (spec § 5.6).
    if (snapshot.ranks == null && !state.revision) {
      log.info('GRM rank list is stale before the first commit; not syncing.', { gameVersion })
      return { result: { kind: 'ranks-stale' } }
    }

    // Step 3: PC clock check (spec § 12.6). Without an X-Server-Time there is nothing to compare, so the
    // check cannot refuse; the server does not repeat it.
    if (stateResponse.serverTime != null) {
      const seconds = stateResponse.serverTime - Math.floor(clock.now() / 1000)
      if (Math.abs(seconds) > tolerance) {
        log.warn('PC clock is out from regrowth.gg; sync not opened.', { gameVersion, seconds })
        return { result: { kind: 'clock-skew', seconds } }
      }
    }

    // Step 4: diff. An empty diff still opens and commits (spec § 8.8).
    const banAccess = state.banAccess ?? NO_BAN_ACCESS
    const diff = diffRoster(snapshot, snapshotFingerprints, state.fingerprints ?? null, banAccess)
    log.debug('GRM diff ready.', { gameVersion, attempt: attempts + 1, ...countOf(diff) })

    // Step 5: open.
    const opened = await grmApi.openSync({
      gameVersion,
      guildKey: target.guildKey,
      baseRevision: state.revision,
      openTicket,
      addonVersion: snapshot.addonVersion,
      fileHash: hash
    })
    if (opened.kind === 'duplicate') return { result: { kind: 'duplicate', revision: opened.revision } }
    if (REFETCH_KINDS.has(opened.kind)) {
      const result = refetch(opened.kind, null)
      return result ? { result } : { again: true }
    }
    if (opened.kind !== 'opened') return { result: asResult(opened) }
    const { syncId } = opened

    // Step 8: any failure from here abandons the sync (best effort) and returns the failure; a conflict or
    // an expired ticket abandons it and goes back to step 2.
    const failAfterOpen = async (failure) => {
      log.warn('GRM sync abandoned.', { gameVersion, syncId, kind: failure.kind, status: failure.status ?? null })
      await grmApi.abandon(syncId)
      if (REFETCH_KINDS.has(failure.kind)) {
        const result = refetch(failure.kind, syncId)
        return result ? { result } : { again: true }
      }
      return { result: asResult(failure) }
    }

    try {
      let ticketAt = ticketIssuedAt
      // Renews the ticket once `ticketRenewAfterMs` has passed (spec § 8.4). Resolves null, or the failure.
      const renewTicket = async () => {
        if (clock.now() - ticketAt < ticketRenewAfterMs) return null
        const extended = await grmApi.extend(syncId)
        if (extended.kind !== 'extended') return extended
        ticketAt = clock.now()
        return null
      }

      // Step 6: batches, strictly one at a time, each retried in place on `retry`.
      const sendBatch = async (kind, rows) => {
        for (let i = 0; ; i += 1) {
          const renewal = await renewTicket()
          if (renewal) return renewal
          const sent = await grmApi.sendBatch(syncId, kind, rows)
          if (sent.kind !== 'retry' || i >= batchRetryDelays.length) return sent
          const delayMs = batchRetryDelays[i]
          log.info('GRM batch will be re-sent.', { gameVersion, syncId, kind, count: rows.length, delayMs })
          await sleep(delayMs)
        }
      }

      for (const [key, kind] of BATCH_KINDS) {
        const rows = diff[key]
        for (let start = 0; start < rows.length; start += BATCH_SIZE) {
          const sent = await sendBatch(kind, rows.slice(start, start + BATCH_SIZE))
          // A `retry` here has used up its in-place re-sends; it returns the last `retryAfterSeconds`.
          if (sent.kind !== 'staged') return failAfterOpen(sent)
        }
      }

      // Step 7: commit, only now that every batch resolved `staged`. The last renewal check runs first;
      // nothing extends the ticket once the commit is requested.
      const renewal = await renewTicket()
      if (renewal) return failAfterOpen(renewal)
      const body = { removed: diff.removed }
      if ('ranks' in diff) body.ranks = diff.ranks
      const committed = await grmApi.commit(syncId, body)
      if (committed.kind !== 'committed') return failAfterOpen(committed)

      if (committed.revision === state.revision) {
        // M6: nothing was applied (NoChanges, or every row skipped). The server still holds the state it
        // sent at this revision, and its ETag answers the next getState with a 304, so the cache keeps
        // the server's own fingerprints rather than the snapshot's: skipped rows are diffed again.
        log.info('GRM commit left the revision unchanged; keeping the server state.', { gameVersion, syncId })
        stateCache.set(gameVersion, { revision: state.revision, fingerprints: state.fingerprints, banAccess: state.banAccess })
      } else {
        stateCache.set(gameVersion, committedState(committed.revision, state, banAccess, diff))
      }
      return { result: { kind: 'committed', revision: committed.revision, syncId } }
    } catch (err) {
      // A programming error (grmApi never rejects for server or network problems): close the sync first.
      log.error('GRM sync failed unexpectedly.', { gameVersion, syncId, error: err?.name })
      await grmApi.abandon(syncId)
      throw err
    }
  }

  log.info('GRM sync run started.', { gameVersion })
  for (;;) {
    const outcome = await attempt()
    if (!outcome.again) return finish(outcome.result)
  }
}
