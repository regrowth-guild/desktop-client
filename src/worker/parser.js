import fs from 'node:fs'
import { failure, handleGrmRequest, UNKNOWN_REQUEST } from './features/grm/handlers.js'

/** Routes a request by the feature prefix of its type ('grm:...'). */
export async function routeRequest(request, deps = {}) {
  const readFile = deps.readFile ?? fs.promises.readFile
  const handleGrm = deps.handleGrm ?? handleGrmRequest
  const type = request && typeof request.type === 'string' ? request.type : ''
  if (type.startsWith('grm:')) return handleGrm(request, { readFile })
  return UNKNOWN_REQUEST
}

// Wired only inside a utility process; undefined under Vitest.
const port = process.parentPort
if (port) {
  port.on('message', async (event) => {
    let reply
    try {
      reply = await routeRequest(event.data)
    } catch (err) {
      reply = failure(err)
    }
    port.postMessage(reply)
  })
}
