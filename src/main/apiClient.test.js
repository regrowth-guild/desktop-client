import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createApiClient } from './apiClient.js'
import { RefreshUnavailableError } from './signIn.js'

const SITE = 'https://regrowth.test'
const NOW = 1_700_000_000_000
const device = { id: 'device-uuid-1', name: 'Ben PC' }

const ACCESS = 'access-secret-1'
const REFRESH = 'refresh-secret-1'
const NEW_ACCESS = 'access-secret-2'
const NEW_REFRESH = 'refresh-secret-2'

const freshTokens = (over = {}) => ({
  accessToken: ACCESS,
  refreshToken: REFRESH,
  expiresAt: Date.now() + 3600_000,
  ...over
})

const json = (status, body, headers = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  })

const tokenOk = () =>
  json(200, { token_type: 'Bearer', expires_in: 3600, access_token: NEW_ACCESS, refresh_token: NEW_REFRESH })

const makeStore = (tokens) => {
  let current = tokens
  const events = []
  const store = {
    events,
    saved: [],
    cleared: 0,
    load: () => current,
    save: (t) => {
      events.push('save')
      store.saved.push(t)
      current = t
    },
    clear: () => {
      events.push('clear')
      store.cleared++
      current = null
    }
  }
  return store
}

// `api(url, init)` answers API calls, `token(url, init)` answers /oauth/token. Every call is recorded in order.
const makeFetch = ({ api = () => json(200, {}), token = tokenOk } = {}, store) => {
  const calls = []
  const fn = async (url, init) => {
    const isToken = String(url).endsWith('/oauth/token')
    calls.push({ url: String(url), init, isToken })
    store?.events.push(isToken ? 'token' : `api:${init.headers.get('authorization')}`)
    return isToken ? token(url, init) : api(url, init)
  }
  fn.calls = calls
  fn.apiCalls = () => calls.filter((c) => !c.isToken)
  fn.tokenCalls = () => calls.filter((c) => c.isToken)
  return fn
}

const make = (over = {}) => {
  const store = over.tokenStore ?? makeStore(freshTokens())
  const fetch = over.fetch ?? makeFetch({}, store)
  const onSignedOut = vi.fn()
  const client = createApiClient({
    siteUrl: SITE,
    clientId: 'client-1',
    fetch,
    clock: { now: () => Date.now() },
    tokenStore: store,
    device,
    isPackaged: true,
    onSignedOut,
    ...over
  })
  return { client, store, fetch, onSignedOut }
}

const deferred = () => {
  let resolve
  const promise = new Promise((r) => (resolve = r))
  return { promise, resolve }
}

