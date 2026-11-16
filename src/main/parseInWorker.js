import { fileURLToPath } from 'node:url'

export class ParseTimeoutError extends Error {
  constructor(message = 'Reading the GRM file took too long and was stopped.') {
    super(message)
    this.name = 'ParseTimeoutError'
  }
}

async function defaultFork(...args) {
  const { utilityProcess } = await import('electron')
  return utilityProcess.fork(...args)
}

/** Parses in a memory-capped utility process: one request, one reply, then the process is killed. */
export function parseInWorker(request, { fork, setTimeout: setTimer = setTimeout, timeoutMs = 120_000 } = {}) {
  const workerPath = fileURLToPath(new URL('./worker.js', import.meta.url))
  return new Promise((resolve, reject) => {
    let settled = false
    let timer
    let child
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child?.kill()
      } catch {
        // already gone
      }
      fn(value)
    }
    const start = (c) => {
      if (settled) {
        // Late child from an async fork: the call is over, so just kill it.
        try {
          c?.kill()
        } catch {
          // already gone
        }
        return
      }
      child = c
      try {
        child.on('message', (reply) => finish(resolve, reply))
        child.on('exit', (code) => finish(reject, new Error(`The GRM parser exited before replying (code ${code})`)))
        child.postMessage(request)
      } catch (err) {
        finish(reject, err)
      }
    }
    timer = setTimer(() => finish(reject, new ParseTimeoutError()), timeoutMs)
    try {
      const c = (fork ?? defaultFork)(workerPath, [], {
        // Electron utility processes ignore bare V8 flags in execArgv; --js-flags is what takes effect.
        execArgv: ['--js-flags=--max-old-space-size=1024'],
        serviceName: 'SavedVariables parser'
      })
      if (c && typeof c.then === 'function') c.then(start, (err) => finish(reject, err))
      else start(c)
    } catch (err) {
      finish(reject, err)
    }
  })
}
