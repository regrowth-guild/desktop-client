import Pusher from 'pusher-js'

// Sync confirmation over Reverb (spec § 11.4, § 12.1, § 12.6). After a commit the server broadcasts
// `SyncCommitted` on the private channel `desktop-clients.{deviceId}` (pusher-js name:
// `private-desktop-clients.{deviceId}`), authorised through POST /api/grm/broadcasting/auth by `apiClient`.
//
// `createClient(options)` is injected (tests pass a fake). A failed connection or authorisation is logged
// once per outage (re-armed on the next successful connection) and never touches the sync status. pusher-js
// retries a dropped connection itself, but NOT a failed channel authorisation while the socket stays up, so
// an auth failure (other than 401/403: signed out or forbidden, which wait for the next start()) schedules
// our own re-subscribe: 5 s, 30 s, 2 min, then every 5 min, reset by 'pusher:subscription_succeeded'. Logs carry no token values and no payload fields beyond syncId/revision/outcome.

const noop = () => {}
const NOOP_LOG = { debug: noop, info: noop, warn: noop, error: noop }
const EVENT = 'SyncCommitted'
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000]
const RETRY_MAX_MS = 300_000
const AUTH_PATH = '/api/grm/broadcasting/auth'

/** Production factory: pusher-js's Node build (package `main`) against a Reverb server. */
export function createPusherClient({ appKey, host, port, scheme }) {
  const portNumber = Number(port)
  return (opts) =>
    new Pusher(appKey, {
      cluster: 'mt1', // unused by Reverb; pusher-js insists on one when no wsHost is derived
      wsHost: host,
      wsPort: portNumber,
      wssPort: portNumber,
      forceTLS: scheme === 'https',
      enabledTransports: scheme === 'https' ? ['wss'] : ['ws'],
      disableStats: true,
      ...opts
    })
}

export function createSyncConfirmations({
  createClient,
  apiClient,
  deviceId,
  onConfirmed,
  log = NOOP_LOG,
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearTimer = (t) => globalThis.clearTimeout(t)
}) {
  const channelName = `private-desktop-clients.${deviceId}`
  let client = null
  let channel = null
  let failureLogged = false
  let retryTimer = null
  let attempts = 0
  // R44b: set by a 401/403 authorisation (no retries), cleared by a successful subscription. start() re-arms it.
  let authStopped = false

  const logFailureOnce = (what) => {
    if (failureLogged) return
    failureLogged = true
    log.warn(`Reverb ${what}; pusher-js will retry.`)
  }

  async function authorise({ socketId, channelName: name }, callback) {
    let res
    try {
      res = await apiClient.request('POST', AUTH_PATH, {
        body: JSON.stringify({ socket_id: socketId, channel_name: name }),
        headers: { 'Content-Type': 'application/json' }
      })
    } catch {
      res = { networkError: true }
    }
    if (!res || res.networkError || res.status !== 200) {
      try {
        await res?.body?.cancel?.()
      } catch {
        // ignore
      }
      if (res && (res.status === 401 || res.status === 403)) {
        cancelRetry()
        authStopped = true
      }
      else scheduleResubscribe()
      logFailureOnce(res?.networkError || !res ? 'authorisation could not reach regrowth.gg' : `authorisation failed (${res.status})`)
      callback(new Error('Broadcast authorisation failed'), null)
      return
    }
    let body = null
    try {
      body = await res.json()
    } catch {
      // handled below
    }
    if (!body || typeof body.auth !== 'string') {
      logFailureOnce('authorisation returned an unusable body')
      scheduleResubscribe()
      callback(new Error('Broadcast authorisation failed'), null)
      return
    }
    callback(null, body)
  }

  function onEvent(data) {
    if (!data || typeof data !== 'object' || typeof data.syncId !== 'string') return
    const { syncId, revision, outcome, startedAt } = data
    log.info('GRM sync confirmation received.', { syncId, revision, outcome })
    onConfirmed({ syncId, revision, outcome, startedAt })
  }

  function cancelRetry() {
    if (retryTimer !== null) clearTimer(retryTimer)
    retryTimer = null
  }

  function bindChannel() {
    channel = client.subscribe(channelName)
    channel.bind(EVENT, onEvent)
    channel.bind('pusher:subscription_succeeded', onSubscribed)
  }

  function scheduleResubscribe() {
    if (!client || retryTimer !== null) return
    const delay = attempts < RETRY_DELAYS_MS.length ? RETRY_DELAYS_MS[attempts] : RETRY_MAX_MS
    attempts += 1
    retryTimer = setTimer(() => {
      retryTimer = null
      if (!client) return
      try {
        resubscribe()
      } catch {
        scheduleResubscribe()
      }
    }, delay)
  }

  const onSubscribed = () => {
    attempts = 0
    authStopped = false
    cancelRetry()
  }
  const onState = (change) => {
    if (change?.current === 'unavailable' || change?.current === 'failed') logFailureOnce('connection failed')
  }

  const onConnected = () => {
    failureLogged = false
  }
  const onError = () => logFailureOnce('connection failed')

  // Re-subscribes the channel on the existing client (no reconnect).
  function resubscribe() {
    channel?.unbind(EVENT, onEvent)
    channel?.unbind('pusher:subscription_succeeded', onSubscribed)
    client.unsubscribe(channelName)
    bindChannel()
  }

  function start() {
    if (client) {
      // A healthy client is left alone (start() runs on every refresh). After a 401/403 the channel waits for
      // start(), so re-arm it now: the permission or sign-in may have been fixed.
      if (authStopped) {
        authStopped = false
        attempts = 0
        cancelRetry()
        try {
          resubscribe()
        } catch {
          scheduleResubscribe()
        }
      }
      return
    }
    client = createClient({ channelAuthorization: { transport: 'ajax', customHandler: authorise } })
    client.connection.bind('connected', onConnected)
    client.connection.bind('error', onError)
    client.connection.bind('state_change', onState)
    bindChannel()
  }

  function stop() {
    if (!client) return
    const c = client
    cancelRetry()
    attempts = 0
    try {
      channel?.unbind(EVENT, onEvent)
      channel?.unbind('pusher:subscription_succeeded', onSubscribed)
      c.connection.unbind('state_change', onState)
      c.connection.unbind('connected', onConnected)
      c.connection.unbind('error', onError)
      c.unsubscribe(channelName)
      c.disconnect()
    } catch {
      // Tearing down a half-open client must not throw.
    }
    client = null
    channel = null
    failureLogged = false
    authStopped = false
  }

  return { start, stop }
}
