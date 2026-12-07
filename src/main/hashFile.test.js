import fs from 'node:fs'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { describe, it, expect } from 'vitest'
import { hashFile } from './hashFile.js'

describe('hashFile', () => {
  it('matches_crypto_hash_of_the_whole_file', async () => {
    const path = new URL('../../fixtures/forever.lua', import.meta.url)
    const want = crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex')
    expect(await hashFile(path, { createReadStream: fs.createReadStream })).toBe(want)
  })
  it('rejects_on_a_stream_error', async () => {
    const createReadStream = () =>
      new Readable({
        read() {
          this.destroy(new Error('boom'))
        }
      })
    await expect(hashFile('/x', { createReadStream })).rejects.toThrow('boom')
  })
})
