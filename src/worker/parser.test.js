import { describe, it, expect, vi } from 'vitest'
import { routeRequest } from './parser.js'

describe('routeRequest', () => {
  it('routes_grm_requests_to_the_grm_handler', async () => {
    const handleGrm = vi.fn().mockResolvedValue({ hasGuild: true, latestLog: null })
    const deps = { readFile: vi.fn(), handleGrm }
    const req = { type: 'grm:has-guild' }
    expect(await routeRequest(req, deps)).toEqual({ hasGuild: true, latestLog: null })
    expect(handleGrm).toHaveBeenCalledWith(req, { readFile: deps.readFile })
  })
  it('rejects_an_unknown_request_type', async () => {
    const unknown = { ok: false, reason: 'error', message: 'Unknown request type' }
    expect(await routeRequest({ type: 'nope:x' }, { readFile: vi.fn() })).toEqual(unknown)
    expect(await routeRequest({}, { readFile: vi.fn() })).toEqual(unknown)
  })
})
