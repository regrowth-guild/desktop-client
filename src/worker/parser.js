import fs from 'node:fs'
import { handleGrmRequest } from './features/grm/handlers.js'

const UNKNOWN = { ok: false, reason: 'error', message: 'Unknown request type' }

/** Routes a request by the feature prefix of its type ('grm:...'). */
export async function routeRequest(request, deps = {}) {
  const readFile = deps.readFile ?? fs.promises.readFile
  const handleGrm = deps.handleGrm ?? handleGrmRequest
  const type = request && typeof request.type === 'string' ? request.type : ''
  if (type.startsWith('grm:')) return handleGrm(request, { readFile })
  return UNKNOWN
}

// Wired only inside a utility process; undefined under Vitest.
const port = process.parentPort
if (port) {
  port.on('message', async (event) => {
    let reply
    try {
      reply = await routeRequest(event.data)
    } catch (err) {
      reply = { ok: false, reason: 'error', message: `Could not read the GRM file (${err?.constructor?.name ?? 'Error'})` }
    }
    port.postMessage(reply)
  })
}
