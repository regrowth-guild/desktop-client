import http from 'node:http'
import crypto from 'node:crypto'
import { deviceHeaders } from './deviceHeaders.js'

// Browser sign-in (spec § 6.1) and token refresh. No Electron import: `openExternal`, `fetch`, the clock and
// the timers are injected. Codes, verifiers, state and tokens are never logged or put in error messages.

// reason: 'denied' | 'state' | 'exchange' | 'timeout' | 'cancelled' | 'too-many-clients'
//   | 'browser'  (openExternal failed, so the browser could not be opened)
//   | 'server'   (the loopback listener could not start)
//   | 'refresh'  (refreshTokens failed; the API client treats it as "refresh failed")
// `message` is always safe to show, except for 'too-many-clients', where it is the server's own message.
export class SignInError extends Error {
  constructor(reason, message) {
    super(message ?? DEFAULT_MESSAGES[reason] ?? 'Sign-in failed.')
    this.name = 'SignInError'
    this.reason = reason
  }
}

const DEFAULT_MESSAGES = {
  denied: 'Sign-in was cancelled in the browser.',
  state: 'Sign-in could not be verified. Please try again.',
  exchange: 'Sign-in did not finish. Please try again.',
  timeout: 'Sign-in timed out. Please try again.',
  cancelled: 'Sign-in was cancelled.',
  'too-many-clients': 'Too many desktop apps are signed in to this account.',
  browser: 'Could not open your browser. Please try again.',
  server: 'Could not start the local sign-in listener. Please try again.',
  refresh: 'Your session could not be refreshed.'
}

const page = (text) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Regrowth Desktop</title></head>` +
  `<body><p>${text}</p></body></html>`
const SIGNED_IN_PATH = '/desktop/signed-in'
const SIGN_IN_FAILED_PATH = '/desktop/sign-in-failed'

const b64url = (buf) => Buffer.from(buf).toString('base64url')

const parseTokens = (json, now) => {
  if (
    !json ||
    typeof json.access_token !== 'string' ||
    !json.access_token ||
    typeof json.refresh_token !== 'string' ||
    !json.refresh_token ||
    typeof json.expires_in !== 'number' ||
    !Number.isFinite(json.expires_in)
  ) {
    return null
  }
  // `expiresAt` is epoch MILLISECONDS from `now()`.
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: now() + json.expires_in * 1000
  }
}

// Posts to /oauth/token. Returns {res, json} (json is null when the body is not JSON); throws the raw
// network error if fetch rejects.
async function postToken({ siteUrl, device, fetch, params }) {
  const res = await fetch(`${siteUrl}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'Accept-Encoding': 'identity',
      ...deviceHeaders(device)
    },
    body: new URLSearchParams(params).toString()
  })
  const json = await res.json().catch(() => null)
  return { res, json }
}

async function exchangeCode({ siteUrl, device, fetch, now, params }) {
  let r
  try {
    r = await postToken({ siteUrl, device, fetch, params })
  } catch {
    throw new SignInError('exchange')
  }
  const { res, json } = r
  if (res.status === 403 && json?.error === 'too_many_desktop_clients') {
    throw new SignInError('too-many-clients', typeof json.message === 'string' ? json.message : undefined)
  }
  const tokens = res.ok ? parseTokens(json, now) : null
  if (!tokens) throw new SignInError('exchange')
  return tokens
}

// Thrown by refreshTokens for a transient failure (network error, 5xx, 429, unusable body): the tokens may
// still be good, so the caller keeps them and retries later. `retryAfterSeconds` is from Retry-After, or null.
export class RefreshUnavailableError extends Error {
  constructor(retryAfterSeconds = null) {
    super('Could not reach regrowth.gg to refresh the session.')
    this.name = 'RefreshUnavailableError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

const DEFINITIVE = new Set(['invalid_grant', 'invalid_request', 'invalid_client'])

const retryAfter = (res, now) => {
  const h = res.headers?.get?.('retry-after')
  if (!h) return null
  if (/^\d+$/.test(h.trim())) return Number(h)
  const t = Date.parse(h)
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - now()) / 1000)) : null
}

// Resolves Tokens; rejects SignInError('refresh') for a definitive rejection (HTTP 400/401 with an
// invalid_grant, invalid_request or invalid_client error: sign the user out) and RefreshUnavailableError
// for anything transient (keep the tokens).
export async function refreshTokens({ siteUrl, clientId, device, fetch, refreshToken, now = () => Date.now() }) {
  let r
  try {
    r = await postToken({
      siteUrl,
      device,
      fetch,
      params: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }
    })
  } catch {
    throw new RefreshUnavailableError()
  }
  const { res, json } = r
  if ((res.status === 400 || res.status === 401) && DEFINITIVE.has(json?.error)) {
    throw new SignInError('refresh')
  }
  const tokens = res.ok ? parseTokens(json, now) : null
  if (!tokens) throw new RefreshUnavailableError(retryAfter(res, now))
  return tokens
}

