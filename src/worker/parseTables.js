import luaparse from 'luaparse'
import { sliceTables } from './sliceTables.js'

/**
 * Parse the named tables of a SavedVariables file into plain JS.
 *
 * Conversion rules:
 * - A table whose keys are exactly the integers 1..n (positional entries
 *   and/or explicit `[1] = ...` keys) becomes an array.
 * - The EMPTY table `{}` becomes an empty ARRAY (vacuously 1..0). Downstream
 *   code must accept either shape for "no entries".
 * - Any other table becomes a null-prototype object, so keys such as
 *   `__proto__` and `constructor` are plain data (spec 12.5). Non-sequential
 *   numeric keys become string keys.
 * - `nil` becomes null. Missing tables are absent from the result.
 *
 * Strings: the text is re-encoded to a byte string and parsed with
 * luaparse's 'pseudo-latin1' mode, then every string and key is decoded back
 * from UTF-8, so multi-byte characters and `\ddd` byte escapes round-trip.
 * Pure Node, no Electron imports.
 *
 * @param {string} text file contents (decoded as UTF-8)
 * @param {string[]} names
 * @returns {Record<string, unknown>}
 */
export function parseTables(text, names) {
  const result = Object.create(null)
  for (const [name, source] of sliceTables(text, names)) {
    const bytes = Buffer.from(`return ${source}`, 'utf8').toString('latin1')
    const ast = luaparse.parse(bytes, {
      encodingMode: 'pseudo-latin1',
      comments: false,
      locations: false,
      ranges: false,
      scope: false,
    })
    result[name] = convert(ast.body[0].arguments[0])
  }
  return result
}

const decode = (s) => Buffer.from(s, 'latin1').toString('utf8')

function convert(node) {
  switch (node.type) {
    case 'TableConstructorExpression':
      return convertTable(node)
    case 'StringLiteral':
      return decode(node.value)
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return node.value
    case 'NilLiteral':
      return null
    case 'UnaryExpression':
      if (node.operator === '-' && node.argument.type === 'NumericLiteral') {
        return -node.argument.value
      }
      break
  }
  throw new Error(`Unsupported Lua expression: ${node.type}`)
}

function keyOf(field) {
  if (field.type === 'TableKeyString') return field.key.name
  const k = field.key
  if (k.type === 'StringLiteral') return decode(k.value)
  if (k.type === 'NumericLiteral') return k.value
  if (k.type === 'UnaryExpression' && k.operator === '-' && k.argument.type === 'NumericLiteral') {
    return -k.argument.value
  }
  if (k.type === 'BooleanLiteral') return String(k.value)
  throw new Error(`Unsupported Lua table key: ${k.type}`)
}

function convertTable(node) {
  const entries = new Map()
  let position = 0
  for (const field of node.fields) {
    if (field.type === 'TableValue') {
      entries.set(++position, convert(field.value))
    } else {
      entries.set(keyOf(field), convert(field.value))
    }
  }

  let sequential = true
  for (let i = 1; i <= entries.size; i++) {
    if (!entries.has(i)) {
      sequential = false
      break
    }
  }
  if (sequential) {
    const arr = []
    for (let i = 1; i <= entries.size; i++) arr.push(entries.get(i))
    return arr
  }

  const obj = Object.create(null)
  for (const [k, v] of entries) obj[String(k)] = v
  return obj
}
