import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import net from 'node:net'
import http from 'node:http'
import { signIn, refreshTokens, SignInError, RefreshUnavailableError } from './signIn.js'

const SITE = 'https://regrowth.test'
const device = { id: 'dev-1', name: 'Ben PC' }
const NOW = 1_700_000_000_000
const tokenBody = { token_type: 'Bearer', expires_in: 3600, access_token: 'AT', refresh_token: 'RT' }
const jsonRes = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const makeFetch = (respond = () => jsonRes(200, tokenBody)) => {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, init })
    return respond(url, init)
  }
  fn.calls = calls
  return fn
}

// Plays the browser: requests the callback built from the authorize URL.
const browser = (mutate = (q) => q) => {
  const state = { opened: [], responses: [] }
  const openExternal = async (url) => {
    state.opened.push(url)
    const u = new URL(url)
    const q = mutate({ state: u.searchParams.get('state'), code: 'CODE123' })
    const cb = new URL(u.searchParams.get('redirect_uri'))
    for (const [k, v] of Object.entries(q)) if (v != null) cb.searchParams.set(k, v)
    state.responses.push(
      fetch(cb, { redirect: 'manual' }).then(async (r) => ({
        status: r.status,
        headers: r.headers,
        location: r.headers.get('location'),
        text: await r.text()
      }))
    )
  }
  return { state, openExternal }
}

const portOf = (url) => Number(new URL(new URL(url).searchParams.get('redirect_uri')).port)

const refused = (port) =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => {
      s.destroy()
      resolve(false)
    })
    s.once('error', () => resolve(true))
  })

const waitFor = async (fn) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10))
}

const base = (over = {}) => ({ siteUrl: SITE, clientId: 'cid', device, now: () => NOW, ...over })

