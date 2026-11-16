// Retry backoff shared by the startup targets fetch and the sync scheduler. Each caller keeps its own
// schedule, so changing one cadence does not change the other.

/**
 * Delay before the next retry, after `failures` consecutive failures (1 for the first retry). Uses
 * `scheduleMinutes[failures - 1]`, repeating the last entry, or the server's Retry-After when that is longer.
 */
export function backoffDelayMs(scheduleMinutes, failures, retryAfterSeconds) {
  const index = Math.min(Math.max(failures, 1) - 1, scheduleMinutes.length - 1)
  const scheduled = scheduleMinutes[index] * 60_000
  const serverMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 0
  return Math.max(scheduled, serverMs)
}