describe('createApiClient', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends_the_desktop_client_headers', async () => {
    const { client, fetch } = make({ siteUrl: 'https://regrowth.test/' })
    const res = await client.request('POST', '/api/grm/syncs', {
      body: 'payload',
      headers: { 'X-Extra': 'yes', 'Content-Type': 'application/json' }
    })
    expect(res.status).toBe(200)
    const [call] = fetch.calls
    expect(call.url).toBe('https://regrowth.test/api/grm/syncs')
    expect(call.init.method).toBe('POST')
    expect(call.init.body).toBe('payload')
    const h = call.init.headers
    expect(h.get('authorization')).toBe(`Bearer ${ACCESS}`)
    expect(h.get('x-desktop-client-id')).toBe('device-uuid-1')
    expect(h.get('x-desktop-client-name')).toBe('Ben PC')
    expect(h.get('accept')).toBe('application/json')
    expect(h.get('x-extra')).toBe('yes')
    expect(h.get('content-type')).toBe('application/json')
  })

  it('lets_the_caller_override_accept_but_not_the_auth_or_device_headers', async () => {
    const { client, fetch } = make()
    await client.request('GET', '/api/grm/targets', {
      headers: {
        Accept: 'application/vnd.api+json',
        Authorization: 'Bearer forged',
        'X-Desktop-Client-Id': 'other'
      }
    })
    const h = fetch.calls[0].init.headers
    expect(h.get('accept')).toBe('application/vnd.api+json')
    expect(h.get('authorization')).toBe(`Bearer ${ACCESS}`)
    expect(h.get('x-desktop-client-id')).toBe('device-uuid-1')
    expect(fetch.calls[0].init.body).toBeUndefined()
  })

  it('records_the_clock_skew_from_x_server_time', async () => {
    const nowSec = Math.floor(NOW / 1000)
    const queue = [
      json(200, {}, { 'X-Server-Time': String(nowSec + 42) }),
      new Response(null, { status: 304, headers: { 'X-Server-Time': String(nowSec - 3) } }),
      json(500, {}, { 'X-Server-Time': String(nowSec - 7) }),
      json(404, {}, { 'X-Server-Time': String(nowSec + 1) }),
      json(200, {})
    ]
    const store = makeStore(freshTokens())
    const { client } = make({ tokenStore: store, fetch: makeFetch({ api: () => queue.shift() }, store) })
    expect(client.getClockSkewSeconds()).toBeNull()
    await client.request('GET', '/a')
    expect(client.getClockSkewSeconds()).toBe(42)
    await client.request('GET', '/a')
    expect(client.getClockSkewSeconds()).toBe(-3)
    await client.request('GET', '/a')
    expect(client.getClockSkewSeconds()).toBe(-7)
    vi.advanceTimersByTime(10_000)
    await client.request('GET', '/a')
    expect(client.getClockSkewSeconds()).toBe(1 - 10)
    // A response without the header keeps the last reading.
    await client.request('GET', '/a')
    expect(client.getClockSkewSeconds()).toBe(-9)
  })

  it('refuses_an_http_site_url_unless_localhost_and_unpackaged', () => {
    const create = (siteUrl, isPackaged) => () => make({ siteUrl, isPackaged })
    expect(create('http://regrowth.gg', false)).toThrow()
    expect(create('http://localhost:8000', true)).toThrow()
    expect(create('http://localhost:8000', undefined)).toThrow()
    expect(create('http://localhost.evil.test', false)).toThrow()
    expect(create('http://127.0.0.1:8000', false)).toThrow()
    expect(create('ftp://regrowth.gg', false)).toThrow()
    expect(create('file:///etc/passwd', false)).toThrow()
    expect(create('not a url', false)).toThrow()
    expect(create('http://localhost:8000', false)).not.toThrow()
    expect(create('http://localhost', false)).not.toThrow()
    expect(create('https://regrowth.gg', true)).not.toThrow()
  })

  it('normalises_a_trailing_slash_on_a_localhost_site_url', async () => {
    const store = makeStore(freshTokens())
    const fetch = makeFetch({}, store)
    const { client } = make({ siteUrl: 'http://localhost:8000/', isPackaged: false, tokenStore: store, fetch })
    await client.request('GET', '/api/grm/targets')
    expect(fetch.calls[0].url).toBe('http://localhost:8000/api/grm/targets')
  })

  it('refreshes_on_401_and_retries_once', async () => {
    const queue = [json(401, {}), json(200, { ok: true })]
    const store = makeStore(freshTokens())
    const fetch = makeFetch({ api: () => queue.shift() }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/api/grm/targets')

    expect(res.status).toBe(200)
    expect(store.events).toEqual([`api:Bearer ${ACCESS}`, 'token', 'save', `api:Bearer ${NEW_ACCESS}`])
    expect(store.saved[0]).toEqual({ accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH, expiresAt: NOW + 3600_000 })
    const tokenCall = fetch.tokenCalls()[0]
    expect(tokenCall.url).toBe(`${SITE}/oauth/token`)
    const form = new URLSearchParams(tokenCall.init.body)
    expect(form.get('grant_type')).toBe('refresh_token')
    expect(form.get('refresh_token')).toBe(REFRESH)
    expect(form.get('client_id')).toBe('client-1')
    expect(tokenCall.init.headers['X-Desktop-Client-Id']).toBe('device-uuid-1')
    expect(onSignedOut).not.toHaveBeenCalled()
  })

  it('signs_out_when_the_retry_after_a_successful_refresh_is_still_401', async () => {
    const store = makeStore(freshTokens())
    const fetch = makeFetch({ api: () => json(401, {}) }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/api/grm/targets')

    expect(res.status).toBe(401)
    expect(fetch.apiCalls()).toHaveLength(2)
    expect(fetch.tokenCalls()).toHaveLength(1)
    expect(store.events).toEqual([`api:Bearer ${ACCESS}`, 'token', 'save', `api:Bearer ${NEW_ACCESS}`, 'clear'])
    expect(store.load()).toBeNull()
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })

  it('signs_out_only_once_when_concurrent_retries_are_still_401', async () => {
    const gate = deferred()
    const store = makeStore(freshTokens())
    const fetch = makeFetch({ api: () => json(401, {}), token: () => gate.promise.then(tokenOk) }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const all = Promise.all([client.request('GET', '/a'), client.request('GET', '/b')])
    await vi.advanceTimersByTimeAsync(0)
    gate.resolve()
    const results = await all

    expect(results.map((r) => r.status)).toEqual([401, 401])
    expect(fetch.tokenCalls()).toHaveLength(1)
    expect(store.cleared).toBe(1)
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })

  it('keeps_tokens_when_the_retry_after_a_refresh_fails_otherwise', async () => {
    const queue = [json(401, {}), json(500, {})]
    const store = makeStore(freshTokens())
    const fetch = makeFetch({ api: () => queue.shift() }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    expect((await client.request('GET', '/a')).status).toBe(500)
    expect(store.cleared).toBe(0)
    expect(store.load().accessToken).toBe(NEW_ACCESS)
    expect(onSignedOut).not.toHaveBeenCalled()
  })

  it('clears_tokens_when_refresh_fails', async () => {
    const store = makeStore(freshTokens())
    const fetch = makeFetch(
      {
        api: () => json(401, { message: 'Unauthenticated.' }),
        token: () => json(400, { error: 'invalid_grant' })
      },
      store
    )
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/api/grm/targets')

    expect(res.status).toBe(401)
    expect(store.cleared).toBe(1)
    expect(store.load()).toBeNull()
    expect(onSignedOut).toHaveBeenCalledTimes(1)
    expect(fetch.apiCalls()).toHaveLength(1)
  })

  it('keeps_tokens_when_the_refresh_is_unavailable', async () => {
    for (const token of [
      () => json(503, {}, { 'Retry-After': '30' }),
      () => {
        throw new TypeError('fetch failed')
      }
    ]) {
      const tokens = freshTokens()
      const store = makeStore(tokens)
      const fetch = makeFetch({ api: () => json(401, {}), token }, store)
      const { client, onSignedOut } = make({ tokenStore: store, fetch })

      const res = await client.request('GET', '/api/grm/targets')

      expect(res.networkError).toBeInstanceOf(RefreshUnavailableError)
      expect(store.cleared).toBe(0)
      expect(store.load()).toBe(tokens)
      expect(onSignedOut).not.toHaveBeenCalled()
      expect(fetch.apiCalls()).toHaveLength(1)
    }
  })

  it('refreshes_before_the_request_when_the_token_expires_within_60_seconds', async () => {
    const store = makeStore(freshTokens({ expiresAt: NOW + 60_000 }))
    const fetch = makeFetch({}, store)
    const { client } = make({ tokenStore: store, fetch })
    await client.request('GET', '/a')
    expect(store.events).toEqual(['token', 'save', `api:Bearer ${NEW_ACCESS}`])

    const store2 = makeStore(freshTokens({ expiresAt: NOW + 61_000 }))
    const fetch2 = makeFetch({}, store2)
    const { client: client2 } = make({ tokenStore: store2, fetch: fetch2 })
    await client2.request('GET', '/a')
    expect(store2.events).toEqual([`api:Bearer ${ACCESS}`])
  })

  it('signs_out_without_sending_when_the_pre_emptive_refresh_is_rejected', async () => {
    const store = makeStore(freshTokens({ expiresAt: NOW + 10_000 }))
    const fetch = makeFetch({ token: () => json(401, { error: 'invalid_grant' }) }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/a')

    expect(res.status).toBe(401)
    expect(fetch.apiCalls()).toHaveLength(0)
    expect(store.cleared).toBe(1)
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })

  it('keeps_tokens_when_the_pre_emptive_refresh_is_unavailable', async () => {
    const tokens = freshTokens({ expiresAt: NOW + 10_000 })
    const store = makeStore(tokens)
    const fetch = makeFetch({ token: () => json(429, {}, { 'Retry-After': '12' }) }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/a')

    expect(res.networkError).toBeInstanceOf(RefreshUnavailableError)
    expect(res.networkError.retryAfterSeconds).toBe(12)
    expect(fetch.apiCalls()).toHaveLength(0)
    expect(store.cleared).toBe(0)
    expect(store.load()).toBe(tokens)
    expect(onSignedOut).not.toHaveBeenCalled()
  })

  it('concurrent_requests_share_one_refresh', async () => {
    const gate = deferred()
    const store = makeStore(freshTokens({ expiresAt: NOW + 30_000 }))
    const fetch = makeFetch({ token: () => gate.promise.then(tokenOk) }, store)
    const { client } = make({ tokenStore: store, fetch })

    const all = Promise.all([client.request('GET', '/a'), client.request('GET', '/b'), client.request('GET', '/c')])
    await vi.advanceTimersByTimeAsync(0)
    gate.resolve()
    const results = await all

    expect(results.map((r) => r.status)).toEqual([200, 200, 200])
    expect(fetch.tokenCalls()).toHaveLength(1)
    expect(store.saved).toHaveLength(1)
    expect(fetch.apiCalls().map((c) => c.init.headers.get('authorization'))).toEqual([
      `Bearer ${NEW_ACCESS}`,
      `Bearer ${NEW_ACCESS}`,
      `Bearer ${NEW_ACCESS}`
    ])
  })

  it('concurrent_401s_share_one_refresh', async () => {
    const gate = deferred()
    const store = makeStore(freshTokens())
    const fetch = makeFetch(
      {
        api: (url, init) => (init.headers.get('authorization') === `Bearer ${ACCESS}` ? json(401, {}) : json(200, {})),
        token: () => gate.promise.then(tokenOk)
      },
      store
    )
    const { client } = make({ tokenStore: store, fetch })

    const all = Promise.all([client.request('GET', '/a'), client.request('GET', '/b')])
    await vi.advanceTimersByTimeAsync(0)
    gate.resolve()
    const results = await all

    expect(results.map((r) => r.status)).toEqual([200, 200])
    expect(fetch.tokenCalls()).toHaveLength(1)
  })

  it('uses_tokens_another_request_already_refreshed_instead_of_refreshing_again', async () => {
    // Request /slow is sent with the old token, and its 401 arrives after /fast has refreshed and settled.
    const slow = deferred()
    const store = makeStore(freshTokens())
    const fetch = makeFetch(
      {
        api: (url, init) => {
          const old = init.headers.get('authorization') === `Bearer ${ACCESS}`
          if (String(url).endsWith('/slow') && old) return slow.promise
          return old ? json(401, {}) : json(200, {})
        }
      },
      store
    )
    const { client } = make({ tokenStore: store, fetch })

    const slowReq = client.request('GET', '/slow')
    const fast = await client.request('GET', '/fast')
    expect(fast.status).toBe(200)
    slow.resolve(json(401, {}))
    const res = await slowReq

    expect(res.status).toBe(200)
    expect(fetch.tokenCalls()).toHaveLength(1)
  })

  it('refreshes_again_after_a_settled_refresh', async () => {
    const store = makeStore(freshTokens({ expiresAt: NOW + 30_000 }))
    let n = 0
    const fetch = makeFetch(
      {
        token: () => {
          n++
          if (n === 1) return json(503, {})
          return json(200, { token_type: 'Bearer', expires_in: 3600, access_token: `a${n}`, refresh_token: `r${n}` })
        }
      },
      store
    )
    const { client } = make({ tokenStore: store, fetch })

    expect((await client.request('GET', '/a')).networkError).toBeInstanceOf(RefreshUnavailableError)
    expect((await client.request('GET', '/a')).status).toBe(200)
    // The new token expires in an hour; move to 30 s before that and it refreshes once more.
    vi.advanceTimersByTime(3600_000 - 30_000)
    expect((await client.request('GET', '/a')).status).toBe(200)
    expect(fetch.tokenCalls()).toHaveLength(3)
    expect(new URLSearchParams(fetch.tokenCalls()[2].init.body).get('refresh_token')).toBe('r2')
  })

  it('discards_a_refresh_that_settles_after_the_user_signed_out', async () => {
    for (const token of [tokenOk, () => json(400, { error: 'invalid_grant' }), () => json(503, {})]) {
      const gate = deferred()
      const store = makeStore(freshTokens({ expiresAt: NOW + 10_000 }))
      const fetch = makeFetch({ token: () => gate.promise.then(token) }, store)
      const { client, onSignedOut } = make({ tokenStore: store, fetch })

      const pending = client.request('GET', '/a')
      await vi.advanceTimersByTimeAsync(0)
      store.clear() // the app signs out while the refresh is in flight
      gate.resolve()
      const res = await pending

      expect(res.status).toBe(401)
      expect(store.saved).toHaveLength(0)
      expect(store.load()).toBeNull()
      expect(store.cleared).toBe(1)
      expect(fetch.apiCalls()).toHaveLength(0)
      expect(onSignedOut).not.toHaveBeenCalled()

      // Still signed out: a later request is not sent and does not notify again.
      expect((await client.request('GET', '/b')).status).toBe(401)
      expect(onSignedOut).not.toHaveBeenCalled()
    }
  })

  it('keeps_a_new_sign_in_saved_while_a_refresh_was_pending', async () => {
    const signedIn = { accessToken: 'signin-access', refreshToken: 'signin-refresh', expiresAt: NOW + 3600_000 }
    for (const token of [tokenOk, () => json(400, { error: 'invalid_grant' }), () => json(503, {})]) {
      const gate = deferred()
      const store = makeStore(freshTokens({ expiresAt: NOW + 10_000 }))
      const fetch = makeFetch({ token: () => gate.promise.then(token) }, store)
      const { client, onSignedOut } = make({ tokenStore: store, fetch })

      const pending = client.request('GET', '/a')
      await vi.advanceTimersByTimeAsync(0)
      store.save(signedIn) // a fresh sign-in completes while the old refresh is in flight
      gate.resolve()
      const res = await pending

      expect(res.status).toBe(200)
      expect(store.load()).toBe(signedIn)
      expect(store.saved).toEqual([signedIn])
      expect(store.cleared).toBe(0)
      expect(onSignedOut).not.toHaveBeenCalled()
      expect(fetch.apiCalls().map((c) => c.init.headers.get('authorization'))).toEqual(['Bearer signin-access'])
    }
  })

  it('keeps_a_new_sign_in_when_a_401_refresh_was_pending', async () => {
    const signedIn = { accessToken: 'signin-access', refreshToken: 'signin-refresh', expiresAt: NOW + 3600_000 }
    const gate = deferred()
    const store = makeStore(freshTokens())
    const fetch = makeFetch(
      {
        api: (url, init) => (init.headers.get('authorization') === `Bearer ${ACCESS}` ? json(401, {}) : json(200, {})),
        token: () => gate.promise.then(() => json(401, { error: 'invalid_grant' }))
      },
      store
    )
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const pending = client.request('GET', '/a')
    await vi.advanceTimersByTimeAsync(0)
    store.save(signedIn)
    gate.resolve()
    const res = await pending

    expect(res.status).toBe(200)
    expect(store.load()).toBe(signedIn)
    expect(onSignedOut).not.toHaveBeenCalled()
  })

  it('notifies_signed_out_once_per_transition', async () => {
    const store = makeStore(null)
    const fetch = makeFetch({}, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const results = await Promise.all(['/a', '/b', '/c'].map((p) => client.request('GET', p)))
    expect(results.map((r) => r.status)).toEqual([401, 401, 401])
    await client.request('GET', '/d')
    expect(onSignedOut).toHaveBeenCalledTimes(1)
    expect(fetch.calls).toHaveLength(0)

    // Signing in again resets it: the next sign-out notifies once more.
    store.save(freshTokens())
    expect((await client.request('GET', '/e')).status).toBe(200)
    store.clear()
    await client.request('GET', '/f')
    await client.request('GET', '/g')
    expect(onSignedOut).toHaveBeenCalledTimes(2)
  })

  it('does_not_notify_again_after_a_rejected_refresh', async () => {
    const store = makeStore(freshTokens())
    const fetch = makeFetch(
      { api: () => json(401, {}), token: () => json(400, { error: 'invalid_grant' }) },
      store
    )
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    await client.request('GET', '/a')
    await client.request('GET', '/b')
    await client.request('GET', '/c')
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })

  it('sends_a_device_name_outside_latin_1_without_throwing', async () => {
    // Real Headers, real refreshTokens: a U+2019 or an emoji in a header value would make them throw.
    const queue = [json(401, {}), json(200, { ok: true })]
    const store = makeStore(freshTokens())
    const fetch = makeFetch({ api: () => queue.shift() }, store)
    const device = { id: 'device-uuid-1', name: 'Ben’s MacBook Pro 🎮' }
    const { client } = make({ tokenStore: store, fetch, device })

    const res = await client.request('GET', '/api/grm/targets')

    expect(res.status).toBe(200)
    expect(fetch.apiCalls()[1].init.headers.get('x-desktop-client-name')).toBe('Ben?s MacBook Pro ?')
    expect(fetch.tokenCalls()[0].init.headers['X-Desktop-Client-Name']).toBe('Ben?s MacBook Pro ?')
    expect(() => new Headers(fetch.tokenCalls()[0].init.headers)).not.toThrow()
  })

  it('keeps_tokens_on_403', async () => {
    const tokens = freshTokens()
    const store = makeStore(tokens)
    const fetch = makeFetch({ api: () => json(403, { message: 'Forbidden' }) }, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/api/grm/targets')

    expect(res.status).toBe(403)
    expect(fetch.tokenCalls()).toHaveLength(0)
    expect(store.cleared).toBe(0)
    expect(store.load()).toBe(tokens)
    expect(onSignedOut).not.toHaveBeenCalled()
  })

  it('resolves_signed_out_without_sending_when_there_are_no_tokens', async () => {
    const store = makeStore(null)
    const fetch = makeFetch({}, store)
    const { client, onSignedOut } = make({ tokenStore: store, fetch })

    const res = await client.request('GET', '/api/grm/targets')

    expect(res.status).toBe(401)
    expect(fetch.calls).toHaveLength(0)
    expect(onSignedOut).toHaveBeenCalledTimes(1)
  })

  it('resolves_a_network_error_instead_of_rejecting', async () => {
    const err = new TypeError('fetch failed')
    const store = makeStore(freshTokens())
    const fetch = makeFetch(
      {
        api: () => {
          throw err
        }
      },
      store
    )
    const { client } = make({ tokenStore: store, fetch })
    await expect(client.request('GET', '/a')).resolves.toEqual({ networkError: err })
  })

  it('never_logs_tokens_headers_or_query_strings', async () => {
    const lines = []
    const log = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((l) => [l, (...a) => lines.push(a)]))
    const queue = [json(401, {}, { 'X-Server-Time': String(Math.floor(NOW / 1000) + 5) }), json(200, {})]
    const store = makeStore(freshTokens())
    const fetch = makeFetch({ api: () => queue.shift() }, store)
    const { client } = make({ tokenStore: store, fetch, log })

    await client.request('GET', '/api/grm/targets?secret=query-value', { body: 'body-value' })

    const text = JSON.stringify(lines)
    expect(lines.length).toBeGreaterThan(0)
    for (const secret of [ACCESS, REFRESH, NEW_ACCESS, NEW_REFRESH, 'query-value', 'body-value', 'Bearer']) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain('/api/grm/targets')
    expect(text).toContain('401')
  })
})
