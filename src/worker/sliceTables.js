/**
 * Slice named top-level `NAME = {` tables out of a SavedVariables file.
 *
 * A single linear pass: only line starts are inspected for an assignment, and
 * brace matching runs only inside wanted tables (skipping quoted strings with
 * backslash escapes and `--` comments, including `--[[ ]]` long comments).
 * Pure Node, no Electron imports.
 *
 * @param {string} text file contents
 * @param {string[]} names table names to extract
 * @returns {Map<string, string>} name -> source from `{` to its matching `}`
 */
export function sliceTables(text, names) {
  const wanted = new Set(names)
  const out = new Map()
  const len = text.length
  let pos = 0

  while (pos < len && out.size < wanted.size) {
    // pos is at a line start. Read an identifier at column 0.
    let i = pos
    while (i < len && isIdent(text.charCodeAt(i))) i++
    if (i > pos) {
      const name = text.slice(pos, i)
      if (wanted.has(name) && !out.has(name) && text.startsWith(' = {', i)) {
        const open = i + 3
        const close = matchBrace(text, open)
        if (close !== -1) {
          out.set(name, text.slice(open, close + 1))
          pos = close + 1
        }
      }
    }
    const nl = text.indexOf('\n', pos)
    if (nl === -1) break
    pos = nl + 1
  }
  return out
}

function isIdent(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || (c >= 97 && c <= 122)
}

/** Index of the `}` matching the `{` at `open`, or -1 if unbalanced. */
function matchBrace(text, open) {
  const len = text.length
  let depth = 0
  let i = open
  while (i < len) {
    const c = text.charCodeAt(i)
    if (c === 123) depth++
    else if (c === 125) {
      depth--
      if (depth === 0) return i
    } else if (c === 34 || c === 39) {
      i++
      while (i < len) {
        const d = text.charCodeAt(i)
        if (d === 92) i++
        else if (d === c || d === 10) break
        i++
      }
    } else if (c === 45 && text.charCodeAt(i + 1) === 45) {
      const long = /^\[(=*)\[/.exec(text.slice(i + 2, i + 40))
      if (long) {
        const end = text.indexOf(']' + long[1] + ']', i + 2 + long[0].length)
        if (end === -1) return -1
        i = end + long[1].length + 1
      } else {
        const nl = text.indexOf('\n', i)
        if (nl === -1) return -1
        i = nl
      }
    }
    i++
  }
  return -1
}
