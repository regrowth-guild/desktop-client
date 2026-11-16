import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createWorkArea } from './workArea.js'

let root
let baseDir

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'regrowth-workarea-test-'))
  baseDir = path.join(root, 'regrowth-desktop')
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

/** An outside folder holding a file that must survive. */
function outsideWithFile() {
  const outside = path.join(root, 'outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep')
  return outside
}

describe('createWorkArea', () => {
  it('begin_creates_a_directory_under_the_base', async () => {
    const area = createWorkArea({ fs, baseDir })
    expect(fs.existsSync(baseDir)).toBe(false)

    const a = await area.begin()
    const b = await area.begin()

    expect(fs.statSync(a).isDirectory()).toBe(true)
    expect(path.dirname(a)).toBe(fs.realpathSync(baseDir))
    expect(path.dirname(b)).toBe(fs.realpathSync(baseDir))
    expect(a).not.toBe(b)
  })

  it('end_deletes_it_and_never_throws', async () => {
    const area = createWorkArea({ fs, baseDir })
    const dir = await area.begin()
    fs.mkdirSync(path.join(dir, 'nested'))
    fs.writeFileSync(path.join(dir, 'nested', 'copy.lua'), 'GRM = {}')
    fs.writeFileSync(path.join(dir, 'body.gz'), 'x')

    await area.end(dir)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(baseDir)).toBe(true)

    // Already gone, never made, or not a path: still resolves.
    await expect(area.end(dir)).resolves.toBeUndefined()
    await expect(area.end(path.join(baseDir, 'never-made'))).resolves.toBeUndefined()
    await expect(area.end(undefined)).resolves.toBeUndefined()

    // A failing rm is swallowed.
    const brokenFs = { promises: { ...fs.promises, rm: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) } } }
    const broken = createWorkArea({ fs: brokenFs, baseDir })
    const kept = await area.begin()
    await expect(broken.end(kept)).resolves.toBeUndefined()
  })

  it('end_also_accepts_the_unresolved_base_path', async () => {
    const area = createWorkArea({ fs, baseDir })
    const dir = await area.begin()
    const viaText = path.join(baseDir, path.basename(dir))
    await area.end(viaText)
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('end_refuses_to_delete_anything_outside_the_base', async () => {
    const area = createWorkArea({ fs, baseDir })
    await area.begin()
    const outside = outsideWithFile()
    const sneaky = path.join(baseDir, '..', 'outside')

    await area.end(outside)
    await area.end(sneaky)
    await area.end(baseDir)

    expect(fs.existsSync(path.join(outside, 'keep.txt'))).toBe(true)
    expect(fs.existsSync(baseDir)).toBe(true)
  })

  it('end_never_follows_a_symlink_out_of_the_base', async () => {
    const area = createWorkArea({ fs, baseDir })
    const dir = await area.begin()
    const outside = outsideWithFile()
    const link = path.join(baseDir, 'link-out')
    fs.symlinkSync(outside, link, 'dir')
    const nested = path.join(dir, 'nested-link')
    fs.symlinkSync(outside, nested, 'dir')

    // A path that is textually inside the base but runs through a link to outside.
    fs.mkdirSync(path.join(outside, 'sub'))
    fs.writeFileSync(path.join(outside, 'sub', 'keep2.txt'), 'keep')
    await area.end(path.join(link, 'sub'))
    await area.end(path.join(link, 'keep.txt'))
    await area.end(path.join(nested, 'sub'))
    expect(fs.existsSync(path.join(outside, 'keep.txt'))).toBe(true)
    expect(fs.existsSync(path.join(outside, 'sub', 'keep2.txt'))).toBe(true)

    await area.end(link)
    expect(fs.existsSync(path.join(outside, 'keep.txt'))).toBe(true)

    // Removing a real attempt directory that holds a link removes the link, not its target.
    await area.end(dir)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(path.join(outside, 'keep.txt'))).toBe(true)
  })

  it('sweep_empties_the_base_directory', async () => {
    const area = createWorkArea({ fs, baseDir })
    // A missing base is not an error.
    await expect(area.sweep()).resolves.toBeUndefined()

    const dir = await area.begin()
    fs.writeFileSync(path.join(dir, 'snapshot.json'), '{}')
    fs.mkdirSync(path.join(baseDir, 'left-over', 'deep'), { recursive: true })
    fs.writeFileSync(path.join(baseDir, 'left-over', 'deep', 'x.lua'), 'x')
    fs.writeFileSync(path.join(baseDir, 'stray.tmp'), 'x')

    await area.sweep()

    expect(fs.existsSync(baseDir)).toBe(true)
    expect(fs.readdirSync(baseDir)).toEqual([])
  })

  it('sweep_unlinks_a_symlink_that_points_outside_and_keeps_its_target', async () => {
    const area = createWorkArea({ fs, baseDir })
    await area.begin()
    const outside = outsideWithFile()
    fs.symlinkSync(outside, path.join(baseDir, 'link-out'), 'dir')
    fs.symlinkSync(path.join(outside, 'keep.txt'), path.join(baseDir, 'file-link'), 'file')
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(baseDir, 'dangling'), 'file')

    await area.sweep()

    expect(fs.readdirSync(baseDir)).toEqual([])
    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('sweep_removes_a_real_directory_whose_realpath_fails', async () => {
    const area = createWorkArea({ fs, baseDir })
    const locked = await area.begin()
    fs.writeFileSync(path.join(locked, 'snapshot.json'), '{}')
    const other = await area.begin()
    const outside = outsideWithFile()
    fs.symlinkSync(outside, path.join(baseDir, 'link-out'), 'dir')
    const lockedName = path.basename(locked)
    const flakyFs = {
      promises: {
        ...fs.promises,
        realpath: async (p) => {
          if (path.basename(p) === lockedName) throw Object.assign(new Error('denied'), { code: 'EPERM' })
          return fs.promises.realpath(p)
        }
      }
    }
    const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

    await createWorkArea({ fs: flakyFs, baseDir, log }).sweep()

    expect(fs.existsSync(locked)).toBe(false)
    expect(fs.existsSync(other)).toBe(false)
    expect(fs.readdirSync(baseDir)).toEqual([])
    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('refuses_a_base_directory_that_is_itself_a_symlink', async () => {
    const outside = outsideWithFile()
    fs.symlinkSync(outside, baseDir, 'dir')
    const warnings = []
    const log = { debug: () => {}, info: () => {}, warn: (...args) => warnings.push(args), error: () => {} }
    const area = createWorkArea({ fs, baseDir, log })

    await expect(area.begin()).rejects.toThrow(/link/i)
    await area.sweep()
    await area.end(path.join(baseDir, 'keep.txt'))
    fs.mkdirSync(path.join(outside, 'attempt-x'))
    await area.end(path.join(baseDir, 'attempt-x'))

    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep')
    expect(fs.existsSync(path.join(outside, 'attempt-x'))).toBe(true)
    expect(warnings.length).toBeGreaterThan(0)
    for (const [, fields] of warnings) expect(Object.keys(fields ?? {})).toEqual(['code'])
  })

  it('sweep_never_throws', async () => {
    fs.mkdirSync(baseDir, { recursive: true })
    fs.mkdirSync(path.join(baseDir, 'a'))
    const brokenFs = {
      promises: {
        ...fs.promises,
        rm: async () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) },
        unlink: async () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) }
      }
    }
    await expect(createWorkArea({ fs: brokenFs, baseDir }).sweep()).resolves.toBeUndefined()
    const unreadable = { promises: { ...fs.promises, readdir: async () => { throw new Error('EACCES') } } }
    await expect(createWorkArea({ fs: unreadable, baseDir }).sweep()).resolves.toBeUndefined()
  })
})
