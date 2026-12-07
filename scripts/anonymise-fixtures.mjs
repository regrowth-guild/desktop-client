#!/usr/bin/env node
/**
 * Writes the committed fixtures from the two real GRM files:
 *
 *   node scripts/anonymise-fixtures.mjs <forever.lua> <anniversary.lua>
 *
 * The real files stay where they are (spec § 12.1); this script only reads
 * them. Every double-quoted string of BOTH files is gathered (all tables, not
 * only the ones the anonymiser reads). Each fixture is anonymised with the
 * other file's strings as `avoid`, so no generated name word comes from either
 * file (ruling R18), and is then checked against the union of both files:
 * - `findLeaks`: the same check as the test `leaves_no_original_string_in_the_output`
 *   with the documented exemptions, plus the R18 word rule;
 * - `checkShapes`: every record the app's tests need is present.
 * If either fails for either fixture, nothing is written and the script exits
 * 1, naming only counts and shape ids. It never writes or prints any string
 * from the originals.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { anonymiseFixtures, findLeaks, checkShapes, fileStrings, forbiddenWords } from './anonymiseFixtures.js'

const [foreverPath, anniversaryPath] = process.argv.slice(2)
if (!foreverPath || !anniversaryPath) {
  console.error('Usage: node scripts/anonymise-fixtures.mjs <forever.lua> <anniversary.lua>')
  process.exit(2)
}

const sources = { forever: readFileSync(foreverPath, 'utf8'), anniversary: readFileSync(anniversaryPath, 'utf8') }
const strings = { forever: fileStrings(sources.forever), anniversary: fileStrings(sources.anniversary) }
const union = new Set([...strings.forever, ...strings.anniversary])

const outDir = new URL('../fixtures/', import.meta.url)
const outputs = []
let failed = false

for (const flavour of ['forever', 'anniversary']) {
  const other = flavour === 'forever' ? strings.anniversary : strings.forever
  const { lua, originalStrings, report } = anonymiseFixtures(sources[flavour], { flavour, avoid: other })
  const all = new Set([...union, ...originalStrings])
  const leaks = findLeaks(lua, all, { flavour, words: forbiddenWords(all) })
  if (leaks.count > 0) {
    console.error(`${flavour}: ${leaks.count} leak(s) found. Nothing was written.`)
    failed = true
  }
  const missing = checkShapes(lua, { flavour })
  if (missing.length > 0) {
    console.error(`${flavour}: ${missing.length} required record(s) missing: ${missing.join(', ')}`)
    failed = true
  }
  outputs.push([flavour, lua])
  console.log(
    `${flavour}: ${report.members} members, ${report.leavers} leavers, ${report.raisedToLevel10} raised to level 10; ` +
      `found in the original: ${report.found.join(', ') || 'none'}; made: ${report.made.join(', ') || 'none'}`,
  )
}

if (failed) process.exit(1)

mkdirSync(outDir, { recursive: true })
for (const [flavour, lua] of outputs) {
  writeFileSync(new URL(`${flavour}.lua`, outDir), lua)
  console.log(`fixtures/${flavour}.lua: ${lua.length} characters, leak check 0 against both originals, shape check passed`)
}