describe('signIn', () => {
  it('listens_only_on_127_0_0_1_with_an_ephemeral_port', async () => {
    let server
    const createServer = (h) => (server = http.createServer(h))
    const b = browser()
    let addr
    const openExternal = async (url) => {
      addr = server.address()
      return b.openExternal(url)
    }
    await signIn(base({ fetch: makeFetch(), createServer, openExternal })).done
    expect(addr.address).toBe('127.0.0.1')
    expect(addr.family).toBe('IPv4')
    expect(addr.port).toBe(portOf(b.state.opened[0]))
    const redirect = new URL(new URL(b.state.opened[0]).searchParams.get('redirect_uri'))
    expect(redirect.hostname).toBe('127.0.0.1')
    expect(Number(redirect.port)).toBeGreaterThan(0)
    expect(redirect.pathname).toBe('/callback')
    expect(server.listening).toBe(false)
  })

  it('opens_the_authorize_url_with_pkce_s256_state_and_prompt_consent', async () => {
    const f = makeFetch()
    const b = browser()
    await signIn(base({ fetch: f, openExternal: b.openExternal })).done
    const u = new URL(b.state.opened[0])
    expect(u.origin + u.pathname).toBe(`${SITE}/oauth/authorize`)
    const q = u.searchParams
    expect(q.get('response_type')).toBe('code')
    expect(q.get('client_id')).toBe('cid')
    expect(q.get('scope')).toBe('grm:upload grm:targets')
    expect(q.get('code_challenge_method')).toBe('S256')
    expect(q.get('prompt')).toBe('consent')
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/)
    const verifier = new URLSearchParams(f.calls[0].init.body).get('code_verifier')
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(q.get('code_challenge')).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'))
  })

  it('exchanges_the_code_with_the_verifier_and_the_same_redirect_uri', async () => {
    const f = makeFetch()
    const b = browser()
    const tokens = await signIn(base({ fetch: f, openExternal: b.openExternal })).done
    expect(tokens).toEqual({ accessToken: 'AT', refreshToken: 'RT', expiresAt: NOW + 3600_000 })
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].url).toBe(`${SITE}/oauth/token`)
    const init = f.calls[0].init
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(init.headers.Accept).toBe('application/json')
    const p = new URLSearchParams(init.body)
    expect(p.get('grant_type')).toBe('authorization_code')
    expect(p.get('client_id')).toBe('cid')
    expect(p.get('code')).toBe('CODE123')
    expect(p.get('redirect_uri')).toBe(new URL(b.state.opened[0]).searchParams.get('redirect_uri'))
    const page = await b.state.responses[0]
    expect(page.status).toBe(302)
    expect(page.location).toBe(`${SITE}/desktop/signed-in`)
    expect(page.text).toBe('')
    expect(page.headers.get('cache-control')).toBe('no-store')
  })

  it('sends_the_device_headers_on_the_token_request', async () => {
    const f = makeFetch()
    await signIn(base({ fetch: f, openExternal: browser().openExternal })).done
    expect(f.calls[0].init.headers['X-Desktop-Client-Id']).toBe('dev-1')
    expect(f.calls[0].init.headers['X-Desktop-Client-Name']).toBe('Ben PC')
    const r = makeFetch()
    const t = await refreshTokens({ ...base({ fetch: r }), refreshToken: 'OLD' })
    expect(t).toEqual({ accessToken: 'AT', refreshToken: 'RT', expiresAt: NOW + 3600_000 })
    const h = r.calls[0].init.headers
    expect(h['X-Desktop-Client-Id']).toBe('dev-1')
    expect(h['X-Desktop-Client-Name']).toBe('Ben PC')
    expect(h.Accept).toBe('application/json')
    expect(r.calls[0].url).toBe(`${SITE}/oauth/token`)
    const p = new URLSearchParams(r.calls[0].init.body)
    expect(Object.fromEntries(p)).toEqual({ grant_type: 'refresh_token', refresh_token: 'OLD', client_id: 'cid' })
  })

  it('sends_a_printable_ascii_device_name_on_token_requests', async () => {
    const odd = { id: 'dev-1', name: 'Ben’s MacBook Pro' }
    const f = makeFetch()
    await signIn(base({ fetch: f, device: odd, openExternal: browser().openExternal })).done
    expect(f.calls[0].init.headers['X-Desktop-Client-Name']).toBe('Ben?s MacBook Pro')
    expect(() => new Headers(f.calls[0].init.headers)).not.toThrow()
    const r = makeFetch()
    await refreshTokens({ ...base({ fetch: r, device: odd }), refreshToken: 'OLD' })
    expect(r.calls[0].init.headers['X-Desktop-Client-Name']).toBe('Ben?s MacBook Pro')
    expect(r.calls[0].init.headers['X-Desktop-Client-Id']).toBe('dev-1')
  })

  it('reports_too_many_desktop_clients_with_the_server_message', async () => {
    const f = makeFetch(() => jsonRes(403, { error: 'too_many_desktop_clients', message: 'Sign out of one first.' }))
    const b = browser()
    const err = await signIn(base({ fetch: f, openExternal: b.openExternal })).done.catch((e) => e)
    expect(err).toBeInstanceOf(SignInError)
    expect(err.reason).toBe('too-many-clients')
    expect(err.message).toBe('Sign out of one first.')
    expect((await b.state.responses[0]).location).toBe(`${SITE}/desktop/sign-in-failed`)
  })

  it('rejects_a_callback_with_the_wrong_state_and_never_exchanges_the_code', async () => {
    const flip = (v) => [...v].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')
    const cases = [
      (q) => ({ ...q, state: 'other' }),
      (q) => ({ ...q, state: null }),
      (q) => ({ ...q, state: flip(q.state) }),
      (q) => ({ ...q, state: q.state + '%41' }) // encoded: searchParams.set re-encodes, so the server sees the literal text
    ]
    for (const mutate of cases) {
      const f = makeFetch()
      const err = await signIn(base({ fetch: f, openExternal: browser(mutate).openExternal })).done.catch((e) => e)
      expect(err.reason).toBe('state')
      expect(f.calls).toHaveLength(0)
    }
  })

  it('rejects_on_access_denied', async () => {
    const f = makeFetch()
    const b = browser((q) => ({ state: q.state, error: 'access_denied' }))
    const err = await signIn(base({ fetch: f, openExternal: b.openExternal })).done.catch((e) => e)
    expect(err.reason).toBe('denied')
    expect(f.calls).toHaveLength(0)
    expect((await b.state.responses[0]).location).toBe(`${SITE}/desktop/sign-in-failed`)
  })

  it('fails_the_exchange_on_other_errors_and_malformed_token_responses', async () => {
    const bad = [
      () => jsonRes(400, { error: 'invalid_grant' }),
      () => jsonRes(200, { ...tokenBody, access_token: undefined }),
      () => jsonRes(200, { ...tokenBody, refresh_token: undefined }),
      () => jsonRes(200, { ...tokenBody, expires_in: 'soon' }),
      () => new Response('not json', { status: 200 }),
      () => {
        throw new Error('boom')
      }
    ]
    for (const respond of bad) {
      const err = await signIn(base({ fetch: makeFetch(respond), openExternal: browser().openExternal })).done.catch(
        (e) => e
      )
      expect(err).toBeInstanceOf(SignInError)
      expect(err.reason).toBe('exchange')
    }
    const re = await refreshTokens({
      ...base({ fetch: makeFetch(() => jsonRes(400, { error: 'invalid_grant' })) }),
      refreshToken: 'x'
    }).catch((e) => e)
    expect(re).toBeInstanceOf(SignInError)
    expect(re.reason).toBe('refresh')
  })

  it('ignores_other_paths_and_keeps_waiting', async () => {
    const b = browser()
    const openExternal = async (url) => {
      const port = portOf(url)
      expect((await fetch(`http://127.0.0.1:${port}/other?code=x`)).status).toBe(404)
      expect((await fetch(`http://127.0.0.1:${port}/callback`, { method: 'POST' })).status).toBe(404)
      return b.openExternal(url)
    }
    const tokens = await signIn(base({ fetch: makeFetch(), openExternal })).done
    expect(tokens.accessToken).toBe('AT')
  })

  it('times_out_and_closes_the_server', async () => {
    let fire, ms, port
    const setTimeoutFake = (fn, t) => {
      fire = fn
      ms = t
      return 1
    }
    const openExternal = async (url) => {
      port = portOf(url)
    }
    const { done } = signIn(
      base({ fetch: makeFetch(), openExternal, setTimeout: setTimeoutFake, clearTimeout: () => {} })
    )
    await waitFor(() => fire && port)
    expect(ms).toBe(300_000)
    fire()
    const err = await done.catch((e) => e)
    expect(err.reason).toBe('timeout')
    expect(await refused(port)).toBe(true)
  })

  it('cancel_rejects_with_cancelled_and_closes_the_server', async () => {
    let port
    const openExternal = async (url) => {
      port = portOf(url)
    }
    const { done, cancel } = signIn(base({ fetch: makeFetch(), openExternal }))
    await waitFor(() => port)
    cancel()
    expect((await done.catch((e) => e)).reason).toBe('cancelled')
    expect(await refused(port)).toBe(true)
  })

  it('rejects_and_closes_the_server_when_openExternal_fails', async () => {
    let server
    const createServer = (h) => (server = http.createServer(h))
    const openExternal = async () => {
      throw new Error('no browser')
    }
    const err = await signIn(base({ fetch: makeFetch(), createServer, openExternal })).done.catch((e) => e)
    expect(err).toBeInstanceOf(SignInError)
    expect(err.reason).toBe('browser')
    expect(server.listening).toBe(false)
  })

  it('never_puts_codes_verifiers_or_tokens_in_error_messages', async () => {
    const f = makeFetch(() => jsonRes(400, { error: 'invalid_grant', error_description: 'code CODE123 bad' }))
    const err = await signIn(base({ fetch: f, openExternal: browser().openExternal })).done.catch((e) => e)
    expect(err.message).not.toMatch(/CODE123|\bAT\b|\bRT\b/)
  })

  it('uses_a_new_verifier_and_state_for_every_sign_in', async () => {
    const runs = []
    for (let i = 0; i < 2; i++) {
      const f = makeFetch()
      const b = browser()
      await signIn(base({ fetch: f, openExternal: b.openExternal })).done
      const q = new URL(b.state.opened[0]).searchParams
      runs.push({
        state: q.get('state'),
        challenge: q.get('code_challenge'),
        verifier: new URLSearchParams(f.calls[0].init.body).get('code_verifier')
      })
    }
    for (const k of ['state', 'challenge', 'verifier']) expect(runs[0][k]).not.toBe(runs[1][k])
  })

  it('redirects_to_the_signed_in_page_without_the_code_or_state', async () => {
    const b = browser()
    await signIn(base({ fetch: makeFetch(), openExternal: b.openExternal })).done
    const { location } = await b.state.responses[0]
    const state = new URL(b.state.opened[0]).searchParams.get('state')
    expect(location).toBe(`${SITE}/desktop/signed-in`)
    expect(location).not.toContain('CODE123')
    expect(location).not.toContain(state)
  })

  it('closes_the_server_after_the_callback', async () => {
    const b = browser()
    await signIn(base({ fetch: makeFetch(), openExternal: b.openExternal })).done
    await b.state.responses[0]
    expect(await refused(portOf(b.state.opened[0]))).toBe(true)
  })

  it('checks_state_before_honouring_an_error_parameter', async () => {
    const f = makeFetch()
    const wrong = browser((q) => ({ state: 'other', error: 'access_denied' }))
    expect((await signIn(base({ fetch: f, openExternal: wrong.openExternal })).done.catch((e) => e)).reason).toBe('state')
    const missing = browser(() => ({ error: 'access_denied' }))
    expect((await signIn(base({ fetch: f, openExternal: missing.openExternal })).done.catch((e) => e)).reason).toBe('state')
    expect(f.calls).toHaveLength(0)
  })

  it('answers_400_for_an_unparseable_request_target_and_keeps_waiting', async () => {
    const b = browser()
    const openExternal = async (url) => {
      const port = portOf(url)
      for (const target of ['http://[', '//']) {
        const text = await new Promise((resolve) => {
          const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`))
          let d = ''
          s.on('data', (c) => (d += c))
          s.on('close', () => resolve(d))
        })
        expect(text).toMatch(/^HTTP\/1\.1 400 /)
        expect(text).toContain('Bad request.')
      }
      return b.openExternal(url)
    }
    const tokens = await signIn(base({ fetch: makeFetch(), openExternal })).done
    expect(tokens.accessToken).toBe('AT')
  })

  it('rejects_with_server_when_the_listener_cannot_start', async () => {
    const createServer = () => {
      const s = http.createServer()
      s.listen = () => {
        queueMicrotask(() => s.emit('error', new Error('EADDRINUSE')))
        return s
      }
      return s
    }
    const err = await signIn(base({ fetch: makeFetch(), createServer, openExternal: async () => {} })).done.catch((e) => e)
    expect(err.reason).toBe('server')
  })

  it('resolves_with_the_tokens_when_the_browser_drops_the_connection_mid_exchange', async () => {
    let sock
    const f = makeFetch(async () => {
      sock.destroy()
      await new Promise((r) => setTimeout(r, 20))
      return jsonRes(200, tokenBody)
    })
    const openExternal = async (url) => {
      const u = new URL(url)
      sock = net.connect(portOf(url), '127.0.0.1', () =>
        sock.write(`GET /callback?state=${u.searchParams.get('state')}&code=CODE123 HTTP/1.1\r\nHost: x\r\n\r\n`)
      )
      sock.on('error', () => {})
    }
    const tokens = await signIn(base({ fetch: f, openExternal })).done
    expect(tokens.accessToken).toBe('AT')
  })
})

describe('refreshTokens failure classes', () => {
  const run = (respond) =>
    refreshTokens({ ...base({ fetch: makeFetch(respond) }), refreshToken: 'SECRET-OLD' }).catch((e) => e)

  it('treats_a_definitive_rejection_as_a_failed_refresh', async () => {
    for (const [status, error] of [[400, 'invalid_grant'], [401, 'invalid_client'], [400, 'invalid_request']]) {
      const err = await run(() => jsonRes(status, { error }))
      expect(err).toBeInstanceOf(SignInError)
      expect(err.reason).toBe('refresh')
      expect(err.message).not.toContain('SECRET-OLD')
    }
  })

  it('treats_network_errors_5xx_429_and_bad_bodies_as_unavailable', async () => {
    const cases = [
      () => { throw new Error('offline') },
      () => jsonRes(500, { error: 'server_error' }),
      () => jsonRes(503, {}),
      () => new Response('<html>', { status: 502 }),
      () => jsonRes(429, {}),
      () => new Response('nope', { status: 200 }),
      () => jsonRes(200, { ...tokenBody, expires_in: 'x' })
    ]
    for (const c of cases) {
      const err = await run(c)
      expect(err).toBeInstanceOf(RefreshUnavailableError)
      expect(err).not.toBeInstanceOf(SignInError)
    }
  })

  it('carries_retry_after_seconds', async () => {
    const err = await run(() => new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }))
    expect(err.retryAfterSeconds).toBe(30)
    expect((await run(() => jsonRes(503, {}))).retryAfterSeconds).toBeNull()
  })
})
