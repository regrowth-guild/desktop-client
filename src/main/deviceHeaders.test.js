import { describe, it, expect } from 'vitest'
import { deviceHeaders } from './deviceHeaders.js'

const nameOf = (name) => deviceHeaders({ id: 'device-uuid-1', name })['X-Desktop-Client-Name']

describe('deviceHeaders', () => {
  it('returns_the_id_and_an_ascii_name_unchanged', () => {
    expect(deviceHeaders({ id: 'device-uuid-1', name: 'Ben PC' })).toEqual({
      'X-Desktop-Client-Id': 'device-uuid-1',
      'X-Desktop-Client-Name': 'Ben PC'
    })
  })

  it('replaces_each_non_printable_ascii_character_with_a_question_mark', () => {
    expect(nameOf('Ben’s MacBook Pro')).toBe('Ben?s MacBook Pro')
    expect(nameOf('Café')).toBe('Caf?')
    expect(nameOf('PC 🎮 one')).toBe('PC ? one')
    expect(nameOf('a\tb\u0000c\u007fd')).toBe('a?b?c?d')
    expect(nameOf('Бен')).toBe('???')
  })

  it('trims_the_name', () => {
    expect(nameOf('  Ben PC \n')).toBe('Ben PC')
  })

  it('caps_the_name_at_100_characters', () => {
    expect(nameOf('x'.repeat(150))).toBe('x'.repeat(100))
    expect(nameOf('é'.repeat(150))).toBe('?'.repeat(100))
  })

  it('falls_back_when_the_name_is_empty', () => {
    for (const name of ['', '   ', undefined, null, 42]) {
      expect(nameOf(name)).toBe('Regrowth Desktop')
    }
  })

  it('always_produces_values_headers_accepts', () => {
    for (const name of ['Ben’s MacBook Pro', '🎮', 'a\r\nInjected: 1', 'Ω'.repeat(300)]) {
      expect(() => new Headers(deviceHeaders({ id: 'device-uuid-1', name }))).not.toThrow()
    }
    expect(nameOf('a\r\nInjected: 1')).toBe('a??Injected: 1')
  })
})
