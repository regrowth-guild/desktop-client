import { describe, it, expect } from 'vitest'
import { sliceTables } from './sliceTables.js'

describe('sliceTables', () => {
  it('slices_named_tables_and_ignores_others', () => {
    const text = 'A = { 1, 2 }\nB = { ["x"] = { 3 } }\nC = { 4 }\n'
    const out = sliceTables(text, ['A', 'C'])
    expect([...out.keys()]).toEqual(['A', 'C'])
    expect(out.get('A')).toBe('{ 1, 2 }')
    expect(out.get('C')).toBe('{ 4 }')
  })

  it('ignores_braces_inside_strings_and_comments', () => {
    const text = 'A = {\n  ["note"] = "}{ \\" }", -- } stray\n  ["k"] = 1,\n}\nB = { 1 }\n'
    const out = sliceTables(text, ['A', 'B'])
    expect(out.get('A')).toBe('{\n  ["note"] = "}{ \\" }", -- } stray\n  ["k"] = 1,\n}')
    expect(out.get('B')).toBe('{ 1 }')
  })

  it('omits_missing_tables', () => {
    const out = sliceTables('A = { 1 }\n', ['A', 'Z'])
    expect(out.has('Z')).toBe(false)
    expect(out.size).toBe(1)
  })

  it('only_matches_at_column_zero', () => {
    const out = sliceTables('Z = {\n  A = { 9 },\n}\nA = { 1 }\n', ['A'])
    expect(out.get('A')).toBe('{ 1 }')
  })

  it('does_not_match_a_longer_name', () => {
    const out = sliceTables('AB = { 1 }\nA = { 2 }\n', ['A'])
    expect(out.get('A')).toBe('{ 2 }')
  })
})
