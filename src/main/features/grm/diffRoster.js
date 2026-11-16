const has = (map, key) => map != null && Object.prototype.hasOwnProperty.call(map, key)

function changedRows(rows, key, snapHashes, stateMap) {
  const out = []
  for (const row of rows) {
    const k = row[key]
    if (!has(stateMap, k) || stateMap[k] !== snapHashes[k]) out.push(row)
  }
  return out
}

function removedKeys(stateMap, rows, key) {
  if (stateMap == null) return []
  const present = new Set(rows.map((r) => r[key]))
  return Object.keys(stateMap).filter((k) => !present.has(k))
}

/**
 * Diff a snapshot against the last committed fingerprints (spec § 7, § 8.3, § 11.3).
 * `state` is the state endpoint's `fingerprints`, or null when none is known.
 */
export function diffRoster(snapshot, snapHashes, state, banAccess = { create: true, update: true }) {
  const members = changedRows(snapshot.members, 'guid', snapHashes.members, state?.members)
  const leavers = changedRows(snapshot.leavers, 'guid', snapHashes.leavers, state?.leavers)

  // Alt groups with fewer than two members are sent only while the state holds them (spec § 5.5).
  const stateGroups = state?.altGroups
  const sendable = []
  const omittedAltGroups = []
  for (const g of snapshot.altGroups) {
    if (g.members.length < 2 && !has(stateGroups, g.id)) omittedAltGroups.push(g.id)
    else sendable.push(g)
  }
  const altGroups = changedRows(sendable, 'id', snapHashes.altGroups, stateGroups)

  const removed = {
    members: removedKeys(state?.members, snapshot.members, 'guid'),
    leavers: removedKeys(state?.leavers, snapshot.leavers, 'guid'),
    altGroups: removedKeys(stateGroups, sendable, 'id'),
    bans: []
  }

  // Ban changes follow the officer's ban permissions (spec § 11.3); dropped silently.
  let bans = []
  const { create, update } = banAccess
  if (create || update) {
    const stateBans = state?.bans
    bans = changedRows(snapshot.bans, 'guid', snapHashes.bans, stateBans).filter((row) =>
      has(stateBans, row.guid) ? update : create
    )
    if (update) removed.bans = removedKeys(stateBans, snapshot.bans, 'guid')
  }

  const diff = { members, leavers, altGroups, bans }
  if (snapshot.ranks != null && snapHashes.ranks !== (state?.ranks ?? null)) {
    diff.ranks = snapshot.ranks
  }
  diff.removed = removed
  diff.omittedAltGroups = omittedAltGroups
  diff.isEmpty =
    !members.length &&
    !leavers.length &&
    !altGroups.length &&
    !bans.length &&
    !('ranks' in diff) &&
    !removed.members.length &&
    !removed.leavers.length &&
    !removed.altGroups.length &&
    !removed.bans.length
  return diff
}
