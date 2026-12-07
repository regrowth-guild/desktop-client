import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileAtomic, writeFileAtomicSync } from './atomicWrite.js'

let dir
let filePath
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'))
  filePath = path.join(dir, 'sub', 'file.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('writeFileAtomicSync', () => {
  it('creates the folder, writes the file and leaves no temp file', () => {
    writeFileAtomicSync(fs, filePath, 'hello')
    expect(fs.readFileSync(filePath, 'utf8')).toBe('hello')
    expect(fs.readdirSync(path.dirname(filePath))).toEqual(['file.json'])
  })

  it('fsyncs the temp file before renaming it', () => {
    const calls = []
    const spyFs = {
      ...fs,
      fsyncSync: (fd) => {
        calls.push('fsync')
        fs.fsyncSync(fd)
      },
      renameSync: (a, b) => {
        calls.push('rename')
        fs.renameSync(a, b)
      }
    }
    writeFileAtomicSync(spyFs, filePath, 'x')
    expect(calls).toEqual(['fsync', 'rename'])
  })

  it('keeps the old file and removes the temp file when the rename fails', () => {
    writeFileAtomicSync(fs, filePath, 'old')
    const bad = { ...fs, renameSync: vi.fn(() => { throw Object.assign(new Error('busy'), { code: 'EPERM' }) }) }
    expect(() => writeFileAtomicSync(bad, filePath, 'new')).toThrow('busy')
    expect(fs.readFileSync(filePath, 'utf8')).toBe('old')
    expect(fs.readdirSync(path.dirname(filePath))).toEqual(['file.json'])
  })
})

describe('writeFileAtomic', () => {
  it('writes the file and rejects on failure', async () => {
    await writeFileAtomic(fs, filePath, 'async')
    expect(fs.readFileSync(filePath, 'utf8')).toBe('async')
    const bad = { ...fs, fsyncSync: () => { throw new Error('io') } }
    await expect(writeFileAtomic(bad, filePath, 'nope')).rejects.toThrow('io')
    expect(fs.readFileSync(filePath, 'utf8')).toBe('async')
  })
})
