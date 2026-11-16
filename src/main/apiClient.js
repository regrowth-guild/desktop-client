import { refreshTokens as defaultRefreshTokens, SignInError } from './signIn.js'
import { deviceHeaders } from './deviceHeaders.js'

// The feature-neutral transport to regrowth.gg (spec § 6.4, § 12.1). No Electron import: `fetch`, the clock
// and the token store are injected.
//
// `request()` never rejects for a network or server problem. It resolves:
//   - the `Response` (any status), or
//   - `{networkError}` when fetch rejected, or when a token refresh failed transiently
//     (`RefreshUnavailableError`, which carries `retryAfterSeconds`).
//
// Signed-out cases resolve a 401 `Response`:
//   - a definitive refresh rejection (`SignInError` reason 'refresh') clears the tokens, calls `onSignedOut()`
//     and resolves the server's final 401, or a synthetic 401 (no body, no `X-Server-Time`) when the
//     rejection came from the pre-emptive refresh, so the request was never sent;
//   - a 401 on the single retry after a successful refresh is also definitive (R30): the tokens are cleared,
//     `onSignedOut()` is called once, and that 401 resolves;
//   - no stored tokens: the request is not sent and a synthetic 401 resolves.
//
// `onSignedOut()` fires once per signed-in -> signed-out transition, not on every request made while signed
// out. A flag is set when the client signs out (or first sees no tokens) and reset whenever a request finds
// tokens again. When the store is emptied by someone else while a refresh is in flight (the app's own sign-out),
// the client records the signed-out state without calling `onSignedOut()`, because the app already knows.
//
// Refresh races: when `refreshTokens` settles, the store is reloaded, and the result is acted on (saved, or
// cleared and signed out) only if the store still holds the refresh token the refresh started from. An empty
// store resolves as signed out without saving; a different token set (a new sign-in) is kept and used for the
// request, so a stale refresh can neither bring back signed-out tokens nor wipe a fresh sign-in.
//
// Logging: statuses, paths without their query and the clock skew only. Never tokens, headers or bodies.

const REFRESH_MARGIN_MS = 60_000
const noop = () => {}
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }

export class InsecureSiteUrlError extends Error {
  constructor() {
    super('The site URL must use https:// (http://localhost is allowed only in development).')
    this.name = 'InsecureSiteUrlError'
  }
}

