import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isStrictlyInside, isWithin } from './pathInside.js'

const root = path.resolve('/wow')
const at = (...parts) => path.join(root, ...parts)

describe('isWithin', () => {
  it('accepts the root and paths below it', () => {
    expect(isWithin(root, root)).toBe(true)
    expect(isWithin(root, at('_retail_', 'WTF'))).toBe(true)
  })

  it('accepts a child folder whose name starts with ".."', () => {
    // findSavedVariables used to reject these with rel.startsWith('..'); they are inside the root.
    expect(isWithin(root, at('..foo'))).toBe(true)
    expect(isWithin(root, at('..foo', 'WTF'))).toBe(true)
    expect(isWithin(root, at('...'))).toBe(true)
  })

  it('rejects the parent, siblings sharing a prefix, and paths that escape', () => {
    expect(isWithin(root, path.dirname(root))).toBe(false)
    expect(isWithin(root, `${root}2`)).toBe(false)
    expect(isWithin(root, path.resolve(root, '..', 'other'))).toBe(false)
  })
})

describe('isStrictlyInside', () => {
  it('excludes the root itself', () => {
    expect(isStrictlyInside(root, root)).toBe(false)
    expect(isStrictlyInside(root, at('..foo'))).toBe(true)
    expect(isStrictlyInside(root, `${root}2`)).toBe(false)
  })
})
