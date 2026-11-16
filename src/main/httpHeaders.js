// Header parsers shared by the sign-in, API and GRM clients. `res` is a fetch Response (or a test stub
// with a `headers.get`).

// Retry-After in whole seconds: delta-seconds, or an HTTP date measured from nowMs. Null when absent or
// unparsable.
export function retryAfterSeconds(res, nowMs) {
  const raw = res.headers?.get?.('retry-after')?.trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) return Number(raw)
  const t = Date.parse(raw)
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - nowMs) / 1000)) : null
}

// X-Server-Time as Unix seconds, or null when absent or not an integer.
export function serverTimeOf(res) {
  const raw = res.headers?.get?.('x-server-time')?.trim()
  return raw && /^\d+$/.test(raw) ? Number(raw) : null
}
