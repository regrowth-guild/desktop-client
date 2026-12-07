import { describe, expect, it } from 'vitest'
import { backoffDelayMs } from './retry.js'

const MIN = 60_000
const SCHEDULE = [1, 5, 15]

describe('backoffDelayMs', () => {
  it('starts at the first entry for the first failure and repeats the last', () => {
    expect(backoffDelayMs(SCHEDULE, 1, null)).toBe(MIN)
    expect(backoffDelayMs(SCHEDULE, 2, null)).toBe(5 * MIN)
    expect(backoffDelayMs(SCHEDULE, 3, null)).toBe(15 * MIN)
    expect(backoffDelayMs(SCHEDULE, 9, null)).toBe(15 * MIN)
  })

  it('treats a count below 1 as the first failure', () => {
    expect(backoffDelayMs(SCHEDULE, 0, null)).toBe(MIN)
  })

  it('uses Retry-After only when it is longer than the schedule', () => {
    expect(backoffDelayMs(SCHEDULE, 1, 120)).toBe(2 * MIN)
    expect(backoffDelayMs(SCHEDULE, 2, 120)).toBe(5 * MIN)
    expect(backoffDelayMs(SCHEDULE, 1, -5)).toBe(MIN)
    expect(backoffDelayMs(SCHEDULE, 1, Number.NaN)).toBe(MIN)
  })
})
