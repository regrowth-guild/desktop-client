import { describe, it, expect } from 'vitest'
import { parseTables } from './parseTables.js'

describe('parseTables', () => {
  it('parses_arrays_and_maps', () => {
    const out = parseTables('X = { ["a"] = { 1, 2 }, ["b"] = true }', ['X'])
    expect(out.X.a).toEqual([1, 2])
    expect(Array.isArray(out.X.a)).toBe(true)
    expect(out.X.b).toBe(true)
    expect(Array.isArray(out.X)).toBe(false)
  })

  it('treats_explicit_sequential_numeric_keys_as_an_array', () => {
    const out = parseTables('X = { [1] = "a", [2] = "b" }\nY = { [1] = "a", [3] = "c" }', ['X', 'Y'])
    expect(out.X).toEqual(['a', 'b'])
    expect(Array.isArray(out.Y)).toBe(false)
    expect(out.Y['3']).toBe('c')
  })

  it('handles_nil_negatives_floats_and_barewords', () => {
    const out = parseTables('X = { a = -5, b = 1.5, c = nil, d = false }', ['X'])
    expect({ ...out.X }).toEqual({ a: -5, b: 1.5, c: null, d: false })
  })

  it('empty_table_is_an_empty_array', () => {
    const out = parseTables('X = {}', ['X'])
    expect(out.X).toEqual([])
    expect(Array.isArray(out.X)).toBe(true)
  })

  it('round_trips_utf8_and_escapes', () => {
    const out = parseTables('X = { ["Liané"] = "Zoë—测试", q = "say \\"hi\\"", b = "\\195\\169" }', ['X'])
    expect(out.X['Liané']).toBe('Zoë—测试')
    expect(out.X.q).toBe('say "hi"')
    expect(out.X.b).toBe('é')
  })

  it('uses_null_prototype_objects_so_proto_keys_are_data', () => {
    const out = parseTables('X = { ["__proto__"] = { ["constructor"] = 1 } }', ['X'])
    expect(Object.getPrototypeOf(out.X)).toBe(null)
    expect(Object.keys(out.X)).toEqual(['__proto__'])
    expect(Object.keys(out.X['__proto__'])).toEqual(['constructor'])
    expect({}.polluted).toBeUndefined()
  })

  it('omits_missing_tables', () => {
    expect('Z' in parseTables('X = { 1 }', ['Z'])).toBe(false)
  })
})
