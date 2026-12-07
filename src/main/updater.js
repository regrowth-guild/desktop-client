// Background updates (spec § 16.1). autoUpdater (electron-updater) is injected so this stays testable:
// it downloads a new version in the background and installs it on the next quit.

const DEFAULT_INTERVAL_MS = 14_400_000 // four hours

/** Returns {start(), stop()}. onStatus gets {kind: 'available'|'downloaded'|'error', version?, message?}. */
export function createUpdater({
  autoUpdater,
  clock = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval },
  log,
  onStatus,
  intervalMs = DEFAULT_INTERVAL_MS
}) {
  let timer = null

  const fail = (err) => {
    log.error('Update check failed.', { error: err })
    try {
      onStatus({ kind: 'error', message: err?.message ?? String(err) })
    } catch (cbErr) {
      log.error('Update status handler failed.', { error: cbErr })
    }
  }
  const report = (status) => {
    try {
      onStatus(status)
    } catch (err) {
      log.error('Update status handler failed.', { error: err })
    }
  }

  // electron-updater emits 'error' (which reports) and also rejects; the rejection is only logged.
  const check = () => {
    try {
      Promise.resolve(autoUpdater.checkForUpdates())
        .then((result) => result?.downloadPromise?.catch(() => {}))
        .catch((err) => log.debug('Update check rejected.', { error: err }))
    } catch (err) {
      fail(err)
    }
  }

  return {
    start() {
      if (timer !== null) return
      autoUpdater.autoDownload = true
      autoUpdater.autoInstallOnAppQuit = true
      autoUpdater.on('update-available', (info) => report({ kind: 'available', version: info?.version }))
      autoUpdater.on('update-downloaded', (info) => report({ kind: 'downloaded', version: info?.version }))
      autoUpdater.on('error', fail)
      check()
      timer = clock.setInterval(check, intervalMs)
    },
    stop() {
      if (timer === null) return
      clock.clearInterval(timer)
      timer = null
    }
  }
}