// Response timing: the browser is redirected only after the token exchange finished (to regrowth.gg's
// signed-in page when it worked, its sign-in-failed page otherwise), so it never lands on a page that claims a
// sign-in that did not happen.
export function signIn({
  siteUrl,
  clientId,
  device,
  fetch,
  createServer = http.createServer,
  openExternal,
  randomBytes = crypto.randomBytes,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  timeoutMs = 300_000,
  scopes = 'grm:upload grm:targets',
  now = () => Date.now()
}) {
  const verifier = b64url(randomBytes(32))
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const state = b64url(randomBytes(16))

  let server
  let timer
  let settled = false
  let rejectOuter
  let resolveOuter
  const done = new Promise((resolve, reject) => {
    resolveOuter = resolve
    rejectOuter = reject
  })

  const stopListening = () => {
    clearTimeout(timer)
    if (server?.listening) server.close()
  }
  const finish = (fn, value, { keepConnections = false } = {}) => {
    if (settled) return
    settled = true
    stopListening()
    if (!keepConnections) server?.closeAllConnections?.()
    fn(value)
  }
  const fail = (err, opts) => finish(rejectOuter, err, opts)

  // The response is written without awaiting the flush: a browser that dropped its connection must not stall
  // the sign-in. Lingering connections are destroyed once the response is done (or its socket closed).
  const send = (res, status, headers, body, { last = false } = {}) => {
    if (last) res.once('close', () => server?.closeAllConnections?.())
    try {
      res.writeHead(status, { ...headers, 'Cache-Control': 'no-store', Connection: 'close' })
      res.end(body)
    } catch {
      // socket already gone
    }
  }
  const respond = (res, status, body) => send(res, status, { 'Content-Type': 'text/html; charset=utf-8' }, body)
  const redirect = (res, path) => send(res, 302, { Location: `${siteUrl}${path}` }, undefined, { last: true })

  let handled = false
  const handler = async (req, res) => {
    let url
    try {
      url = new URL(req.url, 'http://127.0.0.1')
    } catch {
      respond(res, 400, page('Bad request.'))
      return
    }
    if (settled || handled || req.method !== 'GET' || url.pathname !== '/callback') {
      respond(res, 404, page('Not found.'))
      return
    }
    handled = true
    const q = url.searchParams
    let outcome
    if (q.get('state') !== state) {
      outcome = { err: new SignInError('state') }
    } else if (q.has('error')) {
      outcome = { err: new SignInError('denied') }
    } else if (!q.get('code')) {
      outcome = { err: new SignInError('exchange') }
    } else {
      try {
        outcome = {
          tokens: await exchangeCode({
            siteUrl,
            device,
            fetch,
            now,
            params: {
              grant_type: 'authorization_code',
              client_id: clientId,
              redirect_uri: redirectUri,
              code_verifier: verifier,
              code: q.get('code')
            }
          })
        }
      } catch (err) {
        outcome = { err }
      }
    }
    // Settle first, then redirect (to the signed-in page only when the exchange succeeded).
    if (outcome.err) fail(outcome.err, { keepConnections: true })
    else finish(resolveOuter, outcome.tokens, { keepConnections: true })
    redirect(res, outcome.err ? SIGN_IN_FAILED_PATH : SIGNED_IN_PATH)
  }

  let redirectUri
  const start = async () => {
    server = createServer((req, res) => {
      handler(req, res).catch(() => fail(new SignInError('exchange')))
    })
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
    } catch {
      fail(new SignInError('server'))
      return
    }
    if (settled) return stopListening()
    redirectUri = `http://127.0.0.1:${server.address().port}/callback`
    timer = setTimeout(() => fail(new SignInError('timeout')), timeoutMs)
    const authorize = new URL(`${siteUrl}/oauth/authorize`)
    for (const [k, v] of Object.entries({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scopes,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'consent'
    })) {
      authorize.searchParams.set(k, v)
    }
    try {
      await openExternal(authorize.toString())
    } catch {
      fail(new SignInError('browser'))
    }
  }
  start().catch(() => fail(new SignInError('server')))

  return { done, cancel: () => fail(new SignInError('cancelled')) }
}