// Returns the normalised base URL (no trailing slash), or throws InsecureSiteUrlError.
function checkSiteUrl(siteUrl, isPackaged) {
  let url
  try {
    url = new URL(siteUrl)
  } catch {
    throw new InsecureSiteUrlError()
  }
  const ok =
    url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost' && isPackaged === false)
  if (!ok || url.username || url.password || url.search || url.hash) throw new InsecureSiteUrlError()
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

const signedOutResponse = () => new Response(null, { status: 401, statusText: 'Signed out' })
const pathOnly = (path) => path.split(/[?#]/, 1)[0]

export function createApiClient({
  siteUrl,
  clientId,
  fetch,
  clock,
  tokenStore,
  device,
  isPackaged,
  onSignedOut = noop,
  log = NOOP_LOG,
  refreshTokens = defaultRefreshTokens
}) {
  const base = checkSiteUrl(siteUrl, isPackaged)
  const headersForDevice = deviceHeaders(device)
  let clockSkewSeconds = null
  let inflight = null
  let signedOut = false

  // Notifies once per transition; see the header comment.
  const signOut = () => {
    if (signedOut) return
    signedOut = true
    try {
      onSignedOut()
    } catch (err) {
      log.error('onSignedOut handler failed.', { error: err?.name })
    }
  }

  const clearTokens = () => {
    try {
      tokenStore.clear()
    } catch (err) {
      log.error('Could not clear the stored tokens.', { error: err?.name })
    }
  }

  const recordServerTime = (res) => {
    const raw = res.headers?.get?.('x-server-time')
    if (raw == null || !/^\d+$/.test(raw.trim())) return
    clockSkewSeconds = Number(raw) - Math.floor(clock.now() / 1000)
    log.debug('Clock skew from X-Server-Time.', { clockSkewSeconds })
  }

  // Single-flight refresh. Resolves {tokens} | {signedOut: true} | {networkError}. `used` is the token set
  // the caller holds: when the store already holds a newer refresh token, another request has refreshed
  // since, so those tokens are returned instead of refreshing again with a rotated (revoked) token.
  const refreshFrom = (used) => {
    if (inflight) return inflight
    const current = tokenStore.load()
    if (!current) {
      // Cleared since this caller loaded them (by this client, already notified, or by the app).
      signedOut = true
      return Promise.resolve({ signedOut: true })
    }
    if (current.refreshToken !== used.refreshToken) return Promise.resolve({ tokens: current })
    inflight = (async () => {
      let tokens
      let error
      try {
        tokens = await refreshTokens({
          siteUrl: base,
          clientId,
          device,
          fetch,
          refreshToken: current.refreshToken,
          now: () => clock.now()
        })
      } catch (err) {
        error = err
      }

      // The store may have changed while the refresh was in flight.
      const stored = tokenStore.load()
      if (!stored) {
        log.info('Tokens were cleared during the refresh; discarding its result.')
        signedOut = true
        return { signedOut: true }
      }
      if (stored.refreshToken !== current.refreshToken) {
        log.info('Tokens changed during the refresh; using the stored set.')
        return { tokens: stored }
      }

      if (error) {
        if (error instanceof SignInError && error.reason === 'refresh') {
          log.warn('Token refresh was rejected; signing out.')
          clearTokens()
          signOut()
          return { signedOut: true }
        }
        log.warn('Token refresh unavailable; keeping the tokens.', { error: error?.name })
        return { networkError: error }
      }
      try {
        tokenStore.save(tokens)
      } catch (err) {
        // The new tokens cannot be kept. Report it as transient: the next request reloads the stored set,
        // and a rejected refresh then signs out through the normal path.
        log.error('Could not save the refreshed tokens.', { error: err?.name })
        return { networkError: err }
      }
      log.info('Access token refreshed.')
      return { tokens }
    })().finally(() => {
      inflight = null
    })
    return inflight
  }

  const send = async (method, path, accessToken, { body, headers } = {}) => {
    const h = new Headers({ Accept: 'application/json' })
    for (const [k, v] of Object.entries(headers ?? {})) h.set(k, v)
    h.set('Authorization', `Bearer ${accessToken}`)
    for (const [k, v] of Object.entries(headersForDevice)) h.set(k, v)
    const init = { method, headers: h }
    if (body !== undefined) init.body = body
    let res
    try {
      res = await fetch(`${base}${path}`, init)
    } catch (err) {
      log.warn('API request failed.', { method, path: pathOnly(path), error: err?.name, code: err?.cause?.code })
      return { networkError: err }
    }
    recordServerTime(res)
    log.debug('API response.', { method, path: pathOnly(path), status: res.status })
    return res
  }

  const discard = (res) => {
    try {
      res.body?.cancel().catch(noop)
    } catch {
      // already consumed
    }
  }

  return {
    async request(method, path, opts = {}) {
      if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
        throw new TypeError('path must be an absolute path such as /api/grm/targets')
      }
      let tokens = tokenStore.load()
      if (!tokens) {
        log.info('No stored tokens; not sending the request.', { method, path: pathOnly(path) })
        signOut()
        return signedOutResponse()
      }
      signedOut = false

      if (tokens.expiresAt - clock.now() <= REFRESH_MARGIN_MS) {
        const r = await refreshFrom(tokens)
        if (r.networkError) return { networkError: r.networkError }
        if (r.signedOut) return signedOutResponse()
        tokens = r.tokens
      }

      const res = await send(method, path, tokens.accessToken, opts)
      if (res.networkError || res.status !== 401) return res

      const r = await refreshFrom(tokens)
      if (r.networkError) {
        discard(res)
        return { networkError: r.networkError }
      }
      if (r.signedOut) return res
      discard(res)
      const retried = await send(method, path, r.tokens.accessToken, opts)
      // R30: a 401 with freshly refreshed tokens is definitive. Clear and sign out once: only the request
      // that still finds those tokens stored does it, so concurrent retries never call onSignedOut twice.
      const stillStored = () => tokenStore.load()?.accessToken === r.tokens.accessToken
      if (!retried.networkError && retried.status === 401 && stillStored()) {
        log.warn('Refreshed token was refused; signing out.', { method, path: pathOnly(path) })
        clearTokens()
        signOut()
      }
      return retried
    },

    // Latest `X-Server-Time - Math.floor(clock.now() / 1000)` in seconds, or null before any response
    // carried the header. Informational only: no time is ever adjusted with it.
    getClockSkewSeconds() {
      return clockSkewSeconds
    }
  }
}
