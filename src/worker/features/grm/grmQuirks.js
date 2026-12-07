/**
 * grmQuirks: pure corrections for GRM's known date and rank-list bugs
 * (spec § 4.6, § 5.6). No state, no logging; callers count corrections.
 */

/** A GRM epoch: a non-negative whole number of seconds. */
export const isEpoch = (v) => Number.isInteger(v) && v >= 0

/**
 * Days in a calendar month, with leap years.
 * @param {number} month 1 to 12
 * @param {number} year
 * @returns {number}
 */
export function daysInMonth(month, year) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return leap ? 29 : 28
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/**
 * Corrects the output of GRM's `Time.GetTimestampBasedOnTimePassed`
 * (`Utils/GRM_TimeUtil.lua`), which uses the day count of the month after the
 * one it steps back into. A day past the end of its month is reduced by that
 * error (February, April, June, September, November). Anything else returns
 * null; a real date is returned unchanged.
 * @param {{year: number, month: number, day: number}} date
 * @returns {{year: number, month: number, day: number, repaired: boolean}|null}
 */
export function repairGrmDate({ year, month, day }) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (month < 1 || month > 12 || day < 1) return null
  const max = daysInMonth(month, year)
  if (day <= max) return { year, month, day, repaired: false }
  const diff = month < 12 ? daysInMonth(month + 1, year) - max : 0
  if (diff <= 0) return null
  const fixed = day - diff
  if (fixed < 1 || fixed > max) return null
  return { year, month, day: fixed, repaired: true }
}

const pad = (n, width) => String(n).padStart(width, '0')

/**
 * Takes a history entry's date from its `YYYYMMDD` string, not its day, month
 * and year items, which for a leave entry hold the date GRM noticed the leave
 * (`Scan.RecordKickChanges`, `Modules/GRM_ScanRoster.lua`), then repairs the
 * output of `Time.GetTimestampBasedOnTimePassed` (see `repairGrmDate`).
 * @param {unknown} standardDate
 * @returns {{date: string, repaired: boolean}|null}
 */
export function historyDate(standardDate) {
  if (typeof standardDate !== 'string' || !/^[0-9]{8}$/.test(standardDate)) return null
  const fixed = repairGrmDate({
    year: Number(standardDate.slice(0, 4)),
    month: Number(standardDate.slice(4, 6)),
    day: Number(standardDate.slice(6, 8)),
  })
  if (!fixed) return null
  return { date: `${pad(fixed.year, 4)}-${pad(fixed.month, 2)}-${pad(fixed.day, 2)}`, repaired: fixed.repaired }
}

/**
 * Corrects a log entry's `[day, month, year, hour, minute]` list built by
 * GRM's `Time.GetTimestampBasedOnTimePassed`: repairs an impossible date and
 * turns its hour 24 (an event at 00:mm) into hour 0 of the next day.
 * @param {unknown} list
 * @returns {{year: number, month: number, day: number, hour: number, minute: number}|null}
 */
export function normaliseLogTime(list) {
  if (!Array.isArray(list) || list.length !== 5 || !list.every(Number.isInteger)) return null
  const [day, month, year, hour, minute] = list
  if (hour < 0 || hour > 24 || minute < 0 || minute > 59) return null
  const fixed = repairGrmDate({ year, month, day })
  if (!fixed) return null
  let out = { year: fixed.year, month: fixed.month, day: fixed.day, hour, minute }
  if (hour === 24) {
    out.hour = 0
    if (out.day < daysInMonth(out.month, out.year)) {
      out.day += 1
    } else {
      out.day = 1
      if (out.month < 12) {
        out.month += 1
      } else {
        out.month = 1
        out.year += 1
      }
    }
  }
  return out
}

/**
 * Splits a guild's `ranks` string as GRM's `G_Util.ParseGuildRanks` does
 * (split on `||`, dropping empty parts). Returns null, meaning stale, when the
 * count differs from `grmNumRanks` (spec § 4.3).
 * @param {string} ranks
 * @param {number} numRanks
 * @returns {string[]|null}
 */
export function parseRanks(ranks, numRanks) {
  if (typeof ranks !== 'string') return null
  const names = ranks.split('||').filter((part) => part !== '')
  return names.length === numRanks ? names : null
}
