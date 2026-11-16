/**
 * mapHistory and latestEpoch: turn GRM's joinDateHist and rankHist lists into
 * the history events sent to the server and the record's newest trusted epoch
 * (spec § 5.2, § 5.3, § 5.6). Pure; malformed entries are dropped, never thrown.
 */
import { historyDate } from './grmQuirks.js'

const MAX_EVENTS = 20
const isEpoch = (v) => Number.isInteger(v) && v >= 0
const asList = (v) => (Array.isArray(v) ? v : [])

/** A well-formed joinDateHist entry with trusted true and type 1 or 2. */
function trustedJoinEntry(e) {
  return (
    Array.isArray(e) &&
    e.length >= 7 &&
    typeof e[3] === 'string' &&
    isEpoch(e[4]) &&
    e[5] === true &&
    (e[6] === 1 || e[6] === 2)
  )
}

/** A well-formed rankHist entry (8 or 9 items) with trusted true and type 1 or 3. */
function trustedRankEntry(e) {
  return (
    Array.isArray(e) &&
    (e.length === 8 || e.length === 9) &&
    typeof e[0] === 'string' &&
    typeof e[4] === 'string' &&
    isEpoch(e[5]) &&
    e[6] === true &&
    (e[7] === 1 || e[7] === 3)
  )
}

/**
 * @param {unknown} events joinDateHist, newest first
 * @returns {{events: {type: 'joined'|'left', date: string}[], repaired: number}}
 */
export function mapHistory(events) {
  const out = []
  let repaired = 0
  for (const e of asList(events)) {
    if (!trustedJoinEntry(e)) continue
    const d = historyDate(e[3])
    if (!d) continue
    if (out.length >= MAX_EVENTS) break
    out.push({ type: e[6] === 1 ? 'joined' : 'left', date: d.date })
    if (d.repaired) repaired += 1
  }
  return { events: out, repaired }
}

/**
 * Largest epoch among trusted entries of both lists; 0 when there is none.
 * @param {unknown} joinDateHist
 * @param {unknown} rankHist
 * @returns {number}
 */
export function latestEpoch(joinDateHist, rankHist) {
  let best = 0
  for (const e of asList(joinDateHist)) if (trustedJoinEntry(e) && e[4] > best) best = e[4]
  for (const e of asList(rankHist)) if (trustedRankEntry(e) && e[5] > best) best = e[5]
  return best
}
